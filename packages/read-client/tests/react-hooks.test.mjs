import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { QueryClient } from '@tanstack/react-query';
import { cryptaraQueryKeys as k, invalidateCryptara, CRYPTARA_STALE_TIME } from '../dist/react/index.js';

test('query keys are deterministic and case-insensitive on wallets', () => {
  assert.deepEqual(k.portfolio.wallet('0xABC', 'base'), k.portfolio.wallet(' 0xabc ', 'base'));
  assert.deepEqual(k.history.wallet('0xA', { limit: 5 }), k.history.wallet('0xa', { limit: 5, cursor: undefined }));
  assert.notDeepEqual(k.portfolio.wallet('0xa', 'base'), k.portfolio.wallet('0xa', 'ethereum'));
  assert.notDeepEqual(k.history.wallet('0xa', { limit: 5 }), k.history.wallet('0xa', { limit: 6 }));
});

test('wallet-scoped keys extend their resource root so prefix invalidation matches', async () => {
  for (const r of ['portfolio', 'history', 'alerts', 'watchlist']) {
    assert.deepEqual(k[r].wallet('0xa').slice(0, k[r].all.length), [...k[r].all]);
  }
  assert.deepEqual(k.snapshot.id('s1').slice(0, 2), [...k.snapshot.all]);
});

test('invalidating the watchlist root clears every wallet; wallet form clears only that wallet', async () => {
  const qc = new QueryClient();
  qc.setQueryData(k.watchlist.wallet('0xa'), 1);
  qc.setQueryData(k.watchlist.wallet('0xb'), 2);
  qc.setQueryData(k.alerts.wallet('0xa'), 3);
  await invalidateCryptara(qc, 'watchlist', '0xA');
  assert.equal(qc.getQueryState(k.watchlist.wallet('0xa')).isInvalidated, true);
  assert.equal(qc.getQueryState(k.watchlist.wallet('0xb')).isInvalidated, false);
  await invalidateCryptara(qc, 'watchlist');
  assert.equal(qc.getQueryState(k.watchlist.wallet('0xb')).isInvalidated, true);
  assert.equal(qc.getQueryState(k.alerts.wallet('0xa')).isInvalidated, false);
});

test('stale times are defined for every resource', () => {
  for (const v of Object.values(CRYPTARA_STALE_TIME)) assert.ok(v > 0);
});

test('root entry point does not import React (non-React consumers stay lean)', () => {
  const root = readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8');
  assert.doesNotMatch(root, /react/);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.exports['./react']);
  assert.equal(pkg.peerDependenciesMeta.react.optional, true);
  assert.equal(pkg.peerDependenciesMeta['@tanstack/react-query'].optional, true);
});
