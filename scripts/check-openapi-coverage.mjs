#!/usr/bin/env node
/**
 * Verifies that every live Next.js API route under frontend/src/app/api/
 * is documented in docs/openapi/v1/openapi.json, and that the spec is a
 * structurally valid OpenAPI 3.1 document.
 *
 * Usage: node scripts/check-openapi-coverage.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const API_DIR = join(ROOT, 'frontend', 'src', 'app', 'api');
const SPEC_PATH = join(ROOT, 'docs', 'openapi', 'v1', 'openapi.json');
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry === 'route.ts' || entry === 'route.js') out.push(full);
  }
  return out;
}

function routeFileToPath(file) {
  const rel = relative(API_DIR, file).split(sep).slice(0, -1);
  const segments = rel.map((seg) => {
    const m = seg.match(/^\[(.+)\]$/);
    return m ? `{${m[1].replace(/^\.\.\./, '')}}` : seg;
  });
  return '/api/' + segments.join('/');
}

function discoverLiveRoutes() {
  const routes = new Set();
  for (const file of walk(API_DIR)) {
    const source = readFileSync(file, 'utf8');
    const path = routeFileToPath(file);
    for (const method of HTTP_METHODS) {
      const re = new RegExp(`export\\s+(?:async\\s+)?function\\s+${method.toUpperCase()}\\b|export\\s+const\\s+${method.toUpperCase()}\\s*=`);
      if (re.test(source)) routes.add(`${method.toUpperCase()} ${path}`);
    }
  }
  return routes;
}

function normalizeSpecPath(path) {
  return path.replace(/\{[^}]+\}/g, '{}');
}

function main() {
  let spec;
  try {
    spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8'));
  } catch (err) {
    console.error(`Failed to read/parse ${SPEC_PATH}: ${err.message}`);
    process.exit(1);
  }

  const errors = [];
  if (typeof spec.openapi !== 'string' || !spec.openapi.startsWith('3.1')) {
    errors.push(`Expected OpenAPI 3.1.x, found: ${spec.openapi}`);
  }
  if (!spec.info || !spec.info.title || !spec.info.version) {
    errors.push('Missing required info.title / info.version');
  }
  if (!spec.paths || typeof spec.paths !== 'object') {
    errors.push('Missing required paths object');
  }

  const documented = new Set();
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const method of Object.keys(item ?? {})) {
      if (HTTP_METHODS.includes(method.toLowerCase())) {
        documented.add(`${method.toUpperCase()} ${normalizeSpecPath(path)}`);
      }
    }
  }

  const live = discoverLiveRoutes();
  const liveNormalized = new Set([...live].map((r) => {
    const [method, path] = r.split(' ');
    return `${method} ${normalizeSpecPath(path)}`;
  }));

  const missing = [...liveNormalized].filter((r) => !documented.has(r)).sort();
  const extra = [...documented].filter((r) => !liveNormalized.has(r)).sort();

  const covered = liveNormalized.size - missing.length;
  console.log(`OpenAPI coverage: ${covered}/${liveNormalized.size} live routes documented`);

  if (missing.length) {
    errors.push(`Undocumented live routes (${missing.length}):\n  ${missing.join('\n  ')}`);
  }
  if (extra.length) {
    errors.push(`Documented routes with no live handler (${extra.length}):\n  ${extra.join('\n  ')}`);
  }

  if (errors.length) {
    console.error('\nOpenAPI coverage check failed:');
    for (const e of errors) console.error(`- ${e}`);
    process.exit(1);
  }

  console.log('OpenAPI coverage check passed.');
}

main();
