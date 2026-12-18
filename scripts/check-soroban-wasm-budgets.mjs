#!/usr/bin/env node
/**
 * Check that every optimized Soroban contract WASM stays within its size budget.
 *
 * Usage (repo root):
 *   node scripts/check-soroban-wasm-budgets.mjs            # check already-built WASM
 *   node scripts/check-soroban-wasm-budgets.mjs --build    # run `stellar contract build` first
 *
 * WASM files are looked up in soroban/target/wasm32v1-none/release (what
 * `stellar contract build` produces) and, as a fallback,
 * soroban/target/wasm32-unknown-unknown/release. Set SOROBAN_WASM_DIR to use
 * another directory (for example a CARGO_TARGET_DIR).
 *
 * Budgets are in KiB (1024 bytes). The default for every contract is the
 * documented 40 KiB internal budget (see scripts/build-soroban.sh), which sits
 * well under Soroban's on-chain contract size limit. Override all of them
 * with MAX_WASM_KB, or one of them with e.g. MAX_WASM_KB_POLICY=44.
 *
 * A contract whose Cargo.toml does not declare `crate-type = ["cdylib", ...]`
 * produces no WASM; it is reported as skipped (with a warning) rather than
 * failing, and is checked automatically once the crate builds a WASM.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOROBAN_DIR = join(ROOT, "soroban");
const DEFAULT_BUDGET_KB = Number(process.env.MAX_WASM_KB ?? 40);

/** Contract directory → WASM file name (crate name with `-` → `_`). */
const CONTRACTS = {
  "risk-registry": "cryptara_risk_registry.wasm",
  policy: "cryptara_policy.wasm",
  vault: "cryptara_vault.wasm",
  "audit-registry": "cryptara_audit_registry.wasm",
  governance: "cryptara_governance.wasm",
};

function budgetFor(contract) {
  const key = `MAX_WASM_KB_${contract.replace(/-/g, "_").toUpperCase()}`;
  return Number(process.env[key] ?? DEFAULT_BUDGET_KB);
}

function buildsWasm(contract) {
  const manifest = join(SOROBAN_DIR, "contracts", contract, "Cargo.toml");
  return existsSync(manifest) && /crate-type\s*=\s*\[[^\]]*"cdylib"/.test(readFileSync(manifest, "utf8"));
}

function wasmDirs() {
  if (process.env.SOROBAN_WASM_DIR) return [process.env.SOROBAN_WASM_DIR];
  return [
    join(SOROBAN_DIR, "target", "wasm32v1-none", "release"),
    join(SOROBAN_DIR, "target", "wasm32-unknown-unknown", "release"),
  ];
}

if (process.argv.includes("--build")) {
  console.log("==> stellar contract build --manifest-path soroban/Cargo.toml");
  const result = spawnSync("stellar", ["contract", "build", "--manifest-path", join(SOROBAN_DIR, "Cargo.toml")], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    console.error("stellar contract build failed (is stellar-cli installed and new enough for the pinned soroban-sdk?)");
    process.exit(result.status ?? 1);
  }
}

const rows = [];
let failed = false;
for (const [contract, file] of Object.entries(CONTRACTS)) {
  const budgetKb = budgetFor(contract);
  if (!buildsWasm(contract)) {
    console.warn(`warning: soroban/contracts/${contract}/Cargo.toml has no crate-type "cdylib", so no WASM is built; skipping.`);
    rows.push({ contract, file, sizeKb: undefined, budgetKb, ok: true, skipped: true, note: "skipped: no cdylib crate-type" });
    continue;
  }
  const path = wasmDirs().map((dir) => join(dir, file)).find((candidate) => existsSync(candidate));
  if (!path) {
    failed = true;
    rows.push({ contract, file, sizeKb: undefined, budgetKb, ok: false, note: "missing (build first)" });
    continue;
  }
  const bytes = statSync(path).size;
  const sizeKb = bytes / 1024;
  const ok = sizeKb <= budgetKb;
  if (!ok) failed = true;
  rows.push({ contract, file, bytes, sizeKb, budgetKb, ok, note: ok ? "" : "over budget" });
}

console.log(`${"CONTRACT".padEnd(16)} ${"SIZE (KiB)".padStart(11)} ${"BUDGET (KiB)".padStart(13)}  STATUS`);
for (const r of rows) {
  const size = r.sizeKb === undefined ? "—" : r.sizeKb.toFixed(1);
  const status = r.skipped ? r.note : r.ok ? "ok" : `FAIL ${r.note}`;
  console.log(`${r.contract.padEnd(16)} ${size.padStart(11)} ${String(r.budgetKb).padStart(13)}  ${status}`);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const md = [
    "### Soroban WASM size budgets",
    "",
    "| Contract | Size (KiB) | Budget (KiB) | |",
    "| --- | ---: | ---: | --- |",
    ...rows.map((r) => `| ${r.contract} | ${r.sizeKb === undefined ? "—" : r.sizeKb.toFixed(1)} | ${r.budgetKb} | ${r.skipped ? `⚠️ ${r.note}` : r.ok ? "✅" : `❌ ${r.note}`} |`),
    "",
  ].join("\n");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
}

if (failed) {
  console.error("\nSoroban WASM size budget check FAILED.");
  process.exit(1);
}
console.log("\nAll Soroban WASM artifacts are within budget.");
