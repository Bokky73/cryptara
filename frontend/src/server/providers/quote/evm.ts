/**
 * EVM quote adapter.
 *
 * Uses the DexScreener public API to resolve token pairs, prices, and
 * liquidity across configured EVM chains.  DexScreener does not return
 * swap calldata — the adapter provides a verified price quote that the
 * wallet uses to build the actual swap transaction client-side.
 *
 * This adapter is wrapped with `runProviderAdapter` for timeouts,
 * bounded retries, and structured error normalization.
 */
import "server-only";

import { ProviderRequestError, runProviderAdapter } from "@/server/providers/adapter";
import { getScanNetwork } from "@/lib/scanNetworks";
import { getChainFamily } from "@/lib/chainIdentity";
import {
  type QuoteProviderConfig,
  type QuoteRequest,
  type QuoteResult,
  defaultQuoteProviderConfig,
} from "@/server/providers/quote/types";

// ─── Types ───────────────────────────────────────────────────────────

type DexScreenerPair = {
  chainId: string;
  dexId: string;
  url: string;
  pairAddress: string;
  baseToken: { address: string; name: string; symbol: string };
  quoteToken: { address: string; name: string; symbol: string };
  priceNative: string;
  priceUsd: string;
  txns: Record<string, { buys: number; sells: number }>;
  volume: Record<string, number>;
  priceChange: Record<string, number>;
  liquidity: { usd: number; base: number; quote: number };
  fdv: number;
  pairCreatedAt: number;
  info?: {
    imageUrl?: string;
    websites?: { label: string; url: string }[];
    socials?: { type: string; url: string }[];
  };
};

// ─── Simple in-memory cache (max 100 entries, 15 s TTL) ──────────────

const cacheStore = new Map<string, { pairs: DexScreenerPair[]; expiresAt: number }>();
const inFlight = new Map<string, Promise<DexScreenerPair[]>>();
const MAX_CACHE = 100;
const CACHE_TTL_MS = 15_000;
const UPSTREAM_FETCH_TIMEOUT_MS = 10_000;

export function clearEvmQuoteCache(): void {
  cacheStore.clear();
  inFlight.clear();
}

function cacheGet(key: string): DexScreenerPair[] | undefined {
  const entry = cacheStore.get(key);
  if (entry && entry.expiresAt > Date.now()) return entry.pairs;
  cacheStore.delete(key);
  return undefined;
}

function cacheSet(key: string, pairs: DexScreenerPair[]) {
  if (cacheStore.size >= MAX_CACHE) {
    // Evict oldest entry
    const firstKey = cacheStore.keys().next().value;
    if (firstKey !== undefined) cacheStore.delete(firstKey);
  }
  cacheStore.set(key, { pairs, expiresAt: Date.now() + CACHE_TTL_MS });
}

function createAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

/**
 * Attaches an individual caller's AbortSignal to a shared promise without
 * cancelling the underlying upstream fetch for other coalesced callers.
 */
function withCallerAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

// ─── DexScreener API ─────────────────────────────────────────────────

const DEXSCREENER_BASE = "https://api.dexscreener.com";

function retryAfterMs(response: Response) {
  const header = response.headers.get("retry-after");
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

async function fetchDexScreenerEndpoint(url: string, upstreamSignal: AbortSignal): Promise<DexScreenerPair[] | null> {
  const response = await fetch(url, {
    signal: upstreamSignal,
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    if (response.status === 404) return null;
    throw new ProviderRequestError(
      `DexScreener returned HTTP ${response.status}.`,
      response.status === 429 ? "rate_limited" : "provider_error",
      { retryable: response.status === 429 || response.status >= 500, status: response.status, retryAfterMs: retryAfterMs(response) },
    );
  }

  const data = (await response.json()) as DexScreenerPair[] | { pairs?: DexScreenerPair[] | null };
  if (!Array.isArray(data) && !Array.isArray(data?.pairs) && data?.pairs !== null) {
    throw new ProviderRequestError("DexScreener returned malformed pair data.", "malformed_response", { retryable: true });
  }
  return Array.isArray(data) ? data : (data?.pairs ?? []);
}

export async function fetchTokenPairs(chain: string, tokenAddress: string, signal?: AbortSignal): Promise<DexScreenerPair[]> {
  if (signal?.aborted) {
    throw createAbortError(signal);
  }

  const cacheKey = `${chain}:${tokenAddress}`.toLowerCase();
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  let promise = inFlight.get(cacheKey);
  if (!promise) {
    const encodedChain = encodeURIComponent(chain);
    const encodedToken = encodeURIComponent(tokenAddress);
    promise = (async () => {
      try {
        const upstreamSignal = AbortSignal.timeout(UPSTREAM_FETCH_TIMEOUT_MS);
        const v1Url = `${DEXSCREENER_BASE}/tokens/v1/${encodedChain}/${encodedToken}`;
        let pairsArray = await fetchDexScreenerEndpoint(v1Url, upstreamSignal);

        if (!pairsArray || pairsArray.length === 0) {
          const fallbackUrl = `${DEXSCREENER_BASE}/latest/dex/tokens/${encodedToken}`;
          pairsArray = await fetchDexScreenerEndpoint(fallbackUrl, upstreamSignal);
        }

        const filtered = (pairsArray ?? []).filter((p) => p.chainId === chain.toLowerCase());
        cacheSet(cacheKey, filtered);
        return filtered;
      } finally {
        inFlight.delete(cacheKey);
      }
    })();

    inFlight.set(cacheKey, promise);
  }

  return withCallerAbort(promise, signal);
}

// ─── Pluggable EVM DEX Aggregator Calldata Adapter ───────────────────

export type EvmDexAggregatorQuote = {
  provider: "0x" | "odos" | "paraswap" | (string & {});
  calldata: string;
  to: string;
  value: string;
  allowanceTarget: string;
  priceImpactBps: number;
  expectedOutputAmount?: string;
  minReceiveAmount?: string;
  gasEstimate?: string;
};

export interface EvmDexAggregatorAdapter {
  readonly name: string;
  fetchSwapCalldata(params: {
    request: QuoteRequest;
    chainId: number;
    signal?: AbortSignal;
  }): Promise<EvmDexAggregatorQuote | null>;
}

/**
 * 0x Swap API v2 (Permit2) calldata adapter.
 * Activated when `ZEROX_API_KEY` is configured or when explicitly supplied.
 */
export class ZeroXAggregatorAdapter implements EvmDexAggregatorAdapter {
  readonly name = "0x";

  constructor(
    private readonly apiKey: string = process.env.ZEROX_API_KEY ?? "",
    private readonly baseUrl: string = "https://api.0x.org",
  ) {}

  async fetchSwapCalldata(params: {
    request: QuoteRequest;
    chainId: number;
    signal?: AbortSignal;
  }): Promise<EvmDexAggregatorQuote | null> {
    if (!this.apiKey) return null;

    const { request, chainId, signal } = params;
    const sellToken = request.fromAssetMeta?.contractAddress || request.fromAsset;
    const buyToken = request.toAssetMeta?.contractAddress || request.toAsset;

    const query = new URLSearchParams({
      chainId: String(chainId),
      sellToken,
      buyToken,
      sellAmount: request.amount,
      taker: request.walletAddress,
      slippageBps: String(request.slippageBps),
    });

    const response = await fetch(`${this.baseUrl}/swap/permit2/quote?${query.toString()}`, {
      headers: {
        Accept: "application/json",
        "0x-api-key": this.apiKey,
        "0x-version": "v2",
      },
      signal: signal ?? AbortSignal.timeout(UPSTREAM_FETCH_TIMEOUT_MS),
    });

    if (!response.ok) {
      if (response.status === 404 || response.status === 400) return null;
      throw new ProviderRequestError(
        `0x aggregator returned HTTP ${response.status}.`,
        response.status === 429 ? "rate_limited" : "provider_error",
        { retryable: response.status === 429 || response.status >= 500, status: response.status, retryAfterMs: retryAfterMs(response) },
      );
    }

    const data = (await response.json()) as {
      transaction?: { to?: string; data?: string; value?: string; gas?: string };
      allowanceTarget?: string;
      buyAmount?: string;
      minBuyAmount?: string;
      estimatedPriceImpact?: string;
    };

    if (!data.transaction?.data || !data.transaction?.to) {
      return null;
    }

    const impactPct = data.estimatedPriceImpact ? Number.parseFloat(data.estimatedPriceImpact) : 0;
    const priceImpactBps = Number.isFinite(impactPct) ? Math.max(0, Math.round(impactPct * 100)) : 0;

    return {
      provider: "0x",
      calldata: data.transaction.data,
      to: data.transaction.to,
      value: data.transaction.value ?? "0",
      allowanceTarget: data.allowanceTarget ?? data.transaction.to,
      priceImpactBps,
      expectedOutputAmount: data.buyAmount,
      minReceiveAmount: data.minBuyAmount,
      gasEstimate: data.transaction.gas,
    };
  }
}

let activeAggregator: EvmDexAggregatorAdapter | null = null;

export function setEvmDexAggregatorAdapter(adapter: EvmDexAggregatorAdapter | null): void {
  activeAggregator = adapter;
}

export function getEvmDexAggregatorAdapter(request?: QuoteRequest): EvmDexAggregatorAdapter | null {
  const override = request?.providerOptions?.aggregatorAdapter as EvmDexAggregatorAdapter | undefined;
  if (override && typeof override.fetchSwapCalldata === "function") {
    return override;
  }
  if (activeAggregator) return activeAggregator;
  if (process.env.ZEROX_API_KEY) {
    return new ZeroXAggregatorAdapter(process.env.ZEROX_API_KEY);
  }
  return null;
}

// ─── Resolve chain ───────────────────────────────────────────────────

function resolveDexScreenerChainId(scanNetwork: { dexScreenerChainId?: string; id: string }): string | null {
  return scanNetwork.dexScreenerChainId ?? null;
}

// ─── Find best pair ──────────────────────────────────────────────────

function findBestPair(
  pairs: DexScreenerPair[],
  toSymbol: string,
  minLiquidityUsd: number = 100,
): DexScreenerPair | null {
  const candidates = pairs.filter(
    (p) =>
      p.quoteToken.symbol.toUpperCase() === toSymbol.toUpperCase() &&
      (p.liquidity?.usd ?? 0) >= minLiquidityUsd,
  );

  if (candidates.length === 0) return null;

  // Sort by liquidity descending and pick the deepest
  candidates.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
  return candidates[0];
}

// ─── Thrown-errors operation ─────────────────────────────────────────

async function runEvmQuoteOperation(request: QuoteRequest, signal?: AbortSignal): Promise<QuoteResult> {
  const chainFamily = getChainFamily(request.chain);
  if (chainFamily === "stellar") {
    throw new ProviderRequestError(`EVM adapter does not support Stellar chain: ${request.chain}`, "invalid_request");
  }

  const scanNetwork = getScanNetwork(request.chain);
  const dsChainId = scanNetwork ? resolveDexScreenerChainId(scanNetwork) : null;
  if (!dsChainId) {
    throw new ProviderRequestError(`Chain ${request.chain} is not supported by DexScreener`, "invalid_request");
  }

  const fromAddress = request.fromAssetMeta?.contractAddress || request.fromAsset;
  const fromSymbol = request.fromAssetMeta?.symbol || request.fromAsset;
  const toSymbol = request.toAssetMeta?.symbol || request.toAsset;

  // Fetch token pairs from DexScreener
  const pairs = await fetchTokenPairs(dsChainId, fromAddress, signal);

  if (pairs.length === 0) {
    throw new ProviderRequestError(`No DexScreener pairs found for ${fromSymbol} on ${dsChainId}.`, "invalid_request");
  }

  // Find the best pair against the destination token
  const bestPair = findBestPair(pairs, toSymbol);

  if (!bestPair || !bestPair.liquidity) {
    throw new ProviderRequestError(`No active ${fromSymbol}/${toSymbol} trading pair found on ${dsChainId}.`, "invalid_request");
  }

  const priceUsd = Number.parseFloat(bestPair.priceUsd);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    throw new ProviderRequestError(`Malformed price data from DexScreener for ${fromSymbol}.`, "malformed_response", { retryable: true });
  }

  const numericAmount = Number.parseFloat(request.amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new ProviderRequestError(`Invalid swap amount: ${request.amount}`, "invalid_request");
  }

  const liquidityUsd = bestPair.liquidity.usd;
  const estimatedValueUsd = numericAmount * priceUsd;
  const priceImpactBps = liquidityUsd > 0
    ? Math.min(10_000, Math.round((estimatedValueUsd / liquidityUsd) * 10_000))
    : 500;

  const outputPrice = bestPair.priceNative
    ? Number.parseFloat(bestPair.priceNative)
    : 1;

  const expectedOutput = numericAmount * (outputPrice > 0 ? 1 / outputPrice : 1);
  const minReceive = expectedOutput * (1 - request.slippageBps / 10_000);
  const now = new Date();
  const fetchedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 15_000).toISOString(); // 15 s fresh

  const route = [
    `${fromSymbol}:${bestPair.baseToken.address}`,
    `${toSymbol}:${bestPair.quoteToken.address}`,
  ];

  let aggregatorQuote: EvmDexAggregatorQuote | null = null;
  const aggregator = getEvmDexAggregatorAdapter(request);
  const numericChainId = scanNetwork?.goPlusChainId ? Number(scanNetwork.goPlusChainId) : undefined;
  if (aggregator && numericChainId && Number.isFinite(numericChainId)) {
    try {
      aggregatorQuote = await aggregator.fetchSwapCalldata({
        request,
        chainId: numericChainId,
        signal,
      });
    } catch {
      // Fall back to price-only DexScreener quote if aggregator calldata lookup fails.
      aggregatorQuote = null;
    }
  }

  return {
    provider: "dexscreener",
    routeType: "evm_dex",
    route,
    inputAmount: request.amount,
    expectedOutputAmount: aggregatorQuote?.expectedOutputAmount ?? expectedOutput.toFixed(6),
    minReceiveAmount: aggregatorQuote?.minReceiveAmount ?? minReceive.toFixed(6),
    estimatedValueUsd: Math.round(estimatedValueUsd * 100) / 100,
    priceImpactBps: aggregatorQuote?.priceImpactBps ?? priceImpactBps,
    slippageBps: request.slippageBps,
    feeEstimate: {
      nativeToken: "ETH",
      amount: aggregatorQuote?.gasEstimate ?? "0",
      usdValue: 0,
    },
    ...(aggregatorQuote
      ? {
          evmCalldata: aggregatorQuote.calldata,
          evmTo: aggregatorQuote.to,
          evmValue: aggregatorQuote.value,
          evmAllowanceTarget: aggregatorQuote.allowanceTarget,
        }
      : {}),
    status: "fresh",
    fetchedAt,
    expiresAt,
    detail: `DexScreener quote via ${bestPair.dexId} on ${dsChainId}: ${fromSymbol} → ${toSymbol} at $${priceUsd.toFixed(6)} (liq: $${liquidityUsd.toLocaleString()}).`,
    providerMeta: {
      provider: aggregatorQuote ? `dexscreener+${aggregatorQuote.provider}` : "dexscreener",
      network: dsChainId,
      latencyMs: 0,
      detail: `Pair: ${bestPair.pairAddress} | DEX: ${bestPair.dexId} | Liquidity: $${liquidityUsd.toLocaleString()}`,
    },
  };
}

// ─── Main adapter ────────────────────────────────────────────────────

export async function getEvmQuote(
  request: QuoteRequest,
  config: QuoteProviderConfig = defaultQuoteProviderConfig,
): Promise<QuoteResult> {
  const scanNetwork = getScanNetwork(request.chain);
  const chainId = scanNetwork?.goPlusChainId ? Number(scanNetwork.goPlusChainId) : undefined;
  const result = await runProviderAdapter(
    (signal) => runEvmQuoteOperation(request, signal),
    {
      kind: "execution",
      provider: "dexscreener",
      label: "DexScreener price feed",
      timeoutMs: config.timeoutMs,
      retries: config.retries,
      backoffMs: config.backoffMs,
      identity: { family: "evm", network: request.chain, chainId },
      expectedIdentity: { family: "evm", network: request.chain, chainId },
      validate: (value) => Boolean(value && typeof value === "object" && "expiresAt" in value && "providerMeta" in value),
    },
  );

  if (!result.ok || !result.value) {
    throw new Error(result.error?.message ?? "DexScreener returned no quote.");
  }

  return result.value as QuoteResult;
}
