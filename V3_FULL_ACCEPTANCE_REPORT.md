# Cryptara V3 — Full Multi-Chain Acceptance Report

**Last refreshed:** December 18, 2026
**Verified against:** `main` at `6ff32b4` (Merge pull request #343)
**Original report:** July 28, 2026 (`feat/v3-acceptance-report`, parent `7eb71a3`)

Every number below was measured on the commit above; the command that
produced it is listed in section 8 so it can be re-run. Where a check fails,
this report says so instead of carrying a stale pass forward.

---

## 1. Executive Summary

Cryptara covers EVM and Stellar (testnet and pubnet): agent intelligence,
deterministic risk scoring, registry publication, approval-only execution,
x402 payments, persistent storage, research Insights, and monitoring.

**Overall status: PENDING MAINTAINER REVIEW.** This is a contributor-produced
assessment. Maintainer sign-off is recorded separately (section 11).

Since the July report, the in-memory storage blocker has been resolved (a
Postgres adapter is the default when a database URL is set, and production
refuses to start without one), a Playwright E2E suite exists, the discovery
service (issue #36) is merged, and emergency pause/revoke is implemented in
the contracts.

**Open blockers on `main`** (details in section 10):

1. `tsc --noEmit` in `frontend/` reports 10 errors in 5 files, including syntax errors.
2. `backend/contracts/package.json` is not valid JSON, and its lockfile pins different major versions.
3. `npm run deploy:check` flags two values in `frontend/src/server/simulation/evm.ts` as possible secrets (they are ERC-20 event topic hashes).
4. soroban-sdk `=30.0.0` needs stellar-cli 30 or newer to build, but CI pins `STELLAR_CLI_VERSION: "26.1.0"`.

---

## 2. Issue Coverage (#1–#39)

| Issue | Title | Status | Note |
|-------|-------|--------|------|
| #1–#5 | Core agent architecture, scoring, identity | ✅ Complete | Contract, onchain, social, news, portfolio, decision agents |
| #6–#10 | Security, env validation, observability, evaluation | ✅ Complete | Policy, rate limit, input validation, URL safety, logging, metrics, health, alerts |
| #11–#15 | Storage, history, approvals, user rules | ✅ Complete | `schema.sql` (883 lines, 28 `create table` statements); Postgres adapter |
| #16–#20 | Execution, policy, x402, quote/simulation | ✅ Complete | Execution policy, x402 server/guards/config, prepare/confirm routes |
| #21–#25 | UI dashboard, scan, strategy, rules pages | ✅ Complete | 83 `page.tsx` routes |
| #26–#27 | Stellar wallet, registry deploy/prepare/submit/record | ✅ Complete | StellarWalletProvider, registry API routes |
| #28 | Soroban publish → confirm → verify → history | ✅ Complete | riskPreview, riskVerify, riskHistory modules |
| #29–#35 | Agent hardening, fixture coverage, evaluation | ✅ Complete | `agent-fixture-check.ts` |
| #36 | V3 discovery service (bounded, polling) | ✅ Merged | `frontend/src/app/api/discovery/*`, `/api/cron/poll-discovery` |
| #37–#39 | Production monitoring, alerts, incident response | ✅ Complete | `monitor-production.mjs`, alert thresholds |

---

## 3. Current Repository Inventory

| Area | Count | Source |
|------|-------|--------|
| API route files | 150 | `frontend/src/app/api/**/route.ts` |
| API route/method pairs | 171 | `node scripts/check-openapi-coverage.mjs` (live handlers) |
| — of which Insights API route files | 64 | `frontend/src/app/api/insights/**/route.ts` |
| Operations documented in OpenAPI | 61 of 171 | `docs/openapi/v1/openapi.json` |
| App pages | 83 | `frontend/src/app/**/page.tsx` |
| — of which Insights pages | 66 | `frontend/src/app/insights/**/page.tsx` |
| Research modules (server) | 65 | `frontend/src/server/research/*/` |
| Feature docs | 99 | `docs/features/` |
| Vitest test files | 374 | `frontend/src`, `frontend/tests` (`*.test.ts(x)`, excluding E2E) |
| Playwright E2E specs | 44 | `frontend/e2e/*.spec.ts` (`playwright.config.ts` `testDir: ./e2e`; projects `chromium-desktop`, `chromium-mobile`, `legacy-desktop`) |
| Storage tables | 28 | `frontend/src/server/storage/schema.sql` |
| Feature migrations | 2 (each with apply, rollback and validate SQL) | `frontend/src/server/storage/migrations/` |
| Soroban contracts | 5 | `audit-registry`, `governance`, `policy`, `risk-registry`, `vault` |
| Soroban `#[test]` functions | 72 | `soroban/contracts/*/src/test.rs` |
| Solidity contracts | 5 (+ test mocks) | `CryptaraAudit`, `CryptaraPolicy`, `CryptaraPolicyV2`, `CryptaraTimelock`, `CryptaraVault` |
| Hardhat `it()` cases | 92 | `backend/contracts/test/*.ts` |
| GitHub workflows | 47 | `.github/workflows/` |

---

## 4. Storage (previously the production blocker)

**Status: ✅ Resolved.**

- `frontend/src/server/storage/adapters/index.ts` selects `PostgresStorageAdapter` when `SUPABASE_DB_URL`, `POSTGRES_URL` or `DATABASE_URL` is set, and `MemoryStorageAdapter` otherwise.
- In live mode (`NODE_ENV=production` or `APP_MODE=live|production`), memory storage throws: `CRYPTARA_STORAGE_ADAPTER=memory` is rejected and a missing database URL is a startup error.
- `assertStorageReady()` fails when persistence is required but the health probe reports otherwise; `/api/health` returns `503` in that case.
- Migrations: `scripts/migrate.mjs` requires rollback and validation files for each migration; `scripts/schema-drift-check.mjs` compares the live schema with `schema.sql`.

---

## 5. Chain Support

### 5.1 EVM

Token discovery and identity use DexScreener across the EVM chains it
indexes; EVM addresses are normalised to lowercase and keyed by chain
(`eip155:<chain>/erc20:<address>`). Portfolio balances come from
GoldRush/Covalent (`GOLDRUSH_CHAINS`) and Alchemy. The per-chain capability
list is maintained in [docs/CHAIN_CAPABILITY_MATRIX.md](docs/CHAIN_CAPABILITY_MATRIX.md),
which replaces the static 27-chain table from the July report.

### 5.2 Stellar

| Feature | Status | Details |
|---------|--------|---------|
| Wallet connection | ✅ Live | Freighter via StellarWalletProvider |
| Risk registry publish | ✅ Live | Preview → Sign → Submit → Verify flow |
| Registry history | ✅ Live | Persistent storage with idempotency keys |
| On-chain hash verification | ✅ Live | Local/on-chain hash comparison with mismatch warning |
| Explorer links | ✅ Live | Per network (testnet vs pubnet) |
| RPC failover | ✅ Live | `*_RPC_FALLBACK_URLS`; provider circuit breaker in `frontend/src/server/providers/adapter.ts` |
| Contracts | ✅ Code complete | 5 Soroban contracts; build status in section 7 |

---

## 6. Security & Safety

| Control | Status | Evidence |
|---------|--------|----------|
| No mock fallbacks in production | ✅ | Agents return `unavailable` with reduced confidence when providers fail |
| Server cannot sign | ✅ | `serverCanSign: false`; approval-only execution (ADR 0002) |
| Auto Mode off by default | ✅ | `autoExecute: false` default; kill switch at `/api/auto-mode/kill-switch` |
| Immutable blockers | ✅ | Honeypot / cannot-sell → `Avoid`; low confidence never yields `buy` |
| x402 premium protection | ✅ | `GET /api/x402/deep-scan` wrapped in `withX402`; duplicate payment headers rejected (`409`) |
| Emergency pause / revoke | ✅ Implemented | EVM `pause(bytes32)`, `revokeIntent`, `revokePolicy`; Soroban `pause`, `revoke_intent`, `revoke_policy`; timelock/governance `pause`, `cancel` |
| Wallet sessions | ✅ | HttpOnly signed cookie, single-use challenge nonces, revocation |

---

## 7. Quality Gates (measured on `6ff32b4`)

| Gate | Result | Notes |
|------|--------|-------|
| `cd frontend && npx tsc --noEmit -p tsconfig.json` | ❌ 10 errors | `src/server/simulation/evm.ts` (unterminated string), `src/server/providers/quote/stellar.ts`, `src/server/agents/orchestration.ts`, `src/components/WalletPortfolioCard.tsx`, `src/components/WatchlistClient.tsx` |
| `cd frontend && npx vitest run src/` | ⚠️ 233 passed, 7 failed (4 of 27 files) | |
| `npm --prefix packages/read-client test` | ✅ pass | builds, then `node --test` |
| `node scripts/check-deploy-readiness.mjs` | ❌ | flags two ERC-20 topic hashes in `simulation/evm.ts` as possible secrets |
| `node scripts/check-openapi-coverage.mjs` | ❌ 0/171 | the checker compares spec paths without the `servers[].url` `/api` prefix; with the prefix, 61/171 operations are documented |
| `node scripts/acceptance-matrix.mjs` | ⚠️ prints PASS | the script prints a fixed list and does not inspect the repository; it is not evidence on its own |
| Soroban `cargo test --locked` | ⚠️ not run here | needs the workspace toolchain; see 10.1 |
| Soroban WASM build | ❌ in CI | soroban-sdk `=30.0.0` requires `stellar contract build` from stellar-cli ≥ 30; CI pins 26.1.0. `governance` declares no `cdylib` crate type, so it produces no WASM |
| Hardhat `npm ci && npm test` | ❌ | `backend/contracts/package.json` is invalid JSON (two documents merged); `package-lock.json` pins hardhat 3 / toolbox 7 against hardhat 2 / toolbox 5 in `package.json` |
| Frontend `tsx` fixture scripts | ⚠️ | `frontend/package.json` starts with a UTF-8 BOM, which `tsx` fails to parse for some scripts |
| Playwright E2E | ⚠️ not run here | 44 specs; runs in CI (`ci.yml` E2E job) against a built app |
| `npm run smoke` | ⚠️ not run here | needs a running instance (`SMOKE_BASE_URL`) |

---

## 8. Verification Commands

```bash
git rev-parse --short HEAD                                     # 6ff32b4
cd frontend && npx tsc --noEmit -p tsconfig.json               # TypeScript
cd frontend && npx vitest run src/                             # unit tests
npm --prefix packages/read-client test                         # read-client SDK
node scripts/check-deploy-readiness.mjs                        # deploy readiness
node scripts/check-openapi-coverage.mjs                        # OpenAPI coverage
node scripts/acceptance-matrix.mjs                             # summary printout (static)
cd soroban && cargo test --locked                              # Soroban tests
stellar contract build --manifest-path soroban/Cargo.toml      # Soroban WASM (stellar-cli >= 30)
cd backend/contracts && npm ci && npx hardhat test             # Solidity tests
npm --prefix frontend run test:e2e -- --project=chromium-desktop
SMOKE_BASE_URL=http://localhost:3000 npm run smoke
```

Inventory counts in section 3 come from `find`/`grep` over the paths listed
in its Source column.

---

## 9. Toolchain Versions (pinned in the repository)

| Tool | Version | Source |
|------|---------|--------|
| Node.js | `>=22 <23` (CI: 22) | root `package.json` `engines`, `ci.yml` `NODE_VERSION` |
| npm | 10.9.4 | root `package.json` `packageManager` |
| Rust | 1.93.0, target `wasm32v1-none` | `rust-toolchain.toml`, `soroban/rust-toolchain.toml` |
| soroban-sdk | `=30.0.0` | `soroban/Cargo.toml`, `soroban/Cargo.lock` |
| Stellar CLI | 26.1.0 in CI (≥ 30 needed for soroban-sdk 30) | `ci.yml` `STELLAR_CLI_VERSION` |
| Solidity | 0.8.24, `evmVersion: paris`, `viaIR` | `backend/contracts/hardhat.config.ts` |
| Next.js / React | 16.5.0 / 19.3.1 | root `package.json` |

---

## 10. Known Limitations & Unresolved Risks

### 10.1 Blocking

1. **TypeScript errors on `main`** — 10 errors in 5 files (section 7); `next build` and any typecheck gate fail until they are fixed.
2. **Hardhat package is broken** — invalid `backend/contracts/package.json` and a lockfile with different major versions; `npm ci` cannot run.
3. **Soroban build toolchain mismatch** — soroban-sdk 30 vs stellar-cli 26.1.0 in CI; `governance` builds no WASM.
4. **Deploy readiness false positive** — two ERC-20 topic hashes trip the secret scanner.

### 10.2 Non-blocking

1. **OpenAPI coverage** — 110 of 171 route/method pairs (all 64 Insights routes among them) are not in the spec, and the coverage checker needs the `/api` prefix fix.
2. **`acceptance-matrix.mjs` is static** — it should derive its results from real checks.
3. **Toolchain files differ** — root `rust-toolchain.toml` has `profile = "minimal"`, `soroban/rust-toolchain.toml` does not; `AGENTS.md` says they must be identical.
4. **x402 facilitator dependency** — premium scans depend on facilitator availability; `DISABLE_X402_SETTLEMENT` is reported in `/api/health` but not read by the deep-scan route.
5. **API key rotation** — no automated rotation for provider API keys.

---

## 11. Maintainer Sign-offs

*Reserved for maintainer attestation. The evidence above is the basis.*

| Area | Sign-off | Date | Notes |
|------|----------|------|-------|
| TypeScript compilation | ⬜ | — | 10 errors on `6ff32b4` |
| Build | ⬜ | — | Blocked by TypeScript errors |
| Deployment readiness | ⬜ | — | Secret-scanner false positive |
| Unit tests | ⬜ | — | 233/240 passing in `src/` |
| E2E | ⬜ | — | 44 Playwright specs |
| Storage | ⬜ | — | Postgres adapter, live-mode guard |
| Stellar readiness | ⬜ | — | Build toolchain mismatch |
| EVM contracts | ⬜ | — | Package/lockfile broken |
| Security | ⬜ | — | No mocks, no server signing, pause/revoke implemented |
| x402 payments | ⬜ | — | Premium scan protected |
| Execution | ⬜ | — | Approval-only |
| Production enablement | ⬜ | — | Blocked by 10.1 |

---

## 12. Conclusion

| Criterion | Status | Notes |
|-----------|--------|-------|
| #1–#39 complete or excluded | ✅ | #36 now merged |
| Storage production-ready | ✅ | Postgres adapter; memory refused in live mode |
| E2E suite exists | ✅ | 44 specs |
| Contract tests pass | ⚠️ | Soroban not run here; Hardhat blocked by package.json |
| TypeScript / build pass | ❌ | 10 errors |
| Security gate | ✅ | No mocks, no server signing, auto mode off |
| Report does not declare completion | ✅ | Status: PENDING MAINTAINER REVIEW |
| Maintainer acceptance separate | ✅ | Section 11 |

**Recommended next steps:**
1. Fix the 10 TypeScript errors.
2. Repair `backend/contracts/package.json` and regenerate its lockfile.
3. Raise CI's stellar-cli pin to match soroban-sdk 30 and add `crate-type = ["cdylib", "rlib"]` to `governance`.
4. Exclude the ERC-20 topic hashes from the deploy-readiness secret scan.
5. Make `acceptance-matrix.mjs` run real checks, then refresh this report from it.
