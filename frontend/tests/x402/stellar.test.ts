import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const findReceiptMock = vi.fn();
vi.mock("@/server/storage", () => ({
  findX402PaymentReceiptByTxHash: (...args: unknown[]) => findReceiptMock(...args),
}));

const evaluatePubnetReadinessMock = vi.fn();
vi.mock("@/server/stellar/pubnetGate", () => ({
  PubnetGatedError: class PubnetGatedError extends Error {},
  evaluatePubnetReadiness: (...args: unknown[]) => evaluatePubnetReadinessMock(...args),
}));

import { StellarSettlementError, verifyStellarSettlement } from "@/server/x402/stellar";

const TESTNET_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const PAY_TO = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_TX_HASH = "a".repeat(64);

describe("x402/stellar verifyStellarSettlement", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    findReceiptMock.mockResolvedValue(undefined);
    evaluatePubnetReadinessMock.mockResolvedValue({ ready: true, requested: false, checks: [] });
    vi.stubEnv("X402_NETWORK", "stellar:testnet");
    vi.stubEnv("X402_PAY_TO", PAY_TO);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("honors STELLAR_HORIZON_URL, includes ?limit=200 & timeout signal, and accepts path_payment_strict_receive", async () => {
    vi.stubEnv("STELLAR_HORIZON_URL", "https://custom-horizon.example.org/");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          _embedded: {
            records: [
              {
                type: "path_payment_strict_receive",
                transaction_successful: true,
                from: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
                to: PAY_TO,
                amount: "1.5000000",
                asset_type: "credit_alphanum4",
                asset_code: "USDC",
                asset_issuer: TESTNET_USDC_ISSUER,
                created_at: new Date().toISOString(),
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await verifyStellarSettlement({
      txHash: VALID_TX_HASH,
      requiredPrice: "1.00",
      network: "stellar:testnet",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://custom-horizon.example.org/transactions/${VALID_TX_HASH}/payments?limit=200`);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(result.amount).toBe("1.5000000");
    expect(result.recipient).toBe(PAY_TO);
  });

  it("accepts path_payment_strict_send operations", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          _embedded: {
            records: [
              {
                type: "path_payment_strict_send",
                transaction_successful: true,
                to: PAY_TO,
                amount: "2.0000000",
                asset_type: "credit_alphanum4",
                asset_code: "USDC",
                asset_issuer: TESTNET_USDC_ISSUER,
                created_at: new Date().toISOString(),
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await verifyStellarSettlement({
      txHash: VALID_TX_HASH,
      requiredPrice: "1.00",
      network: "stellar:testnet",
    });
    expect(result.amount).toBe("2.0000000");
  });

  it("rejects stale transactions outside the recency window", async () => {
    const oldDate = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            _embedded: {
              records: [
                {
                  type: "payment",
                  transaction_successful: true,
                  to: PAY_TO,
                  amount: "2.0000000",
                  asset_type: "credit_alphanum4",
                  asset_code: "USDC",
                  asset_issuer: TESTNET_USDC_ISSUER,
                  created_at: oldDate,
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    await expect(
      verifyStellarSettlement({
        txHash: VALID_TX_HASH,
        requiredPrice: "1.00",
        network: "stellar:testnet",
      }),
    ).rejects.toMatchObject({ code: "tx_expired" });
  });

  it("rejects already-consumed txHash via persistent storage deduplication", async () => {
    findReceiptMock.mockResolvedValue({ id: "x402_existing" });

    await expect(
      verifyStellarSettlement({
        txHash: VALID_TX_HASH,
        requiredPrice: "1.00",
        network: "stellar:testnet",
      }),
    ).rejects.toMatchObject({ code: "duplicate_payment" });
  });

  it("verifies optional challenge memo binding when expectedMemo is provided", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            _embedded: {
              records: [
                {
                  type: "payment",
                  transaction_successful: true,
                  to: PAY_TO,
                  amount: "2.0000000",
                  asset_type: "credit_alphanum4",
                  asset_code: "USDC",
                  asset_issuer: TESTNET_USDC_ISSUER,
                  created_at: new Date().toISOString(),
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ memo: "wrong-memo", memo_type: "text" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      verifyStellarSettlement({
        txHash: VALID_TX_HASH,
        requiredPrice: "1.00",
        network: "stellar:testnet",
        expectedMemo: "expected-challenge-memo",
      }),
    ).rejects.toBeInstanceOf(StellarSettlementError);
  });
});
