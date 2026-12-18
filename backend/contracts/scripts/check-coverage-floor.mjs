#!/usr/bin/env node
/**
 * Fail when Solidity coverage drops below the floor.
 *
 * Reads coverage/coverage-summary.json written by `npm run coverage`
 * (solidity-coverage with the `json-summary` reporter, see .solcover.js).
 *
 * Usage (from backend/contracts):
 *   npm run coverage && npm run coverage:check
 *
 * Floors default to 90% and can be overridden per metric:
 *   COVERAGE_MIN_STATEMENTS=92 COVERAGE_MIN_BRANCHES=90 npm run coverage:check
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SUMMARY = join(ROOT, "coverage", "coverage-summary.json");

const floors = {
  statements: Number(process.env.COVERAGE_MIN_STATEMENTS ?? 90),
  branches: Number(process.env.COVERAGE_MIN_BRANCHES ?? 90),
  functions: Number(process.env.COVERAGE_MIN_FUNCTIONS ?? 0),
  lines: Number(process.env.COVERAGE_MIN_LINES ?? 0),
};

if (!existsSync(SUMMARY)) {
  console.error(`Missing ${SUMMARY}. Run \`npm run coverage\` first (needs the json-summary reporter from .solcover.js).`);
  process.exit(1);
}

const total = JSON.parse(readFileSync(SUMMARY, "utf8")).total;
if (!total) {
  console.error(`${SUMMARY} has no "total" entry.`);
  process.exit(1);
}

const rows = [];
let failed = false;
for (const [metric, floor] of Object.entries(floors)) {
  const pct = Number(total[metric]?.pct ?? 0);
  const ok = pct >= floor;
  if (!ok) failed = true;
  rows.push({ metric, pct, floor, ok });
}

console.log("Solidity coverage vs floor");
for (const r of rows) {
  console.log(`  ${r.ok ? "ok  " : "FAIL"} ${r.metric.padEnd(10)} ${r.pct.toFixed(2).padStart(6)}%  (floor ${r.floor}%)`);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const md = [
    "### Solidity coverage",
    "",
    "| Metric | Coverage | Floor | |",
    "| --- | ---: | ---: | --- |",
    ...rows.map((r) => `| ${r.metric} | ${r.pct.toFixed(2)}% | ${r.floor}% | ${r.ok ? "✅" : "❌"} |`),
    "",
  ].join("\n");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
}

if (failed) {
  console.error("\nSolidity coverage is below the floor. Add tests for the uncovered paths.");
  process.exit(1);
}
console.log("\nSolidity coverage floor met.");
