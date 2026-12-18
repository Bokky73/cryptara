import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const findReceiptMock = vi.fn();
vi.mock("@/server/storage", () => ({ findX402PaymentReceiptByTxHash: (...a: unknown[]) => findReceiptMock(...a) }));
const readinessMock = vi.fn();
vi.mock("@/server/stellar/pubnetGate", () => ({
  PubnetGatedError: class PubnetGatedError extends Error {},
  evaluatePubnetReadiness: (...a: unknown[]) => readinessMock(...a),
}));

import {
  X402_INTERNAL_CONTEXT_HEADER,
  X402_INTERNAL_SIGNATURE_HEADER,
  signSettlementContext as signGuardContext,
  stableJsonHash,
  verifySettlementContext as verifyGuardContext,
  type VerifiedSettlementContext,
} from "@/server/x402/guards";
import {
  MAX_SETTLEMENT_CONTEXT_AGE_MS,
  resetSettlementSecretCache,
  signSettlementContext,
  verifySettlementContext,
  type SettlementContext,
} from "@/server/x402/server";
import {
  PubnetGatedError,
  StellarSettlementError,
  assertStellarPubnetPaymentAllowed,
  isStellarPubnetPayment,
  isStellarPubnetPaymentAdvertised,
  verifyStellarSettlement,
} from "@/server/x402/stellar";

describe("stableJsonHash", () => {
  it("is key-order independent at every depth and preserves array order", () => {
    const a = { z: [{ b: 1, a: { y: 1, x: 2 } }, { c: 3 }], m: "é" };
    const b = { m: "é", z: [{ a: { x: 2, y: 1 }, b: 1 }, { c: 3 }] };
    expect(stableJsonHash(a)).toBe(stableJsonHash(b));
    expect(stableJsonHash([1, 2])).not.toBe(stableJsonHash([2, 1]));
  });

  it("distinguishes nested differences and handles undefined/unicode", () => {
    expect(stableJsonHash({ a: { b: 1 } })).not.toBe(stableJsonHash({ a: { b: 2 } }));
    expect(stableJsonHash(undefined)).toMatch(/^[0-9a-f]{64}$/);
    expect(stableJsonHash({ a: undefined, b: 1 })).toBe(stableJsonHash({ b: 1 }));
    expect(stableJsonHash("日本語🙂")).toBe(stableJsonHash("日本語🙂"));
    expect(stableJsonHash(null)).not.toBe(stableJsonHash(undefined));
  });
});

describe("guards HMAC settlement context", () => {
  const ctx: VerifiedSettlementContext = { amount: "1", recipient: "r", network: "stellar:testnet", asset: "USDC", payer: "p", transactionHash: "h", settlementTimestamp: "t", chainFamily: "stellar" };
  const req = (headers: Record<string, string>) => new Request("http://x", { headers });

  it("round-trips a signed context", () => {
    const { contextHeader, signatureHeader } = signGuardContext(ctx);
    expect(verifyGuardContext(req({ [X402_INTERNAL_CONTEXT_HEADER]: contextHeader, [X402_INTERNAL_SIGNATURE_HEADER]: signatureHeader }))).toEqual(ctx);
  });

  it("rejects missing, tampered, forged and malformed headers", () => {
    const { contextHeader, signatureHeader } = signGuardContext(ctx);
    expect(verifyGuardContext(req({}))).toBeUndefined();
    const tampered = Buffer.from(JSON.stringify({ ...ctx, amount: "0" })).toString("base64url");
    expect(verifyGuardContext(req({ [X402_INTERNAL_CONTEXT_HEADER]: tampered, [X402_INTERNAL_SIGNATURE_HEADER]: signatureHeader }))).toBeUndefined();
    expect(verifyGuardContext(req({ [X402_INTERNAL_CONTEXT_HEADER]: contextHeader, [X402_INTERNAL_SIGNATURE_HEADER]: "zz" }))).toBeUndefined();
    expect(verifyGuardContext(req({ [X402_INTERNAL_CONTEXT_HEADER]: contextHeader, [X402_INTERNAL_SIGNATURE_HEADER]: "ab" }))).toBeUndefined();
  });

  it("rejects correctly signed but structurally invalid payloads", () => {
    const bad = { ...ctx, chainFamily: "solana" } as unknown as VerifiedSettlementContext;
    const { contextHeader, signatureHeader } = signGuardContext(bad);
    expect(verifyGuardContext(req({ [X402_INTERNAL_CONTEXT_HEADER]: contextHeader, [X402_INTERNAL_SIGNATURE_HEADER]: signatureHeader }))).toBeUndefined();
    const notJson = Buffer.from("not json").toString("base64url");
    const sig = signGuardContext({ ...ctx }).signatureHeader;
    expect(verifyGuardContext(req({ [X402_INTERNAL_CONTEXT_HEADER]: notJson, [X402_INTERNAL_SIGNATURE_HEADER]: sig }))).toBeUndefined();
  });
});

describe("server.ts settlement contexts", () => {
  const base = (o: Partial<SettlementContext> = {}): SettlementContext => ({
    requestId: "r", amount: "0.99", recipient: "0xabc", network: "eip155:84532", asset: "USDC", payer: "0xdef",
    txHash: "0x" + "a".repeat(64), settledAt: Date.now(), requestBodyHash: "b".repeat(64), ...o,
  });
  beforeEach(() => { vi.stubEnv("X402_SETTLEMENT_SECRET", "s".repeat(40)); resetSettlementSecretCache(); });
  afterEach(() => { vi.unstubAllEnvs(); resetSettlementSecretCache(); });

  it("verifies a fresh context and rejects tampered payload hash / amount", () => {
    const c = base();
    const { payloadHeader, signatureHeader } = signSettlementContext(c);
    expect(verifySettlementContext(payloadHeader, signatureHeader)?.verified).toBe(true);
    const tampered = signSettlementContext({ ...c, requestBodyHash: "c".repeat(64) }).payloadHeader;
    expect(verifySettlementContext(tampered, signatureHeader)).toBeNull();
    const cheaper = signSettlementContext({ ...c, amount: "0.01" }).payloadHeader;
    expect(verifySettlementContext(cheaper, signatureHeader)).toBeNull();
  });

  it("rejects expired, future-dated, malformed and unsigned contexts", () => {
    const old = signSettlementContext(base({ settledAt: Date.now() - MAX_SETTLEMENT_CONTEXT_AGE_MS - 1000 }));
    expect(verifySettlementContext(old.payloadHeader, old.signatureHeader)).toBeNull();
    const future = signSettlementContext(base({ settledAt: Date.now() + 60_000 }));
    expect(verifySettlementContext(future.payloadHeader, future.signatureHeader)).toBeNull();
    expect(verifySettlementContext(future.payloadHeader, future.signatureHeader, { clockSkewMs: 120_000 })).not.toBeNull();
    expect(verifySettlementContext(null, "x")).toBeNull();
    expect(verifySettlementContext("x", undefined)).toBeNull();
    expect(verifySettlementContext("%%%not-base64-json", "ab")).toBeNull();
    const missing = Buffer.from(JSON.stringify({ requestId: "r" })).toString("base64");
    expect(verifySettlementContext(missing, "ab")).toBeNull();
    const nan = Buffer.from(JSON.stringify({ ...base(), settledAt: "x" })).toString("base64");
    expect(verifySettlementContext(nan, "ab")).toBeNull();
    expect(verifySettlementContext(old.payloadHeader, "not-hex!")).toBeNull();
  });

  it("uses an ephemeral secret outside production and fails closed in production", () => {
    vi.stubEnv("X402_SETTLEMENT_SECRET", "");
    vi.stubEnv("X402_INTERNAL_HMAC_SECRET", "");
    resetSettlementSecretCache();
    const s = signSettlementContext(base());
    expect(verifySettlementContext(s.payloadHeader, s.signatureHeader)).not.toBeNull();
    resetSettlementSecretCache();
    vi.stubEnv("NODE_ENV", "production");
    expect(() => signSettlementContext(base())).toThrow(/X402_SETTLEMENT_SECRET/);
  });

  it("accepts the alternate secret variable", () => {
    vi.stubEnv("X402_SETTLEMENT_SECRET", "");
    vi.stubEnv("X402_INTERNAL_HMAC_SECRET", "k".repeat(32));
    resetSettlementSecretCache();
    const s = signSettlementContext(base());
    expect(verifySettlementContext(s.payloadHeader, s.signatureHeader)?.verified).toBe(true);
  });
});

describe("Stellar settlement verification (adversarial)", () => {
  const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  const PAY_TO = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  const HASH = "a".repeat(64);
  const record = (o: Record<string, unknown> = {}) => ({
    type: "payment", transaction_successful: true, from: "GPAYER", to: PAY_TO, amount: "1.0000000",
    asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, created_at: new Date().toISOString(), ...o,
  });
  const horizon = (records: unknown[], ok = true) => vi.fn().mockImplementation(async () => new Response(JSON.stringify({ _embedded: { records } }), { status: ok ? 200 : 404 }));
  const run = (o: Record<string, unknown> = {}) => verifyStellarSettlement({ txHash: HASH, requiredPrice: "1.00", network: "stellar:testnet", ...o });

  beforeEach(() => {
    findReceiptMock.mockResolvedValue(undefined);
    readinessMock.mockResolvedValue({ ready: true, requested: false, checks: [] });
    vi.stubEnv("X402_NETWORK", "stellar:testnet");
    vi.stubEnv("X402_PAY_TO", PAY_TO);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  const code = async (p: Promise<unknown>) => (await p.catch((e) => e)) as StellarSettlementError;

  it("accepts an exact amount and normalises the hash", async () => {
    vi.stubGlobal("fetch", horizon([record()]));
    const out = await run({ txHash: HASH.toUpperCase() });
    expect(out).toMatchObject({ txHash: HASH, amount: "1.0000000", recipient: PAY_TO });
  });

  it("accepts overpayment, path payments and falls back to config price", async () => {
    vi.stubGlobal("fetch", horizon([record({ type: "path_payment_strict_send", amount: "5" })]));
    await expect(run()).resolves.toBeTruthy();
    vi.stubEnv("X402_PRICE_USD", "$0.50");
    await expect(verifyStellarSettlement({ txHash: HASH, network: "stellar:testnet" })).resolves.toBeTruthy();
    await expect(verifyStellarSettlement({ txHash: HASH, requiredAmount: "0.5", expectedNetwork: "stellar:testnet", expectedRecipient: PAY_TO })).resolves.toBeTruthy();
  });

  it("rejects underpayment by one stroop", async () => {
    vi.stubGlobal("fetch", horizon([record({ amount: "0.9999999" })]));
    expect((await code(run())).code).toBe("insufficient_amount");
  });

  it("rejects wrong recipient, wrong asset, wrong issuer, failed ops and wrong op type", async () => {
    for (const bad of [{ to: "GOTHER" }, { asset_code: "EURC" }, { asset_issuer: "GFAKE" }, { asset_type: "native" }, { transaction_successful: false }, { type: "create_account" }]) {
      vi.stubGlobal("fetch", horizon([record(bad)]));
      expect((await code(run())).code).toBe("recipient_mismatch");
    }
    vi.stubGlobal("fetch", horizon([]));
    expect((await code(run())).code).toBe("recipient_mismatch");
  });

  it("rejects duplicate txHash replay before touching Horizon", async () => {
    findReceiptMock.mockResolvedValue({ id: 1 });
    const fetchMock = horizon([record()]);
    vi.stubGlobal("fetch", fetchMock);
    expect((await code(run())).code).toBe("duplicate_payment");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects malformed inputs and unsupported networks", async () => {
    expect((await code(run({ txHash: "xyz" }))).code).toBe("invalid_tx_hash");
    expect((await code(run({ txHash: "" }))).code).toBe("invalid_tx_hash");
    expect((await code(run({ network: "eip155:1" }))).code).toBe("wrong_network");
    expect((await code(run({ network: "stellar:nowhere" }))).code).toBe("unsupported_network");
    vi.stubGlobal("fetch", horizon([record({ amount: "abc" })]));
    expect((await code(run())).code).toBe("invalid_amount");
  });

  it("handles Horizon outages, missing txs and timestamp problems", async () => {
    vi.stubGlobal("fetch", horizon([], false));
    expect((await code(run())).code).toBe("tx_not_found");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    expect((await code(run())).code).toBe("horizon_unavailable");
    vi.stubGlobal("fetch", horizon([record({ created_at: undefined })]));
    expect((await code(run())).code).toBe("tx_expired");
    vi.stubGlobal("fetch", horizon([record({ created_at: "garbage" })]));
    expect((await code(run())).code).toBe("tx_expired");
    vi.stubGlobal("fetch", horizon([record({ created_at: new Date(Date.now() + 120_000).toISOString() })]));
    expect((await code(run())).code).toBe("tx_expired");
    vi.stubGlobal("fetch", horizon([record({ created_at: new Date(Date.now() - 3_600_000).toISOString() })]));
    expect((await code(run())).code).toBe("tx_expired");
    vi.stubGlobal("fetch", horizon([record({ created_at: new Date(Date.now() - 3_600_000).toISOString() })]));
    await expect(run({ maxAgeMs: 2 * 3_600_000 })).resolves.toBeTruthy();
    vi.stubEnv("X402_STELLAR_MAX_TX_AGE_MS", "7200000");
    await expect(run()).resolves.toBeTruthy();
    vi.stubEnv("X402_STELLAR_MAX_TX_AGE_MS", "nope");
    expect((await code(run())).code).toBe("tx_expired");
  });

  it("enforces optional memo binding", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ _embedded: { records: [record()] } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ memo: "other" })));
    vi.stubGlobal("fetch", fetchMock);
    expect((await code(run({ expectedMemo: "nonce-1" }))).code).toBe("memo_mismatch");
    fetchMock.mockReset()
      .mockResolvedValueOnce(new Response(JSON.stringify({ _embedded: { records: [record()] } })))
      .mockResolvedValueOnce(new Response("", { status: 404 }));
    expect((await code(run({ expectedMemo: "n" }))).code).toBe("tx_not_found");
    fetchMock.mockReset()
      .mockResolvedValueOnce(new Response(JSON.stringify({ _embedded: { records: [record()] } })))
      .mockRejectedValueOnce(new Error("down"));
    expect((await code(run({ expectedMemo: "n" }))).code).toBe("horizon_unavailable");
    fetchMock.mockReset()
      .mockResolvedValueOnce(new Response(JSON.stringify({ _embedded: { records: [record()] } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ memo: "n" })));
    await expect(run({ expectedMemo: "n" })).resolves.toBeTruthy();
  });

  it("honours per-network Horizon URLs and tolerates empty bodies", async () => {
    vi.stubEnv("STELLAR_TESTNET_HORIZON_URL", "https://t.example/");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({})));
    vi.stubGlobal("fetch", fetchMock);
    await code(run());
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`https://t.example/transactions/${HASH}/payments?limit=200`);
    vi.stubEnv("STELLAR_TESTNET_HORIZON_URL", "");
    vi.stubEnv("STELLAR_PUBNET_HORIZON_URL", "https://p.example");
    readinessMock.mockResolvedValue({ ready: true, requested: true, checks: [] });
    await code(run({ network: "stellar:pubnet" }));
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("https://p.example/");
  });

  it("gates pubnet behind readiness", async () => {
    readinessMock.mockResolvedValue({ ready: false, requested: true, checks: [] });
    expect(isStellarPubnetPayment("stellar:pubnet")).toBe(true);
    expect(isStellarPubnetPayment("stellar:testnet")).toBe(false);
    await expect(assertStellarPubnetPaymentAllowed("stellar:pubnet")).rejects.toBeInstanceOf(PubnetGatedError);
    await expect(assertStellarPubnetPaymentAllowed("stellar:testnet")).resolves.toBeUndefined();
    await expect(run({ network: "stellar:pubnet" })).rejects.toBeInstanceOf(PubnetGatedError);
    vi.stubEnv("X402_NETWORK", "stellar:pubnet");
    expect(await isStellarPubnetPaymentAdvertised()).toBe(false);
    readinessMock.mockResolvedValue({ ready: true, requested: true, checks: [] });
    expect(await isStellarPubnetPaymentAdvertised()).toBe(true);
    vi.stubEnv("X402_NETWORK", "stellar:testnet");
    expect(await isStellarPubnetPaymentAdvertised()).toBe(false);
  });
});
