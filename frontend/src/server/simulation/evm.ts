/**
 * EVM simulation adapter.
 *
 * Runs a dry-run simulation of the EXACT prepared EVM transaction against the
 * maintainer-selected provider (`SIMULATION_EVM_PROVIDER`) and normalizes the
 * result into the shared chain-aware simulation contract.
 *
 * Supported providers:
 *  - `eth_call` (default): stateless dry-run against the configured network
 *    RPC.  Deterministic, no external credentials required.
 *  - `tenderly`: Tenderly Simulation API when Tenderly credentials are
 *    configured (server-only secrets).
 *  - `alchemy`: Alchemy RPC dry-run when an Alchemy key/URL is configured.
 *
 * Fail-closed guarantees:
 *  - a missing or unsupported provider returns a structured `unavailable` /
 *    `unsupported` result — it NEVER claims success,
 *  - chain ID and latest block are verified before/after simulation
 *    (wrong network or stale state fails closed),
 *  - reverts are decoded into revert diagnostics,
 *  - no private key is ever required — only the wallet's public address.
 */
import { createPublicClient, http, decodeErrorResult, type Address, type PublicClient } from "viem";
import { resolveEvmChainId, resolveEvmRpcUrl } from "@/lib/evm/config";
import { hashPreparedTransaction, redactSecrets } from "@/server/simulation/hash";
import {
  defaultSimulationProviderConfig,
  type EvmSimulationRequest,
  type EvmSimulationResult,
  type SimulationProvider,
  type SimulationProviderConfig,
  type SimulationResult,
} from "@/server/simulation/types";

// ─── Provider selection ────────────────────────────────────────────────

export function getConfiguredEvmSimulationProvider(): { provider: SimulationProvider; available: boolean; detail: string } {
  const configured = (process.env.SIMULATION_EVM_PROVIDER ?? "eth_call").trim().toLowerCase();

  if (configured === "tenderly") {
    const ready = Boolean(
      process.env.TENDERLY_ACCOUNT_SLUG &&
        process.env.TENDERLY_PROJECT_SLUG &&
        process.env.TENDERLY_ACCESS_KEY,
    );
    return {
      provider: "tenderly",
      available: ready,
      detail: ready
        ? "Tenderly simulation provider is configured."
        : "Tenderly is selected but credentials are missing; simulation is unavailable.",
    };
  }

  if (configured === "alchemy") {
    const ready = Boolean(process.env.ALCHEMY_API_KEY || process.env.ALCHEMY_SIMULATION_RPC_URL);
    return {
      provider: "alchemy",
      available: ready,
      detail: ready
        ? "Alchemy simulation provider is configured."
        : "Alchemy is selected but credentials are missing; simulation is unavailable.",
    };
  }

  return {
    provider: "eth_call",
    available: true,
    detail: "eth_call dry-run simulation provider is available (no external credentials required).",
  };
}

// ─── Dependency injection surface ──────────────────────────────────────

export type EvmSimulationTransport = {
  getChainId: () => Promise<number>;
  getBlockNumber: () => Promise<bigint>;
  /**
   * Returns the raw 0x response data.  On revert, the raw revert data (e.g.
   * an `Error(string)` payload) is returned instead of throwing so the caller
   * can decode it; only non-revert transport errors are thrown.
   */
  call: (args: { account: Address; to: Address; data: `0x${string}`; value: bigint }) => Promise<`0x${string}`>;
  estimateGas: (args: { account: Address; to: Address; data: `0x${string}`; value: bigint }) => Promise<bigint>;
  getGasPrice?: () => Promise<bigint>;
  /** Optional EIP-1559 fee history query (baseFeePerGas + reward percentiles). */
  getFeeHistory?: (args: {
    blockCount: number;
    newestBlock: "latest" | bigint;
    rewardPercentiles: number[];
  }) => Promise<{
    baseFeePerGas?: bigint[];
    reward?: bigint[][];
    oldestBlock?: bigint;
  }>;
  /** Optional `debug_traceCall` with the `callTracer` tracer. */
  traceCall?: (args: {
    account: Address;
    to: Address;
    data: `0x${string}`;
    value: bigint;
  }) => Promise<EvmCallTrace | undefined>;
};

export type EvmSimulationOptions = {
  transport?: EvmSimulationTransport;
  providerOverride?: SimulationProvider;
  rpcUrlOverride?: string;
  timeoutMs?: number;
  retries?: number;
  backoffMs?: number;
  maxStateAge?: number;
  /** Expected current block; if the provider lags by more than maxStateAge the result fails closed. */
  expectedBlock?: number;
  now?: () => number;
};

const DEFAULT_TIMEOUT_MS = 12_000;

/**
 * Walks a viem error's `cause` chain looking for raw revert data (e.g. from
 * `ContractFunctionRevertedError` / `RawContractError`).  Returns the raw hex
 * so the caller can decode `Error(string)` / `Panic(uint256)` payloads.
 */
function extractRevertData(error: unknown): `0x${string}` | undefined {
  let current: unknown = error;
  for (let i = 0; i < 8 && current; i++) {
    const candidate = current as { data?: unknown };
    if (typeof candidate.data === "string" && candidate.data.startsWith("0x") && candidate.data.length > 2) {
      return candidate.data as `0x${string}`;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

export function createEvmSimulationTransport(
  network: string,
  options: { rpcUrl?: string; timeoutMs?: number } = {},
): EvmSimulationTransport {
  const rpcUrl = options.rpcUrl ?? resolveEvmRpcUrl(network, options.rpcUrl);
  const client: PublicClient = createPublicClient({
    transport: http(rpcUrl, {
      batch: true,
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    }),
    chain: undefined,
  });

  const rawRpc = async <T>(method: string, params: unknown[]): Promise<T> => {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (!response.ok) throw new Error(`RPC ${method} failed with HTTP ${response.status}`);
    const payload = (await response.json()) as { result?: T; error?: { message?: string } };
    if (payload.error) throw new Error(payload.error.message ?? `RPC ${method} error`);
    return payload.result as T;
  };

  return {
    getChainId: () => client.getChainId(),
    getBlockNumber: () => client.getBlockNumber(),
    call: async (args) => {
      try {
        const result = await client.call(args);
        return (result.data as `0x${string}` | undefined) ?? "0x";
      } catch (error) {
        const revertData = extractRevertData(error);
        if (revertData) return revertData;
        throw error;
      }
    },
    estimateGas: (args) => client.estimateGas(args),
    getGasPrice: () => client.getGasPrice(),
    getFeeHistory: async ({ blockCount, newestBlock, rewardPercentiles }) => {
      const newest = typeof newestBlock === "bigint" ? `0x${newestBlock.toString(16)}` : newestBlock;
      const result = await rawRpc<{
        baseFeePerGas?: string[];
        reward?: string[][];
        oldestBlock?: string;
      }>("eth_feeHistory", [blockCount, newest, rewardPercentiles]);
      return {
        baseFeePerGas: result.baseFeePerGas?.map((v) => BigInt(v)),
        reward: result.reward?.map((row) => row.map((v) => BigInt(v))),
        oldestBlock: result.oldestBlock ? BigInt(result.oldestBlock) : undefined,
      };
    },
    traceCall: async (args) => {
      const result = await rawRpc<EvmCallTrace | undefined>("debug_traceCall", [
        {
          from: args.account,
          to: args.to,
          data: args.data,
          value: `0x${args.value.toString(16)}`,
        },
        "latest",
        { tracer: "callTracer" },
      ]);
      return result;
    },
  };
}

// ─── EIP-1559 fee estimation ───────────────────────────────────────────

export type EvmFeeTier = {
  maxFeePerGasWei: string;
  maxPriorityFeePerGasWei: string;
  maxFeePerGasEth: string;
  maxPriorityFeePerGasEth: string;
};

export type EvmFeeEstimate = {
  /** `eip1559` when fee history was available, `legacy` when only gasPrice was available. */
  mode: "eip1559" | "legacy";
  low: EvmFeeTier;
  standard: EvmFeeTier;
  fast: EvmFeeTier;
};

const WEI_PER_ETH = 1_000_000_000_000_000_000n;

function weiToEthString(wei: bigint): string {
  const whole = wei / WEI_PER_ETH;
  const frac = wei % WEI_PER_ETH;
  if (frac === 0n) return whole.toString();
  const fracStr = frac.toString().padStart(18, "0").replace(/0+$/, "");
  return `${whole}.${fracStr}`;
}

function buildFeeTier(maxFeePerGas: bigint, maxPriorityFeePerGas: bigint): EvmFeeTier {
  return {
    maxFeePerGasWei: maxFeePerGas.toString(),
    maxPriorityFeePerGasWei: maxPriorityFeePerGas.toString(),
    maxFeePerGasEth: weiToEthString(maxFeePerGas),
    maxPriorityFeePerGasEth: weiToEthString(maxPriorityFeePerGas),
  };
}

/**
 * Computes low/standard/fast EIP-1559 fee bounds from `eth_feeHistory` data.
 * Falls back to a legacy `eth_gasPrice`-derived estimate when the chain does
 * not expose EIP-1559 fee history.
 */
export function computeEvmFeeEstimate(input: {
  baseFeePerGas?: bigint[];
  reward?: bigint[][];
  gasPrice?: bigint;
}): EvmFeeEstimate | undefined {
  const baseFees = input.baseFeePerGas ?? [];
  const latestBaseFee = baseFees.length > 0 ? baseFees[baseFees.length - 1] : undefined;

  if (latestBaseFee !== undefined && latestBaseFee > 0n) {
    const rewards = input.reward ?? [];
    const percentile = (index: number, fallback: bigint): bigint => {
      const values = rewards
        .map((row) => row[index])
        .filter((v): v is bigint => typeof v === "bigint");
      if (values.length === 0) return fallback;
      const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      return sorted[Math.floor(sorted.length / 2)];
    };

    const lowPriority = percentile(0, 1_000_000_000n);
    const standardPriority = percentile(1, lowPriority);
    const fastPriority = percentile(2, standardPriority);

    const tier = (priority: bigint): EvmFeeTier =>
      buildFeeTier(latestBaseFee * 2n + priority, priority);

    return {
      mode: "eip1559",
      low: tier(lowPriority),
      standard: tier(standardPriority),
      fast: tier(fastPriority),
    };
  }

  if (input.gasPrice !== undefined && input.gasPrice > 0n) {
    const gasPrice = input.gasPrice;
    const low = buildFeeTier(gasPrice, gasPrice);
    const standard = buildFeeTier((gasPrice * 12n) / 10n, (gasPrice * 12n) / 10n);
    const fast = buildFeeTier((gasPrice * 15n) / 10n, (gasPrice * 15n) / 10n);
    return { mode: "legacy", low, standard, fast };
  }

  return undefined;
}

// ─── Balance-diff extraction (trace + logs) ────────────────────────────

export type EvmCallTrace = {
  from?: string;
  to?: string;
  value?: string;
  input?: string;
  output?: string;
  error?: string;
  calls?: EvmCallTrace[];
  logs?: Array<{ address?: string; topics?: string[]; data?: string }>;
};

export type EvmBalanceDiffSource = "trace" | "calldata_estimate" | "unavailable";

export type EvmTokenDelta = {
  token: string;
  amount: string;
  direction: "in" | "out";
};

export type EvmApproval = {
  token: string;
  spender: string;
  amount: string;
};

export type EvmBalanceDiff = {
  source: EvmBalanceDiffSource;
  inflows: EvmTokenDelta[];
  outflows: EvmTokenDelta[];
  approvals: EvmApproval[];
};

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const APPROVAL_TOPIC = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";

function topicToAddress(topic: string | undefined): string | undefined {
  if (!topic || topic.length < 42) return undefined;
  return `0x${topic.slice(-40)}`.toLowerCase();
}

function collectTraceLogs(trace: EvmCallTrace | undefined): Array<{ address?: string; topics?: string[]; data?: string }> {
  if (!trace) return [];
  const logs: Array<{ address?: string; topics?: string[]; data?: string }> = [];
  if (trace.logs) logs.push(...trace.logs);
  for (const child of trace.calls ?? []) {
    logs.push(...collectTraceLogs(child));
  }
  return logs;
}

/**
 * Parses ERC-20 `Transfer` and `Approval` logs into balance deltas and
 * approvals relative to the transaction sender.
 */
export function parseErc20Logs(
  logs: Array<{ address?: string; topics?: string[]; data?: string }>,
  sender: string,
): { inflows: EvmTokenDelta[]; outflows: EvmTokenDelta[]; approvals: EvmApproval[] } {
  const normalizedSender = sender.toLowerCase();
  const inflows: EvmTokenDelta[] = [];
  const outflows: EvmTokenDelta[] = [];
  const approvals: EvmApproval[] = [];

  for (const log of logs) {
    const topics = log.topics ?? [];
    const topic0 = topics[0]?.toLowerCase();
    const token = (log.address ?? "").toLowerCase();
    if (!token) continue;

    if (topic0 === TRANSFER_TOPIC && topics.length >= 3) {
      const from = topicToAddress(topics[1]);
      const to = topicToAddress(topics[2]);
      const amount = log.data && log.data !== "0x" ? BigInt(log.data).toString() : "0";
      if (to === normalizedSender) inflows.push({ token, amount, direction: "in" });
      if (from === normalizedSender) outflows.push({ token, amount, direction: "out" });
    } else if (topic0 === APPROVAL_TOPIC && topics.length >= 3) {
      const owner = topicToAddress(topics[1]);
      const spender = topicToAddress(topics[2]);
      const amount = log.data && log.data !== "0x" ? BigInt(log.data).toString() : "0";
      if (owner === normalizedSender && spender) {
        approvals.push({ token, spender, amount });
      }
    }
  }

  return { inflows, outflows, approvals };
}

/**
 * Extracts balance deltas from a `callTracer` trace when available, otherwise
 * degrades gracefully to `unavailable` (or `calldata_estimate` when the
 * caller supplies a best-effort estimate).
 */
export function extractEvmBalanceDiff(input: {
  trace?: EvmCallTrace;
  sender: string;
  calldataEstimate?: { inflows?: EvmTokenDelta[]; outflows?: EvmTokenDelta[]; approvals?: EvmApproval[] };
}): EvmBalanceDiff {
  if (input.trace) {
    const logs = collectTraceLogs(input.trace);
    const parsed = parseErc20Logs(logs, input.sender);
    return { source: "trace", ...parsed };
  }
  if (input.calldataEstimate) {
    return {
      source: "calldata_estimate",
      inflows: input.calldataEstimate.inflows ?? [],
      outflows: input.calldataEstimate.outflows ?? [],
      approvals: input.calldataEstimate.approvals ?? [],
    };
  }
  return { source: "unavailable", inflows: [], outflows: [], approvals: [] };
}

// ─── Revert decoding ───────────────────────────────────────────────────

const ERROR_STRING_SELECTOR = "0x08c379a0";
const PANIC_SELECTOR = "0x4e487b71";

export function decodeRevertReason(data: `0x${string}` | undefined): { revertReason?: string; revertReasonHuman?: string } {
  if (!data || data === "0x" || data === "0x0" || data.length < 10) {
    return {};
  }

  const selector = data.slice(0, 10).toLowerCase();

  if (selector === ERROR_STRING_SELECTOR) {
    try {
      const decoded = decodeErrorResult({
        abi: [
          {
            type: "error",
            name: "Error",
            inputs: [{ type: "string", name: "reason" }],
          },
        ],
        data,
      });
      return {
        revertReason: String(decoded.args[0]),
        revertReasonHuman: String(decoded.args[0]),
      };
    } catch {
      return { revertReason: "Error(string) revert", revertReasonHuman: "The transaction reverted with a reason string." };
    }
  }

  if (selector === PANIC_SELECTOR) {
    return { revertReason: "Panic(uint256)", revertReasonHuman: "The transaction reverted with a Solidity panic." };
  }

  return { revertReason: `Custom error ${selector}`, revertReasonHuman: "The transaction reverted with a custom error." };
}

// ─── Error mapping ─────────────────────────────────────────────────────

function buildFailureResult(
  request: EvmSimulationRequest,
  binding: { transactionHash: string; quoteHash: string },
  network: string,
  chainId: number,
  error: unknown,
  options: EvmSimulationOptions,
): EvmSimulationResult {
  const now = (options.now ?? Date.now)();
  const checkedAt = new Date(now).toISOString();
  const base = {
    provider: (options.providerOverride ?? getConfiguredEvmSimulationProvider().provider) as SimulationProvider,
    chain: request.chain,
    chainFamily: "evm" as const,
    network,
    checkedAt,
    binding,
    detail: "",
    providerMeta: {
      provider: (options.providerOverride ?? getConfiguredEvmSimulationProvider().provider) as SimulationProvider,
      network,
      checkedAt,
      latencyMs: 0,
    },
  };

  const message = redactSecrets(error instanceof Error ? error.message : String(error));
  const lower = message.toLowerCase();

  if (lower.includes("chain id") || lower.includes("chainid")) {
    return {
      ...base,
      status: "failed",
      error: { code: "wrong_network", message: "The EVM RPC serves a different chain.", retryable: false, detail: message },
      diagnostics: ["Chain 

/* … truncated 8646 chars — edit only what you need near the top … */
