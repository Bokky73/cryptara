import { array, boolean, number, optional, shape, text } from "./validation.js";
import { ReadClientError } from "./errors.js";
import type { Transport } from "./transport.js";
import type { ReadOptions } from "./types.js";

// ---------------------------------------------------------------------------
// Canonical insight slugs supported by the catalog-typed helper.
// ---------------------------------------------------------------------------
export const INSIGHT_SLUGS = [
  "storage-lifetime",
  "allowance-inventory",
  "liquidity-depth",
  "issuer-control",
  "proxy-inspector",
  "holder-dynamics",
  "soroban-auth-footprint",
  "fee-analysis",
  "peg-observations",
  "path-payment",
  "spam-dust-review",
  "vesting-unlock",
  "governance-queue",
  "account-data-entries",
  "authority-history",
  "balance-reconciliation",
  "channel-continuity",
  "claimable-balances",
  "evidence-coverage",
  "execution-preflight",
  "exposure-map",
  "incident-status",
  "news-lineage",
  "provider-schema-drift",
  "quorum-map",
  "regional-news",
  "report-comparison",
  "reserve-planner",
  "risk-explanations",
  "run-comparison",
  "signing-inspector",
  "social-coordination",
] as const;

export type InsightSlug = (typeof INSIGHT_SLUGS)[number];

// ---------------------------------------------------------------------------
// Evidence metadata schema (canonical envelope fields)
// ---------------------------------------------------------------------------
export const evidenceMetaSchema = shape({
  observedAt: text,
  sourceStatus: text,
  confidence: number,
  degradedProviders: array(text),
});

export type EvidenceMeta = ReturnType<typeof evidenceMetaSchema>;

// ---------------------------------------------------------------------------
// Generic insight envelope – additive per-slug fields pass through as-is.
// ---------------------------------------------------------------------------
export const insightEnvelopeSchema = shape({
  slug: text,
  observedAt: text,
  sourceStatus: text,
  confidence: number,
  degradedProviders: array(text),
  data: optional(shape({})),
  missingData: optional(array(shape({ field: text, impact: text }))),
});

export type InsightEnvelope = ReturnType<typeof insightEnvelopeSchema>;

// ---------------------------------------------------------------------------
// Query parameter type shared by all insight shortcuts.
// ---------------------------------------------------------------------------
export interface InsightParams {
  chain?: string;
  asset?: string;
  address?: string;
  window?: string;
  network?: string;
  contractId?: string;
  walletAddress?: string;
  limit?: number;
  cursor?: string;
  [key: string]: string | number | undefined;
}

// ---------------------------------------------------------------------------
// Storage lifetime
// ---------------------------------------------------------------------------
export const storageLifetimeSchema = shape({
  slug: text,
  observedAt: text,
  sourceStatus: text,
  confidence: number,
  degradedProviders: array(text),
  contractId: optional(text),
  network: optional(text),
  ttlLedgers: optional(number),
  ttlSeconds: optional(number),
  expiresAt: optional(text),
  archivalRisk: optional(text),
  missingData: optional(array(shape({ field: text, impact: text }))),
});

export type StorageLifetime = ReturnType<typeof storageLifetimeSchema>;

// ---------------------------------------------------------------------------
// Allowance inventory
// ---------------------------------------------------------------------------
export const allowanceInventorySchema = shape({
  slug: text,
  observedAt: text,
  sourceStatus: text,
  confidence: number,
  degradedProviders: array(text),
  walletAddress: optional(text),
  chain: optional(text),
  allowances: optional(array(shape({
    spender: text,
    asset: text,
    amountRaw: optional(text),
    isUnlimited: boolean,
    riskLevel: optional(text),
  }))),
  missingData: optional(array(shape({ field: text, impact: text }))),
});

export type AllowanceInventory = ReturnType<typeof allowanceInventorySchema>;

// ---------------------------------------------------------------------------
// Liquidity depth
// ---------------------------------------------------------------------------
export const liquidityDepthSchema = shape({
  slug: text,
  observedAt: text,
  sourceStatus: text,
  confidence: number,
  degradedProviders: array(text),
  asset: optional(text),
  chain: optional(text),
  depthUsd: optional(number),
  slippageBps: optional(number),
  pools: optional(array(shape({ poolAddress: optional(text), liquidityUsd: number, protocol: optional(text) }))),
  missingData: optional(array(shape({ field: text, impact: text }))),
});

export type LiquidityDepth = ReturnType<typeof liquidityDepthSchema>;

// ---------------------------------------------------------------------------
// Issuer control
// ---------------------------------------------------------------------------
export const issuerControlSchema = shape({
  slug: text,
  observedAt: text,
  sourceStatus: text,
  confidence: number,
  degradedProviders: array(text),
  asset: optional(text),
  network: optional(text),
  issuer: optional(text),
  authFlags: optional(array(text)),
  clawbackEnabled: optional(boolean),
  freezeEnabled: optional(boolean),
  missingData: optional(array(shape({ field: text, impact: text }))),
});

export type IssuerControl = ReturnType<typeof issuerControlSchema>;

// ---------------------------------------------------------------------------
// Proxy inspector
// ---------------------------------------------------------------------------
export const proxyInspectorSchema = shape({
  slug: text,
  observedAt: text,
  sourceStatus: text,
  confidence: number,
  degradedProviders: array(text),
  contractAddress: optional(text),
  chain: optional(text),
  isProxy: optional(boolean),
  implementationAddress: optional(text),
  upgradeability: optional(text),
  missingData: optional(array(shape({ field: text, impact: text }))),
});

export type ProxyInspector = ReturnType<typeof proxyInspectorSchema>;

// ---------------------------------------------------------------------------
// Holder dynamics
// ---------------------------------------------------------------------------
export const holderDynamicsSchema = shape({
  slug: text,
  observedAt: text,
  sourceStatus: text,
  confidence: number,
  degradedProviders: array(text),
  asset: optional(text),
  chain: optional(text),
  holderCount: optional(number),
  top10Percent: optional(number),
  giniCoefficient: optional(number),
  recentInflows: optional(number),
  recentOutflows: optional(number),
  missingData: optional(array(shape({ field: text, impact: text }))),
});

export type HolderDynamics = ReturnType<typeof holderDynamicsSchema>;

// ---------------------------------------------------------------------------
// Soroban auth footprint
// ---------------------------------------------------------------------------
export const sorobanAuthFootprintSchema = shape({
  slug: text,
  observedAt: text,
  sourceStatus: text,
  confidence: number,
  degradedProviders: array(text),
  contractId: optional(text),
  network: optional(text),
  authEntries: optional(array(shape({ contractId: optional(text), kind: text }))),
  readLedgerKeys: optional(number),
  writeLedgerKeys: optional(number),
  missingData: optional(array(shape({ field: text, impact: text }))),
});

export type SorobanAuthFootprint = ReturnType<typeof sorobanAuthFootprintSchema>;

// ---------------------------------------------------------------------------
// Fee analysis
// ---------------------------------------------------------------------------
export const feeAnalysisSchema = shape({
  slug: text,
  observedAt: text,
  sourceStatus: text,
  confidence: number,
  degradedProviders: array(text),
  network: optional(text),
  window: optional(text),
  medianFeeStroops: optional(number),
  p95FeeStroops: optional(number),
  surgeActive: optional(boolean),
  recommendation: optional(text),
  missingData: optional(array(shape({ field: text, impact: text }))),
});

export type FeeAnalysis = ReturnType<typeof feeAnalysisSchema>;

// ---------------------------------------------------------------------------
// Insight client
// ---------------------------------------------------------------------------

/**
 * Creates the insights resource client.
 *
 * Exposes a catalog-typed `queryInsight` helper plus dedicated typed
 * shortcuts for top research domains.
 *
 * @param get Transport function.
 * @returns Object exposing all insight query methods.
 */
export const insightsClient = (get: Transport) => ({
  /**
   * Generic catalog-typed query for any insight slug.
   * Returns the canonical envelope with evidence metadata preserved.
   */
  queryInsight: (slug: InsightSlug | string, params: InsightParams = {}, options?: ReadOptions) => {
    if (!slug || typeof slug !== "string" || !/^[a-z0-9-]{1,80}$/.test(slug)) {
      throw new ReadClientError("configuration", "Invalid insight slug.");
    }
    return get(`/api/insights/${encodeURIComponent(slug)}`, params as Record<string, string | number | undefined>, insightEnvelopeSchema, options);
  },

  /** Storage lifetime for a Soroban contract. */
  storageLifetime: (params: InsightParams, options?: ReadOptions) =>
    get("/api/insights/storage-lifetime", params as Record<string, string | number | undefined>, storageLifetimeSchema, options),

  /** ERC-20 / SEP-41 allowance inventory for a wallet. */
  allowanceInventory: (params: InsightParams, options?: ReadOptions) =>
    get("/api/insights/allowance-inventory", params as Record<string, string | number | undefined>, allowanceInventorySchema, options),

  /** On-chain liquidity depth for a token pair. */
  liquidityDepth: (params: InsightParams, options?: ReadOptions) =>
    get("/api/insights/liquidity-depth", params as Record<string, string | number | undefined>, liquidityDepthSchema, options),

  /** Stellar issuer control flags. */
  issuerControl: (params: InsightParams, options?: ReadOptions) =>
    get("/api/insights/issuer-control", params as Record<string, string | number | undefined>, issuerControlSchema, options),

  /** EVM proxy contract inspector. */
  proxyInspector: (params: InsightParams, options?: ReadOptions) =>
    get("/api/insights/proxy-inspector", params as Record<string, string | number | undefined>, proxyInspectorSchema, options),

  /** Token holder distribution dynamics. */
  holderDynamics: (params: InsightParams, options?: ReadOptions) =>
    get("/api/insights/holder-dynamics", params as Record<string, string | number | undefined>, holderDynamicsSchema, options),

  /** Soroban contract auth and storage footprint. */
  sorobanAuthFootprint: (params: InsightParams, options?: ReadOptions) =>
    get("/api/insights/soroban-auth-footprint", params as Record<string, string | number | undefined>, sorobanAuthFootprintSchema, options),

  /** Stellar network fee analysis. */
  feeAnalysis: (params: InsightParams, options?: ReadOptions) =>
    get("/api/insights/fee-analysis", params as Record<string, string | number | undefined>, feeAnalysisSchema, options),
});
