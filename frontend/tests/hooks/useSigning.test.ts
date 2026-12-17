import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEvmSigning } from "@/hooks/useSigning";
import {
  buildEip712SigningDomain,
  CRYPTARA_POLICY_V2_VERSION,
  resolvePolicyV2Address,
  ZERO_ADDRESS,
} from "@/lib/contracts";
import { SigningVerificationError } from "@/lib/signing/previewVerification";

const mocks = vi.hoisted(() => ({
  address: "0x1111111111111111111111111111111111111111",
  accountChainId: 8453 as number | undefined,
  activeChainId: 8453 as number | undefined,
  signTypedData: vi.fn(),
}));

vi.mock("wagmi", () => ({
  useAccount: () => ({
    address: mocks.address,
    chainId: mocks.accountChainId,
  }),
  useChainId: () => mocks.activeChainId,
  useWalletClient: () => ({
    data: {
      account: mocks.address,
      signTypedData: mocks.signTypedData,
      signTransaction: vi.fn(),
    },
  }),
}));

vi.mock("@/providers/StellarWalletProvider", () => ({
  useStellarWallet: () => ({
    address: undefined,
    network: undefined,
    isConnected: false,
    signTransaction: vi.fn(),
  }),
}));

const BASE_POLICY_ADDR = "0x1234567890abcdef1234567890abcdef12345678";
const GOAT_POLICY_ADDR = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
const ETH_POLICY_ADDR = "0x9999999999999999999999999999999999999999";

const basePolicyInput = {
  wallet: "0x1111111111111111111111111111111111111111" as const,
  chain: "base",
  policyVersion: 2,
  maxRiskScore: 50,
  maxTradePercent: 25,
  maxMemeExposurePercent: 10,
  maxDailyTransactionValueUsd: 5000,
  maxSlippageBps: 100,
  allowedChains: ["base"],
  blockedTokens: [],
  allowedActions: ["swap"],
};

const baseIntentInput = {
  wallet: "0x1111111111111111111111111111111111111111" as const,
  chain: "base",
  policyHash: `0x${"aa".repeat(32)}` as const,
  decisionHash: `0x${"bb".repeat(32)}` as const,
  fromToken: "USDC",
  toToken: "ETH",
  estimatedValueUsd: 250,
  maxSlippageBps: 50,
};

describe("contracts registry and EIP-712 domain construction", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_CRYPTARA_POLICY_V2_BASE", BASE_POLICY_ADDR);
    vi.stubEnv("NEXT_PUBLIC_CRYPTARA_POLICY_V2_GOAT", GOAT_POLICY_ADDR);
    vi.stubEnv("NEXT_PUBLIC_CRYPTARA_POLICY_V2_ETHEREUM", ETH_POLICY_ADDR);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("resolves deployed CryptaraPolicyV2 addresses per chain", () => {
    expect(resolvePolicyV2Address(8453)).toBe(BASE_POLICY_ADDR);
    expect(resolvePolicyV2Address(48816)).toBe(GOAT_POLICY_ADDR);
    expect(resolvePolicyV2Address(1)).toBe(ETH_POLICY_ADDR);
  });

  it("builds EIP-712 domain with version '2' for supported chains", () => {
    expect(buildEip712SigningDomain({ name: "CryptaraPolicy", chainId: 8453 })).toEqual({
      name: "CryptaraPolicy",
      version: "2",
      chainId: 8453,
      verifyingContract: BASE_POLICY_ADDR,
    });
  });

  it("rejects zero verifyingContract explicitly", () => {
    expect(() =>
      buildEip712SigningDomain({
        name: "CryptaraPolicy",
        chainId: 8453,
        verifyingContract: ZERO_ADDRESS,
      }),
    ).toThrow(/zero or invalid verifyingContract/i);
  });

  it("fails closed when env configures a zero address", () => {
    vi.stubEnv("NEXT_PUBLIC_CRYPTARA_POLICY_V2_BASE", ZERO_ADDRESS);
    expect(() => resolvePolicyV2Address(8453)).toThrow(/No CryptaraPolicyV2 contract is configured/i);
  });

  it("fails closed when no policy contract is configured for the chain", () => {
    expect(() => resolvePolicyV2Address(84532)).toThrow(/No CryptaraPolicyV2 contract is configured/i);
  });
});

describe("useEvmSigning", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountChainId = 8453;
    mocks.activeChainId = 8453;
    mocks.signTypedData.mockResolvedValue(`0x${"11".repeat(65)}`);
    vi.stubEnv("NEXT_PUBLIC_CRYPTARA_POLICY_V2_BASE", BASE_POLICY_ADDR);
    vi.stubEnv("NEXT_PUBLIC_CRYPTARA_POLICY_V2_GOAT", GOAT_POLICY_ADDR);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses active chainId and CryptaraPolicyV2 domain version '2' when signing policies", async () => {
    const { result } = renderHook(() => useEvmSigning());
    const signed = await result.current.signPolicy(basePolicyInput);

    expect(signed.domain).toEqual({
      name: "CryptaraPolicy",
      version: CRYPTARA_POLICY_V2_VERSION,
      chainId: 8453,
      verifyingContract: BASE_POLICY_ADDR,
    });
    expect(mocks.signTypedData).toHaveBeenCalledWith(
      expect.objectContaining({
        domain: signed.domain,
      }),
    );
  });

  it("falls back to wagmi useChainId() when useAccount().chainId is undefined", async () => {
    mocks.accountChainId = undefined;
    mocks.activeChainId = 48816;

    const { result } = renderHook(() => useEvmSigning());
    const signed = await result.current.signExecutionIntent({ ...baseIntentInput, chain: "goat" });

    expect(signed.domain).toEqual({
      name: "CryptaraExecutionIntent",
      version: "2",
      chainId: 48816,
      verifyingContract: GOAT_POLICY_ADDR,
    });
  });

  it("never signs when verifyingContract override is zero", async () => {
    const { result } = renderHook(() => useEvmSigning());

    await expect(
      result.current.signPolicy(basePolicyInput, { verifyingContract: ZERO_ADDRESS }),
    ).rejects.toThrow(/zero or invalid verifyingContract/i);
    expect(mocks.signTypedData).not.toHaveBeenCalled();
  });

  it("never signs when no policy contract is configured for active chain", async () => {
    mocks.accountChainId = 137;
    mocks.activeChainId = 137;

    const { result } = renderHook(() => useEvmSigning());
    await expect(result.current.signPolicy(basePolicyInput)).rejects.toThrow(
      /No CryptaraPolicyV2 contract is configured/i,
    );
    expect(mocks.signTypedData).not.toHaveBeenCalled();
  });

  it("rejects mismatched chainId between override and active wallet chain", async () => {
    mocks.accountChainId = 8453;
    mocks.activeChainId = 8453;

    const { result } = renderHook(() => useEvmSigning());
    await expect(
      result.current.signPolicy(basePolicyInput, { chainId: 48816 }),
    ).rejects.toThrow(SigningVerificationError);
    expect(mocks.signTypedData).not.toHaveBeenCalled();
  });
});
