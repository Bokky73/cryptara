# Fixtures

Fixtures are deterministic, offline stand-ins for chain, provider and indexer data. They back unit tests, feature suites, Playwright specs and `npm run seed`. They must never contain real user data.

## Where fixtures live

| Location | Used by | Notes |
| --- | --- | --- |
| `frontend/tests/features/<feature>/fixtures.ts` | Vitest feature suites (`npx vitest run tests/features/<feature>`) | Typed readers/providers returning fixed data, e.g. `concentratedReader()` in `holder-dynamics`. |
| `frontend/e2e/fixtures/*.ts` | Playwright (`auth.ts`, `mockEvmWallet.ts`, `mockStellarWallet.ts`, `tokens.ts`, `mock-data.ts`) | Mock wallets and token lists for browser specs. |
| `frontend/scripts/*-fixture-check.ts` | `npm run test:agents`, `test:alerts`, `test:auto-mode`, … | Golden replay checks run through `tsx`. |
| `POST /api/dev/seed` | `npm run seed` (`scripts/seed-dev.mjs`) | Dev-only chain-aware seed data. Refuses to run when `APP_MODE=production`. `POST /api/dev/reset` and `npm run reset` clear it. |

Feature fixtures sit next to their tests and are named after the feature directory (kebab-case). The same name is used for `src/server/research/<feature>/` and `docs/features/<feature>.md`.

## Fixture schema

- Addresses are lowercase `0x` + 40 hex for EVM, or `G…` 56-character strkeys for Stellar. Use obviously synthetic values such as `0x0000000000000000000000000000000000000001`.
- Token amounts are `bigint` raw units (never floats). Serialise as decimal strings.
- Blocks, ledgers and timestamps are fixed integers or fixed ISO-8601 strings. Never call `Date.now()`, `Math.random()` or the network inside a fixture.
- Every chain-scoped identifier carries its network (`ethereum:0x…`), so fixtures cannot be mixed across chains.
- Provider payloads copy the real response shape. When a provider changes shape, update the fixture and the schema-drift check together (`scripts/schema-drift-check.mjs`).

## Regenerating

```bash
# Dev seed data (requires a running dev server, APP_MODE != production)
npm run seed
npm run reset

# Golden replay / fixture checks
cd frontend
npm run test:agents
npm run test:alerts
npm run test:auto-mode
npx vitest run tests/features/<feature>
```

A golden file may be updated only when the behaviour change is intended. Review the diff line by line and explain it in the PR description. Running a check twice must produce byte-identical output.

## Determinism requirements

1. No wall-clock time, randomness, locale or environment-dependent output.
2. Stable ordering: sort by an explicit key with an explicit tie-breaker (for example balance, then address).
3. No network access. Tests that need a provider use a fixture reader.
4. No dependence on test execution order.

## No PII, no secrets

Fixtures are committed to a public repository. Never include:

- real wallet addresses belonging to users, API keys, RPC URLs containing keys, session cookies or `WALLET_SESSION_COOKIE_SECRET` values;
- private keys, seed phrases, signed XDR or signed transactions;
- email addresses, IPs, names or any production database rows.

Sanitise captured provider responses before committing: replace addresses with synthetic ones, strip credential query parameters (`token`, `key`, `api_key`, `secret`) and remove identifying headers. `scripts/monitor-production.mjs` applies the same leak rules to live health output.
