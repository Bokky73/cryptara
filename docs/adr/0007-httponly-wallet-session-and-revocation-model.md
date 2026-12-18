# ADR 0007: HttpOnly Wallet Session and Revocation Model

## Status
Accepted

## Context
Wallet-scoped routes (watchlists, alerts, portfolio, privacy export, auto
mode) must know which wallet the caller controls. A wallet address in a query
string or request body proves nothing, and a session token readable by
JavaScript can be stolen by any XSS. Signature challenges can be captured and
replayed, across server instances too, unless each one is single-use.

## Decision
1. **Proof before session.** A session cookie is minted only after the wallet
   signs a server-issued challenge:
   - `POST /api/wallet-session/nonce` creates a challenge (random nonce,
     5-minute TTL) bound to the origin and chain id for EVM, or to the network
     passphrase for Stellar. It is stored server-side and in a signed
     challenge cookie (`gr_wallet_challenge`).
   - `POST /api/wallet-session` verifies the signature with
     `verifyWalletChallenge()` and **atomically consumes** the nonce, so it
     can be used once.
2. **HttpOnly cookie.** The session (`gr_wallet_session`) is set by
   `applyWalletCookie()` with `httpOnly: true`, `sameSite: "lax"`,
   `secure` in production, `path: "/"` and a 12-hour `maxAge`
   (`WALLET_SESSION_TTL_SECONDS`). Client code never reads or stores it.
3. **Signed value.** The cookie value is `v2:<wallet>:<hmac>`; the HMAC is
   checked with `timingSafeEqual` on every decode.
4. **Revocation.** `POST /api/wallet-session/revoke` revokes the caller's own
   token and clears the cookie. `revokeWalletSessionsForAddress()` revokes
   every session of a wallet (for incident response). Revocations are stored
   with a TTL equal to the remaining session window and checked on every
   decode.
5. **Shared store.** Nonces and revocations live in a `WalletSessionStore`
   picked by `WALLET_SESSION_STORE` (falling back to `RATE_LIMIT_STORE`):
   `memory`, `redis` (`REDIS_URL`), `upstash`
   (`UPSTASH_REDIS_REST_URL`/`_TOKEN`) or `postgres` (`DATABASE_URL`). The
   Redis and Upstash stores consume nonces with atomic `GETDEL`.
6. **Production gate.** `isWalletSessionCookieAllowed()` returns false in
   production unless `ALLOW_WALLET_SESSION_COOKIE=1` **and**
   `WALLET_SESSION_COOKIE_SECRET` is at least 32 characters; the session route
   then answers "not configured".

## Implementing files
- `frontend/src/server/security/walletSession.ts`: `WALLET_SESSION_COOKIE`, `WALLET_CHALLENGE_COOKIE`, TTL constants, `WalletSessionStore` (`Memory`, `Redis`, `Upstash`, `Postgres`), `getWalletSessionStore`, `encodeWalletCookie`, `decodeWalletCookie(Async)`, `revokeWalletSession`, `revokeWalletSessionsForAddress`, `isWalletSessionCookieAllowed`, `applyWalletCookie`, `clearWalletCookie`
- `frontend/src/app/api/wallet-session/route.ts`
- `frontend/src/app/api/wallet-session/nonce/route.ts`
- `frontend/src/app/api/wallet-session/revoke/route.ts`
- `frontend/src/server/security/stellarAuth.ts`, `frontend/src/server/security/eip712.ts`: signature verification

## Invariants
- The session cookie MUST be `HttpOnly` and MUST be `Secure` in production.
- A challenge nonce MUST be single-use and MUST expire within 5 minutes.
- Multi-instance deployments MUST use a shared `WalletSessionStore` (Redis, Upstash or Postgres); the memory store cannot share nonces or revocations between instances.
- Wallet-scoped routes MUST take the wallet from the decoded session, never from a request parameter.

## Consequences
- **Positive**: no wallet impersonation by address, no session theft through script access, no challenge replay, and immediate revocation on disconnect or incident.
- **Trade-off**: production needs a shared store and explicit opt-in configuration before wallet sessions work at all.
- **Known gap**: the `v2` cookie HMAC uses `SESSION_SECRET` with a hard-coded fallback string, separate from the production gate on `WALLET_SESSION_COOKIE_SECRET`. Operators MUST set `SESSION_SECRET`; removing the fallback (or failing closed in production) is follow-up work.

## Related
- [security/authorization-model.md](../security/authorization-model.md)
