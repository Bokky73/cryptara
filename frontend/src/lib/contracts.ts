import type { EIP712Domain } from "@/server/types";

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;
export const CRYPTARA_POLICY_DOMAIN_NAME = "CryptaraPolicy" as const;
export const CRYPTARA_INTENT_DOMAIN_NAME = "CryptaraExecutionIntent" as const;
export const CRYPTARA_POLICY_V2_VERSION = "2" as const;

const EVM_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

export type ChainContractDeployment = {
  chainId: number;
  chainName: string;
  policyV2Address?: `0x${string}`;
};

function normalizeContractAddress(value: string | undefined): `0x${string}` | undefined {
  const trimmed = value?.trim();
  if (!trimmed || !EVM_ADDRESS_PATTERN.test(trimmed)) return undefined;
  if (trimmed.toLowerCase() === ZERO_ADDRESS) return undefined;
  return trimmed as `0x${string}`;
}

export function isZeroAddress(address: string | undefined | null): boolean {
  if (!address) return true;
  return address.trim().toLowerCase() === ZERO_ADDRESS;
}

/**
 * Centralized per-chain deployment registry for CryptaraPolicyV2.
 * Resolves configured contract addresses from environment variables and
 * fails closed when no non-zero contract is configured for a chain.
 */
export function getChainDeployments(): Record<number, ChainContractDeployment> {
  return {
    48816: {
      chainId: 48816,
      chainName: "GOAT Network",
      policyV2Address: normalizeContractAddress(
        process.env.NEXT_PUBLIC_CRYPTARA_POLICY_V2_GOAT ?? process.env.NEXT_PUBLIC_POLICY_V2_ADDRESS_48816,
      ),
    },
    84532: {
      chainId: 84532,
      chainName: "Base Sepolia",
      policyV2Address: normalizeContractAddress(
        process.env.NEXT_PUBLIC_CRYPTARA_POLICY_V2_BASE_SEPOLIA ?? process.env.NEXT_PUBLIC_POLICY_V2_ADDRESS_84532,
      ),
    },
    8453: {
      chainId: 8453,
      chainName: "Base",
      policyV2Address: normalizeContractAddress(
        process.env.NEXT_PUBLIC_CRYPTARA_POLICY_V2_BASE ?? process.env.NEXT_PUBLIC_POLICY_V2_ADDRESS_8453,
      ),
    },
    1: {
      chainId: 1,
      chainName: "Ethereum",
      policyV2Address: normalizeContractAddress(
        process.env.NEXT_PUBLIC_CRYPTARA_POLICY_V2_ETHEREUM ?? process.env.NEXT_PUBLIC_POLICY_V2_ADDRESS_1,
      ),
    },
    42161: {
      chainId: 42161,
      chainName: "Arbitrum",
      policyV2Address: normalizeContractAddress(
        process.env.NEXT_PUBLIC_CRYPTARA_POLICY_V2_ARBITRUM ?? process.env.NEXT_PUBLIC_POLICY_V2_ADDRESS_42161,
      ),
    },
    10: {
      chainId: 10,
      chainName: "Optimism",
      policyV2Address: normalizeContractAddress(
        process.env.NEXT_PUBLIC_CRYPTARA_POLICY_V2_OPTIMISM ?? process.env.NEXT_PUBLIC_POLICY_V2_ADDRESS_10,
      ),
    },
    137: {
      chainId: 137,
      chainName: "Polygon",
      policyV2Address: normalizeContractAddress(
        process.env.NEXT_PUBLIC_CRYPTARA_POLICY_V2_POLYGON ?? process.env.NEXT_PUBLIC_POLICY_V2_ADDRESS_137,
      ),
    },
    56: {
      chainId: 56,
      chainName: "BNB Chain",
      policyV2Address: normalizeContractAddress(
        process.env.NEXT_PUBLIC_CRYPTARA_POLICY_V2_BSC ?? process.env.NEXT_PUBLIC_POLICY_V2_ADDRESS_56,
      ),
    },
    43114: {
      chainId: 43114,
      chainName: "Avalanche",
      policyV2Address: normalizeContractAddress(
        process.env.NEXT_PUBLIC_CRYPTARA_POLICY_V2_AVALANCHE ?? process.env.NEXT_PUBLIC_POLICY_V2_ADDRESS_43114,
      ),
    },
  };
}

export function resolvePolicyV2Address(chainId: number | undefined): `0x${string}` {
  if (!chainId || !Number.isInteger(chainId) || chainId <= 0) {
    throw new Error("Active EVM chain ID is required to resolve the CryptaraPolicyV2 contract.");
  }

  const deployment = getChainDeployments()[chainId];
  if (!deployment?.policyV2Address) {
    const label = deployment ? `${deployment.chainName} (chain ${chainId})` : `chain ${chainId}`;
    throw new Error(`No CryptaraPolicyV2 contract is configured for ${label}.`);
  }

  return deployment.policyV2Address;
}

export function buildEip712SigningDomain(input: {
  name: string;
  chainId: number | undefined;
  verifyingContract?: string;
  version?: string;
}): EIP712Domain {
  const { name, chainId, verifyingContract, version = CRYPTARA_POLICY_V2_VERSION } = input;
  if (!chainId || !Number.isInteger(chainId) || chainId <= 0) {
    throw new Error("Active EVM chain ID is required to build the EIP-712 signing domain.");
  }

  let resolvedContract: `0x${string}`;
  if (verifyingContract !== undefined) {
    if (isZeroAddress(verifyingContract) || !EVM_ADDRESS_PATTERN.test(verifyingContract.trim())) {
      throw new Error("Refusing to sign EIP-712 payload with a zero or invalid verifyingContract address.");
    }
    resolvedContract = verifyingContract.trim() as `0x${string}`;
  } else {
    resolvedContract = resolvePolicyV2Address(chainId);
  }

  return {
    name,
    version,
    chainId,
    verifyingContract: resolvedContract,
  };
}
