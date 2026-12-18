import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  clearEvmQuoteCache,
  fetchTokenPairs,
  getEvmQuote,
  setEvmDexAggregatorAdapter,
  type EvmDexAggregatorAdapter,
} from "@/server/providers/quote/evm";
import type { QuoteRequest } from "@/server/providers/quote/types";

const SAMPLE_PAIR = {
  chainId: "ethereum",
  dexId: "uniswap",
  url: "https://dexscreener.com/ethereum/0xpair",
  pairAddress: "0xpair",
  baseToken: { address: "0xtoken", name: "Test", symbol: "TST" },
  quoteToken: { address: "0xusdc", name: "USD Coin", symbol: "USDC" },
  priceNative: "0.5",
  priceUsd: "2.0",
  txns: {},
  volume: {},
  priceChange: {},
  liquidity: { usd: 100_000, base: 10_000, quote: 50_000 },
  fdv: 1_000_000,
  pairCreatedAt: 1_700_000_000_000,
};

describe("providers/quote/evm", () => {
  beforeEach(() => {
    clearEvmQuoteCache();
    setEvmDexAggregatorAdapter(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setEvmDexAggregatorAdapter(null);
  });

  it("calls DexScreener v1 chain-scoped endpoint /tokens/v1/{chain}/{tokenAddress}", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify([SAMPLE_PAIR]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const pairs = await fetchTokenPairs("ethereum", "0xtoken");
    expect(pairs).toHaveLength(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.dexscreener.com/tokens/v1/ethereum/0xtoken");
  });

  it("falls back to /latest/dex/tokens/{tokenAddress} when v1 returns 404", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ pairs: [SAMPLE_PAIR] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const pairs = await fetchTokenPairs("ethereum", "0xtoken");
    expect(pairs).toHaveLength(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.dexscreener.com/tokens/v1/ethereum/0xtoken");
    expect(fetchMock.mock.calls[1][0]).toBe("https://api.dexscreener.com/latest/dex/tokens/0xtoken");
  });

  it("aborting Caller 1 does not abort Caller 2 on the same coalesced quote key", async () => {
    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const controller1 = new AbortController();
    const controller2 = new AbortController();

    const p1 = fetchTokenPairs("ethereum", "0xtoken", controller1.signal);
    const p2 = fetchTokenPairs("ethereum", "0xtoken", controller2.signal);

    expect(fetchMock).toHaveBeenCalledTimes(1);

    controller1.abort();
    await expect(p1).rejects.toThrow(/aborted/i);

    resolveFetch(
      new Response(JSON.stringify([SAMPLE_PAIR]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const result2 = await p2;
    expect(result2).toHaveLength(1);
    expect(result2[0].pairAddress).toBe("0xpair");
  });

  it("enriches quote with pluggable EVM DEX aggregator calldata, allowanceTarget, and price impact", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify([SAMPLE_PAIR]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    const mockAdapter: EvmDexAggregatorAdapter = {
      name: "0x",
      fetchSwapCalldata: vi.fn().mockResolvedValue({
        provider: "0x",
        calldata: "0xdeadbeef",
        to: "0x0000000000001ff3684f28c67538d4d072c22734",
        value: "0",
        allowanceTarget: "0x000000000022d473030f116ddee9f6b43ac78ba3",
        priceImpactBps: 42,
        expectedOutputAmount: "199.500000",
        minReceiveAmount: "198.500000",
        gasEstimate: "150000",
      }),
    };
    setEvmDexAggregatorAdapter(mockAdapter);

    const request: QuoteRequest = {
      walletAddress: "0x1111111111111111111111111111111111111111",
      chain: "ethereum",
      chainFamily: "evm",
      fromAsset: "0xtoken",
      fromAssetMeta: { symbol: "TST", contractAddress: "0xtoken" },
      toAsset: "USDC",
      toAssetMeta: { symbol: "USDC", contractAddress: "0xusdc" },
      amount: "100",
      slippageBps: 50,
    };

    const quote = await getEvmQuote(request);
    expect(quote.evmCalldata).toBe("0xdeadbeef");
    expect(quote.evmTo).toBe("0x0000000000001ff3684f28c67538d4d072c22734");
    expect(quote.evmAllowanceTarget).toBe("0x000000000022d473030f116ddee9f6b43ac78ba3");
    expect(quote.priceImpactBps).toBe(42);
    expect(quote.expectedOutputAmount).toBe("199.500000");
    expect(quote.providerMeta.provider).toBe("dexscreener+0x");
  });
});
