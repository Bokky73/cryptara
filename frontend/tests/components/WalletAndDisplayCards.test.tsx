import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PortfolioSnapshot, TokenHolding } from "@/server/types";

const mocks = vi.hoisted(() => ({
  session: {
    family: null as "evm" | "stellar" | null,
    selectedFamily: null as "evm" | "stellar" | null,
    selectFamily: vi.fn(),
    address: undefined as string | undefined,
    chain: undefined as string | undefined,
    walletType: undefined as string | undefined,
    explorerUrl: undefined as string | undefined,
    signerCapability: "unavailable" as string,
    isConnected: false,
    isConnecting: false,
    isRestored: false,
    connectedFamilies: { evm: false, stellar: false },
    stellar: {
      connect: vi.fn(async () => undefined),
      isConnecting: false,
      isRestored: false,
      mobileAvailable: true,
      displayAddress: undefined as string | undefined,
      walletId: undefined as string | undefined,
      walletName: undefined as string | undefined,
      network: undefined as string | undefined,
      isConnected: false,
      error: undefined as string | undefined,
      mismatchMessage: null as string | null,
      openProfile: vi.fn(async () => undefined),
    },
  },
  account: undefined as { address: string } | undefined,
  chain: undefined as { name?: string; unsupported?: boolean } | undefined,
  openConnectModal: vi.fn(),
  openAccountModal: vi.fn(),
  openChainModal: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: ReactNode; href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("next/dynamic", async () => {
  const { WalletSessionDialog } = await import("@/components/wallet/WalletSessionDialog");
  return { default: () => WalletSessionDialog };
});

vi.mock("@/components/PortfolioStressPanel", () => ({
  PortfolioStressPanel: () => null,
}));

vi.mock("@/components/NetworkMismatchNotice", () => ({
  NetworkMismatchNotice: () => null,
}));

vi.mock("@/components/WalletBadge", () => ({
  WalletBadge: () => null,
}));

vi.mock("@/hooks/useWalletSession", () => ({
  useWalletSession: () => mocks.session,
}));

vi.mock("@rainbow-me/rainbowkit", () => ({
  ConnectButton: {
    Custom: ({ children }: { children: (state: object) => ReactNode }) =>
      children({
        account: mocks.account,
        chain: mocks.chain,
        mounted: true,
        openAccountModal: mocks.openAccountModal,
        openChainModal: mocks.openChainModal,
        openConnectModal: mocks.openConnectModal,
      }),
  },
}));

import { NoDataState } from "@/components/NoDataState";
import { WalletConnectButton } from "@/components/WalletConnectButton";
import { WalletPortfolioCard } from "@/components/WalletPortfolioCard";

function resetSession() {
  mocks.session.family = null;
  mocks.session.selectedFamily = null;
  mocks.session.address = undefined;
  mocks.session.chain = undefined;
  mocks.session.walletType = undefined;
  mocks.session.explorerUrl = undefined;
  mocks.session.signerCapability = "unavailable";
  mocks.session.isConnected = false;
  mocks.session.isConnecting = false;
  mocks.session.isRestored = false;
  mocks.session.connectedFamilies = { evm: false, stellar: false };
  mocks.session.stellar.connect.mockReset();
  mocks.session.stellar.isConnecting = false;
  mocks.session.stellar.isRestored = false;
  mocks.session.stellar.mobileAvailable = true;
  mocks.session.stellar.displayAddress = undefined;
  mocks.session.stellar.walletId = undefined;
  mocks.session.stellar.walletName = undefined;
  mocks.session.stellar.network = undefined;
  mocks.session.stellar.isConnected = false;
  mocks.session.stellar.error = undefined;
  mocks.session.stellar.mismatchMessage = null;
  mocks.session.stellar.openProfile.mockReset();
  mocks.session.selectFamily.mockReset();
  mocks.account = undefined;
  mocks.chain = undefined;
  mocks.openConnectModal.mockReset();
  mocks.openAccountModal.mockReset();
  mocks.openChainModal.mockReset();
}

function holding(overrides: Partial<TokenHolding>): TokenHolding {
  return {
    tokenAddress: "0x0000000000000000000000000000000000000001",
    symbol: "GOAT",
    name: "Goat Token",
    chainId: "ethereum-mainnet",
    chainName: "Ethereum",
    balance: 10,
    priceUsd: 12.5,
    priceStatus: "priced",
    valueUsd: 125,
    allocationPercent: 50,
    riskScore: 20,
    riskLevel: "low",
    signals: {
      liquidityUsd: 100000,
      holderConcentration: 0.2,
      contractVerified: true,
    } as TokenHolding["signals"],
    ...overrides,
  };
}

function portfolio(overrides: Partial<PortfolioSnapshot> = {}): PortfolioSnapshot {
  return {
    walletAddress: "0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18",
    nativeBalance: 1.5,
    nativeSymbol: "ETH",
    dayChangePercent: 2.4,
    dayChangeUsd: 31.2,
    totalValueUsd: 250,
    riskScore: 20,
    createdAt: "2026-01-01T00:00:00.000Z",
    holdings: [holding({})],
    ...overrides,
  };
}

beforeEach(() => {
  resetSession();
});

describe("WalletConnectButton", () => {
  it("renders the disconnected connect prompt", () => {
    render(<WalletConnectButton />);

    const button = screen.getByRole("button", { name: "Connect Wallet" });
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows both EVM and Stellar connected slots in the wallet session dialog", async () => {
    const evmAddress = "0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18";
    const stellarAddress = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
    mocks.session.family = "evm";
    mocks.session.selectedFamily = "evm";
    mocks.session.address = evmAddress;
    mocks.session.chain = "Base";
    mocks.session.isConnected = true;
    mocks.session.connectedFamilies = { evm: true, stellar: true };
    mocks.session.stellar.displayAddress = stellarAddress;
    mocks.session.stellar.walletId = "freighter";
    mocks.session.stellar.walletName = "Freighter";
    mocks.session.stellar.network = "stellar-testnet";
    mocks.session.stellar.isConnected = true;
    mocks.account = { address: evmAddress };
    mocks.chain = { name: "Base" };

    render(<WalletConnectButton />);

    const trigger = screen.getByRole("button", { name: /0x742d\.\.\./ });
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("dialog", { name: "Wallet session" });
    expect(dialog.textContent).toContain("EVM Slot");
    expect(dialog.textContent).toContain("Stellar Slot");
    expect(dialog.textContent).toContain("TESTNET");
    expect(dialog.textContent).toContain("Freighter");
    expect(screen.getByRole("button", { name: "Use EVM Signer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use Stellar Signer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Manage" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Profile" })).toBeTruthy();
  });

  it("routes the Stellar wallet selector to the requested adapter", async () => {
    render(<WalletConnectButton />);
    fireEvent.click(screen.getByRole("button", { name: "Connect Wallet" }));

    await screen.findByRole("dialog", { name: "Wallet session" });
    fireEvent.click(screen.getByRole("button", { name: "Freighter (Desktop)" }));

    await waitFor(() => expect(mocks.session.selectFamily).toHaveBeenCalledWith("stellar"));
    expect(mocks.session.stellar.connect).toHaveBeenCalledWith("freighter");
  });
});

describe("WalletPortfolioCard", () => {
  it("renders mixed EVM and Stellar holdings with valuation warnings", () => {
    render(
      <WalletPortfolioCard
        walletAddress="0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18"
        portfolio={portfolio({
          totalValueUsd: 250,
          valuationStatus: "partial",
          unpricedAssetCount: 1,
          dataWarnings: ["Stellar issuer metadata unavailable"],
          spendableNativeBalance: 1.25,
          nativeSymbol: "XLM",
          minimumReserveXlm: 1,
          holdings: [
            holding({
              tokenAddress: "0x3333333333333333333333333333333333333333",
              symbol: "GOAT",
              chainId: "ethereum-mainnet",
              chainName: "Ethereum",
              balance: 10,
              valueUsd: 125,
            }),
            holding({
              tokenAddress: "USDC:GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
              symbol: "USDC",
              name: "USD Coin",
              chainId: "stellar-pubnet",
              chainName: "Stellar",
              issuer: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
              balance: 125,
              valueUsd: 125,
              stellarRisk: {
                authorized: false,
                authorizationRequired: true,
                revocable: false,
                clawbackEnabled: true,
                liquidity: "known",
                dataStatus: "partial",
              },
            }),
          ],
        })}
      />
    );

    expect(screen.getByText("Wallet assets")).toBeTruthy();
    expect(screen.getByText("$250.00")).toBeTruthy();
    expect(screen.getByText(/0x742d\.\.\.bD18/)).toBeTruthy();
    expect(screen.getByText(/Partial valuation/)).toBeTruthy();
    expect(screen.getByText(/1 provider warning/)).toBeTruthy();
    expect(screen.getByText(/Spendable XLM: 1\.25/)).toBeTruthy();
    expect(screen.getByText("GOAT")).toBeTruthy();
    expect(screen.getByText("USDC")).toBeTruthy();
    expect(screen.getByText(/Ethereum/)).toBeTruthy();
    expect(screen.getByText(/issuer GAAZI4/)).toBeTruthy();
    expect(screen.getByText("Unauthorized trustline")).toBeTruthy();
    expect(screen.getByText("Clawback enabled")).toBeTruthy();
    expect(screen.getByText("Issuer risk data partial")).toBeTruthy();
  });

  it("renders the zero-balance empty state and updates when holdings load", () => {
    const empty = portfolio({
      totalValueUsd: 0,
      holdings: [],
      dayChangePercent: -1.25,
      dayChangeUsd: -0.5,
    });
    const { rerender } = render(<WalletPortfolioCard portfolio={empty} />);

    expect(screen.getByText("$0.00")).toBeTruthy();
    expect(screen.getByText(/-\$0\.50 \(-1\.25%\)/)).toBeTruthy();
    expect(screen.queryByText("GOAT")).toBeNull();

    rerender(
      <WalletPortfolioCard
        portfolio={portfolio({
          totalValueUsd: 125,
          holdings: [holding({ symbol: "GOAT", valueUsd: 125 })],
        })}
      />
    );

    expect(screen.getAllByText("$125.00").length).toBeGreaterThan(0);
    expect(screen.getByText("GOAT")).toBeTruthy();
  });
});

describe("NoDataState", () => {
  it("shows honest provider-unavailable messaging, retry callback, and status role", () => {
    const onRetry = vi.fn();
    render(
      <NoDataState
        title="Provider unavailable"
        detail="The upstream indexer did not respond."
        action="No mock data was generated."
        reason="provider_timeout"
        onRetry={onRetry}
      />
    );

    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.getAttribute("aria-atomic")).toBe("true");
    expect(screen.getByText("Provider Unavailable")).toBeTruthy();
    expect(screen.getByText("Zero-Mock Enforcement")).toBeTruthy();
    expect(screen.getByText(/mock fallbacks are strictly blocked/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry Agent" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("renders a wallet prompt and custom action button", () => {
    const onAction = vi.fn();
    const { rerender } = render(
      <NoDataState title="Connect a wallet" detail="Portfolio data needs a wallet." />
    );

    expect(screen.getByText("Optional Input Needed")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Connect Wallet" }).getAttribute("href")).toBe("/#connect");

    rerender(
      <NoDataState
        title="Connect a wallet"
        detail="Portfolio data needs a wallet."
        actionButton={{ label: "Open wallet", onClick: onAction }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Open wallet" }));
    expect(onAction).toHaveBeenCalledOnce();
  });
});
