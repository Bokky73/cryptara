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
// Discovery – listCandidates
// ---------------------------------------------------------------------------
const candidateFixture = {
  id: 'cand_1',
  chainFamily: 'evm',
  network: 'ethereum',
  symbol: 'MEME',
  name: 'Meme Token',
  contractAddress: '0x1234567890abcdef1234567890abcdef12345678',
  assetKey: 'ethereum:0x1234567890abcdef1234567890abcdef12345678',
  score: 72,
  verdict: 'caution',
  confidence: 0.8,
  discoveredAt: '2026-09-12T00:00:00.000Z',
  source: 'dexscreener',
};

const candidatesFixture = {
  candidates: [candidateFixture],
  total: 1,
};

test('discovery.listCandidates: runtime contract and GET transport', async () => {
  const seen = {};
  const result = await clientFor(candidatesFixture, 200, seen).discovery.listCandidates({ chainFamily: 'evm', limit: 10 });
  assert.deepEqual(result, candidatesFixture);
  assert.equal(seen.path, '/api/discovery/candidates');
  assert.equal(seen.query.get('chainFamily'), 'evm');
  assert.equal(seen.query.get('limit'), '10');
  assert.equal(seen.method, 'GET');
});

test('discovery.listCandidates: additive fields survive round-trip', async () => {
  const withExtra = { ...candidatesFixture, candidates: [{ ...candidateFixture, futureField: 'ignored-but-kept' }] };
  const result = await clientFor(withExtra).discovery.listCandidates();
  assert.equal(result.candidates[0].futureField, 'ignored-but-kept');
});

test('discovery.listCandidates: missing required field throws CompatibilityError', async () => {
  const broken = { candidates: [{ ...candidateFixture }] };
  delete broken.candidates[0].score;
  await assert.rejects(
    clientFor(broken).discovery.listCandidates(),
    (err) => err instanceof CompatibilityError && err.message.includes('score'),
  );
});

test('discovery.listCandidates: missing candidates array throws CompatibilityError', async () => {
  await assert.rejects(
    clientFor({ total: 0 }).discovery.listCandidates(),
    CompatibilityError,
  );
});

test('discovery.getCandidate: runtime contract and path encoding', async () => {
  const seen = {};
  const payload = { candidate: candidateFixture };
  const result = await clientFor(payload, 200, seen).discovery.getCandidate('cand_1');
  assert.deepEqual(result, payload);
  assert.equal(seen.path, '/api/discovery/candidates/cand_1');
});

test('discovery: 401 error propagates with reconnect recoveryAction', async () => {
  await assert.rejects(
    clientFor({ code: 'auth_required', message: 'Connect a wallet.' }, 401).discovery.listCandidates(),
    (err) => err instanceof ReadClientError && err.status === 401 && err.recoveryAction === 'reconnect',
  );
});

test('discovery: 403 error propagates with reconnect recoveryAction', async () => {
  await assert.rejects(
    clientFor({ code: 'forbidden' }, 403).discovery.listCandidates(),
    (err) => err instanceof ReadClientError && err.status === 403 && err.recoveryAction === 'reconnect',
  );
});

// ---------------------------------------------------------------------------
// Governance – listPendingProposals
// ---------------------------------------------------------------------------
const proposalFixture = {
  id: 'prop_1',
  contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
  network: 'stellar-testnet',
  title: 'Upgrade fee schedule',
  proposer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  status: 'pending',
  votesFor: 1200,
  votesAgainst: 300,
  quorum: 1000,
  createdAt: '2026-09-12T00:00:00.000Z',
};

const pendingProposalsFixture = {
  proposals: [proposalFixture],
  total: 1,
};

test('governance.listPendingProposals: runtime contract and GET transport', async () => {
  const seen = {};
  const result = await clientFor(pendingProposalsFixture, 200, seen).governance.listPendingProposals({ network: 'stellar-testnet' });
  assert.deepEqual(result, pendingProposalsFixture);
  assert.equal(seen.path, '/api/stellar/governance/pending');
  assert.equal(seen.query.get('network'), 'stellar-testnet');
  assert.equal(seen.method, 'GET');
});

test('governance.listPendingProposals: missing required field throws CompatibilityError', async () => {
  const broken = { proposals: [{ ...proposalFixture }] };
  delete broken.proposals[0].votesFor;
  await assert.rejects(
    clientFor(broken).governance.listPendingProposals(),
    (err) => err instanceof CompatibilityError && err.message.includes('votesFor'),
  );
});

test('governance.listPendingProposals: empty proposals array is valid', async () => {
  const result = await clientFor({ proposals: [] }).governance.listPendingProposals();
  assert.equal(result.proposals.length, 0);
});

// ---------------------------------------------------------------------------
// Governance – getGovernanceStatus
// ---------------------------------------------------------------------------
const governanceStatusFixture = {
  network: 'stellar-testnet',
  contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
  pendingCount: 2,
  lastCheckedAt: '2026-09-12T00:00:00.000Z',
  healthy: true,
};

test('governance.getGovernanceStatus: runtime contract and GET transport', async () => {
  const seen = {};
  const result = await clientFor(governanceStatusFixture, 200, seen).governance.getGovernanceStatus({ network: 'stellar-testnet' });
  assert.deepEqual(result, governanceStatusFixture);
  assert.equal(seen.path, '/api/stellar/governance/status');
  assert.equal(seen.query.get('network'), 'stellar-testnet');
});

test('governance.getGovernanceStatus: missing healthy field throws CompatibilityError', async () => {
  const broken = { ...governanceStatusFixture };
  delete broken.healthy;
  await assert.rejects(
    clientFor(broken).governance.getGovernanceStatus(),
    (err) => err instanceof CompatibilityError && err.message.includes('healthy'),
  );
});

test('governance: 401 error propagates with reconnect recoveryAction', async () => {
  await assert.rejects(
    clientFor({ code: 'auth_required' }, 401).governance.listPendingProposals(),
    (err) => err instanceof ReadClientError && err.status === 401 && err.recoveryAction === 'reconnect',
  );
});

test('governance: 403 error propagates with reconnect recoveryAction', async () => {
  await assert.rejects(
    clientFor({ code: 'forbidden' }, 403).governance.getGovernanceStatus(),
    (err) => err instanceof ReadClientError && err.status === 403 && err.recoveryAction === 'reconnect',
  );
});
