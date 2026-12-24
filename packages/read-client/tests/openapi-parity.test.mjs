import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createReadClient } from '../dist/client.js';
import {
  text, number, boolean, record, array, optional, nullable, literal, oneOf, shape,
} from '../dist/validation.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const openapiPath = join(__dirname, '..', '..', '..', 'docs', 'openapi', 'v1', 'openapi.json');
const fixture = (name) => JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8'));
const spec = JSON.parse(readFileSync(openapiPath, 'utf8'));

function resolveRef(ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return null;
  let node = spec;
  for (const part of ref.slice(2).split('/')) {
    if (node && typeof node === 'object' && part in node) node = node[part];
    else return null;
  }
  return node;
}

function resolveSchema(schema, seen = new Set()) {
  if (!schema || typeof schema !== 'object') return {};
  if (schema.$ref) {
    if (seen.has(schema.$ref)) return {};
    const resolved = resolveRef(schema.$ref);
    return resolved ? resolveSchema(resolved, new Set([...seen, schema.$ref])) : {};
  }
  return schema;
}

/** Generates a deterministic example value from an OpenAPI schema. */
function generate(schema, seen = new Set()) {
  const resolved = resolveSchema(schema, seen);
  if (Array.isArray(resolved.allOf)) {
    const merged = {};
    for (const part of resolved.allOf) {
      const value = generate(part, seen);
      if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(merged, value);
    }
    if (resolved.properties || resolved.type === 'object') {
      Object.assign(merged, generate({ ...resolved, allOf: undefined }, seen));
    }
    return merged;
  }
  if (Array.isArray(resolved.oneOf) && resolved.oneOf.length > 0) return generate(resolved.oneOf[0], seen);
  if (Array.isArray(resolved.anyOf) && resolved.anyOf.length > 0) return generate(resolved.anyOf[0], seen);
  if (Array.isArray(resolved.enum) && resolved.enum.length > 0) return resolved.enum[0];
  if (Array.isArray(resolved.examples) && resolved.examples.length > 0) return resolved.examples[0];
  if ('example' in resolved) return resolved.example;
  if ('default' in resolved) return resolved.default;
  const type = Array.isArray(resolved.type) ? resolved.type.find((t) => t !== 'null') : resolved.type;
  if (type === 'string') return resolved.format === 'date-time' ? '2026-09-12T00:00:00.000Z' : 'string';
  if (type === 'number' || type === 'integer') return 1;
  if (type === 'boolean') return true;
  if (type === 'null') return null;
  if (type === 'array') return resolved.items ? [generate(resolved.items, seen)] : [];
  if (type === 'object' || resolved.properties) {
    const out = {};
    for (const key of resolved.required ?? []) {
      if (resolved.properties && key in resolved.properties) {
        out[key] = generate(resolved.properties[key], seen);
      }
    }
    return out;
  }
  return {};
}

/** Merges a fixture (authoritative for read-client fields) over an OpenAPI-generated example. */
function merge(seed, generated) {
  if (seed === undefined) return generated;
  if (seed === null || typeof seed !== 'object' || Array.isArray(seed)) return seed;
  if (generated === null || typeof generated !== 'object' || Array.isArray(generated)) {
    return { ...seed };
  }
  const out = { ...generated };
  for (const [key, value] of Object.entries(seed)) {
    out[key] = key in generated && value && typeof value === 'object' && !Array.isArray(value)
      ? merge(value, generated[key])
      : value;
  }
  return out;
}

function validateOpenApi(value, schema, path = '$') {
  const resolved = resolveSchema(schema);
  const errors = [];
  if (!resolved || typeof resolved !== 'object') return errors;
  if (Array.isArray(resolved.allOf)) {
    for (const [index, part] of resolved.allOf.entries()) {
      errors.push(...validateOpenApi(value, part, `${path}<allOf:${index}>`));
    }
  }
  const types = Array.isArray(resolved.type) ? resolved.type : resolved.type ? [resolved.type] : [];
  if (types.length > 0) {
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    const matches = types.some((t) => {
      if (t === 'integer') return typeof value === 'number' && Number.isInteger(value);
      if (t === 'number') return typeof value === 'number' && Number.isFinite(value);
      if (t === 'null') return value === null;
      return t === actual;
    });
    if (!matches) {
      errors.push(`${path}: expected ${types.join('|')}, got ${actual}`);
      return errors;
    }
  }
  if (Array.isArray(resolved.enum) && !resolved.enum.some((v) => JSON.stringify(v) === JSON.stringify(value))) {
    errors.push(`${path}: value ${JSON.stringify(value)} not in enum`);
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    if (Array.isArray(resolved.required)) {
      for (const key of resolved.required) {
        if (!(key in value)) errors.push(`${path}: missing required property ${key}`);
      }
    }
    if (resolved.properties) {
      for (const [key, propSchema] of Object.entries(resolved.properties)) {
        if (key in value) errors.push(...validateOpenApi(value[key], propSchema, `${path}.${key}`));
      }
    }
  }
  if (Array.isArray(value) && resolved.items) {
    value.forEach((item, index) => errors.push(...validateOpenApi(item, resolved.items, `${path}[${index}]`)));
  }
  return errors;
}

function responseSchema(path) {
  const schema = spec.paths?.[path]?.get?.responses?.['200']?.content?.['application/json']?.schema;
  assert.ok(schema, `OpenAPI spec is missing a 200 JSON response schema for ${path}`);
  return schema;
}

/** Builds a payload from the OpenAPI response schema merged with the checked-in fixture. */
function buildFixture(path, fixtureName, { transform } = {}) {
  const schema = responseSchema(path);
  const seed = fixture(fixtureName);
  let generated = generate(schema);
  if (transform) generated = transform(generated, schema);
  const payload = transform ? transform(seed, schema, generated) : merge(seed, generated);
  return { payload, schema };
}

const clients = {
  health: [fixture('health')],
  portfolio: [fixture('portfolio')],
  history: [fixture('history')],
  alerts: [fixture('alerts')],
  alertHistory: [fixture('alert-history')],
  deliveries: [fixture('deliveries')],
  watchlist: [fixture('watchlist')],
  agentRun: [fixture('agent-run')],
  registry: [fixture('registry')],
  snapshot: [fixture('snapshot')],
};

function clientFor(payload) {
  return createReadClient({
    baseUrl: 'https://example.test',
    retries: 0,
    fetch: async () => Response.json(payload),
  });
}

test('OpenAPI-generated values pass every primitive validator in validation.ts', () => {
  const str = generate({ type: 'string' });
  assert.equal(text(str), str);
  assert.throws(() => text(generate({ type: 'number' })), { name: 'CompatibilityError' });

  const num = generate({ type: 'number' });
  assert.equal(number(num), num);
  assert.throws(() => number(Number.NaN), { name: 'CompatibilityError' });
  assert.throws(() => number(Infinity), { name: 'CompatibilityError' });
  assert.throws(() => number('1'), { name: 'CompatibilityError' });

  const bool = generate({ type: 'boolean' });
  assert.equal(boolean(bool), bool);
  assert.throws(() => boolean('true'), { name: 'CompatibilityError' });

  const rec = generate({ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] });
  assert.deepEqual(record(rec), rec);
  assert.throws(() => record([]), { name: 'CompatibilityError' });
  assert.throws(() => record(null), { name: 'CompatibilityError' });

  const arr = generate({ type: 'array', items: { type: 'string' } });
  assert.deepEqual(array(text)(arr), arr);
  assert.throws(() => array(text)(['ok', 1]), { name: 'CompatibilityError' });
  assert.throws(() => array(text)('nope'), { name: 'CompatibilityError' });

  const opt = optional(text);
  assert.equal(opt(undefined), undefined);
  assert.equal(opt(str), str);
  assert.throws(() => opt(1), { name: 'CompatibilityError' });

  const nul = nullable(number);
  assert.equal(nul(null), null);
  assert.equal(nul(num), num);
  assert.throws(() => nul('x'), { name: 'CompatibilityError' });

  const litSchema = { enum: [true] };
  const lit = literal(true);
  assert.equal(lit(generate(litSchema)), true);
  assert.throws(() => lit(false), { name: 'CompatibilityError' });

  const riskLevel = resolveSchema({ $ref: '#/components/schemas/RiskLevel' });
  const sev = oneOf(riskLevel.enum);
  const generatedSeverity = generate(riskLevel);
  assert.equal(sev(generatedSeverity), generatedSeverity);
  assert.throws(() => sev('unknown'), { name: 'CompatibilityError' });

  const shapeSchema = {
    type: 'object',
    required: ['ok', 'count'],
    properties: { ok: { type: 'boolean' }, count: { type: 'integer' } },
  };
  const shaped = shape({ ok: boolean, count: number });
  const generatedShape = generate(shapeSchema);
  assert.deepEqual(shaped(generatedShape), generatedShape);
  assert.throws(() => shaped({ ok: true }), { name: 'CompatibilityError' });
});

test('OpenAPI-generated health, portfolio, alerts and watchlist fixtures validate through read-client', async () => {
  for (const [path, name] of [
    ['/health', 'health'],
    ['/portfolio', 'portfolio'],
    ['/alerts', 'alerts'],
    ['/watchlist', 'watchlist'],
    ['/history/agent-runs/{id}', 'agent-run'],
  ]) {
    const { payload, schema } = buildFixture(path, name);
    assert.deepEqual(validateOpenApi(payload, schema), [], `${name} fixture drifted from OpenAPI schema`);
    const client = clientFor(payload);
    if (name === 'health') assert.deepEqual(await client.health.get(), payload);
    else if (name === 'portfolio') assert.deepEqual(await client.portfolio.get({ walletAddress: 'GABC' }), payload);
    else if (name === 'alerts') assert.deepEqual(await client.alerts.list({ walletAddress: 'GABC' }), payload);
    else if (name === 'watchlist') assert.deepEqual(await client.watchlist.list(), payload);
    else assert.deepEqual(await client.history.agentRun('run_1'), payload);
  }
});

test('OpenAPI transaction records validate through the history validator', async () => {
  const schema = responseSchema('/history/transactions');
  const generated = generate(schema);
  assert.ok(Array.isArray(generated) && generated.length === 1);
  const [seed] = fixture('history').items;
  const item = merge(seed, generated[0]);
  // Every fixture item must also satisfy the transaction record OpenAPI item schema.
  assert.deepEqual(validateOpenApi(item, schema.items), []);
  // The generated record satisfies OpenAPI. Fill remaining read-client fields from a fixture-shaped base.
  const base = merge(fixture('history').items[0], item);
  const payload = { items: [base], total: 1, nextCursor: fixture('history').nextCursor };
  const client = clientFor(payload);
  assert.deepEqual(await client.history.transactions({ limit: 1 }), payload);
});

test('OpenAPI-generated alert history and delivery fixtures validate through read-client', async () => {
  const history = buildFixture('/alerts/alerts', 'alert-history');
  assert.deepEqual(validateOpenApi(history.payload, history.schema), []);
  const historyClient = clientFor(history.payload);
  assert.deepEqual(
    await historyClient.alerts.history({ walletAddress: history.payload.walletAddress }),
    history.payload,
  );

  const deliveries = buildFixture('/alerts/deliveries', 'deliveries');
  assert.deepEqual(validateOpenApi(deliveries.payload, deliveries.schema), []);
  assert.deepEqual(await clientFor(deliveries.payload).alerts.deliveries(), deliveries.payload);
});

test('OpenAPI registry status and snapshot fixtures validate through read-client', async () => {
  // Registry history endpoint is not modeled in OpenAPI; ensure the OpenAPI spec still
  // contains the status path referenced by the client and validate its generated payload.
  const statusSchema = responseSchema('/stellar/registry/status');
  const generatedStatus = generate(statusSchema);
  assert.equal(typeof generatedStatus, 'object');
  assert.deepEqual(validateOpenApi(generatedStatus, statusSchema), []);

  const registryFixture = fixture('registry');
  assert.deepEqual(await clientFor(registryFixture).registry.history(), registryFixture);

  const snapshot = fixture('snapshot');
  const client = clientFor(snapshot);
  assert.deepEqual(await client.snapshots.get(snapshot.snapshot.id), snapshot);
});

test('fixture payloads remain fully accepted by read-client validators', async () => {
  for (const [name, [payload]] of Object.entries(clients)) {
    const client = clientFor(payload);
    switch (name) {
      case 'health': await client.health.get(); break;
      case 'portfolio': await client.portfolio.get({ walletAddress: 'GABC' }); break;
      case 'history': await client.history.transactions(); break;
      case 'alerts': await client.alerts.list({ walletAddress: 'GABC' }); break;
      case 'alertHistory': await client.alerts.history(); break;
      case 'deliveries': await client.alerts.deliveries(); break;
      case 'watchlist': await client.watchlist.list(); break;
      case 'agentRun': await client.history.agentRun('run_1'); break;
      case 'registry': await client.registry.history(); break;
      case 'snapshot': await client.snapshots.get(payload.snapshot.id); break;
    }
  }
});
