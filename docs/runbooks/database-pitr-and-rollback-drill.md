# Runbook: PostgreSQL Point-in-Time Recovery and Migration Rollback Drill

> **Owner**: on-call engineer plus a second engineer as reviewer.
> **Applies to**: the Supabase / PostgreSQL 16 database behind
> `frontend/src/server/storage` (`DATABASE_URL`, `POSTGRES_URL` or
> `SUPABASE_DB_URL`).

This runbook covers three things: restoring the database to a moment before
an incident (PITR), rolling back a faulty schema migration without stopping
traffic, and the quarterly drill that proves both still work.

---

## 1. Objectives

| Objective | Target | Source |
| --- | --- | --- |
| **RTO** (time to restore service) | 15 minutes | `scripts/backup/policy.json` → `recovery_objective.rto_seconds: 900`; `drill.mjs` fails above it |
| **RPO** (data loss allowed) | ≤ 5 minutes with PITR; up to 24 hours from the nightly logical backup alone | Supabase PITR / WAL archiving granularity |
| Logical backup retention | 30 days | `policy.json` → `retention.days` |

### What each backup covers

| Mechanism | Covers | Use for |
| --- | --- | --- |
| **PITR** (Supabase PITR add-on, or WAL archiving on self-hosted Postgres 16) | The whole database, every table, to any second in the retention window | Real incidents: bad deploy, bad migration, accidental delete |
| **Logical backup** (`scripts/backup/backup.mjs`) | Schema (`pg_dump --schema-only`) plus CSV data for the 14 tables listed in `policy.json` | Drills, seeding a staging copy, a second copy off-provider |

> The logical backup does **not** include `erasure_receipts`,
> `authz_audit_entries`, `auto_mode_authorization_events`,
> `transaction_lifecycle_events` or the alert delivery tables. Restoring
> production from it alone loses the erasure and audit trail. Use PITR for
> production, and add tables to `policy.json` if they must be in the
> logical copy.

---

## 2. Before touching production

1. Open an incident ticket. Record the **target time**: the last moment the
   data was known good, in UTC, to the second.
2. Freeze writes so nothing new lands while you work:
   - set `DISABLE_SUPABASE_WRITES=1` (any non-empty value disables; delete the
     variable later to re-enable — do not set it to `0`),
   - engage the Auto-Mode kill switch (`POST /api/auto-mode/kill-switch`,
     `"action":"engage"`),
   - pause the Vercel cron jobs (Project → Settings → Cron Jobs) so
     reconciliation, alert delivery and indexing stop writing.
3. Take a fresh logical backup of the current (bad) state for forensics:

   ```bash
   node scripts/backup/backup.mjs --url "$DATABASE_URL" --output ./backups/incident-<id>
   ```

   It writes `backup-<timestamp>.tar.gz`, a `.sha256` file and a
   `.manifest.json` with the SHA-256 checksum and per-table row counts
   (`rowCounts`).

---

## 3. Point-in-time restore

**Always restore into a new database first, verify, then switch traffic.**
Restoring in place throws away the evidence and leaves nothing to fall back
to.

### 3a. Supabase (PITR add-on)

1. Dashboard → Project → **Database → Backups → Point in time**.
2. Pick the target time (UTC) from step 2.1 and restore **to a new project**
   (or branch), not over the live one.
3. Wait for the restore to finish and copy the new connection string as
   `RESTORED_DATABASE_URL`.

### 3b. Self-hosted PostgreSQL 16 (WAL archiving)

Requires `archive_mode = on` and a base backup taken with `pg_basebackup`
before the target time.

```bash
# 1. Restore the latest base backup taken BEFORE the target time into a new data directory
mkdir -p /var/lib/postgresql/16/restore && tar -xzf base.tar.gz -C /var/lib/postgresql/16/restore

# 2. Point recovery at the WAL archive and the target time (postgresql.conf of the new cluster)
restore_command = 'cp /wal-archive/%f %p'
recovery_target_time = '2026-12-18 14:03:00+00'
recovery_target_action = 'promote'

# 3. Ask for recovery and start the new cluster on another port
touch /var/lib/postgresql/16/restore/recovery.signal
pg_ctl -D /var/lib/postgresql/16/restore -o '-p 5433' start
```

### 3c. Verify the restored database

Run all of these against `RESTORED_DATABASE_URL` before switching:

```bash
# schema matches what the code expects (exit 1 on drift)
node scripts/schema-drift-check.mjs --check

# migration state
DATABASE_URL="$RESTORED_DATABASE_URL" node scripts/migrate.mjs --status
```

```sql
-- newest rows should sit just before the target time, never after it
select max(created_at) from agent_runs;
select max(created_at) from x402_payment_receipts;
select max(created_at) from erasure_receipts;

-- erasure and audit trail intact
select count(*) from erasure_receipts;
select count(*) from authz_audit_entries;

-- row counts vs the last good logical backup (rowCounts in backup-*.tar.gz.manifest.json)
select 'wallets' t, count(*) from wallets
union all select 'transactions', count(*) from transactions
union all select 'watchlist_entries', count(*) from watchlist_entries
union all select 'x402_payment_receipts', count(*) from x402_payment_receipts;
```

> **Erasure requests made after the target time are undone by the restore.**
> List them from the forensic backup taken in step 2.3 (rows in
> `erasure_receipts` newer than the target time) and replay each erasure on
> the restored database before switching traffic.

### 3d. Switch traffic

1. Set `DATABASE_URL` (and `SUPABASE_DB_URL`/`POSTGRES_URL` if used) to the
   restored database in the hosting dashboard and redeploy.
2. Check `GET /api/health`: `ok: true`, `storageReadiness.ready: true`.
3. Delete `DISABLE_SUPABASE_WRITES`, re-enable crons, then re-enable Auto Mode
   (`"action":"reenable"`).
4. Keep the old database read-only for at least 7 days for the post-mortem.

---

## 4. Rolling back a faulty migration without downtime

Feature migrations come as triples in
`frontend/src/server/storage/migrations/`: `<name>.sql`,
`<name>.rollback.sql` and `<name>.validate.sql` (see
[DATABASE_MIGRATIONS.md](../DATABASE_MIGRATIONS.md)).

### Decide: roll back, roll forward, or restore

| Situation | Action |
| --- | --- |
| Additive change (new column, table or index) is wrong | Roll back with the `.rollback.sql` |
| The app needs a small fix to work with the new schema | Roll forward: new migration + code fix |
| A destructive change (drop, rename, type change) already ran and data is gone | PITR (section 3) — a rollback cannot bring data back |

### Roll back a feature migration

```bash
# 1. Deploy the previous app version first, so no running code needs the new schema
# 2. Apply the rollback with error-stop
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f frontend/src/server/storage/migrations/<name>.rollback.sql
# 3. Confirm the schema is back to the previous state
node scripts/schema-drift-check.mjs --check
```

Core migrations in `db/migrations/` are rolled back with
`node scripts/migrate.mjs --down <name>`; `--status` shows what is applied.

> `scripts/migrate.mjs` looks for `<name>.up.sql` / `<name>.down.sql` /
> `<name>.validate.sql` in `db/migrations/`, but that directory currently
> holds `0001_init.sql` and `0001_init.down.sql` (no `.up` suffix, no
> validation file). Run `--status` on staging before relying on `--down`
> in an incident.

### Rollback checklist (`.rollback.sql` review, before any migration merges)

- [ ] The rollback has been run on a copy of production-sized data.
- [ ] It is idempotent (`if exists` guards) and wrapped in `begin; … commit;`.
- [ ] It never drops a column or table that holds data written since the forward migration, unless that data is copied back first.
- [ ] `.validate.sql` passes after the forward migration **and** fails or is skipped cleanly after the rollback.
- [ ] Previous app version works against the rolled-back schema (checked in staging).
- [ ] No lock-heavy DDL: indexes use `create index concurrently` (outside a transaction).

### Expand and contract (to avoid ever needing a destructive rollback)

1. **Expand**: add the new column/table, nullable or with a default. Deploy.
2. **Dual write**: the app writes old and new; backfill old rows in batches.
3. **Switch reads** to the new shape. Deploy and watch for a full release.
4. **Contract**: drop the old column in a later release, once rollback to the
   pre-expand version is no longer needed.

Each step is its own migration with its own rollback. Only step 4 is
destructive, and by then every earlier step can be rolled back.

---

## 5. Quarterly drill

**When:** first week of each quarter, plus after any change to
`scripts/backup/*` or the database provider. The
`.github/workflows/backup-drill.yml` workflow also runs the logical drill in
CI against a throwaway Postgres.

**Logical restore drill** (must finish within the 900-second RTO):

```bash
node scripts/backup/drill.mjs \
  --sourceUrl "$STAGING_DATABASE_URL" \
  --targetUrl "$DRILL_TARGET_DATABASE_URL" \
  --backupDir ./backups/drill-$(date +%Y%m%d)
```

`drill.mjs` runs `backup.mjs`, then `restore.mjs --allowProduction` and
`verify.mjs` against the target, and fails if the total time exceeds
`rto_seconds`. Run the steps separately when you need to inspect them:

```bash
node scripts/backup/backup.mjs  --url "$STAGING_DATABASE_URL" --output ./backups
node scripts/backup/restore.mjs --url "$DRILL_TARGET_DATABASE_URL" --file ./backups/backup-<timestamp>.tar.gz
node scripts/backup/verify.mjs  --url "$DRILL_TARGET_DATABASE_URL" --file ./backups/backup-<timestamp>.tar.gz
```

`restore.mjs` refuses any URL containing `prod` unless `--allowProduction`
is passed, and checks the archive's SHA-256 against its manifest first.

> The flags are camelCase (`--sourceUrl`, `--targetUrl`, `--backupDir`,
> `--allowProduction`): the scripts use Node's `parseArgs`, which rejects the
> kebab-case spelling. `backup-drill.yml` currently passes `--source-url` /
> `--target-url`, so that workflow step fails until it is updated.

**PITR drill:** restore staging to a time 1 hour ago into a new
project/cluster (section 3a or 3b), run every check in 3c, record the elapsed
time, then delete the restored copy.

**Migration rollback drill:** on staging, apply the newest feature migration,
run its `.validate.sql`, apply its `.rollback.sql`, and confirm
`schema-drift-check.mjs --check` passes against the previous schema.

### Drill record

Copy into the drill ticket:

| Item | Value |
| --- | --- |
| Date / operator / reviewer | |
| Logical drill time vs RTO (900 s) | |
| PITR restore time and target time used | |
| Row-count deltas vs manifest | |
| `erasure_receipts` and `authz_audit_entries` present | yes / no |
| Migration rollback drill result | |
| Issues found and tickets opened | |

---

## Related

- [DATABASE_MIGRATIONS.md](../DATABASE_MIGRATIONS.md)
- [OPERATOR_DEPLOYMENT_PLAYBOOK.md](../OPERATOR_DEPLOYMENT_PLAYBOOK.md)
- [OPERATOR_PRIVACY_PROCEDURES.md](../OPERATOR_PRIVACY_PROCEDURES.md)
- [RUNBOOKS.md](../RUNBOOKS.md) — RB-005 Supabase / storage failure
