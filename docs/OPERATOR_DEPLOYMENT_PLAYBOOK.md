# Operator Production Deployment & Hardening Playbook

This playbook provides step-by-step procedures for deploying, hardening, and verifying Cryptara in production environments across Vercel, Supabase/PostgreSQL, Stellar Soroban, and EVM.

---

## 1. Vercel Frontend Deployment

### Pre-Deployment Quality Gate
Every production deployment must pass the local quality gate:
```bash
npm run quality:gate
```

### Environment Configuration
Configure required environment variables in the Vercel dashboard:
- `NODE_ENV=production`
- `APP_MODE=production`
- `NEXT_PUBLIC_APP_URL=https://cryptara.com`
- `STELLAR_RPC_URL=https://mainnet.sorobanrpc.com`
- `STELLAR_NETWORK_PASSPHRASE=Public Global Stellar Network ; September 2015`
- `GOPLUS_API_KEY=<SECRET>`
- `DATABASE_URL=postgres://...`
- `CRON_SECRET=<SECRET>` (required for scheduled jobs, see below)

### Deterministic installs
`vercel.json` installs with `npm ci && npm ci --prefix frontend`. `npm ci`
installs exactly what `package-lock.json` and `frontend/package-lock.json` pin
and fails if a lockfile is out of sync with its `package.json`, so a preview or
production build can never resolve different transitive versions than CI did.
Commit lockfile changes together with the `package.json` change that caused
them.

### Scheduled jobs (Vercel Cron)
`vercel.json` declares the background workers. Vercel calls each path with
`GET` on the production deployment only:

| Path | Schedule | Handler |
| --- | --- | --- |
| `/api/cron/reconcile-transactions` | every 5 min (`*/5 * * * *`) | `frontend/src/app/api/cron/reconcile-transactions/route.ts` |
| `/api/cron/deliver-alerts` | every 2 min (`*/2 * * * *`) | `frontend/src/app/api/cron/deliver-alerts/route.ts` |
| `/api/cron/index-soroban-events` | every 5 min (`*/5 * * * *`) | `frontend/src/app/api/cron/index-soroban-events/route.ts` |
| `/api/cron/poll-discovery` | every 15 min (`*/15 * * * *`) | `frontend/src/app/api/cron/poll-discovery/route.ts` |

Setup:
1. Generate a secret with at least 32 random bytes: `openssl rand -hex 32`.
2. Add it as `CRON_SECRET` in the Vercel project (Production environment).
   Vercel then sends `Authorization: Bearer <CRON_SECRET>` on every cron call.
3. Redeploy so the cron schedule and the variable take effect.

Every cron route goes through `runCronJob()` /
`verifyCronAuthorization()` (`frontend/src/server/cron/runner.ts`), which
compares the bearer token in constant time and returns `401` when
`CRON_SECRET` is missing, so a deployment without the secret runs no jobs
rather than open ones. Each job also takes a Postgres advisory lock, so an
overlapping run is skipped instead of running twice.

Notes:
- Schedules are in UTC. Sub-hourly schedules need a Vercel plan that allows
  them (the Hobby plan only runs cron jobs once a day).
- To run a job by hand: `curl -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/deliver-alerts`.
- Check runs under **Project → Settings → Cron Jobs** in the Vercel dashboard.

### Verification
Run production deploy check:
```bash
npm run deploy:check --prefix frontend
```

---

## 2. Supabase / PostgreSQL Hardening

1. **Connection Pooling**: Use Supavisor connection pooling (port 6543) for serverless functions.
2. **Row-Level Security (RLS)**: Enforce RLS on all tables (`agent_runs`, `watchlist_scan_runs`, `alerts`).
3. **Data Retention**: Run `scripts/retention-purge.mjs` on a daily schedule to purge unlinked data older than retention thresholds.
4. **Backups, PITR and rollback**: Enable point-in-time recovery on the production database and run the quarterly drill in [runbooks/database-pitr-and-rollback-drill.md](runbooks/database-pitr-and-rollback-drill.md) (RTO 15 minutes, RPO ≤ 5 minutes with PITR).

---

## 3. Smart Contract Verification

- **Soroban Contracts**: Verify contract WASM hashes against pinned release tags before publishing.
- **EVM Contracts**: Verify deployed contracts on Etherscan/Basescan using Hardhat verification plugins.
