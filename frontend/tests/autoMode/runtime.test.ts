import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockStorageHealth = vi.fn();
const mockKillSwitch = vi.fn();
const mockPolicyCommitment = vi.fn();
const mockSimulationFreshness = vi.fn();
const mockGuardrailBudget = vi.fn();

vi.mock('../../src/server/autoMode/storage', () => ({
  getDurableStorageHealth: (...args: unknown[]) => mockStorageHealth(...args),
}));

vi.mock('../../src/server/autoMode/killSwitch', () => ({
  getKillSwitchStatus: (...args: unknown[]) => mockKillSwitch(...args),
}));

vi.mock('../../src/server/autoMode/policy', () => ({
  getActivePolicyCommitment: (...args: unknown[]) => mockPolicyCommitment(...args),
}));

vi.mock('../../src/server/autoMode/simulation', () => ({
  getSimulationFreshness: (...args: unknown[]) => mockSimulationFreshness(...args),
}));

vi.mock('../../src/server/autoMode/guardrails', () => ({
  getGuardrailBudgetStatus: (...args: unknown[]) => mockGuardrailBudget(...args),
}));

import { getAutoModeActivationPrerequisites } from '../../src/server/autoMode/runtime';

const WALLET = '0x1234567890abcdef1234567890abcdef12345678';

function setAllGreen() {
  mockStorageHealth.mockResolvedValue({ healthy: true, durable: true, adapter: 'postgres' });
  mockKillSwitch.mockResolvedValue({ engaged: false });
  mockPolicyCommitment.mockResolvedValue({
    active: true,
    expired: false,
    chain: 'evm',
    agentAuthorized: true,
  });
  mockSimulationFreshness.mockResolvedValue({ fresh: true, lastRunAt: new Date().toISOString() });
  mockGuardrailBudget.mockResolvedValue({ configured: true, limits: { maxSpend: 1000 } });
}

describe('getAutoModeActivationPrerequisites', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAllGreen();
  });

  it('returns ready: true when every safety check passes', async () => {
    const result = await getAutoModeActivationPrerequisites(WALLET);
    expect(result.ready).toBe(true);
    expect(result.checks.every((c) => c.passed)).toBe(true);
  });

  it('fails when durable PostgreSQL storage is unavailable or in-memory', async () => {
    mockStorageHealth.mockResolvedValue({ healthy: false, durable: false, adapter: 'memory' });
    const result = await getAutoModeActivationPrerequisites(WALLET);
    expect(result.ready).toBe(false);
    const check = result.checks.find((c) => c.id === 'durable_policy_storage');
    expect(check?.passed).toBe(false);
  });

  it('fails when the kill-switch is engaged', async () => {
    mockKillSwitch.mockResolvedValue({ engaged: true });
    const result = await getAutoModeActivationPrerequisites(WALLET);
    expect(result.ready).toBe(false);
    const check = result.checks.find((c) => c.id === 'kill_switch');
    expect(check?.passed).toBe(false);
  });

  it('fails when the policy commitment is missing, expired, or unauthorized', async () => {
    mockPolicyCommitment.mockResolvedValue({
      active: false,
      expired: true,
      chain: 'evm',
      agentAuthorized: false,
    });
    const result = await getAutoModeActivationPrerequisites(WALLET);
    expect(result.ready).toBe(false);
    const check = result.checks.find((c) => c.id === 'policy_commitment');
    expect(check?.passed).toBe(false);
  });

  it('fails when simulation freshness is stale', async () => {
    mockSimulationFreshness.mockResolvedValue({ fresh: false, lastRunAt: null });
    const result = await getAutoModeActivationPrerequisites(WALLET);
    expect(result.ready).toBe(false);
    const check = result.checks.find((c) => c.id === 'simulation_freshness');
    expect(check?.passed).toBe(false);
  });

  it('fails when guardrail budget limits are not configured', async () => {
    mockGuardrailBudget.mockResolvedValue({ configured: false, limits: null });
    const result = await getAutoModeActivationPrerequisites(WALLET);
    expect(result.ready).toBe(false);
    const check = result.checks.find((c) => c.id === 'guardrail_budget');
    expect(check?.passed).toBe(false);
  });

  it('never returns hardcoded dependency stub strings', async () => {
    const result = await getAutoModeActivationPrerequisites(WALLET);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('dependency:#6:');
  });
});
