import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadClient, CompatibilityError, ReadClientError } from '../dist/client.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function clientFor(body, status = 200, seen = {}) {
  return createReadClient({
    baseUrl: 'https://example.test',
    retries: 0,
    fetch: async (url, init) => {
      seen.path = url.pathname;
      seen.query = url.searchParams;
      seen.method = init.method;
      return Response.json(body, { status });
    },
  });
}

// Minimal canonical envelope all insight responses must include.
function envelope(overrides = {}) {
  return {
    slug: 'storage-lifetime',
    observedAt: '2026-09-12T00:00:00.000Z',
    sourceStatus: 'live',
    confidence: 0.9,
    degradedProviders: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// queryInsight – generic catalog-typed helper
// ---------------------------------------------------------------------------
test('insights.queryInsight: URL serialization for a known slug', async () => {
  const seen = {};
  const payload = envelope({ slug: 'storage-lifetime' });
  await clientFor(payload, 200, seen).insights.queryInsight('storage-lifetime', { contractId: 'CABC', network: 'stellar-testnet' });
  assert.equal(seen.path, '/api/insights/storage-lifetime');
  assert.equal(seen.query.get('contractId'), 'CABC');
  assert.equal(seen.query.get('network'), 'stellar-testnet');
  assert.equal(seen.method, 'GET');
});

test('insights.queryInsight: URL serialization for an arbitrary slug passes through', async () => {
  const seen = {};
  const payload = envelope({ slug: 'custom-research-topic' });
  await clientFor(payload, 200, seen).insights.queryInsight('custom-research-topic', { asset: 'XLM' });
  assert.equal(seen.path, '/api/insights/custom-research-topic');
  assert.equal(seen.query.get('asset'), 'XLM');
});

test('insights.queryInsight: canonical evidence metadata is validated and preserved', async () => {
  const payload = {
    ...envelope(),
    degradedProviders: ['provider_a', 'provider_b'],
  };
  const result = await clientFor(payload).insights.queryInsight('storage-lifetime', {});
  assert.deepEqual(result.degradedProviders, ['provider_a', 'provider_b']);
});

test('insights.queryInsight: degraded-provider list is preserved when non-empty', async () => {
  const payload = envelope({ degradedProviders: ['coingecko', 'defillama'] });
  const result = await clientFor(payload).insights.queryInsight('fee-analysis', {});
  assert.equal(result.degradedProviders.length, 2);
  assert.equal(result.degradedProviders[0], 'coingecko');
});

test('insights.queryInsight: missing observedAt throws CompatibilityError', async () => {
  const broken = { ...envelope() };
  delete broken.observedAt;
  await assert.rejects(
    clientFor(broken).insights.queryInsight('storage-lifetime', {}),
    (err) => err instanceof CompatibilityError && err.message.includes('observedAt'),
  );
});

test('insights.queryInsight: missing confidence throws CompatibilityError', async () => {
  const broken = { ...envelope() };
  delete broken.confidence;
  await assert.rejects(
    clientFor(broken).insights.queryInsight('allowance-inventory', {}),
    (err) => err instanceof CompatibilityError && err.message.includes('confidence'),
  );
});

test('insights.queryInsight: unknown slug rejects before making a request', async () => {
  const c = createReadClient({
    baseUrl: 'https://example.test',
    retries: 0,
    fetch: async () => { throw new Error('should not be called'); },
  });
  await assert.rejects(
    async () => c.insights.queryInsight('../../etc/passwd', {}),
    (err) => err instanceof ReadClientError && err.kind === 'configuration',
  );
});

test('insights.queryInsight: empty slug rejects before making a request', async () => {
  const c = createReadClient({
    baseUrl: 'https://example.test',
    retries: 0,
    fetch: async () => { throw new Error('should not be called'); },
  });
  await assert.rejects(
    async () => c.insights.queryInsight('', {}),
    (err) => err instanceof ReadClientError && err.kind === 'configuration',
  );
});

// ---------------------------------------------------------------------------
// Dedicated shortcut – storageLifetime
// ---------------------------------------------------------------------------
const storageLifetimeFixture = {
  ...envelope({ slug: 'storage-lifetime' }),
  contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
  network: 'stellar-testnet',
  ttlLedgers: 50000,
  ttlSeconds: 250000,
  expiresAt: '2026-10-01T00:00:00.000Z',
  archivalRisk: 'low',
};

test('insights.storageLifetime: URL and typed fields', async () => {
  const seen = {};
  const result = await clientFor(storageLifetimeFixture, 200, seen).insights.storageLifetime({
    contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
    network: 'stellar-testnet',
  });
  assert.equal(seen.path, '/api/insights/storage-lifetime');
  assert.equal(result.ttlLedgers, 50000);
  assert.equal(result.archivalRisk, 'low');
});

// ---------------------------------------------------------------------------
// Dedicated shortcut – allowanceInventory
// ---------------------------------------------------------------------------
const allowanceFixture = {
  ...envelope({ slug: 'allowance-inventory' }),
  walletAddress: '0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18',
  chain: 'base',
  allowances: [
    { spender: '0xabcd', asset: 'USDC', isUnlimited: true, riskLevel: 'high' },
    { spender: '0xef01', asset: 'WETH', amountRaw: '1000000', isUnlimited: false },
  ],
};

test('insights.allowanceInventory: URL and unlimited flag', async () => {
  const seen = {};
  const result = await clientFor(allowanceFixture, 200, seen).insights.allowanceInventory({
    walletAddress: '0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18',
    chain: 'base',
  });
  assert.equal(seen.path, '/api/insights/allowance-inventory');
  assert.equal(result.allowances?.[0]?.isUnlimited, true);
  assert.equal(result.allowances?.[1]?.isUnlimited, false);
});

// ---------------------------------------------------------------------------
// Dedicated shortcut – liquidityDepth
// ---------------------------------------------------------------------------
const liquidityFixture = {
  ...envelope({ slug: 'liquidity-depth' }),
  asset: 'MEME',
  chain: 'base',
  depthUsd: 2450000,
  slippageBps: 30,
  pools: [
    { poolAddress: '0xpool1', liquidityUsd: 1500000, protocol: 'uniswap_v3' },
    { poolAddress: '0xpool2', liquidityUsd: 950000, protocol: 'aerodrome' },
  ],
};

test('insights.liquidityDepth: URL and pool data', async () => {
  const seen = {};
  const result = await clientFor(liquidityFixture, 200, seen).insights.liquidityDepth({ asset: 'MEME', chain: 'base' });
  assert.equal(seen.path, '/api/insights/liquidity-depth');
  assert.equal(result.depthUsd, 2450000);
  assert.equal(result.pools?.length, 2);
});

// ---------------------------------------------------------------------------
// Dedicated shortcut – issuerControl
// ---------------------------------------------------------------------------
const issuerFixture = {
  ...envelope({ slug: 'issuer-control' }),
  asset: 'USDC',
  network: 'stellar-testnet',
  issuer: 'GBBD47IF6LWK7P7MDEVSC6547CCEE7SGZ6WWOKY3DBWECHSL44JE7QBJ',
  authFlags: ['auth_required', 'auth_revocable'],
  clawbackEnabled: false,
  freezeEnabled: true,
};

test('insights.issuerControl: URL and auth flags', async () => {
  const seen = {};
  const result = await clientFor(issuerFixture, 200, seen).insights.issuerControl({ asset: 'USDC', network: 'stellar-testnet' });
  assert.equal(seen.path, '/api/insights/issuer-control');
  assert.deepEqual(result.authFlags, ['auth_required', 'auth_revocable']);
  assert.equal(result.clawbackEnabled, false);
  assert.equal(result.freezeEnabled, true);
});

// ---------------------------------------------------------------------------
// Dedicated shortcut – holderDynamics
// ---------------------------------------------------------------------------
const holderFixture = {
  ...envelope({ slug: 'holder-dynamics' }),
  asset: 'MEME',
  chain: 'ethereum',
  holderCount: 12345,
  top10Percent: 78.3,
  giniCoefficient: 0.87,
};

test('insights.holderDynamics: URL and distribution metrics', async () => {
  const seen = {};
  const result = await clientFor(holderFixture, 200, seen).insights.holderDynamics({ asset: 'MEME', chain: 'ethereum' });
  assert.equal(seen.path, '/api/insights/holder-dynamics');
  assert.equal(result.holderCount, 12345);
  assert.equal(result.top10Percent, 78.3);
});

// ---------------------------------------------------------------------------
// Dedicated shortcut – sorobanAuthFootprint
// ---------------------------------------------------------------------------
const sorobanFixture = {
  ...envelope({ slug: 'soroban-auth-footprint' }),
  contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
  network: 'stellar-testnet',
  authEntries: [{ contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4', kind: 'contract' }],
  readLedgerKeys: 3,
  writeLedgerKeys: 1,
};

test('insights.sorobanAuthFootprint: URL and footprint data', async () => {
  const seen = {};
  const result = await clientFor(sorobanFixture, 200, seen).insights.sorobanAuthFootprint({
    contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
    network: 'stellar-testnet',
  });
  assert.equal(seen.path, '/api/insights/soroban-auth-footprint');
  assert.equal(result.readLedgerKeys, 3);
  assert.equal(result.writeLedgerKeys, 1);
});

// ---------------------------------------------------------------------------
// Dedicated shortcut – feeAnalysis
// ---------------------------------------------------------------------------
const feeFixture = {
  ...envelope({ slug: 'fee-analysis' }),
  network: 'stellar-testnet',
  window: '1h',
  medianFeeStroops: 100,
  p95FeeStroops: 450,
  surgeActive: false,
  recommendation: 'base_fee_sufficient',
};

test('insights.feeAnalysis: URL and fee metrics', async () => {
  const seen = {};
  const result = await clientFor(feeFixture, 200, seen).insights.feeAnalysis({ network: 'stellar-testnet', window: '1h' });
  assert.equal(seen.path, '/api/insights/fee-analysis');
  assert.equal(result.medianFeeStroops, 100);
  assert.equal(result.surgeActive, false);
});

// ---------------------------------------------------------------------------
// proxyInspector shortcut
// ---------------------------------------------------------------------------
const proxyFixture = {
  ...envelope({ slug: 'proxy-inspector' }),
  contractAddress: '0xabcdef',
  chain: 'ethereum',
  isProxy: true,
  implementationAddress: '0x1234',
  upgradeability: 'transparent',
};

test('insights.proxyInspector: URL and proxy detection fields', async () => {
  const seen = {};
  const result = await clientFor(proxyFixture, 200, seen).insights.proxyInspector({ contractAddress: '0xabcdef', chain: 'ethereum' });
  assert.equal(seen.path, '/api/insights/proxy-inspector');
  assert.equal(result.isProxy, true);
  assert.equal(result.upgradeability, 'transparent');
});

// ---------------------------------------------------------------------------
// 401 / 403 error propagation across insight shortcuts
// ---------------------------------------------------------------------------
test('insights.storageLifetime: 401 propagates with reconnect', async () => {
  await assert.rejects(
    clientFor({ code: 'auth_required' }, 401).insights.storageLifetime({}),
    (err) => err instanceof ReadClientError && err.status === 401 && err.recoveryAction === 'reconnect',
  );
});

test('insights.allowanceInventory: 403 propagates with reconnect', async () => {
  await assert.rejects(
    clientFor({ code: 'forbidden' }, 403).insights.allowanceInventory({}),
    (err) => err instanceof ReadClientError && err.status === 403 && err.recoveryAction === 'reconnect',
  );
});

test('insights.queryInsight: 401 propagates with reconnect', async () => {
  await assert.rejects(
    clientFor({ code: 'auth_required' }, 401).insights.queryInsight('fee-analysis', {}),
    (err) => err instanceof ReadClientError && err.status === 401 && err.recoveryAction === 'reconnect',
  );
});
