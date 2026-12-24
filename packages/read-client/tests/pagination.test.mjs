import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  createReadClient, ReadClientError,
  iterateTransactions, iterateAlerts, iterateWatchlist,
} from '../dist/client.js';

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url)));
const alertHistory = fixture('alert-history');
const watchlistFixture = fixture('watchlist');
const make = (fetch, extra = {}) => createReadClient({ baseUrl: 'https://example.test', retries: 0, fetch, ...extra });

const tx = (i) => ({
  hash: `hash_${i}`, type: 'transfer', asset: 'XLM', valueUsd: i, status: 'confirmed',
  lifecycleStatus: 'confirmed', chainFamily: 'stellar', network: 'stellar-testnet',
  createdAt: '2026-09-12T00:00:00.000Z', events: [], observations: [],
  finality: { confirmations: 1, required: 1, reached: true },
});
const alert = (id) => ({ ...structuredClone(alertHistory.alerts[0]), id });
const entry = (id) => ({ ...structuredClone(watchlistFixture.entries[0]), id });

test('iterateTransactions traverses multiple pages in cursor order', async () => {
  const requested = [];
  const client = make(async (url) => {
    const cursor = url.searchParams.get('cursor');
    requested.push(cursor);
    if (!cursor) return Response.json({ items: [tx(1), tx(2)], total: 4, nextCursor: 'c1' });
    if (cursor === 'c1') return Response.json({ items: [tx(3), tx(4)], total: 4 });
    throw new Error('unexpected cursor ' + cursor);
  });
  const seen = [];
  for await (const item of client.history.iterateTransactions({ limit: 2 })) seen.push(item.hash);
  assert.deepEqual(seen, ['hash_1', 'hash_2', 'hash_3', 'hash_4']);
  assert.deepEqual(requested, [null, 'c1']);
});

test('iterateAlerts and iterateWatchlist traverse multiple pages', async () => {
  const alertCursors = [];
  const alertsClient = make(async (url) => {
    const cursor = url.searchParams.get('cursor');
    alertCursors.push(cursor);
    const page = structuredClone(alertHistory);
    if (!cursor) { page.alerts = [alert('a1')]; page.nextCursor = 'next'; }
    else { page.alerts = [alert('a2')]; }
    return Response.json(page);
  });
  const alertIds = [];
  for await (const item of alertsClient.alerts.iterateAlerts({ walletAddress: alertHistory.walletAddress })) alertIds.push(item.id);
  assert.deepEqual(alertIds, ['a1', 'a2']);
  assert.deepEqual(alertCursors, [null, 'next']);

  const watchCursors = [];
  const watchClient = make(async (url) => {
    const cursor = url.searchParams.get('cursor');
    watchCursors.push(cursor);
    if (!cursor) return Response.json({ entries: [entry('w1')], nextCursor: 'p2' });
    return Response.json({ entries: [entry('w2')], nextCursor: 'p2' });
  });
  const watchIds = [];
  for await (const item of watchClient.watchlist.iterateWatchlist()) watchIds.push(item.id);
  assert.deepEqual(watchIds, ['w1', 'w2']);
  assert.deepEqual(watchCursors, [null, 'p2']);
});

test('empty first page yields nothing with a single request', async () => {
  let calls = 0;
  const client = make(async () => {
    calls++;
    return Response.json({ items: [], total: 0 });
  });
  const items = [];
  for await (const item of client.history.iterateTransactions()) items.push(item);
  assert.deepEqual(items, []);
  assert.equal(calls, 1);
});

test('maxPages safety cap stops pagination and validates its value', async () => {
  let calls = 0;
  const client = make(async () => {
    calls++;
    return Response.json({ items: [tx(calls)], total: 100, nextCursor: `cursor_${calls}` });
  });
  const hashes = [];
  for await (const item of client.history.iterateTransactions({}, { maxPages: 2 })) hashes.push(item.hash);
  assert.deepEqual(hashes, ['hash_1', 'hash_2']);
  assert.equal(calls, 2);

  for (const maxPages of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(async () => {
      for await (const _ of client.history.iterateTransactions({}, { maxPages })) void _;
    }, ReadClientError);
  }
});

test('duplicate cursors and malformed cursors stop instead of looping forever', async () => {
  let calls = 0;
  const looping = make(async () => {
    calls++;
    return Response.json({ items: [tx(calls)], total: 100, nextCursor: 'same' });
  });
  const hashes = [];
  for await (const item of looping.history.iterateTransactions()) hashes.push(item.hash);
  assert.deepEqual(hashes, ['hash_1', 'hash_2']);
  assert.equal(calls, 2);

  calls = 0;
  const malformed = make(async () => {
    calls++;
    return Response.json({ items: [tx(calls)], total: 100, nextCursor: { bad: true } });
  });
  await assert.rejects(async () => {
    for await (const _ of malformed.history.iterateTransactions()) void _;
  }, (e) => e.kind === 'compatibility');
  assert.equal(calls, 1);

  calls = 0;
  const emptyCursor = make(async () => {
    calls++;
    return Response.json({ items: [tx(calls)], total: 100, nextCursor: '' });
  });
  for await (const _ of emptyCursor.history.iterateTransactions()) void _;
  assert.equal(calls, 1);
});

test('AbortSignal stops iteration before and during pagination', async () => {
  const ac = new AbortController();
  let calls = 0;
  const client = make(async () => {
    calls++;
    return Response.json({ items: [tx(1)], total: 10, nextCursor: `c${calls}` });
  });

  ac.abort();
  await assert.rejects(async () => {
    for await (const _ of client.history.iterateTransactions({}, { signal: ac.signal })) void _;
  }, (e) => e.name === 'AbortError');
  assert.equal(calls, 0);

  const ac2 = new AbortController();
  const seen = [];
  await assert.rejects(async () => {
    for await (const item of client.history.iterateTransactions({}, { signal: ac2.signal })) {
      seen.push(item.hash);
      ac2.abort();
    }
  }, (e) => e.name === 'AbortError');
  assert.deepEqual(seen, ['hash_1']);
  assert.equal(calls, 1);
});

test('standalone iterator exports work with a transport-bound client', async () => {
  const client = make(async (url) => {
    if (url.pathname === '/api/alerts/alerts') return Response.json(alertHistory);
    if (url.pathname === '/api/watchlist') return Response.json(watchlistFixture);
    return Response.json({ items: [tx(1)], total: 1 });
  });
  // Standalone functions take a Transport; verify they are exported and bound methods exist.
  assert.equal(typeof iterateTransactions, 'function');
  assert.equal(typeof iterateAlerts, 'function');
  assert.equal(typeof iterateWatchlist, 'function');
  assert.equal(typeof client.history.iterateTransactions, 'function');
  assert.equal(typeof client.alerts.iterateAlerts, 'function');
  assert.equal(typeof client.watchlist.iterateWatchlist, 'function');
  assert.equal((await client.alerts.iterateAlerts().next()).value.id, alertHistory.alerts[0].id);
  assert.equal((await client.watchlist.iterateWatchlist().next()).value.id, watchlistFixture.entries[0].id);
});
