#!/usr/bin/env node
/**
 * scripts/retention-purge.mjs
 *
 * Scheduled retention purge runner for Cryptara.
 * Intended to be executed by a cron job, container entrypoint, or CI schedule.
 *
 * Usage:
 *   node scripts/retention-purge.mjs [--dry-run] [--execute] [--allow-no-db]
 *   DATABASE_URL=postgres://... node scripts/retention-purge.mjs
 *   DRY_RUN=true node scripts/retention-purge.mjs
 *
 * Exit codes:
 *   0  – purge completed (with or without rows removed)
 *   1  – fatal: invalid PURGE_BATCH_SIZE, missing DATABASE_URL/pg or connection failure when purging
 *   2  – purge completed but with partial Postgres failure (non-fatal)
 *
 * Environment variables (all optional):
 *   DATABASE_URL                            – Postgres connection string
 *   RETENTION_AGENT_RUNS_DAYS              – Override agent_runs retention (days)
 *   RETENTION_ALERT_OBSERVATIONS_DAYS      – Override alert_observations retention (days)
 *   RETENTION_ALERTS_DAYS                  – Override alerts retention (days)
 *   RETENTION_WATCHLIST_RUNS_DAYS          – Override watchlist_scan_runs retention (days)
 *   RETENTION_TRANSACTIONS_UNLINK_DAYS     – Override transactions anonymization threshold
 *   RETENTION_X402_RECEIPTS_UNLINK_DAYS    – Override x402_payment_receipts threshold
 *   DRY_RUN                                – Set to "true" to log what would be purged without deleting
 *   PURGE_BATCH_SIZE                        – Rows per batch, integer 100-50000 (default: 500)
 *   RETENTION_<TABLE>_DAYS                  – per-table overrides, see buildPolicies()
 */

import { createRequire } from "module";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const args = new Set(process.argv.slice(2));
const isDryRun = args.has("--dry-run") || process.env.DRY_RUN === "true";
const allowNoDb = args.has("--allow-no-db");

export const MIN_BATCH_SIZE = 100;
export const MAX_BATCH_SIZE = 50_000;

/** Strict batch size: unset => 500; anything else must be an integer in [100, 50000]. */
export function parseBatchSize(raw) {
  if (raw === undefined || raw === "") return 500;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < MIN_BATCH_SIZE || n > MAX_BATCH_SIZE) {
    throw new Error(`PURGE_BATCH_SIZE must be an integer between ${MIN_BATCH_SIZE} and ${MAX_BATCH_SIZE}, got "${raw}"`);
  }
  return n;
}

function parseEnvDays(envName, defaultValue, env = process.env) {
  const raw = env[envName];
  if (!raw) return defaultValue;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : defaultValue;
}

/**
 * Explicit retention policy per operational table. `erasure_receipts` is intentionally absent:
 * receipts are the auditable proof of erasure (hashed wallet only) and are kept indefinitely
 * (docs/OPERATOR_PRIVACY_PROCEDURES.md). Each window is overridable via the named env var.
 */
export function buildPolicies(env = process.env) {
  const d = (name, def) => parseEnvDays(name, def, env);
  return [
    { table: "agent_runs", action: "delete", column: "created_at", days: d("RETENTION_AGENT_RUNS_DAYS", 90) },
    { table: "source_snapshots", action: "delete", column: "created_at", days: d("RETENTION_SOURCE_SNAPSHOTS_DAYS", 90) },
    { table: "alert_observations", action: "delete", column: "created_at", days: d("RETENTION_ALERT_OBSERVATIONS_DAYS", 30) },
    { table: "alerts", action: "delete", column: "triggered_at", days: d("RETENTION_ALERTS_DAYS", 90) },
    { table: "alert_deliveries", action: "delete", column: "created_at", days: d("RETENTION_ALERT_DELIVERIES_DAYS", 90) },
    { table: "discovery_alerts", action: "delete", column: "created_at", days: d("RETENTION_DISCOVERY_ALERTS_DAYS", 90) },
    { table: "watchlist_scan_runs", action: "delete", column: "scanned_at", days: d("RETENTION_WATCHLIST_RUNS_DAYS", 90) },
    { table: "risk_snapshots", action: "delete", column: "expires_at", days: d("RETENTION_RISK_SNAPSHOTS_DAYS", 30) },
    { table: "authz_audit_entries", action: "delete", column: "occurred_at", days: d("RETENTION_AUTHZ_AUDIT_DAYS", 365) },
    { table: "transaction_observations", action: "delete", column: "observed_at", days: d("RETENTION_TRANSACTION_OBSERVATIONS_DAYS", 180) },
    { table: "transaction_lifecycle_events", action: "delete", column: "occurred_at", days: d("RETENTION_TRANSACTION_EVENTS_DAYS", 180) },
    // Only finished recoveries are purged; in-flight requests are never deleted.
    { table: "recovery_requests", action: "delete", column: "updated_at", days: d("RETENTION_RECOVERY_REQUESTS_DAYS", 180), extraWhere: "status IN ('confirmed', 'failed', 'stale')" },
    { table: "transactions", action: "anonymize", column: "created_at", days: d("RETENTION_TRANSACTIONS_UNLINK_DAYS", 365), columns: ["wallet_address", "source_account"] },
    { table: "x402_payment_receipts", action: "anonymize", column: "created_at", days: d("RETENTION_X402_RECEIPTS_UNLINK_DAYS", 1095), columns: ["wallet_address", "payer"] },
  ];
}

const config = Object.fromEntries(buildPolicies().map((p) => [p.table, `${p.action} after ${p.days}d (${p.column})`]));

function cutoff(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pretty logging
// ─────────────────────────────────────────────────────────────────────────────

function log(level, message, data) {
  const ts = new Date().toISOString();
  const prefix = { info: "ℹ", ok: "✅", warn: "⚠️", error: "❌" }[level] ?? "·";
  console.log(`[${ts}] ${prefix}  ${message}${data ? "\n" + JSON.stringify(data, null, 2) : ""}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Postgres purge (bounded batches, no long-running locks)
// ─────────────────────────────────────────────────────────────────────────────

async function purgePostgres(batchSize) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    if (isDryRun || allowNoDb) {
      log("warn", "DATABASE_URL not set — skipping Postgres purge (--dry-run / --allow-no-db).");
      return [];
    }
    throw new FatalError("DATABASE_URL is required to purge. Pass --allow-no-db only for CI dry runs.");
  }

  let pg;
  try {
    pg = await import("pg");
  } catch {
    if (isDryRun || allowNoDb) {
      log("warn", "pg package not found — skipping Postgres purge (--dry-run / --allow-no-db).");
      return [];
    }
    throw new FatalError("pg package not found; cannot purge.");
  }

  const client = new pg.default.Client({ connectionString: databaseUrl });
  try {
    await client.connect();
  } catch (err) {
    throw new FatalError(`cannot connect to Postgres: ${err.message}`);
  }

  const results = [];

  async function batchDelete(table, timestampCol, cutoffDate, label, extraWhere) {
    const extra = extraWhere ? ` AND ${extraWhere}` : "";
    if (isDryRun) {
      const { rows } = await client.query(
        `SELECT count(*) as cnt FROM ${table} WHERE ${timestampCol} < $1${extra}`,
        [cutoffDate],
      );
      const cnt = parseInt(rows[0]?.cnt ?? "0", 10);
      log("info", `[DRY RUN] Would delete ${cnt} rows from ${table} (${label})`);
      results.push({ table, action: "deleted", rowsPurged: 0, dryRunWouldPurge: cnt });
      return;
    }

    let totalDeleted = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { rowCount } = await client.query(
        `DELETE FROM ${table}
           WHERE ${timestampCol} < $1${extra}
             AND id IN (
               SELECT id FROM ${table}
               WHERE ${timestampCol} < $1${extra}
               LIMIT $2
             )`,
        [cutoffDate, batchSize],
      );
      totalDeleted += rowCount ?? 0;
      if ((rowCount ?? 0) < batchSize) break;
    }
    log(totalDeleted > 0 ? "ok" : "info", `Purged ${totalDeleted} rows from ${table}`);
    results.push({ table, action: "deleted", rowsPurged: totalDeleted });
  }

  async function batchAnonymize(table, walletCols, timestampCol, cutoffDate, label) {
    const setClause = walletCols.map((c) => `${c} = NULL`).join(", ");
    if (isDryRun) {
      const { rows } = await client.query(
        `SELECT count(*) as cnt FROM ${table} WHERE ${timestampCol} < $1 AND (${walletCols.map((c, i) => `${c} IS NOT NULL`).join(" OR ")})`,
        [cutoffDate],
      );
      const cnt = parseInt(rows[0]?.cnt ?? "0", 10);
      log("info", `[DRY RUN] Would anonymize ${cnt} rows in ${table} (${label})`);
      results.push({ table, action: "anonymized", rowsPurged: 0, dryRunWouldPurge: cnt });
      return;
    }

    let totalUpdated = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { rowCount } = await client.query(
        `UPDATE ${table}
            SET ${setClause}
          WHERE ${timestampCol} < $1
            AND (${walletCols.map((c) => `${c} IS NOT NULL`).join(" OR ")})
            AND id IN (
              SELECT id FROM ${table}
              WHERE ${timestampCol} < $1
                AND (${walletCols.map((c) => `${c} IS NOT NULL`).join(" OR ")})
              LIMIT $2
            )`,
        [cutoffDate, batchSize],
      );
      totalUpdated += rowCount ?? 0;
      if ((rowCount ?? 0) < batchSize) break;
    }
    log(totalUpdated > 0 ? "ok" : "info", `Anonymized ${totalUpdated} rows in ${table}`);
    results.push({ table, action: "anonymized", rowsPurged: totalUpdated });
  }

  try {
    for (const policy of buildPolicies()) {
      if (policy.action === "delete") {
        await batchDelete(policy.table, policy.column, cutoff(policy.days), policy.table, policy.extraWhere);
      } else {
        await batchAnonymize(policy.table, policy.columns, policy.column, cutoff(policy.days), policy.table);
      }
    }
  } finally {
    await client.end();
  }

  return results;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────────

class FatalError extends Error {}

export async function main() {
  let batchSize;
  try {
    batchSize = parseBatchSize(process.env.PURGE_BATCH_SIZE);
  } catch (err) {
    console.error(`[retention-purge] ${err.message}`);
    return 1;
  }

  log("info", `Cryptara — retention purge${isDryRun ? " (DRY RUN)" : ""}`);
  log("info", "Effective retention policies:", config);

  const startMs = Date.now();
  let exitCode = 0;
  let pgResults = [];
  try {
    pgResults = await purgePostgres(batchSize);
  } catch (err) {
    log("error", "Postgres purge failed", { error: err.message });
    exitCode = err instanceof FatalError ? 1 : 2;
  }

  const totalPurged = pgResults.reduce((sum, r) => sum + r.rowsPurged, 0);
  const elapsedMs = Date.now() - startMs;
  log(exitCode === 0 ? "ok" : "warn", `Purge complete in ${elapsedMs}ms — ${totalPurged} rows affected`, { pgResults, dryRun: isDryRun, elapsedMs });
  return exitCode;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error("[retention-purge] Fatal error:", err);
    process.exit(1);
  });
}
