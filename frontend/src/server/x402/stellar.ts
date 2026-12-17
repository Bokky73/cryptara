import "server-only";

import { getX402RuntimeConfig } from "@/server/x402/config";
import { findX402PaymentReceiptByTxHash } from "@/server/storage";
import {
  PubnetGatedError,
  evaluatePubnetReadiness,
  type PubnetReadiness,
} from "@/server/stellar/pubnetGate";

/**
 * Normalized, verified settlement context for a Stellar x402 payment.
 *
 * Only produced after on-chain verification; `server.ts` signs this and hands
 * it to the guard layer via the internal HMAC header. Nothing here is derived
 * from client-supplied `x-payment-*` / `x-stellar-payment-proof` headers.
 */
export interface StellarSettlementContext {
  network: string;
  recipient: string;
  payer: string;
  amount: string;
  txHash: string;
  /** Horizon ledger close time of the verified transaction, ISO-8601. */
  settledAt: string;
}

/** Raised when a Stellar settlement proof fails verification. */
export class StellarSettlementError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "StellarSettlementError";
    this.code = code;
  }
}

/** Minimal shape of a Horizon payment record we care about. */
interface HorizonPaymentRecord {
  type?: string;
  transaction_hash?: string;
  transaction_successful?: boolean;
  to?: string;
  from?: string;
  amount?: string;
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  created_at?: string;
}

/** Horizon operation types that transfer USDC to a destination account. */
const ACCEPTED_PAYMENT_TYPES = new Set([
  "payment",
  "path_payment_strict_receive",
  "path_payment_strict_send",
]);

const HORIZON_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_TX_AGE_MS = 15 * 60 * 1000;
const MAX_FUTURE_CLOCK_SKEW_MS = 30 * 1000;

/** USDC on Stellar is issued by Circle; the issuer differs per network. */
const USDC_ISSUERS: Record<string, string> = {
  "stellar:pubnet": "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  "stellar:testnet": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

function horizonBaseUrl(network: string): string {
  const perNetworkEnv =
    network === "stellar:pubnet"
      ? process.env.STELLAR_PUBNET_HORIZON_URL
      : process.env.STELLAR_TESTNET_HORIZON_URL;
  const configured = perNetworkEnv?.trim() || process.env.STELLAR_HORIZON_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  return network === "stellar:pubnet"
    ? "https://horizon.stellar.org"
    : "https://horizon-testnet.stellar.org";
}

function getMaxTxAgeMs(override?: number): number {
  if (typeof override === "number" && Number.isFinite(override) && override > 0) {
    return override;
  }
  const envRaw = process.env.X402_STELLAR_MAX_TX_AGE_MS;
  if (envRaw) {
    const parsed = Number.parseInt(envRaw, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_MAX_TX_AGE_MS;
}

/** Stellar amounts are decimal strings with 7 dp; compare as integer stroops. */
function toStroops(amount: string): bigint {
  const trimmed = amount.trim().replace(/^\$/, "");
  if (!/^\d+(\.\d{1,7})?$/.test(trimmed)) {
    throw new StellarSettlementError("invalid_amount", `Malformed Stellar amount: ${amount}`);
  }
  const [whole, fraction = ""] = trimmed.split(".");
  return BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0"));
}

/**
 * Verifies a Stellar transaction hash against Horizon and returns a normalized
 * settlement context.
 *
 * Rejects when:
 * - the txHash is already consumed in persistent storage (`duplicate_payment`)
 * - the transaction is missing/failed on Horizon
 * - the transaction is older than the recency window (default 15 minutes)
 * - an expected challenge memo/hash does not match the transaction memo
 * - it does not contain a USDC `payment`, `path_payment_strict_receive`, or
 *   `path_payment_strict_send` to the expected recipient >= required amount
 */
export async function verifyStellarSettlement(params: {
  txHash: string;
  requiredPrice?: string;
  requiredAmount?: string;
  network?: string;
  expectedNetwork?: string;
  expectedRecipient?: string;
  expectedMemo?: string;
  maxAgeMs?: number;
}): Promise<StellarSettlementContext> {
  const config = getX402RuntimeConfig();
  const network = params.expectedNetwork ?? params.network ?? config.network;
  const recipient = params.expectedRecipient ?? config.payTo;
  const requiredPrice = params.requiredPrice ?? params.requiredAmount ?? config.priceUsd;

  if (!network.startsWith("stellar:")) {
    throw new StellarSettlementError("wrong_network", `Not a Stellar network: ${network}`);
  }

  // Pubnet payments are refused while the readiness gate is closed.
  await assertStellarPubnetPaymentAllowed(network);

  const txHash = params.txHash?.trim();
  if (!txHash || !/^[0-9a-f]{64}$/i.test(txHash)) {
    throw new StellarSettlementError("invalid_tx_hash", "Malformed Stellar transaction hash");
  }
  const normalizedTxHash = txHash.toLowerCase();

  const expectedIssuer = USDC_ISSUERS[network];
  if (!expectedIssuer) {
    throw new StellarSettlementError("unsupported_network", `Unsupported Stellar network: ${network}`);
  }

  // Persistent deduplication: reject any already-consumed txHash.
  const existingReceipt = await findX402PaymentReceiptByTxHash(normalizedTxHash);
  if (existingReceipt) {
    throw new StellarSettlementError(
      "duplicate_payment",
      `Stellar transaction ${normalizedTxHash} has already been consumed`,
    );
  }

  const baseUrl = horizonBaseUrl(network);
  const paymentsUrl = `${baseUrl}/transactions/${normalizedTxHash}/payments?limit=200`;
  let records: HorizonPaymentRecord[];
  try {
    const response = await fetch(paymentsUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new StellarSettlementError(
        "tx_not_found",
        `Stellar transaction ${normalizedTxHash} not found on ${network}`,
      );
    }
    const body = (await response.json()) as { _embedded?: { records?: HorizonPaymentRecord[] } };
    records = body._embedded?.records ?? [];
  } catch (error) {
    if (error instanceof StellarSettlementError) throw error;
    throw new StellarSettlementError(
      "horizon_unavailable",
      `Unable to verify Stellar transaction ${normalizedTxHash}: ${(error as Error).message}`,
    );
  }

  const matching = records.find(
    (record) =>
      typeof record.type === "string" &&
      ACCEPTED_PAYMENT_TYPES.has(record.type) &&
      record.transaction_successful !== false &&
      record.to === recipient &&
      record.asset_type === "credit_alphanum4" &&
      record.asset_code === "USDC" &&
      record.asset_issuer === expectedIssuer,
  );

  if (!matching) {
    throw new StellarSettlementError(
      "recipient_mismatch",
      `Stellar transaction ${normalizedTxHash} has no USDC payment to ${recipient}`,
    );
  }

  // Enforce transaction recency to prevent replaying stale historical transfers.
  if (!matching.created_at) {
    throw new StellarSettlementError(
      "tx_expired",
      `Stellar transaction ${normalizedTxHash} is missing created_at timestamp`,
    );
  }
  const createdAtMs = Date.parse(matching.created_at);
  if (!Number.isFinite(createdAtMs)) {
    throw new StellarSettlementError(
      "tx_expired",
      `Stellar transaction ${normalizedTxHash} has invalid created_at timestamp`,
    );
  }
  const now = Date.now();
  const maxAgeMs = getMaxTxAgeMs(params.maxAgeMs);
  if (now - createdAtMs > maxAgeMs || createdAtMs - now > MAX_FUTURE_CLOCK_SKEW_MS) {
    throw new StellarSettlementError(
      "tx_expired",
      `Stellar transaction ${normalizedTxHash} is outside the allowed recency window`,
    );
  }

  // Optional challenge memo/nonce binding.
  if (params.expectedMemo !== undefined) {
    const txUrl = `${baseUrl}/transactions/${normalizedTxHash}`;
    let txMemo: string | undefined;
    try {
      const txResponse = await fetch(txUrl, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS),
      });
      if (!txResponse.ok) {
        throw new StellarSettlementError(
          "tx_not_found",
          `Stellar transaction ${normalizedTxHash} metadata not found on ${network}`,
        );
      }
      const txBody = (await txResponse.json()) as { memo?: string; memo_type?: string };
      txMemo = txBody.memo;
    } catch (error) {
      if (error instanceof StellarSettlementError) throw error;
      throw new StellarSettlementError(
        "horizon_unavailable",
        `Unable to verify Stellar transaction memo ${normalizedTxHash}: ${(error as Error).message}`,
      );
    }

    if (txMemo !== params.expectedMemo) {
      throw new StellarSettlementError(
        "memo_mismatch",
        `Stellar transaction ${normalizedTxHash} memo does not match expected challenge`,
      );
    }
  }

  const paid = toStroops(matching.amount ?? "0");
  const required = toStroops(requiredPrice);
  if (paid < required) {
    throw new StellarSettlementError(
      "insufficient_amount",
      `Stellar payment ${matching.amount} is below required price ${requiredPrice}`,
    );
  }

  return {
    network,
    recipient,
    payer: matching.from ?? "",
    amount: matching.amount ?? "0",
    txHash: normalizedTxHash,
    settledAt: matching.created_at,
  };
}

/**
 * The pubnet boundary for x402 payments (issue #149).
 *
 * Scheme registration is synchronous and the readiness gate is not, so the
 * decision is made here, at the request boundary, where awaiting is free. Every
 * pubnet payment path funnels through these two functions rather than reading
 * configuration directly, so there is one place that can say yes.
 */

/** True when the configured x402 network is Stellar pubnet. */
export function isStellarPubnetPayment(network: string = getX402RuntimeConfig().network): boolean {
  return network === "stellar:pubnet";
}

/**
 * Whether pubnet may be offered in a 402 `accepts` list.
 *
 * Testnet and EVM are unaffected: they never consult the gate.
 */
export async function isStellarPubnetPaymentAdvertised(): Promise<boolean> {
  if (!isStellarPubnetPayment()) return false;
  return (await evaluatePubnetReadiness()).ready;
}

/**
 * Refuses a pubnet payment while the gate is closed.
 *
 * Throws `PubnetGatedError`, which carries the specific reason, so a caller can
 * tell an operator which condition to fix instead of reporting a generic
 * payment failure.
 */
export async function assertStellarPubnetPaymentAllowed(
  network: string = getX402RuntimeConfig().network,
): Promise<void> {
  if (!isStellarPubnetPayment(network)) return;

  const readiness: PubnetReadiness = await evaluatePubnetReadiness();
  if (!readiness.ready) throw new PubnetGatedError(readiness);
}

export { PubnetGatedError };
