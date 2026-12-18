#!/usr/bin/env node
/**
 * Verifies that every live Next.js API route under frontend/src/app/api/
 * is documented in docs/openapi/v1/openapi.json, and that the spec is a
 * structurally valid OpenAPI 3.1 document.
 *
 * Usage:
 *   node scripts/check-openapi-coverage.mjs                 # coverage check (exit 1 on gaps)
 *   node scripts/check-openapi-coverage.mjs --write-report  # regenerate docs/openapi/ROUTE_COVERAGE.md
 *   node scripts/check-openapi-coverage.mjs --check-report  # exit 1 if ROUTE_COVERAGE.md is stale
 *
 * Spec paths are resolved against the first relative `servers[].url`
 * (`/api`), so `/agent/analyze` in the spec matches the live route
 * `/api/agent/analyze`.
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const API_DIR = join(ROOT, 'frontend', 'src', 'app', 'api');
const SPEC_PATH = join(ROOT, 'docs', 'openapi', 'v1', 'openapi.json');
const REPORT_PATH = join(ROOT, 'docs', 'openapi', 'ROUTE_COVERAGE.md');
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry === 'route.ts' || entry === 'route.js') out.push(full);
  }
  return out.sort();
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

/** The base path every spec path is relative to, e.g. `/api`. */
function specBasePath(spec) {
  const server = (spec.servers ?? []).find((s) => typeof s?.url === 'string' && s.url.startsWith('/'));
  return server ? server.url.replace(/\/+$/, '') : '';
}

/** Map of `METHOD /api/normalized/{}` to the operation's operationId. */
function documentedOperations(spec) {
  const base = specBasePath(spec);
  const documented = new Map();
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    const fullPath = path.startsWith(`${base}/`) ? path : `${base}${path}`;
    for (const [method, operation] of Object.entries(item ?? {})) {
      if (HTTP_METHODS.includes(method.toLowerCase())) {
        documented.set(`${method.toUpperCase()} ${normalizeSpecPath(fullPath)}`, operation?.operationId ?? '');
      }
    }
  }
  return documented;
}

// ---------------------------------------------------------------------------
// Route coverage report (--write-report / --check-report)
// ---------------------------------------------------------------------------

const DOMAINS = [
  ['Core', ['agent', 'agents', 'scan', 'portfolio', 'history', 'rules', 'snapshots', 'transactions', 'execute', 'auto-mode']],
  ['Wallet/Auth', ['wallet-session', 'wallet-privacy']],
  ['Recovery', ['recovery']],
  ['Alerts', ['alerts']],
  ['Watchlist', ['watchlist']],
  ['Stellar', ['stellar']],
  ['x402', ['x402']],
  ['Discovery', ['discovery']],
  ['Insights', ['insights']],
  ['Operations', ['cron', 'ops', 'health', 'dev']],
];

function domainFor(path) {
  const first = path.split('/')[2] ?? '';
  for (const [name, prefixes] of DOMAINS) if (prefixes.includes(first)) return name;
  return 'Other';
}

/** Best-effort, file-level description of how a route is authorized. */
function detectAuth(source) {
  const parts = [];
  if (/\brunCronJob\(|\bverifyCronAuthorization\(/.test(source)) parts.push('Cron bearer (`CRON_SECRET`)');
  if (/\bwithX402\(/.test(source)) parts.push('x402 payment');
  if (/requireWalletSession\s*:\s*true|\brequireWalletSession\(/.test(source)) parts.push('Wallet session');
  else if (/\brouteGuard\(/.test(source)) parts.push('`routeGuard`');
  else if (/\bauth\s*:\s*true\b/.test(source)) parts.push('Auth required');
  const capability = source.match(/AUTHZ_CAPABILITY\s*=\s*["'`]([^"'`]+)["'`]/);
  if (capability) parts.push(`\`${capability[1]}\``);
  return parts.length ? parts.join(', ') : 'Public';
}

/** Best-effort, file-level description of the route's rate limit(s). */
function detectRateLimit(source) {
  const limits = new Set();
  for (const m of source.matchAll(/rateLimit\s*:\s*["'`]([\w:-]+)["'`]/g)) limits.add(`profile \`${m[1]}\``);
  for (const m of source.matchAll(/rateLimitProfiles\.(\w+)/g)) limits.add(`profile \`${m[1]}\``);
  for (const m of source.matchAll(/namespace\s*:\s*["'`]([^"'`]+)["'`]\s*,\s*limit\s*:\s*(\d+)\s*,\s*windowMs\s*:\s*([\d_]+)/g)) {
    const windowSeconds = Number(m[3].replace(/_/g, '')) / 1000;
    limits.add(`\`${m[1]}\` ${m[2]}/${windowSeconds}s`);
  }
  return limits.size ? [...limits].join(', ') : '—';
}

function buildRouteTable(spec) {
  const documented = documentedOperations(spec);
  const rows = [];
  for (const file of walk(API_DIR)) {
    const source = readFileSync(file, 'utf8');
    const path = routeFileToPath(file);
    const routeFile = relative(API_DIR, file).split(sep).join('/');
    for (const method of HTTP_METHODS) {
      const re = new RegExp(`export\\s+(?:async\\s+)?function\\s+${method.toUpperCase()}\\b|export\\s+const\\s+${method.toUpperCase()}\\s*=`);
      if (!re.test(source)) continue;
      const key = `${method.toUpperCase()} ${normalizeSpecPath(path)}`;
      rows.push({
        domain: domainFor(path),
        method: method.toUpperCase(),
        path,
        routeFile,
        operationId: documented.has(key) ? documented.get(key) || '(no operationId)' : undefined,
        auth: detectAuth(source),
        rateLimit: detectRateLimit(source),
      });
    }
  }
  return rows;
}

function renderReport(spec) {
  const rows = buildRouteTable(spec);
  const documentedCount = rows.filter((r) => r.operationId !== undefined).length;
  const liveKeys = new Set(rows.map((r) => `${r.method} ${normalizeSpecPath(r.path)}`));
  const stale = [...documentedOperations(spec).keys()].filter((k) => !liveKeys.has(k)).sort();
  const order = [...DOMAINS.map(([name]) => name), 'Other'];
  const lines = [
    '# Route coverage',
    '',
    '<!-- Generated by `node scripts/check-openapi-coverage.mjs --write-report`. Do not edit by hand. -->',
    '',
    'Every HTTP route under `frontend/src/app/api/**/route.ts`, grouped by domain, with',
    'its OpenAPI `operationId` in [`v1/openapi.json`](v1/openapi.json), how it is',
    'authorized, and its rate limit.',
    '',
    'Regenerate after adding, removing or changing a route:',
    '',
    '```bash',
    'node scripts/check-openapi-coverage.mjs --write-report',
    '```',
    '',
    'CI runs `node scripts/check-openapi-coverage.mjs --check-report`, which fails when',
    'this file is out of date.',
    '',
    '## Summary',
    '',
    `- Live route/method pairs: **${rows.length}**`,
    `- Documented in OpenAPI: **${documentedCount}/${rows.length}**`,
    `- Documented in OpenAPI with no live handler: **${stale.length}**`,
    '',
    '| Domain | Routes | Documented |',
    '| --- | ---: | ---: |',
  ];
  for (const domain of order) {
    const inDomain = rows.filter((r) => r.domain === domain);
    if (!inDomain.length) continue;
    lines.push(`| ${domain} | ${inDomain.length} | ${inDomain.filter((r) => r.operationId !== undefined).length} |`);
  }
  lines.push(
    '',
    '## Column notes',
    '',
    '- **Path** is the canonical `/api` path. `frontend/next.config.ts` also rewrites `/api/v1/:path*` to `/api/:path*`.',
    '- **operationId** is `—` when the route is not in the spec yet.',
    '- **AuthZ** and **Rate limit** are read from the route file (`withApiHandler` `auth`/`rateLimit`, `routeGuard`, `AUTHZ_CAPABILITY`, `checkRateLimit`, `runCronJob`, `withX402`). They describe the whole file, not each method; `Public` means none of those markers was found, so check the handler before relying on it. Named profiles are defined in `frontend/src/server/security/rateLimit.ts`.',
  );
  for (const domain of order) {
    const inDomain = rows.filter((r) => r.domain === domain);
    if (!inDomain.length) continue;
    lines.push('', `## ${domain}`, '', '| Method | Path | Route file | operationId | AuthZ | Rate limit |', '| --- | --- | --- | --- | --- | --- |');
    for (const r of inDomain) {
      lines.push(`| ${r.method} | \`${r.path}\` | \`${r.routeFile}\` | ${r.operationId ? `\`${r.operationId}\`` : '—'} | ${r.auth} | ${r.rateLimit} |`);
    }
  }
  if (stale.length) {
    lines.push('', '## Documented without a live handler', '', ...stale.map((k) => `- \`${k}\``));
  }
  return `${lines.join('\n')}\n`;
}

function readSpec() {
  try {
    return JSON.parse(readFileSync(SPEC_PATH, 'utf8'));
  } catch (err) {
    console.error(`Failed to read/parse ${SPEC_PATH}: ${err.message}`);
    process.exit(1);
  }
}

function reportMode(mode) {
  const report = renderReport(readSpec());
  if (mode === 'write') {
    writeFileSync(REPORT_PATH, report);
    console.log(`Wrote ${relative(ROOT, REPORT_PATH)}`);
    return;
  }
  let current = '';
  try {
    current = readFileSync(REPORT_PATH, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    // missing file is reported as stale below
  }
  if (current !== report) {
    console.error(`${relative(ROOT, REPORT_PATH)} is out of date. Run: node scripts/check-openapi-coverage.mjs --write-report`);
    process.exit(1);
  }
  console.log(`${relative(ROOT, REPORT_PATH)} is up to date.`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--write-report')) return reportMode('write');
  if (args.includes('--check-report')) return reportMode('check');

  const spec = readSpec();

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

  const documented = new Set(documentedOperations(spec).keys());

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
