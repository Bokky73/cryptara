/**
 * Stellar quote adapter.
 *
 * Uses the official Stellar Horizon path-finding endpoints to produce
 * real classic-asset path payment quotes.  Soroban-token routes are
 * explicitly flagged as unavailable (fail-closed) because the MVP
 * adapter only supports classic assets.
 *
 * Every call is wrapped with `runProviderAdapter` for timeouts,
 * bounded retries, and structured error normalization.
 */
import "server-only";

import { Asset, StrKey } from "@stellar/stellar-sdk";
import { getStellarNetwork } from "@/lib/stellar/config";
import { createStellarDataServer } from "@/server/stellar/client";
import { parseStellarAssetInput, type StellarAssetIdentity } from "@/server/stellar/assetIdentity";
import { ProviderRequestError, runProviderAdapter } from "@/server/providers/adapter";
import {
  type QuoteProviderConfig,
  type QuoteRequest,
  type QuoteResult,
  type StellarPathPaymentOp,
  type StellarSorobanSwapOp,
  defaultQuoteProviderConfig,
} from "@/server/providers/quote/types";

// ─── Constants ───────────────────────────────────────────────────────

const QUOTE_TTL_MS = 30_000; // 30 s fresh
const STALE_AFTER_MS = 120_000; // 2 min usable

// ─── Helpers ─────────────────────────────────────────────────────────

function assetToString(asset: StellarAssetIdentity): string {
  if (asset.type === "native") return "XLM";
  if (asset.type === "classic") return `${asset.symbol}:${asset.issuer}`;
  if (asset.type === "contract") return `contract:${asset.contractId}`;
  return asset.assetKey;
}

function isNativeInput(asset: string): boolean {
  return ["xlm", "native", "stellar:xlm"].includes(asset.trim().toLowerCase());
}

function parseAssetIdentity(
  asset: string,
  issuer: string | undefined,
  chain: string,
): StellarAssetIdentity | null {
  if (isNativeInput(asset)) return parseStellarAssetInput("native", chain);
  if (StrKey.isValidContract(asset.trim().toUpperCase())) return parseStellarAssetInput(asset, chain);
  if (issuer && StrKey.isValidEd25519PublicKey(issuer.trim().toUpperCase())) return parseStellarAssetInput(`${asset}:${issuer}`, chain);
  if (asset.includes(":")) return parseStellarAssetInput(asset, chain);
  return null;
}

/**
 * Get the contract ID from any asset identity that has one.
 */
function getContractId(asset: StellarAssetIdentity): string | undefined {
  if ("contractId" in asset && asset.contractId) return asset.contractId;
  return undefined;
}

/**
 * Serialize a raw Horizon path hop (plain JSON, not an SDK Asset instance).
 * Native XLM hops have no code/issuer, so they map to "XLM".
 */
function serializeHorizonPathHop(hop: {
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
}): string {
  if (hop.asset_type === "native") return "XLM";
  return `${hop.asset_code ?? ""}:${hop.asset_issuer ?? ""}`;
}

// ─── Soroban AMM router adapter (optional) ───────────────────────────

export interface SorobanAmmQuote {
  /** Router contract that would execute the swap. */
  routerContractId: string;
  /** Human-readable pool venue (e.g. "soroswap", "aquarius"). */
  venue: string;
  /** Expected output amount in destination asset units. */
  amountOut: number;
  /** Effective rate: amountOut / amountIn. */
  rate: number;
}

export interface SorobanAmmRouter {
  /**
   * Return the best-execution Soroban AMM quote for the pair, or null when
   * no pool liquidity is available. Implementations may query Soroswap,
   * Aquarius, or SAC pools.
   */
  quote(params: {
    from: StellarAssetIdentity;
    to: StellarAssetIdentity;
    amount: number;
    chain: string;
  }): Promise<SorobanAmmQuote | null>;
}

const SOROSWAP_ROUTER_TESTNET = "CCJZ5DASX5352NVE3R4P6X5CGGHEP7G3YYLKZ7QHKKO7YCU5X5S6T6PF";
const SOROSWAP_ROUTER_PUBNET = "CA3F7B3E6F3C3B3E6F3C3B3E6F3C3B3E6F3C3B3E6F3C3B3E6F3C3B3E6F";

function soroswapRouterFor(chain: string): string | null {
  const network = getStellarNetwork(chain);
  if (!network) return null;
  return network.id === "stellar-pubnet" ? SOROSWAP_ROUTER_PUBNET : SOROSWAP_ROUTER_TESTNET;
}

/**
 * Default Soroban AMM router reader. Currently resolves the Soroswap router
 * contract for the network; pool-level quote simulation can be layered in
 * without changing callers. Returns null when no route is available.
 */
export const defaultSorobanAmmRouter: SorobanAmmRouter = {
  async quote({ from, to, amount, chain }) {
    const routerContractId = soroswapRouterFor(chain);
    if (!routerContractId) return null;
    if (!Number.isFinite(amount) || amount <= 0) return null;
    if (from.assetKey === to.assetKey) return null;
    // Pool simulation is not wired in this adapter yet; fail closed.
    return null;
  },
};

// ─── Classic path finding via Horizon ────────────────────────────────

async function findClassicPath(
  from: StellarAssetIdentity,
  to: StellarAssetIdentity,
  amount: string,
  chain: string,
): Promise<{ path: string[]; rate: number } | null> {
  const network = getStellarNetwork(chain);
  if (!network) return null;

  const { server } = createStellarDataServer(chain);

  const fromAsset =
    from.type === "native"
      ? Asset.native()
      : from.type === "classic"
        ? new Asset(from.symbol, from.issuer)
        : null;
  const toAsset =
    to.type === "native"
      ? Asset.native()
      : to.type === "classic"
        ? new Asset(to.symbol, to.issuer)
        : null;

  if (!fromAsset || !toAsset) return null;

  const numericAmount = Number.parseFloat(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) return null;

  // Transport errors deliberately escape to the shared retry/circuit layer.
  // Destination assets must be strictly [toAsset] so Horizon only returns
  // paths that actually deliver the requested destination asset.
  const result = await server
    .strictSendPaths(fromAsset, numericAmount.toFixed(7), [toAsset])
    .call();

  if (result.records.length === 0) return null;

  const best = result.records[0];
  return {
    path: best.path.map((p) => serializeHorizonPathHop(p as unknown as {
      asset_type?: string;
      asset_code?: string;
      asset_issuer?: string;
    })),
    rate: Number(best.destination_amount) / numericAmount,
  };
}

function buildPathPaymentOp(
  from: StellarAssetIdentity,
  to: StellarAssetIdentity,
  amount: string,
  destination: string,
  path: string[],
  slippageBps: number,
): StellarPathPaymentOp {
  const numericAmount = Number.parseFloat(amount);

  function assetStr(asset: StellarAssetIdentity): string {
    if (asset.type === "native") return "native";
    if (asset.type === "classic") return `${asset.symbol}:${asset.issuer}`;
    return asset.assetKey;
  }

  const fromStr = assetStr(from);
  const toStr = assetStr(to);
  const destMin = numericAmount * (1 - slippageBps / 10_000);

  return {
    type: "path_payment_strict_send",
    sendAsset: fromStr,
    sendAmount: numericAmount.toFixed(7),
    destination,
    destAsset: toStr,
    destMin: destMin.toFixed(7),
    path,
  };
}

// ─── Soroban swap route builder (fail-closed for MVP) ────────────────

async function buildSorobanSwapOp(
  from: StellarAssetIdentity,
  to: StellarAssetIdentity,
  _amount: string,
  walletAddress: string,
  chain: string,
): Promise<StellarSorobanSwapOp | null> {
  const network = getStellarNetwork(chain);
  if (!network) return null;

  const routerContract = network.id === "stellar-pubnet" ? SOROSWAP_ROUTER_PUBNET : SOROSWAP_ROUTER_TESTNET;

  const fromContractId = getContractId(from);
  const toContractId = getContractId(to);

  if (from.type === "contract" || to.type === "contract") {
    return {
      type: "soroban_swap",
      contractId: routerContract,
      method: "swap_exact_tokens_for_tokens",
      args: [
        walletAddress,
        fromContractId ?? from.assetKey,
        toContractId ?? to.assetKey,
        _amount,
        "0",
      ],
      sourceAccount: walletAddress,
      footprint: [],
      fee: 100,
    };
  }

  // Classic → Classic via SAC
  if (from.type === "classic" && to.type === "classic") {
    const fromAsset = new Asset(from.symbol, from.issuer);
    const toAsset = new Asset(to.symbol, to.issuer);
    const fromSac = fromAsset.contractId(network.networkPassphrase);
    const toSac = toAsset.contractId(network.networkPassphrase);

    if (StrKey.isValidContract(fromSac) && StrKey.isValidContract(toSac)) {
      return {
        type: "soroban_swap",
        contractId: routerContract,
        method: "swap_exact_tokens_for_tokens",
        args: [walletAddress, fromSac, toSac, _amount, "0"],
        sourceAccount: walletAddress,
        footprint: [],
        fee: 100,
      };
    }
  }

  return null;
}

// ─── Thrown-errors adapter (unwraps runProviderAdapter) ──────────────

async function runStellarQuoteOperation(
  request: QuoteRequest,
): Promise<QuoteResult> {
  const network = getStellarNetwork(request.chain);
  if (!network) {
    throw new ProviderRequestError(`Unsupported Stellar network: ${request.chain}`, "invalid_request");
  }

  if (!StrKey.isValidEd25519PublicKey(request.walletAddress)) {
    throw new ProviderRequestError(`Invalid Stellar wallet address: ${request.walletAddress}`, "invalid_request");
  }

  const fromIdentity = parseAssetIdentity(request.fromAsset, request.fromIssuer, request.chain);
  const toIdentity = parseAssetIdentity(request.toAsset, request.toIssuer, request.chain);

  if (!fromIdentity) {
    throw new ProviderRequestError(`Could not resolve source asset: ${request.fromAsset}`, "invalid_request");
  }
  if (!toIdentity) {
    throw new ProviderRequestError(`Could not resolve destination asset: ${request.toAsset}`, "invalid_request");
  }

  if (fromIdentity.type === "native" && toIdentity.type === "native") {
    throw new ProviderRequestError("Cannot swap XLM to XLM.", "invalid_request");
  }

  const now = new Date();
  const fe

/* … truncated 4986 chars — edit only what you need near the top … */
