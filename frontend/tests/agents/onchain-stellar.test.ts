// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";

vi.mock("server-only", () => ({}));

import {
  computeSdexOrderbookMetrics,
  runStellarOnchainAgent,
} from "@/server/agents/onchain/stellar";

const TEST_ISSUER = Keypair.random().publicKey();
const TEST_ADMIN = Keypair.random().publicKey();
const TEST_SAC_CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

const HEALTHY_RPC = {
  healthy: true,
  status: "healthy",
  network: "stellar-testnet",
  passphrase: "Test SDF Network ; September 2015",
  protocolVersion: 22,
  latestLedger: 123456,
  closeTime: 1700000000,
  checkedAt: "2026-01-01T00:00:00.000Z",
  latencyMs: 12,
  providerUrl: "https://soroban-testnet.stellar.org",
  fallbackUsed: false,
  attempts: 1,
};

describe("Stellar On-Chain Agent: SDEX depth & SAC inspection", () => {
  it("computes deterministic spread and 2% depth metrics from SDEX orderbooks", () => {
    const deep = computeSdexOrderbookMetrics({
      counterAsset: "USDC",
      bids: [
        { price: "0.999", amount: "40000" },
        { price: "0.985", amount: "20000" },
        { price: "0.900", amount: "100000" }, // outside 2% band
      ],
      asks: [
        { price: "1.001", amount: "40000" },
        { price: "1.015", amount: "20000" },
        { price: "1.100", amount: "100000" }, // outside 2% band
      ],
    });

    expect(deep.bestBid).toBe(0.999);
    expect(deep.bestAsk).toBe(1.001);
    expect(deep.spreadPct).toBe(0.2);
    expect(deep.thinLiquidity).toBe(false);
    expect(deep.totalDepth2PctUsd).toBeGreaterThan(100_000);

    const thin = computeSdexOrderbookMetrics({
      counterAsset: "USDC",
      bids: [{ price: "0.80", amount: "100" }],
      asks: [{ price: "1.20", amount: "100" }],
    });

    expect(thin.spreadPct).toBe(40);
    expect(thin.thinLiquidity).toBe(true);
    expect(thin.totalDepth2PctUsd).toBeLessThan(1000);
  });

  it("scores immutable deep-liquidity classic asset as low risk with SDEX evidence", async () => {
    const result = await runStellarOnchainAgent(
      {
        chain: "stellar-testnet",
        symbol: "SAFE",
        issuer: TEST_ISSUER,
        assetType: "classic",
      },
      {
        fetchRpcHealth: async () => HEALTHY_RPC,
        fetchContractState: async () => ({
          deployed: true,
          type: "stellar_asset_contract",
          liveUntilLedgerSeq: 999999,
          latestLedger: 123456,
        }),
        fetchClassicAssetRecord: async () => ({
          asset_code: "SAFE",
          asset_issuer: TEST_ISSUER,
          num_liquidity_pools: 5,
          liquidity_pools_amount: "250000",
          accounts: { authorized: 1500, unauthorized: 0 },
          flags: {
            auth_required: false,
            auth_revocable: false,
            auth_clawback_enabled: false,
            auth_immutable: true,
          },
        }),
        fetchIssuerAccount: async () => ({
          accountId: TEST_ISSUER,
          flags: {
            auth_required: false,
            auth_revocable: false,
            auth_clawback_enabled: false,
            auth_immutable: true,
          },
        }),
        fetchOrderbook: async (_chain, _selling, counter) =>
          counter === "USDC"
            ? {
                counterAsset: "USDC",
                bids: [{ price: "0.999", amount: "60000" }],
                asks: [{ price: "1.001", amount: "60000" }],
              }
            : {
                counterAsset: "XLM",
                bids: [{ price: "9.95", amount: "5000" }],
                asks: [{ price: "10.05", amount: "5000" }],
              },
      },
    );

    expect(result.score).toBeLessThan(25);
    expect(result.verdict).toBe("No major Stellar flags");
    const sdexFinding = result.findings.find((f) => f.label === "SDEX orderbook depth");
    expect(sdexFinding).toBeDefined();
    expect(sdexFinding?.severity).toBe("low");
    expect(sdexFinding?.detail).toContain("USDC");
    expect(
      (result.rawSignals?.liquidity as { sdexBestOrderbook?: { thinLiquidity: boolean } })
        ?.sdexBestOrderbook?.thinLiquidity,
    ).toBe(false);
  });

  it("flags clawback-enabled and thin-orderbook asset with deterministic high-risk evidence", async () => {
    const result = await runStellarOnchainAgent(
      {
        chain: "stellar-testnet",
        symbol: "RUG",
        issuer: TEST_ISSUER,
        assetType: "classic",
      },
      {
        fetchRpcHealth: async () => HEALTHY_RPC,
        fetchContractState: async () => ({
          deployed: true,
          type: "stellar_asset_contract",
          liveUntilLedgerSeq: 999999,
          latestLedger: 123456,
        }),
        fetchClassicAssetRecord: async () => ({
          asset_code: "RUG",
          asset_issuer: TEST_ISSUER,
          num_liquidity_pools: 0,
          liquidity_pools_amount: "0",
          accounts: { authorized: 12, unauthorized: 2 },
          flags: {
            auth_required: true,
            auth_revocable: true,
            auth_clawback_enabled: true,
            auth_immutable: false,
          },
        }),
        fetchIssuerAccount: async () => ({
          accountId: TEST_ISSUER,
          flags: {
            auth_required: true,
            auth_revocable: true,
            auth_clawback_enabled: true,
            auth_immutable: false,
          },
        }),
        fetchOrderbook: async (_chain, _selling, counter) => ({
          counterAsset: counter,
          bids: [{ price: "0.70", amount: "50" }],
          asks: [{ price: "1.30", amount: "50" }],
        }),
      },
    );

    expect(result.score).toBeGreaterThanOrEqual(25);
    const clawbackFinding = result.findings.find((f) => f.label === "Clawback capability");
    expect(clawbackFinding?.severity).toBe("high");
    const sdexFinding = result.findings.find((f) => f.label === "SDEX orderbook depth");
    expect(sdexFinding?.severity).toBe("high");
    expect(sdexFinding?.detail).toContain("Thin SDEX orderbook");
  });

  it("emits Soroban SAC admin and clawback evidence for SAC contracts", async () => {
    const result = await runStellarOnchainAgent(
      {
        chain: "stellar-testnet",
        contractAddress: TEST_SAC_CONTRACT,
        symbol: "SACTOKEN",
        issuer: TEST_ISSUER,
      },
      {
        fetchRpcHealth: async () => HEALTHY_RPC,
        fetchContractState: async () => ({
          deployed: true,
          type: "stellar_asset_contract",
          liveUntilLedgerSeq: 999999,
          latestLedger: 123456,
        }),
        fetchSacAdmin: async () => ({
          adminAddress: TEST_ADMIN,
          assetCode: "SACTOKEN",
          assetIssuer: TEST_ISSUER,
          clawbackEnabled: true,
          revocable: true,
        }),
        fetchOrderbook: async (_chain, _selling, counter) => ({
          counterAsset: counter,
          bids: [{ price: "0.99", amount: "500" }],
          asks: [{ price: "1.05", amount: "500" }],
        }),
      },
    );

    const sacFinding = result.findings.find((f) => f.label === "Soroban SAC admin");
    expect(sacFinding).toBeDefined();
    expect(sacFinding?.severity).toBe("high");
    expect(sacFinding?.detail).toContain(TEST_ADMIN);
    expect(sacFinding?.detail).toContain("clawback enabled");

    const sacSignals = result.rawSignals?.sacAuthority as {
      isSac: boolean;
      adminAddress: string;
      clawbackEnabled: boolean;
      revocable: boolean;
    };
    expect(sacSignals.isSac).toBe(true);
    expect(sacSignals.adminAddress).toBe(TEST_ADMIN);
    expect(sacSignals.clawbackEnabled).toBe(true);
    expect(sacSignals.revocable).toBe(true);
  });
});
