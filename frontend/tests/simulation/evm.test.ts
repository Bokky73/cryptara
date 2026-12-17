import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  estimateEip1559Fees,
  parseTransferAndApprovalLogs,
  simulateEvmTransaction,
} from "../../src/server/simulation/evm";

const TRANSFER_TOPIC =
  "0xddf252ad1be2a7b9b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8b8";
const APPROVAL_TOPIC =
  "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";

const pad = (addr: string) => "0x" + addr.replace(/^0x/, "").padStart(64, "0");
const padAmount = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");

const OWNER = "0x1111111111111111111111111111111111111111";
const SPENDER = "0x2222222222222222222222222222222222222222";
const RECIPIENT = "0x3333333333333333333333333333333333333333";
const TOKEN = "0x4444444444444444444444444444444444444444";

function makeRpc(handlers: Record<string, (params: any[]) => any>) {
  return vi.fn(async (method: string, params: any[]) => {
    const handler = handlers[method];
    if (!handler) {
      throw new Error(`Method ${method} not supported`);
    }
    return handler(params);
  });
}

describe("estimateEip1559Fees", () => {
  it("computes low/standard/fast bounds from eth_feeHistory", async () => {
    const rpc = makeRpc({
      eth_feeHistory: () => ({
        oldestBlock: "0x1",
        baseFeePerGas: ["0x3b9aca00", "0x3b9aca00"], // 1 gwei
        reward: [
          ["0x3b9aca00", "0x77359400", "0xb2d05e00"], // 1, 2, 3 gwei
          ["0x3b9aca00", "0x77359400", "0xb2d05e00"],
        ],
      }),
    });

    const fees = await estimateEip1559Fees(rpc as any);

    expect(fees.source).toBe("eip1559");
    expect(fees.low.maxPriorityFeePerGasWei).toBe("1000000000");
    expect(fees.standard.maxPriorityFeePerGasWei).toBe("2000000000");
    expect(fees.fast.maxPriorityFeePerGasWei).toBe("3000000000");
    // maxFee = 2 * baseFee + priority
    expect(fees.low.maxFeePerGasWei).toBe("3000000000");
    expect(fees.standard.maxFeePerGasWei).toBe("4000000000");
    expect(fees.fast.maxFeePerGasWei).toBe("5000000000");
    expect(fees.low.maxFeePerGasEth).toBe("0.000000003");
  });

  it("falls back to eth_gasPrice on non-EIP-1559 chains", async () => {
    const rpc = makeRpc({
      eth_feeHistory: () => {
        throw new Error("method not found");
      },
      eth_gasPrice: () => "0x77359400", // 2 gwei
    });

    const fees = await estimateEip1559Fees(rpc as any);

    expect(fees.source).toBe("legacy");
    expect(fees.standard.maxFeePerGasWei).toBe("2000000000");
    expect(fees.standard.maxPriorityFeePerGasWei).toBe("2000000000");
    expect(fees.low.maxFeePerGasWei).toBe("2000000000");
    expect(fees.fast.maxFeePerGasWei).toBe("2000000000");
  });
});

describe("parseTransferAndApprovalLogs", () => {
  it("extracts ERC-20 Transfer outflows/inflows and Approval spender/amount", () => {
    const logs = [
      {
        address: TOKEN,
        topics: [TRANSFER_TOPIC, pad(OWNER), pad(RECIPIENT)],
        data: padAmount(1000n),
      },
      {
        address: TOKEN,
        topics: [TRANSFER_TOPIC, pad(RECIPIENT), pad(OWNER)],
        data: padAmount(250n),
      },
      {
        address: TOKEN,
        topics: [APPROVAL_TOPIC, pad(OWNER), pad(SPENDER)],
        data: padAmount(5000n),
      },
    ];

    const result = parseTransferAndApprovalLogs(logs, OWNER);

    expect(result.outflows).toHaveLength(1);
    expect(result.outflows[0]).toMatchObject({
      token: TOKEN,
      from: OWNER,
      to: RECIPIENT,
      amount: "1000",
    });
    expect(result.inflows).toHaveLength(1);
    expect(result.inflows[0]).toMatchObject({
      token: TOKEN,
      from: RECIPIENT,
      to: OWNER,
      amount: "250",
    });
    expect(result.approvals).toHaveLength(1);
    expect(result.approvals[0]).toMatchObject({
      token: TOKEN,
      owner: OWNER,
      spender: SPENDER,
      amount: "5000",
    });
  });
});

describe("simulateEvmTransaction", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("reports balanceDiffSource=trace when debug_traceCall succeeds", async () => {
    const rpc = makeRpc({
      eth_feeHistory: () => ({
        oldestBlock: "0x1",
        baseFeePerGas: ["0x3b9aca00", "0x3b9aca00"],
        reward: [["0x3b9aca00", "0x77359400", "0xb2d05e00"]],
      }),
      eth_estimateGas: () => "0x5208",
      debug_traceCall: () => ({
        logs: [
          {
            address: TOKEN,
            topics: [TRANSFER_TOPIC, pad(OWNER), pad(RECIPIENT)],
            data: padAmount(1000n),
          },
        ],
      }),
    });

    const result = await simulateEvmTransaction(rpc as any, {
      from: OWNER,
      to: TOKEN,
      data: "0x",
      value: "0x0",
    });

    expect(result.balanceDiffSource).toBe("trace");
    expect(result.balanceDiff.outflows).toHaveLength(1);
    expect(result.fees.source).toBe("eip1559");
  });

  it("degrades gracefully to unavailable when RPC lacks trace methods", async () => {
    const rpc = makeRpc({
      eth_feeHistory: () => {
        throw new Error("method not found");
      },
      eth_gasPrice: () => "0x77359400",
      eth_estimateGas: () => "0x5208",
    });

    const result = await simulateEvmTransaction(rpc as any, {
      from: OWNER,
      to: TOKEN,
      data: "0x",
      value: "0x0",
    });

    expect(result.balanceDiffSource).toBe("unavailable");
    expect(result.balanceDiff.outflows).toEqual([]);
    expect(result.balanceDiff.inflows).toEqual([]);
    expect(result.fees.source).toBe("legacy");
  });
});
