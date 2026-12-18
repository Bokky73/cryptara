# ADR 0005: x402 Verification and Settlement Boundary

## Status
Accepted

## Context
Premium analysis (`GET /api/x402/deep-scan`) is paid per request with x402 in
USDC on EVM or Stellar. The handler must only run after a real, sufficient,
correctly addressed payment, and the same payment must never unlock two
requests.

Clients control every request header. Any `x-payment-*`-style header that
claims "this was paid" is attacker-controlled unless the server itself created
and signed it.

## Decision
There is one trust boundary: **payment facts are trusted only after the x402
resource server and facilitator have verified them, and only in a form signed
by the server.**

1. **Facilitator verification first.** The route is wrapped with
   `withX402(handler, getX402RouteConfig(), createX402ResourceServer())`
   (`@x402/next`). The resource server registers the configured scheme for the
   configured network and verifies the `PAYMENT-SIGNATURE` with the facilitator
   before the handler runs. Settlement happens after the handler returns a
   successful response.
2. **Raw client payment headers are never trusted as facts.**
   `assertFreshX402Payment()` reads the payment header only to hash it. The
   payment details it relies on come from `verifySettlementContext()`, which
   accepts them only with a valid HMAC-SHA256 signature checked with
   `timingSafeEqual`.
3. **Every field is checked against the server's config**, not the client's
   request: chain family, amount ≥ `priceUsd`, recipient = `payTo` (compared
   per chain family), network, asset and payer format. Any mismatch is `402`.
4. **Replay protection.** The SHA-256 of the payment header is looked up in
   `x402_payment_receipts`; a reused header gets `409 duplicate_x402_payment`.
   The request id binds the protected resource, the payment header hash and a
   stable hash of the request body.
5. **Receipts after verification only.** `createX402PaymentReceipt()` runs
   after the guard passes and before premium work starts. The settlement
   ledger (`x402_settlement_ledger`, `SettlementLedger`) is idempotent on
   `idempotency_key` and rejects a reused key with a different payload
   (`SettlementConflictError`). It stores the payer redacted.
6. **Secrets.** The settlement HMAC key comes from `X402_SETTLEMENT_SECRET`
   (or `X402_INTERNAL_HMAC_SECRET`), at least 32 bytes. `server.ts` throws in
   production without it; outside production it falls back to a random
   per-process key, so a forged context can never verify.

## Implementing files
- `frontend/src/app/api/x402/deep-scan/route.ts`: `withX402` wrapper, guard, receipt, rate limit
- `frontend/src/server/x402/server.ts`: `createX402ResourceServer`, settlement-context HMAC (`X402_SETTLEMENT_CONTEXT_HEADER`, `MAX_SETTLEMENT_CONTEXT_AGE_MS`, `MAX_SETTLEMENT_CLOCK_SKEW_MS`)
- `frontend/src/server/x402/guards.ts`: `assertFreshX402Payment`, `verifySettlementContext`, `hashPaymentHeader`, `stableJsonHash`
- `frontend/src/server/x402/config.ts`: `getX402RuntimeConfig`, `getX402RouteConfig`
- `frontend/src/server/x402/settlement/ledger.ts`: `SettlementLedger`, `canonicalAssetId`, `redactPayer`
- `frontend/src/server/storage/schema.sql`: `x402_payment_receipts`, `x402_settlement_ledger`

## Invariants
- Premium work MUST NOT start before `assertFreshX402Payment()` returns `ok`.
- Code MUST NOT read amount, payer, recipient or tx hash from an unsigned request header.
- A payment header hash MUST map to at most one receipt.
- The HMAC secret MUST be at least 32 bytes in production and MUST NOT be exposed to the browser (no `NEXT_PUBLIC_` prefix).

## Consequences
- **Positive**: spoofed, underpaid, misdirected, wrong-network and replayed payments are rejected before any paid work runs.
- **Trade-off**: a facilitator outage makes premium routes unavailable; it never makes them free.
- **Known debt**: there are two signers today. `server.ts` uses `x-x402-settlement-context` with `X402_SETTLEMENT_SECRET`; `guards.ts` uses `x-payment-context` with `X402_INTERNAL_SIGNING_SECRET`/`X402_SERVER_SECRET` and an ephemeral fallback even in production. Neither `signSettlementContext()` is called outside tests, so the hand-off from the `withX402` wrapper to the guard should be wired and the two signers merged into one. Until then a misconfigured deployment fails closed (`402`), not open.

## Related
- [x402-payment-hardening.md](../x402-payment-hardening.md)
- [x402-payment-walkthrough.md](../x402-payment-walkthrough.md)
