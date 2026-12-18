import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_SETTLEMENT_CLOCK_SKEW_MS,
  MAX_SETTLEMENT_CONTEXT_AGE_MS,
  resetSettlementSecretCache,
  signSettlementContext,
  verifySettlementContext,
  type SettlementContext,
} from "@/server/x402/server";

function makeContext(overrides: Partial<SettlementContext> = {}): SettlementContext {
  return {
    requestId: "req-1",
    amount: "0.99",
    recipient: "0x3ED3E93047b4bCF2e6Ab0744Db08a132d0c97D7d",
    network: "eip155:84532",
    asset: "USDC",
    payer: "0x1111111111111111111111111111111111111111",
    txHash: "0x" + "a".repeat(64),
    settledAt: Date.now(),
    requestBodyHash: "b".repeat(64),
    ...overrides,
  };
}

describe("x402/server settlement secret and TTL enforcement", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    resetSettlementSecretCache();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetSettlementSecretCache();
    vi.restoreAllMocks();
  });

  it("throws a fatal error in production when X402_SETTLEMENT_SECRET is missing", () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.X402_SETTLEMENT_SECRET;
    delete process.env.X402_INTERNAL_HMAC_SECRET;

    expect(() => signSettlementContext(makeContext())).toThrow(
      /X402_SETTLEMENT_SECRET.*required in production/i,
    );
  });

  it("throws a fatal error in Vercel production when X402_SETTLEMENT_SECRET is shorter than 32 bytes", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("X402_SETTLEMENT_SECRET", "too-short-secret");

    expect(() => signSettlementContext(makeContext())).toThrow(
      /X402_SETTLEMENT_SECRET.*required in production/i,
    );
  });

  it("accepts a fresh settlement context signed with a valid 32+ byte secret", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("X402_SETTLEMENT_SECRET", "a".repeat(32));

    const { payloadHeader, signatureHeader } = signSettlementContext(makeContext());
    const verified = verifySettlementContext(payloadHeader, signatureHeader);

    expect(verified).not.toBeNull();
    expect(verified?.verified).toBe(true);
  });

  it("rejects expired settlement contexts older than MAX_SETTLEMENT_CONTEXT_AGE_MS", () => {
    vi.stubEnv("X402_SETTLEMENT_SECRET", "a".repeat(32));
    const expiredAt = Date.now() - MAX_SETTLEMENT_CONTEXT_AGE_MS - 1_000;
    const { payloadHeader, signatureHeader } = signSettlementContext(
      makeContext({ settledAt: expiredAt }),
    );

    expect(verifySettlementContext(payloadHeader, signatureHeader)).toBeNull();
  });

  it("rejects future-dated settlement contexts beyond MAX_SETTLEMENT_CLOCK_SKEW_MS", () => {
    vi.stubEnv("X402_SETTLEMENT_SECRET", "a".repeat(32));
    const futureAt = Date.now() + MAX_SETTLEMENT_CLOCK_SKEW_MS + 5_000;
    const { payloadHeader, signatureHeader } = signSettlementContext(
      makeContext({ settledAt: futureAt }),
    );

    expect(verifySettlementContext(payloadHeader, signatureHeader)).toBeNull();
  });
});
