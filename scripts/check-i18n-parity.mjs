#!/usr/bin/env node
/**
 * i18n parity checker.
 *
 * Verifies:
 *  1. Exact key parity between en.json and tr.json.
 *  2. Interpolation placeholder parity ({count}, {asset}, ...) for every key.
 *  3. Every key referenced by t("...") / getServerMessages usage exists in en.json.
 *  4. No dangling unused keys in en.json.
 *
 * Exits 0 when clean, 1 otherwise.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const messagesDir = join(repoRoot, "frontend", "src", "i18n", "messages");
const srcDir = join(repoRoot, "frontend", "src");

const enPath = join(messagesDir, "en.json");
const trPath = join(messagesDir, "tr.json");

function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      flatten(v, key, out);
    } else {
      out[key] = v;
    }
  }
  return out;
}

function placeholders(value) {
  if (typeof value !== "string") return [];
  const found = new Set();
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  let m;
  while ((m = re.exec(value)) !== null) found.add(m[1]);
  return [...found].sort();
}

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "node_modules" || entry === ".next") continue;
      walk(full, files);
    } else if (/\.(tsx?|jsx?)$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

const en = flatten(JSON.parse(readFileSync(enPath, "utf8")));
const tr = flatten(JSON.parse(readFileSync(trPath, "utf8")));

const errors = [];

const enKeys = new Set(Object.keys(en));
const trKeys = new Set(Object.keys(tr));

for (const k of enKeys) {
  if (!trKeys.has(k)) errors.push(`Missing key in tr.json: ${k}`);
}
for (const k of trKeys) {
  if (!enKeys.has(k)) errors.push(`Extra key in tr.json (not in en.json): ${k}`);
}

for (const k of enKeys) {
  if (!trKeys.has(k)) continue;
  const a = placeholders(en[k]).join(",");
  const b = placeholders(tr[k]).join(",");
  if (a !== b) {
    errors.push(
      `Placeholder mismatch for "${k}": en=[${a}] tr=[${b}]`
    );
  }
}

// Collect referenced keys from t("...") calls across frontend/src.
const referenced = new Set();
const tCallRe = /\bt\(\s*["'`]([^"'`]+)["'`]/g;
for (const file of walk(srcDir)) {
  const content = readFileSync(file, "utf8");
  let m;
  while ((m = tCallRe.exec(content)) !== null) {
    referenced.add(m[1]);
  }
}

for (const key of referenced) {
  if (!enKeys.has(key)) {
    errors.push(`Referenced key missing from en.json: ${key}`);
  }
}

for (const key of enKeys) {
  if (!referenced.has(key)) {
    errors.push(`Dangling unused key in en.json: ${key}`);
  }
}

if (errors.length > 0) {
  console.error(`i18n parity check failed with ${errors.length} issue(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(
  `i18n parity check passed: ${enKeys.size} keys, ${referenced.size} referenced.`
);
