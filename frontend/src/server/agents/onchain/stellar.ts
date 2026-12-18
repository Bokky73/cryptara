import { Asset, Contract, StrKey, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { AgentFinding, AgentResult, AgentSource } from "@/server/types";
import { buildAgentResult, weightedScore } from "@/server/agents/shared";
import { fetchSep1Metadata, parseStellarAssetInput, type StellarAssetIdentity } from "@/server/stellar/assetIdentity";
import { createStellarDataServer, createStellarRpcServer, getStellarRpcHealth } from "@/server/stellar/client";

export type StellarOnchainAgentInput = {
  chain: string;
  contractAddress?: string;
  symbol?: string;
  issuer?: string;
  assetKey?: string;
  assetType?: "native" | "classic" | "contract" | "issuer_account" | "deterministic_sac" | "sep41_token" | "unsupported_contract";
  homeDomain?: string;
};

export type SdexOrderbookLevel = {
  price: string;
  amount: string;
};

export type SdexOrderbookSnapshot = {
  counterAsset: "USDC" | "XLM";
  bids: SdexOrderbookLevel[];
  asks: SdexOrderbookLevel[];
};

export type SdexOrderbookMetrics = {
  counterAsset: "USDC" | "XLM";
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  spreadPct: number | null;
  bidDepth2PctUsd: number;
  askDepth2PctUsd: number;
  totalDepth2PctUsd: number;
  thinLiquidity: boolean;
};

export type SacAdminState = {
  adminAddress?: string | null;
  assetCode?: string;
  assetIssuer?: string;
  clawbackEnabled?: boolean;
  revocable?: boolean;
};

export type StellarOnchainProviders = {
  fetchRpcHealth?: () => Promise<{
    healthy: boolean;
    status: string;
    network: string;
    passphrase: string;
    protocolVersion: number;
    latestLedger: number;
    closeTime: number;
    checkedAt: string;
    latencyMs: number;
    providerUrl: string;
    fallbackUsed: boolean;
    attempts: number;
  }>;
  fetchContractState?: (contractId: string, chain: string) => Promise<{
    deployed: boolean;
    type: string;
    wasmHash?: string;
    lastModifiedLedgerSeq?: number;
    liveUntilLedgerSeq?: number;
    latestLedger?: number;
    adminAddress?: string | null;
  } | null>;
  fetchSacAdmin?: (contractId: string, chain: string) => Promise<SacAdminState | null>;
  fetchOrderbook?: (
    chain: string,
    selling: { code: string; issuer: string },
    counter: "USDC" | "XLM",
  ) => Promise<SdexOrderbookSnapshot | null>;
  fetchClassicAssetRecord?: (chain: string, code: string, issuer: string) => Promise<StellarAssetRecord | null>;
  fetchIssuerAccount?: (chain: string, issuer: string) => Promise<{
    id?: string;
    accountId?: string;
    sequence?: string;
    subentryCount?: number;
    flags?: {
      auth_required?: boolean;
      auth_revocable?: boolean;
      auth_immutable?: boolean;
      auth_clawback_enabled?: boolean;
    };
    balances?: Array<Record<string, unknown>>;
  } | null>;
};

type StellarAssetRecord = {
  asset_code: string;
  asset_issuer: string;
  home_domain?: string;
  contract_id?: string;
  num_liquidity_pools?: number;
  liquidity_pools_amount?: string;
  accounts?: {
    authorized?: number;
    authorized_to_maintain_liabilities?: number;
    unauthorized?: number;
  };
  flags?: {
    auth_required?: boolean;
    auth_revocable?: boolean;
    auth_immutable?: boolean;
    auth_clawback_enabled?: boolean;
  };
};

type StellarAccountRecord = {
  home_domain?: string;
  flags?: {
    auth_required?: boolean;
    auth_revocable?: boolean;
    auth_immutable?: boolean;
    auth_clawback_enabled?: boolean;
  };
};

function severity(score: number): AgentFinding["severity"] {
  if (score >= 75) return "critical";
  if (score >= 50) return "high";
  if (score >= 25) return "medium";
  return "low";
}

function resolveIdentity(input: StellarOnchainAgentInput): StellarAssetIdentity | null {
  if (input.assetType === "classic" && input.symbol && input.issuer) {
    return parseStellarAssetInput(`${input.symbol}:${input.issuer}`, input.chain);
  }

  if (input.assetType === "native") return parseStellarAssetInput("native", input.chain);
  if (input.contractAddress) return parseStellarAssetInput(input.contractAddress, input.chain);
  if (input.symbol && input.issuer) return parseStellarAssetInput(`${input.symbol}:${input.issuer}`, input.chain);

  return null;
}

async function getContractState(contractId: string, chain: string) {
  if (!StrKey.isValidContract(contractId)) return null;

  const { server } = createStellarRpcServer(chain);
  const footprint = new Contract(contractId).getFootprint();
  const response = await server.getLedgerEntries(footprint);
  const entry = response.entries[0];

  if (!entry || entry.val.switch() !== xdr.LedgerEntryType.contractData()) return null;

  const instance = entry.val.contractData().val().instance();
  const executable = instance.executable();
  const isSac = executable.switch() === xdr.ContractExecutableType.contractExecutableStellarAsset();
  const wasmHash = isSac ? undefined : Buffer.from(executable.wasmHash()).toString("hex");

  return {
    deployed: true,
    type: isSac ? "stellar_asset_contract" : "wasm_contract",
    wasmHash,
    lastModifiedLedgerSeq: entry.lastModifiedLedgerSeq,
    liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
    latestLedger: response.latestLedger,
  };
}

const PUBNET_USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const TESTNET_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DEFAULT_XLM_USD_PRICE = 0.1;

function resolveCounterAsset(chain: string, counter: "USDC" | "XLM"): Asset {
  if (counter === "XLM") return Asset.native();
  const issuer = chain.includes("testnet") ? TESTNET_USDC_ISSUER : PUBNET_USDC_ISSUER;
  return new Asset("USDC", issuer);
}

export function computeSdexOrderbookMetrics(
  snapshot: SdexOrderbookSnapshot,
  counterUsdPrice = snapshot.counterAsset === "USDC" ? 1 : DEFAULT_XLM_USD_PRICE,
): SdexOrderbookMetrics {
  const bids = snapshot.bids
    .map((b) => ({ price: Number(b.price), amount: Number(b.amount) }))
    .filter((b) => Number.isFinite(b.price) && b.price > 0 && Number.isFinite(b.amount) && b.amount > 0)
    .sort((a, b) => b.price - a.price);
  const asks = snapshot.asks
    .map((a) => ({ price: Number(a.price), amount: Number(a.amount) }))
    .filter((a) => Number.isFinite(a.price) && a.price > 0 && Number.isFinite(a.amount) && a.amount > 0)
    .sort((a, b) => a.price - b.price);

  const bestBid = bids[0]?.price ?? 0;
  const bestAsk = asks[0]?.price ?? 0;
  const midPrice = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
  const spreadPct =
    midPrice > 0 && bestAsk >= bestBid
      ? Number((((bestAsk - bestBid) / midPrice) * 100).toFixed(4))
      : null;

  const bidFloor = bestBid > 0 ? bestBid * 0.98 : 0;
  const askCeiling = bestAsk > 0 ? bestAsk * 1.02 : 0;

  // Horizon orderbook bids report `amount` in counter asset units; asks report `amount` in base asset units.
  // Normalize both sides to USD equivalent using price * amount * counterUsdPrice when needed.
  const bidDepth2PctUsd = bids
    .filter((b) => b.price >= bidFloor)
    .reduce((sum, b) => sum + b.amount * counterUsdPrice, 0);
  const askDepth2PctUsd = asks
    .filter((a) => a.price <= askCeiling)
    .reduce((sum, a) => sum + a.amount * a.price * counterUsdPrice, 0);

  const totalDepth2PctUsd = Number((bidDepth2PctUsd + askDepth2PctUsd).toFixed(2));
  const thinLiquidity =
    totalDepth2PctUsd < 10_000 ||
    spreadPct === null ||
    spreadPct > 5;

  return {
    counterAsset: snapshot.counterAsset,
    bestBid,
    bestAsk,
    midPrice,
    spreadPct,
    bidDepth2PctUsd: Number(bidDepth2PctUsd.toFixed(2)),
    askDepth2PctUsd: Number(askDepth2PctUsd.toFixed(2)),
    totalDepth2PctUsd,
    thinLiquidity,
  };
}

async function getSdexOrderbook(
  chain: string,
  selling: { code: string; issuer: string },
  counter: "USDC" | "XLM",
): Promise<SdexOrderbookSnapshot | null> {
  if (!StrKey.isValidEd25519PublicKey(selling.issuer)) return null;
  const { server } = createStellarDataServer(chain);
  const baseAsset = new Asset(selling.code, selling.issuer);
  const counterAsset = resolveCounterAsset(chain, counter);
  if (baseAsset.equals(counterAsset)) return null;

  const book = await server.orderbook(baseAsset, counterAsset).limit(20).call();
  return {
    counterAsset: counter,
    bids: (book.bids ?? []).map((b) => ({ price: b.price, amount: b.amount })),
    asks: (book.asks ?? []).map((a) => ({ price: a.price, amount: a.amount })),
  };
}

async function getSacAdmin(contractId: string, chain: string): Promise<SacAdminState | null> {
  if (!StrKey.isValidContract(contractId)) return null;
  const { server } = createStellarRpcServer(chain);
  const footprint = new Contract(contractId).getFootprint();
  const response = await server.getLedgerEntries(footprint);
  const entry = response.entries[0];
  if (!entry || entry.val.switch() !== xdr.LedgerEntryType.contractData()) return null;

  const instance = entry.val.contractData().val().instance();
  if (instance.executable().switch() !== xdr.ContractExecutableType.contractExecutableStellarAsset()) {
    return null;
  }

  let adminAddress: string | null = null;
  let assetCode: string | undefined;
  let assetIssuer: string | undefined;

  for (const item of instance.storage() ?? []) {
    try {
      const key = scValToNative(item.key());
      const keyStr = Array.isArray(key) ? String(key[0]) : String(key);
      if (keyStr === "Admin") {
        const val = scValToNative(item.val());
        if (typeof val === "string") adminAddress = val;
      } else if (keyStr === "AssetInfo") {
        const val = scValToNative(item.val()) as Record<string, unknown> | null;
        if (val && typeof val === "object") {
          if (typeof val.code === "string") assetCode = val.code;
          if (typeof val.issuer === "string") assetIssuer = val.issuer;
        }
      }
    } catch {
      // Ignore unreadable storage entries
    }
  }

  return { adminAddress, assetCode, assetIssuer };
}

async function getClassicAssetRecord(identity: StellarAssetIdentity, chain: string) {
  if (identity.type !== "classic") return null;

  const { server } = createStellarDataServer(chain);
  const page = await server.assets().forCode(identity.symbol).forIssuer(identity.issuer).limit(1).call();

  return (page.records[0] as StellarAssetRecord | undefined) ?? null;
}

async function getIssuerAccount(identity: StellarAssetIdentity, chain: string) {
  const issuer = identity.type === "classic" || identity.type === "issuer_account" ? identity.issuer : undefined;

  if (!issuer) return null;

  const { server } = createStellarDataServer(chain);

  return (await server.loadAccount(issuer)) as unknown as StellarAccountRecord;
}

export async function runStellarOnchainAgent(input: StellarOnchainAgentInput, providers?: StellarOnchainProviders): Promise<AgentResult> {
  const identity = resolveIdentity(input);

  if (!identity) {
    return buildAgentResult({
      agent: "onchain",
      score: 82,
      verdict: "Invalid Stellar asset identity",
      summary: "Provide XLM, CODE:ISSUER, a Stellar G-address, or a Soroban C-address.",
      findings: [{ label: "Asset identity", severity: "critical", detail: "The Stellar asset identity could not be validated." }],
      sources: [],
      confidence: 0.2,
      recommendedAction: "manual_review",
    });
  }

  const startedAt = performance.now();
  const classicSelling =
    identity.type === "classic"
      ? { code: identity.symbol, issuer: identity.issuer }
      : input.symbol && input.issuer && StrKey.isValidEd25519PublicKey(input.issuer)
        ? { code: input.symbol, issuer: input.issuer }
        : null;

  const [healthResult, contractResult, sacAdminResult, assetResult, issuerResult, usdcBookResult, xlmBookResult] = await Promise.allSettled([
    providers?.fetchRpcHealth ? providers.fetchRpcHealth() : getStellarRpcHealth(input.chain),
    "contractId" in identity
      ? providers?.fetchContractState
        ? providers.fetchContractState(identity.contractId, input.chain)
        : getContractState(identity.contractId, input.chain)
      : Promise.resolve(null),
    "contractId" in identity
      ? providers?.fetchSacAdmin
        ? providers.fetchSacAdmin(identity.contractId, input.chain)
        : providers
          ? Promise.resolve(null)
          : getSacAdmin(identity.contractId, input.chain)
      : Promise.resolve(null),
    providers?.fetchClassicAssetRecord && identity.type === "classic"
      ? providers.fetchClassicAssetRecord(input.chain, identity.symbol, identity.issuer)
      : getClassicAssetRecord(identity, input.chain),
    providers?.fetchIssuerAccount && (identity.type === "classic" || identity.type === "issuer_account")
      ? providers.fetchIssuerAccount(input.chain, identity.issuer)
      : getIssuerAccount(identity, input.chain),
    classicSelling
      ? providers?.fetchOrderbook
        ? providers.fetchOrderbook(input.chain, classicSelling, "USDC")
        : providers
          ? Promise.resolve(null)
          : getSdexOrderbook(input.chain, classicSelling, "USDC")
      : Promise.resolve(null),
    classicSelling
      ? providers?.fetchOrderbook
        ? providers.fetchOrderbook(input.chain, classicSelling, "XLM")
        : providers
          ? Promise.resolve(null)
          : getSdexOrderbook(input.chain, classicSelling, "XLM")
      : Promise.resolve(null),
  ]);
  const checkedAt = new Date().toISOString();
  const health = healthResult.status === "fulfilled" ? healthResult.value : null;
  const contractState = contractResult.status === "fulfilled" ? contractResult.value : null;
  const sacAdmin = sacAdminResult.status === "fulfilled" ? sacAdminResult.value : null;
  const assetRecord = assetResult.status === "fulfilled" ? assetResult.value : null;
  const issuerAccount = issuerResult.status === "fulfilled" ? issuerResult.value : null;
  const usdcBook = usdcBookResult.status === "fulfilled" ? usdcBookResult.value : null;
  const xlmBook = xlmBookResult.status === "fulfilled" ? xlmBookResult.value : null;
  const orderbookMetrics = [usdcBook, xlmBook]
    .filter((book): book is SdexOrderbookSnapshot => Boolean(book))
    .map((book) => computeSdexOrderbookMetrics(book));
  const bestOrderbook = orderbookMetrics.length > 0
    ? [...orderbookMetrics].sort((a, b) => b.totalDepth2PctUsd - a.totalDepth2PctUsd)[0]
    : null;
  const homeDomain = input.homeDomain ?? assetRecord?.home_domain ?? issuerAccount?.home_domain;

  const sep1Result = homeDomain
    ? await fetchSep1Metadata(homeDomain, {
        symbol: "symbol" in identity ? identity.symbol : undefined,
        issuer: "issuer" in identity ? identity.issuer : undefined,
        contractId: "contractId" in identity ? identity.contractId : undefined,
      }).catch(() => null)
    : null;

  const issuerFlags = assetRecord?.flags ?? issuerAccount?.flags;
  const native = identity.type === "native";
  const sacBacked = contractState?.type === "stellar_asset_contract";
  const sacAdminAddress = sacAdmin?.adminAddress ?? contractState?.adminAddress ?? null;
  const issuerExists = native || issuerAccount !== null || sacBacked;
  const authRequired = issuerFlags?.auth_required === true;
  const authRevocable = (issuerFlags?.auth_revocable ?? sacAdmin?.revocable) === true;
  const authClawback = (issuerFlags?.auth_clawback_enabled ?? sacAdmin?.clawbackEnabled) === true;
  const authImmutable = issuerFlags?.auth_immutable === true;
  const liquidityPools = assetRecord?.num_liquidity_pools ?? 0;
  const liquidityAmount = Number(assetRecord?.liquidity_pools_amount ?? 0);
  const authorizedAccounts = assetRecord?.accounts?.authorized ?? 0;
  const unauthorizedAccounts = assetRecord?.accounts?.unauthorized ?? 0;
  const issuerConflict = Boolean(sep1Result?.issuerConflict);
  const sep1Blocked = Boolean(sep1Result && !sep1Result.fetched && sep1Result.issues.length > 0);

  const identityScore = native || assetRecord || contractState || issuerAccount ? (issuerConflict ? 68 : 8) : 80;
  const issuerControlScore = native
    ? 0
    : sacBacked && !assetRecord && !issuerAccount && !authClawback && !authRevocable
      ? sacAdminAddress
        ? 25
        : 8
    : !issuerExists
      ? contractState?.type === "wasm_contract"
        ? 42
        : 90
      : issuerConflict
        ? 78
        : authClawback
          ? 70
          : authRequired && authRevocable
            ? 62
            : authRevocable
              ? 48
              : authRequired
                ? 42
                : authImmutable
                  ? 8
                  : 25;
  const sdexLiquidityScore = bestOrderbook
    ? bestOrderbook.totalDepth2PctUsd >= 50_000 && (bestOrderbook.spreadPct ?? 99) <= 1
      ? 12
      : bestOrderbook.totalDepth2PctUsd >= 10_000 && (bestOrderbook.spreadPct ?? 99) <= 3
        ? 28
        : bestOrderbook.totalDepth2PctUsd > 0
          ? 68
          : 82
    : null;
  const liquidityScore = native
    ? 8
    : sdexLiquidityScore !== null
      ? sdexLiquidityScore
      : identity.type === "contract"
        ? 55
        : liquidityPools === 0
          ? 72
          : liquidityAmount <= 0
            ? 58
            : liquidityPools < 3
              ? 42
              : 18;
  const contractScore = contractState
    ? contractState.type === "stellar_asset_contract"
      ? 8
      : 28
    : native
      ? 8
      : identity.type === "issuer_account"
        ? 35
        : 78;
  const sourceScore = health && (assetRecord || contractState || native) ? (issuerConflict || sep1Blocked ? 45 : 10) : health ? 42 : 78;

  const score = weightedScore([
    { score: identityScore, weight: 0.2 },
    { score: issuerControlScore, weight: 0.3 },
    { score: liquidityScore, weight: 0.2 },
    { score: contractScore, weight: 0.2 },
    { score: sourceScore, weight: 0.1 },
  ]);

  const findings: AgentFinding[] = [
    {
      label: "Asset identity",
      severity: severity(identityScore),
      scoreImpact: identityScore,
      detail: native
        ? "Native XLM identity was resolved."
        : assetRecord
          ? `${assetRecord.asset_code}:${assetRecord.asset_issuer} was resolved from live Stellar asset data.`
          : contractState
            ? `${identity.assetKey} is deployed on the selected Stellar network.`
            : issuerAccount
              ? "The issuer account exists, but a specific issued asset was not selected."
              : "The asset could not be confirmed from connected Stellar sources.",
    },
    {
      label: "Issuer controls",
      severity: severity(issuerControlScore),
      scoreImpact: issuerControlScore,
      detail: native
        ? "XLM has no asset issuer."
        : !issuerExists
          ? "The issuer account could not be confirmed."
          : `Authorization required: ${authRequired ? "yes" : "no"}; revocable: ${authRevocable ? "yes" : "no"}; immutable: ${authImmutable ? "yes" : "no"}.`,
    },
    {
      label: "Clawback capability",
      severity: authClawback ? "high" : "low",
      scoreImpact: authClawback ? 70 : 8,
      detail: native ? "Native XLM cannot be clawed back by an issuer." : authClawback ? "Issuer-level clawback capability is enabled." : "No issuer clawback flag was reported.",
    },
    {
      label: "Trustline state",
      severity: unauthorizedAccounts > 0 ? "high" : authorizedAccounts > 0 || native ? "low" : "medium",
      scoreImpact: unauthorizedAccounts > 0 ? 62 : authorizedAccounts > 0 || native ? 10 : 38,
      detail: native
        ? "XLM does not require a trustline."
        : `Authorized accounts: ${authorizedAccounts.toLocaleString("en-US")}; unauthorized accounts: ${unauthorizedAccounts.toLocaleString("en-US")}.`,
    },
    {
      label: "Liquidity",
      severity: severity(liquidityScore),
      scoreImpact: liquidityScore,
      detail: native
        ? "XLM is the native network asset."
        : identity.type === "contract"
          ? "Generic Soroban contract liquidity requires a protocol-specific market adapter."
          : `${liquidityPools} Stellar liquidity pool(s) report ${liquidityAmount.toLocaleString("en-US")} units.`,
    },
    {
      label: "Contract interface",
      severity: severity(contractScore),
      scoreImpact: contractScore,
      detail: contractState
        ? contractState.type === "stellar_asset_contract"
          ? "The contract is a built-in Stellar Asset Contract implementing the standard asset interface."
          : "A deployed Soroban WASM contract was confirmed; SEP-41 behavior still requires method simulation."
        : native
          ? "Native XLM is not deployed as a Soroban contract instance."
          : "No deployed Soroban contract instance was confirmed for this identity.",
    },
    {
      label: "Contract storage",
      severity: contractState?.liveUntilLedgerSeq ? "low" : "medium",
      scoreImpact: contractState?.liveUntilLedgerSeq ? 12 : 38,
      detail: contractState?.liveUntilLedgerSeq
        ? `Contract state is live until ledger ${contractState.liveUntilLedgerSeq}.`
        : "Contract storage TTL was unavailable or not applicable.",
    },
    {
      label: "Data quality",
      severity: severity(sourceScore),
      scoreImpact: sourceScore,
      detail: health
        ? `Stellar RPC is healthy at ledger ${health.latestLedger}.`
        : "Stellar RPC health or network identity could not be verified.",
    },
  ];

  if (bestOrderbook) {
    findings.push({
      label: "SDEX orderbook depth",
      severity: bestOrderbook.thinLiquidity ? "high" : "low",
      scoreImpact: sdexLiquidityScore ?? liquidityScore,
      detail: bestOrderbook.thinLiquidity
        ? `Thin SDEX orderbook against ${bestOrderbook.counterAsset}: 2% depth $${bestOrderbook.totalDepth2PctUsd.toLocaleString("en-US")} USD, spread ${bestOrderbook.spreadPct !== null ? `${bestOrderbook.spreadPct}%` : "unavailable"}.`
        : `SDEX orderbook against ${bestOrderbook.counterAsset}: 2% depth $${bestOrderbook.totalDepth2PctUsd.toLocaleString("en-US")} USD, spread ${bestOrderbook.spreadPct ?? 0}%.`,
    });
  }

  if (sacBacked || sacAdmin) {
    findings.push({
      label: "Soroban SAC admin",
      severity: sacAdminAddress ? (authClawback || authRevocable ? "high" : "medium") : "low",
      scoreImpact: sacAdminAddress ? (authClawback ? 70 : 30) : 8,
      detail: sacAdminAddress
        ? `Soroban SAC admin is set to ${sacAdminAddress}${authClawback ? " (clawback enabled)" : ""}${authRevocable ? " (revocable)" : ""}.`
        : "No Soroban SAC admin address was reported (immutable).",
    });
  }

  if (issuerConflict) {
    findings.push({
      label: "SEP-1 Metadata Conflict",
      severity: "high",
      scoreImpact: 78,
      detail: sep1Result?.issues.join("; ") ?? "SEP-1 metadata issuer conflicts with asset record issuer.",
    });
  }

  if (sep1Blocked) {
    findings.push({
      label: "Metadata Security Block",
      severity: "medium",
      scoreImpact: 45,
      detail: `SEP-1 metadata URL could not be fetched: ${sep1Result?.issues.join("; ")}`,
    });
  }

  const sources: AgentSource[] = [
    {
      label: "Stellar RPC",
      status: health ? "connected" : "unavailable",
      detail: health ? `Network verified at ledger ${health.latestLedger}.` : "RPC health or passphrase verification failed.",
      checkedAt,
      latencyMs: health?.latencyMs,
      reliability: health ? 0.96 : 0.1,
    },
    {
      label: "Stellar asset data",
      status: native || assetRecord || issuerAccount ? "connected" : "unavailable",
      detail: native
        ? "Native asset requires no issuer lookup."
        : assetRecord
          ? "Classic asset, issuer controls, holder authorization counts, and pool counts returned."
          : issuerAccount
            ? "Issuer account returned; select CODE:ISSUER for asset-specific data."
            : "Asset and issuer data were unavailable.",
      checkedAt,
      latencyMs: Math.round(performance.now() - startedAt),
      reliability: assetRecord || native ? 0.88 : issuerAccount ? 0.62 : 0.12,
    },
    {
      label: "Soroban contract state",
      status: contractState ? "connected" : identity.type === "issuer_account" ? "unavailable" : "unavailable",
      detail: contractState ? `${contractState.type} confirmed from ledger entries.` : "Contract instance data was unavailable or not applicable.",
      checkedAt,
      reliability: contractState ? 0.96 : 0.15,
    },
    ...(bestOrderbook
      ? [
          {
            label: "Horizon SDEX orderbook",
            status: "connected" as const,
            detail: `Evaluated ${orderbookMetrics.length} SDEX orderbook(s); deepest 2% liquidity $${bestOrderbook.totalDepth2PctUsd.toLocaleString("en-US")} USD vs ${bestOrderbook.counterAsset}.`,
            checkedAt,
            reliability: 0.9,
          },
        ]
      : []),
  ];

  if (sep1Result) {
    sources.push({
      label: "SEP-1 stellar.toml",
      status: sep1Result.fetched ? "connected" : "unavailable",
      detail: sep1Result.fetched
        ? `Fetched SEP-1 metadata for ${sep1Result.homeDomain}${sep1Result.issuerMatched ? " (issuer matched)" : sep1Result.issuerConflict ? " (ISSUER CONFLICT)" : ""}.`
        : `SEP-1 metadata unavailable: ${sep1Result.issues.join("; ")}`,
      checkedAt,
      reliability: sep1Result.fetched ? (sep1Result.issuerConflict ? 0.3 : 0.9) : 0.2,
    });
  }

  const criticalIdentityFailure = identityScore >= 75 || issuerConflict;
  const recommendedAction = criticalIdentityFailure || score >= 75 || issuerConflict ? (issuerConflict ? "manual_review" : "avoid") : score >= 50 ? "manual_review" : score >= 25 ? "watch" : "hold";

  return buildAgentResult({
    agent: "onchain",
    score,
    verdict: issuerConflict ? "SEP-1 issuer conflict" : score >= 75 ? "Critical Stellar risk" : score >= 50 ? "High Stellar risk" : score >= 25 ? "Stellar review needed" : "No major Stellar flags",
    summary: `Checked ${identity.assetKey} on ${input.chain}. Issuer-control score ${issuerControlScore}/100, liquidity score ${liquidityScore}/100, contract score ${contractScore}/100.${issuerConflict ? " Conflicting SEP-1 issuer detected." : ""}`,
    findings,
    sources,
    confidence: issuerConflict ? 0.35 : health && (assetRecord || contractState || native) ? 0.84 : health ? 0.58 : 0.28,
    recommendedAction,
    blockingReasons: criticalIdentityFailure ? ["Stellar asset identity or metadata could not be confirmed consistently."] : [],
    rawSignals: {
      chainSupport: { requestedChain: input.chain, chainFamily: "stellar" },
      stellarIdentity: identity,
      issuerControls: { issuerExists, authRequired, authRevocable, authClawback, authImmutable, issuerConflict },
      sacAuthority: {
        isSac: sacBacked,
        adminAddress: sacAdminAddress,
        clawbackEnabled: authClawback,
        revocable: authRevocable,
      },
      holders: { authorizedAccounts, unauthorizedAccounts },
      liquidity: {
        poolCount: liquidityPools,
        poolAmount: liquidityAmount,
        sdexBestOrderbook: bestOrderbook,
        sdexOrderbooks: orderbookMetrics,
      },
      contractIdentity: contractState,
      rpcHealth: health,
      sep1Metadata: sep1Result,
    },
  });
}

