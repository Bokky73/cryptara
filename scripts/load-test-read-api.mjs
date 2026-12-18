#!/usr/bin/env node

/**
 * Load test for read-heavy endpoints: /api/scan/token, /api/portfolio and
 * representative /api/insights/* routes, plus a 429 + Retry-After burst check.
 * Latency quantiles and error rate are compared with docs/performance/load-baselines.json.
 *
 * Usage:
 *   node scripts/load-test-read-api.mjs [concurrency] [requestsPerProfile] [baseUrl] [--dry-run]
 *
 * --dry-run validates the baseline file and prints the plan without sending requests.
 * Exits non-zero when any P50/P95/P99 or error-rate threshold is exceeded, or when the burst
 * does not produce a 429 with Retry-After.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const positional = args.filter((arg) => !arg.startsWith("--"));
const CONCURRENCY = parseInt(positional[0], 10) || 5;
const TOTAL = parseInt(positional[1], 10) || 50;
const BASE_URL = (positional[2] || "http://localhost:3000").replace(/\/$/, "");
const TIMEOUT_MS = 30_000;

const baselines = JSON.parse(readFileSync(fileURLToPath(new URL("../docs/performance/load-baselines.json", import.meta.url)), "utf8"));

const EVM_WALLET = "0x0000000000000000000000000000000000000001";
const bodies = {
  "scan-token": { query: "0x0000000000000000000000000000000000000002", chain: "base" },
  "insights-network-congestion": { network: "ethereum" },
  "insights-rpc-consistency": { network: "ethereum" },
};

function buildRequest(name, profile) {
  if (profile.method === "GET") {
    return [`${BASE_URL}${profile.path}?walletAddress=${EVM_WALLET}&chain=ethereum`, { method: "GET" }];
  }
  return [`${BASE_URL}${profile.path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(bodies[name] ?? {}) }];
}

export function quantile(sorted, q) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
}

async function timed(url, init) {
  const started = performance.now();
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    await response.arrayBuffer();
    return { ms: performance.now() - started, status: response.status, response };
  } catch {
    return { ms: performance.now() - started, status: 0 };
  }
}

async function runProfile(name, profile) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next++ < TOTAL) results.push(await timed(...buildRequest(name, profile)));
  }));
  // 429 is rate limiting working as designed, not a server error; 4xx validation rejections still count as served.
  const errors = results.filter((r) => r.status === 0 || r.status >= 500).length;
  const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
  return { name, requests: results.length, p50Ms: quantile(sorted, 0.5), p95Ms: quantile(sorted, 0.95), p99Ms: quantile(sorted, 0.99), errorRate: errors / Math.max(1, results.length) };
}

async function runBurst(config) {
  const responses = await Promise.all(Array.from({ length: config.burstRequests }, () => timed(`${BASE_URL}${config.path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(bodies["scan-token"]) })));
  const limited = responses.filter((r) => r.status === config.expectStatus);
  const hasHeader = limited.some((r) => r.response?.headers.get(config.expectHeader));
  return { limited: limited.length, hasRetryAfter: hasHeader, ok: limited.length > 0 && hasHeader };
}

const failures = [];
const report = { baseUrl: BASE_URL, concurrency: CONCURRENCY, requestsPerProfile: TOTAL, profiles: [], burst: null };

if (dryRun) {
  for (const [name, p] of Object.entries(baselines.profiles)) console.log(`dry-run: ${name} ${p.method} ${p.path} p95<=${p.p95Ms}ms p99<=${p.p99Ms}ms errors<=${p.maxErrorRate}`);
  console.log(`dry-run: burst ${baselines.rateLimitBurst.burstRequests}x ${baselines.rateLimitBurst.path} expects ${baselines.rateLimitBurst.expectStatus}+${baselines.rateLimitBurst.expectHeader}`);
  process.exit(0);
}

for (const [name, profile] of Object.entries(baselines.profiles)) {
  const result = await runProfile(name, profile);
  report.profiles.push(result);
  for (const key of ["p50Ms", "p95Ms", "p99Ms"]) if (result[key] > profile[key]) failures.push(`${name} ${key} ${result[key].toFixed(0)}ms > ${profile[key]}ms`);
  if (result.errorRate > profile.maxErrorRate) failures.push(`${name} error rate ${result.errorRate} > ${profile.maxErrorRate}`);
}
report.burst = await runBurst(baselines.rateLimitBurst);
if (!report.burst.ok) failures.push(`burst did not return ${baselines.rateLimitBurst.expectStatus} with ${baselines.rateLimitBurst.expectHeader}`);

console.log(JSON.stringify({ ...report, failures }, null, 2));
if (failures.length) {
  console.error(`load-test-read-api: ${failures.length} threshold violation(s)\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
