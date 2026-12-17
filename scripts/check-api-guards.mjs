#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const API_ROOT = new URL("../frontend/src/app/api", import.meta.url).pathname;

function walkRoutes(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkRoutes(fullPath));
    } else if (entry.name === "route.ts") {
      results.push(fullPath);
    }
  }
  return results.sort();
}

const routes = walkRoutes(API_ROOT);
const missingRateLimit = [];
const missingErrorHandling = [];

for (const file of routes) {
  const source = readFileSync(file, "utf8");
  const rel = relative(process.cwd(), file);

  const hasRateLimit =
    /checkRateLimit(?:Profile|Async)?\s*\(/.test(source) ||
    /rateLimit\s*:/.test(source);

  if (!hasRateLimit) {
    missingRateLimit.push(rel);
  }

  const hasHandlerOrErrorEnvelope =
    /withApiHandler/.test(source) ||
    /jsonError\s*\(/.test(source) ||
    /NextResponse\.json\s*\(/.test(source);

  if (!hasHandlerOrErrorEnvelope) {
    missingErrorHandling.push(rel);
  }
}

if (missingRateLimit.length > 0 || missingErrorHandling.length > 0) {
  if (missingRateLimit.length > 0) {
    console.error(`Routes missing rate limiting (${missingRateLimit.length}):\n  ${missingRateLimit.join("\n  ")}`);
  }
  if (missingErrorHandling.length > 0) {
    console.error(`Routes missing error-envelope wrappers (${missingErrorHandling.length}):\n  ${missingErrorHandling.join("\n  ")}`);
  }
  process.exit(1);
}

console.log(`API guard check passed (${routes.length}/${routes.length} routes enforce rate limiting and response envelopes).`);
