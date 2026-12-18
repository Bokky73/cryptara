# ADR 0006: Hybrid Storage Adapter and Migration Triples

## Status
Accepted

## Context
Cryptara must run with zero setup for contributors and in unit tests, but in
production it holds data that must not vanish on a restart: watchlists, alert
deliveries, transaction records, x402 receipts and privacy/erasure records. A
server that silently falls back to memory in production looks healthy while
losing every write.

Schema changes must also be reversible and checkable, because a bad migration
on the shared Supabase database cannot be fixed by redeploying code.

## Decision
1. **One adapter interface.** All persistence goes through `IStorageAdapter`
   (`frontend/src/server/storage/adapters/types.ts`), through the functions
   exported by `frontend/src/server/storage/index.ts`. Route handlers never
   talk to Postgres directly.
2. **Two implementations.** `PostgresStorageAdapter` (`postgresAdapter.ts`)
   for persistent storage, and `MemoryStorageAdapter` (`adapters/memory.ts`)
   for local development and tests.
3. **Mode resolution** (`resolveStorageMode()` in `adapters/index.ts`):
   - `CRYPTARA_STORAGE_ADAPTER=memory` → memory, **but throws in live mode**.
   - `CRYPTARA_STORAGE_ADAPTER=postgres|supabase|supabase_postgres` →
     Postgres, and throws if no connection string is set.
   - Unset or `auto` → Postgres when `SUPABASE_DB_URL`, `POSTGRES_URL` or
     `DATABASE_URL` is set; otherwise memory, **but throws in live mode**.
   - Any other value throws.

   Live mode is `NODE_ENV=production` or `APP_MODE=live|production`
   (`isLiveStorageRequired()`).
4. **Readiness is checked, not assumed.** `assertStorageReady()` throws when
   the adapter or the environment requires persistence and the health probe
   reports non-persistent storage.
5. **Migration triples.** Every feature migration in
   `frontend/src/server/storage/migrations/` ships as three files with the
   same name: `<name>.sql` (apply), `<name>.rollback.sql` (undo) and
   `<name>.validate.sql` (post-apply checks). `scripts/migrate.mjs` refuses to
   run a migration that is missing its rollback or validation sibling, and
   runs the validation SQL after applying it. `scripts/schema-drift-check.mjs`
   compares the live schema with `schema.sql`.

## Implementing files
- `frontend/src/server/storage/adapters/index.ts`: `resolveStorageMode`, `isLiveStorageRequired`, `getStorageAdapter`, `assertStorageReady`, `resetStorageAdapterForTests`
- `frontend/src/server/storage/adapters/types.ts`: `IStorageAdapter`
- `frontend/src/server/storage/adapters/memory.ts`: `MemoryStorageAdapter`
- `frontend/src/server/storage/postgresAdapter.ts`: `PostgresStorageAdapter`, `resolveConnectionString`, `CANONICAL_MIGRATIONS`
- `frontend/src/server/storage/schema.sql`
- `frontend/src/server/storage/migrations/20260728_chain_aware_identity{,.rollback,.validate}.sql`
- `frontend/src/server/storage/migrations/20260912_watchlist_collections{,.rollback,.validate}.sql`
- `scripts/migrate.mjs`, `scripts/schema-drift-check.mjs`

## Invariants
- The storage adapter MUST NEVER fall back to in-memory storage in production or live mode. A missing database is a startup error, not a degraded mode.
- New code MUST persist through `IStorageAdapter`, and every adapter method MUST exist in both implementations.
- A migration MUST NOT be merged without its rollback and validation files.
- Destructive DDL (drop/rename) MUST use expand-and-contract across releases; see [DATABASE_MIGRATIONS.md](../DATABASE_MIGRATIONS.md).

## Consequences
- **Positive**: tests and local runs need no database; production cannot run without one; every schema change has a tested way back.
- **Trade-off**: each new storage method must be written twice and kept in step.
- **Known gaps**: `resolveConnectionString()` also reads `NEXT_PUBLIC_DATABASE_URL`, a name Next.js inlines into client bundles; it should not be set. The core `db/migrations/` directory still uses a `0001_init.sql` / `0001_init.down.sql` pair without a validation file, which predates this rule.

## Related
- [DATABASE_MIGRATIONS.md](../DATABASE_MIGRATIONS.md)
- [OPERATOR_DEPLOYMENT_PLAYBOOK.md](../OPERATOR_DEPLOYMENT_PLAYBOOK.md)
