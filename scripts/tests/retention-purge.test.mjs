import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildPolicies, parseBatchSize } from "../retention-purge.mjs";

const script = fileURLToPath(new URL("../retention-purge.mjs", import.meta.url));
const run = (args, env = {}) => {
  const base = { ...process.env, ...env };
  delete base.DRY_RUN;
  if (!("DATABASE_URL" in env)) delete base.DATABASE_URL;
  return spawnSync(process.execPath, [script, ...args], { env: base, encoding: "utf8" });
};

const tests = {
  "batch size defaults to 500": () => assert.equal(parseBatchSize(undefined), 500),
  "batch size accepts the inclusive bounds": () => {
    assert.equal(parseBatchSize("100"), 100);
    assert.equal(parseBatchSize("50000"), 50000);
  },
  "batch size rejects NaN, non-integers, and out-of-range values": () => {
    for (const bad of ["abc", "0", "-5", "99", "50001", "250.5", "1e3x"]) assert.throws(() => parseBatchSize(bad), /PURGE_BATCH_SIZE/, bad);
  },
  "policies cover every operational table and keep erasure_receipts": () => {
    const tables = buildPolicies().map((p) => p.table);
    for (const t of ["alert_deliveries", "source_snapshots", "risk_snapshots", "discovery_alerts", "authz_audit_entries", "transaction_observations", "transaction_lifecycle_events", "recovery_requests"]) {
      assert.ok(tables.includes(t), `${t} missing`);
    }
    assert.ok(!tables.includes("erasure_receipts"));
    assert.ok(buildPolicies().every((p) => Number.isInteger(p.days) && p.days > 0));
  },
  "retention windows honour env overrides and ignore invalid ones": () => {
    const policies = buildPolicies({ RETENTION_ALERT_DELIVERIES_DAYS: "7", RETENTION_AGENT_RUNS_DAYS: "-1" });
    assert.equal(policies.find((p) => p.table === "alert_deliveries").days, 7);
    assert.equal(policies.find((p) => p.table === "agent_runs").days, 90);
  },
  "recovery_requests only purges terminal rows": () => {
    assert.match(buildPolicies().find((p) => p.table === "recovery_requests").extraWhere, /confirmed.*failed.*stale/);
  },
  "invalid PURGE_BATCH_SIZE exits 1": () => assert.equal(run(["--dry-run"], { PURGE_BATCH_SIZE: "5" }).status, 1),
  "execute without DATABASE_URL exits 1": () => assert.equal(run(["--execute"]).status, 1),
  "--allow-no-db permits a skip": () => assert.equal(run(["--execute", "--allow-no-db"]).status, 0),
  "dry-run without a database reports policies and exits 0": () => {
    const result = run(["--dry-run"]);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /alert_deliveries/);
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { fn(); console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`not ok - ${name}\n  ${e.message}`); }
}
process.exit(failed ? 1 : 0);
