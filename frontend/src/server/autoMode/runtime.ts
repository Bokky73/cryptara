import type { AutoModeContractVerification } from "@/server/autoMode/policy";
import { getKillSwitchState, type KillSwitchScope, type KillSwitchStore } from "@/server/autoMode/sandbox/killSwitch";

export type AutoModePrerequisiteCheck = {
  id: string;
  label: string;
  passed: boolean;
  remediationUrl?: string;
};

export type AutoModeActivationPrerequisites = {
  ready: boolean;
  durablePolicyStorage: boolean;
  sharedExecutionEnforcement: boolean;
  verifiedPolicyContract: boolean;
  signedPolicyAuthorization: boolean;
  blockers: string[];
  checks: AutoModePrerequisiteCheck[];
};

function value(name: string) {
  return process.env[name]?.trim() ?? "";
}

function isTruthy(name: string) {
  return ["1", "true", "yes", "on"].includes(value(name).toLowerCase());
}

/**
 * Issue #32 owns independent contract verification. Environment variables
 * are operator-provided configuration, not verification evidence, so this
 * adapter must never promote them to "verified" by itself.
 */
export function getAutoModeContractVerification(): AutoModeContractVerification {
  const expectedAddress = value("AUTO_MODE_CONTRACT_ADDRESS");
  const expectedNetwork = value("AUTO_MODE_CONTRACT_NETWORK");
  const expectedVersion = value("AUTO_MODE_CONTRACT_POLICY_VERSION");
  const observedAddress = value("AUTO_MODE_VERIFIED_CONTRACT_ADDRESS");
  const observedNetwork = value("AUTO_MODE_VERIFIED_CONTRACT_NETWORK");
  const observedVersion = value("AUTO_MODE_VERIFIED_CONTRACT_VERSION");
  const verifiedAt = value("AUTO_MODE_CONTRACT_VERIFIED_AT");
  if (value("AUTO_MODE_CONTRACT_VERIFICATION_STATUS") === "failed") {
    return {
      status: "failed",
      expectedAddress: expectedAddress || "Not configured",
      observedAddress: observedAddress || undefined,
      expectedNetwork: expectedNetwork || "Not configured",
      observedNetwork: observedNetwork || undefined,
      expectedVersion: expectedVersion || "Not configured",
      observedVersion: observedVersion || undefined,
      verifiedAt: verifiedAt || undefined,
      failureReason: value("AUTO_MODE_CONTRACT_VERIFICATION_FAILURE") || "Contract verifier reported failure.",
    };
  }

  return {
    status: "unverified",
    expectedAddress: expectedAddress || "Not configured",
    observedAddress: observedAddress || undefined,
    expectedNetwork: expectedNetwork || "Not configured",
    observedNetwork: observedNetwork || undefined,
    expectedVersion: expectedVersion || "Not configured",
    observedVersion: observedVersion || undefined,
    verifiedAt: verifiedAt || undefined,
    failureReason:
      "No independent V3 contract verification evidence is available. Auto mode remains off until dependencies #32 and #33 are complete.",
  };
}

function isDurablePolicyStorageHealthy() {
  const adapter = value("AUTO_MODE_POLICY_STORAGE_ADAPTER").toLowerCase();
  const healthy = value("AUTO_MODE_POLICY_STORAGE_HEALTH").toLowerCase();
  const databaseUrl = value("DATABASE_URL");
  return (
    adapter === "postgres" &&
    healthy === "healthy" &&
    databaseUrl.length > 0 &&
    !databaseUrl.startsWith("memory:")
  );
}

function isKillSwitchDisengaged() {
  return !isTruthy("AUTO_MODE_KILL_SWITCH_ENGAGED");
}

function hasVerifiedPolicyContract() {
  const verification = getAutoModeContractVerification();
  if (verification.status !== "verified") return false;
  const network = value("AUTO_MODE_VERIFIED_CONTRACT_NETWORK").toLowerCase();
  return network === "evm" || network === "soroban";
}

function hasActiveSignedPolicyAuthorization(walletAddress?: string) {
  const commitment = value("AUTO_MODE_POLICY_COMMITMENT");
  const expiresAt = value("AUTO_MODE_POLICY_COMMITMENT_EXPIRES_AT");
  const authorizedWallet = value("AUTO_MODE_POLICY_AUTHORIZED_WALLET");
  const agentAuthorized = isTruthy("AUTO_MODE_AGENT_AUTHORIZED");
  if (!commitment || !expiresAt || !agentAuthorized) return false;
  const expiry = Date.parse(expiresAt);
  if (Number.isNaN(expiry) || expiry <= Date.now()) return false;
  if (walletAddress && authorizedWallet && authorizedWallet.toLowerCase() !== walletAddress.toLowerCase()) {
    return false;
  }
  return true;
}

function hasFreshSimulationAndGuardrails() {
  const simulatedAt = value("AUTO_MODE_LAST_SIMULATION_AT");
  const maxAgeMs = Number(value("AUTO_MODE_SIMULATION_MAX_AGE_MS") || "3600000");
  const budget = Number(value("AUTO_MODE_GUARDRAIL_BUDGET") || "0");
  if (!simulatedAt || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return false;
  if (!Number.isFinite(budget) || budget <= 0) return false;
  const simulated = Date.parse(simulatedAt);
  if (Number.isNaN(simulated)) return false;
  return Date.now() - simulated <= maxAgeMs;
}

/**
 * Evaluates live readiness for auto-mode activation. Every check must pass
 * before auto mode can be enabled; configuration alone cannot bypass a
 * failing safety prerequisite.
 */
export function getAutoModeActivationPrerequisites(walletAddress?: string): AutoModeActivationPrerequisites {
  const durablePolicyStorage = isDurablePolicyStorageHealthy();
  const killSwitchDisengaged = isKillSwitchDisengaged();
  const verifiedPolicyContract = hasVerifiedPolicyContract();
  const signedPolicyAuthorization = hasActiveSignedPolicyAuthorization(walletAddress);
  const simulationAndGuardrails = hasFreshSimulationAndGuardrails();

  const checks: AutoModePrerequisiteCheck[] = [
    {
      id: "durable_policy_storage",
      label: "Durable PostgreSQL policy storage is active and healthy",
      passed: durablePolicyStorage,
      remediationUrl: "/settings/auto-mode/storage",
    },
    {
      id: "kill_switch_disengaged",
      label: "Auto-mode kill switch is disengaged",
      passed: killSwitchDisengaged,
      remediationUrl: "/settings/auto-mode/kill-switch",
    },
    {
      id: "verified_policy_contract",
      label: "Policy contract is independently verified on EVM or Soroban",
      passed: verifiedPolicyContract,
      remediationUrl: "/settings/auto-mode/contract",
    },
    {
      id: "signed_policy_authorization",
      label: "Active non-expired user-signed policy commitment and agent authorization",
      passed: signedPolicyAuthorization,
      remediationUrl: "/settings/auto-mode/policy",
    },
    {
      id: "simulation_and_guardrails",
      label: "Recent simulation freshness and guardrail budget limits configured",
      passed: simulationAndGuardrails,
      remediationUrl: "/settings/auto-mode/guardrails",
    },
  ];

  const blockers = checks.filter((check) => !check.passed).map((check) => check.id);

  return {
    ready: blockers.length === 0,
    durablePolicyStorage,
    sharedExecutionEnforcement: killSwitchDisengaged,
    verifiedPolicyContract,
    signedPolicyAuthorization,
    blockers,
    checks,
  };
}

/** Every automated decision point can use this fail-closed gate. */
export async function getAutoModeAutomationGate(scope: KillSwitchScope, store?: KillSwitchStore) {
  const state = await getKillSwitchState(scope, store);
  return { allowed: !state.engaged, state, reason: state.engaged ? state.reason ?? "kill_switch_engaged" : undefined };
}
