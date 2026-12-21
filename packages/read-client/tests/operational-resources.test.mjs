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

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------
const rulesFixture = {
  walletAddress: '0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18',
  profileId: 'balanced',
  presetVersion: 1,
  maxBuyRisk: 55,
  maxTradePercent: 10,
  maxTradeValueUsd: 1000,
  maxDailyValueUsd: 5000,
  minLiquidityUsd: 25000,
  maxSingleTokenExposurePercent: 20,
  minStableReservePercent: 15,
  maxMemeExposurePercent: 5,
  maxSlippageBps: 100,
  allowedChains: ['base', 'ethereum'],
  blockedAssets: [],
  blockedCategories: [],
  autoExecute: false,
  version: 1,
};

test('rules.get: runtime contract and GET transport', async () => {
  const seen = {};
  const result = await clientFor(rulesFixture, 200, seen).rules.get({ walletAddress: rulesFixture.walletAddress });
  assert.deepEqual(result, rulesFixture);
  assert.equal(seen.path, '/api/rules');
  assert.equal(seen.query.get('walletAddress'), rulesFixture.walletAddress);
  assert.equal(seen.method, 'GET');
});

test('rules.get: additive fields survive round-trip', async () => {
  const withExtra = { ...rulesFixture, futurePolicy: { level: 'strict' } };
  const result = await clientFor(withExtra).rules.get();
  assert.deepEqual(result.futurePolicy, { level: 'strict' });
});

test('rules.get: invalid schema – missing maxBuyRisk – throws CompatibilityError', async () => {
  const broken = { ...rulesFixture };
  delete broken.maxBuyRisk;
  await assert.rejects(
    clientFor(broken).rules.get(),
    (err) => err instanceof CompatibilityError && err.message.includes('maxBuyRisk'),
  );
});

test('rules.get: 401 propagates with reconnect', async () => {
  await assert.rejects(
    clientFor({ code: 'auth_required' }, 401).rules.get(),
    (err) => err instanceof ReadClientError && err.status === 401 && err.recoveryAction === 'reconnect',
  );
});

test('rules.get: 403 propagates with reconnect', async () => {
  await assert.rejects(
    clientFor({ code: 'forbidden' }, 403).rules.get(),
    (err) => err instanceof ReadClientError && err.status === 403 && err.recoveryAction === 'reconnect',
  );
});

// ---------------------------------------------------------------------------
// AutoMode
// ---------------------------------------------------------------------------
const autoModeFixture = {
  walletAddress: '0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18',
  enabled: true,
  killSwitchActive: false,
  pendingApprovalCount: 0,
  dailySpendUsd: 120.5,
  dailyLimitUsd: 500,
};

test('autoMode.getStatus: runtime contract and GET transport', async () => {
  const seen = {};
  const result = await clientFor(autoModeFixture, 200, seen).autoMode.getStatus({ walletAddress: autoModeFixture.walletAddress });
  assert.deepEqual(result, autoModeFixture);
  assert.equal(seen.path, '/api/auto-mode');
  assert.equal(seen.query.get('walletAddress'), autoModeFixture.walletAddress);
  assert.equal(seen.method, 'GET');
});

test('autoMode.getStatus: kill-switch fields are present in payload', async () => {
  const withKillSwitch = {
    ...autoModeFixture,
    killSwitchActive: true,
    killSwitchReason: 'circuit_breaker_triggered',
    killSwitchTriggeredAt: '2026-09-12T00:00:00.000Z',
  };
  const result = await clientFor(withKillSwitch).autoMode.getStatus();
  assert.equal(result.killSwitchActive, true);
  assert.equal(result.killSwitchReason, 'circuit_breaker_triggered');
});

test('autoMode.getStatus: missing enabled field throws CompatibilityError', async () => {
  const broken = { ...autoModeFixture };
  delete broken.enabled;
  await assert.rejects(
    clientFor(broken).autoMode.getStatus(),
    (err) => err instanceof CompatibilityError && err.message.includes('enabled'),
  );
});

test('autoMode.getStatus: missing killSwitchActive field throws CompatibilityError', async () => {
  const broken = { ...autoModeFixture };
  delete broken.killSwitchActive;
  await assert.rejects(
    clientFor(broken).autoMode.getStatus(),
    (err) => err instanceof CompatibilityError && err.message.includes('killSwitchActive'),
  );
});

test('autoMode.getStatus: 401 propagates with reconnect', async () => {
  await assert.rejects(
    clientFor({ code: 'auth_required' }, 401).autoMode.getStatus(),
    (err) => err instanceof ReadClientError && err.status === 401 && err.recoveryAction === 'reconnect',
  );
});

// ---------------------------------------------------------------------------
// Recovery
// ---------------------------------------------------------------------------
const recoveryStatusFixture = {
  walletAddress: '0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18',
  inRecovery: true,
  reason: 'stale_session',
  startedAt: '2026-09-12T00:00:00.000Z',
  pendingActions: [
    { id: 'act_1', kind: 'refresh_session', status: 'pending', initiatedAt: '2026-09-12T00:00:00.000Z' },
  ],
  completedActions: [],
  progressPercent: 0,
};

test('recovery.getStatus: runtime contract and GET transport', async () => {
  const seen = {};
  const result = await clientFor(recoveryStatusFixture, 200, seen).recovery.getStatus({ walletAddress: recoveryStatusFixture.walletAddress });
  assert.deepEqual(result, recoveryStatusFixture);
  assert.equal(seen.path, '/api/recovery/status');
  assert.equal(seen.query.get('walletAddress'), recoveryStatusFixture.walletAddress);
  assert.equal(seen.method, 'GET');
});

test('recovery.getStatus: not-in-recovery state is valid', async () => {
  const idle = {
    walletAddress: recoveryStatusFixture.walletAddress,
    inRecovery: false,
    pendingActions: [],
    completedActions: [],
    progressPercent: 100,
  };
  const result = await clientFor(idle).recovery.getStatus();
  assert.equal(result.inRecovery, false);
  assert.equal(result.pendingActions.length, 0);
});

test('recovery.getStatus: missing inRecovery field throws CompatibilityError', async () => {
  const broken = { ...recoveryStatusFixture };
  delete broken.inRecovery;
  await assert.rejects(
    clientFor(broken).recovery.getStatus(),
    (err) => err instanceof CompatibilityError && err.message.includes('inRecovery'),
  );
});

test('recovery.getStatus: 401 propagates with reconnect', async () => {
  await assert.rejects(
    clientFor({ code: 'auth_required' }, 401).recovery.getStatus(),
    (err) => err instanceof ReadClientError && err.status === 401 && err.recoveryAction === 'reconnect',
  );
});

test('recovery.getStatus: 403 propagates with reconnect', async () => {
  await assert.rejects(
    clientFor({ code: 'forbidden' }, 403).recovery.getStatus(),
    (err) => err instanceof ReadClientError && err.status === 403 && err.recoveryAction === 'reconnect',
  );
});

// ---------------------------------------------------------------------------
// x402
// ---------------------------------------------------------------------------
const x402Fixture = {
  priceUsd: '$0.99',
  network: 'eip155:8453',
  asset: 'USDC',
  payTo: '0x3ED3E93047b4bCF2e6Ab0744Db08a132d0c97D7d',
  available: true,
};

test('x402.getTerms: runtime contract and GET transport', async () => {
  const seen = {};
  const result = await clientFor(x402Fixture, 200, seen).x402.getTerms();
  assert.deepEqual(result, x402Fixture);
  assert.equal(seen.path, '/api/x402/terms');
  assert.equal(seen.method, 'GET');
});

test('x402.getTerms: optional fields are preserved', async () => {
  const withOptional = {
    ...x402Fixture,
    description: 'One-time research unlock',
    validUntil: '2026-12-31T23:59:59.000Z',
    supportedAssets: ['USDC', 'EURC'],
    supportedNetworks: ['eip155:8453', 'eip155:1'],
  };
  const result = await clientFor(withOptional).x402.getTerms();
  assert.equal(result.description, 'One-time research unlock');
  assert.deepEqual(result.supportedAssets, ['USDC', 'EURC']);
});

test('x402.getTerms: missing available field throws CompatibilityError', async () => {
  const broken = { ...x402Fixture };
  delete broken.available;
  await assert.rejects(
    clientFor(broken).x402.getTerms(),
    (err) => err instanceof CompatibilityError && err.message.includes('available'),
  );
});

test('x402.getTerms: missing payTo field throws CompatibilityError', async () => {
  const broken = { ...x402Fixture };
  delete broken.payTo;
  await assert.rejects(
    clientFor(broken).x402.getTerms(),
    (err) => err instanceof CompatibilityError && err.message.includes('payTo'),
  );
});

test('x402.getTerms: 401 propagates with reconnect', async () => {
  await assert.rejects(
    clientFor({ code: 'auth_required' }, 401).x402.getTerms(),
    (err) => err instanceof ReadClientError && err.status === 401 && err.recoveryAction === 'reconnect',
  );
});

test('x402.getTerms: 403 propagates with reconnect', async () => {
  await assert.rejects(
    clientFor({ code: 'forbidden' }, 403).x402.getTerms(),
    (err) => err instanceof ReadClientError && err.status === 403 && err.recoveryAction === 'reconnect',
  );
});
