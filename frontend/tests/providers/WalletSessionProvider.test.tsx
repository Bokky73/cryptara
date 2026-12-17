import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WalletSessionProvider, useWalletSessionContext } from "@/providers/WalletSessionProvider";
import { SELECTED_WALLET_FAMILY_KEY } from "@/lib/wallet/session";

const WALLET_A = "0x1111111111111111111111111111111111111111";
const WALLET_B = "0x2222222222222222222222222222222222222222";
const STELLAR_A = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const STELLAR_B = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const mocks = vi.hoisted(() => ({
  evm: {
    address: "0x1111111111111111111111111111111111111111" as string | undefined,
    chainId: 8453 as number | undefined,
    chain: {
      name: "Base",
      blockExplorers: { default: { url: "https://basescan.org" } },
    } as { name: string; blockExplorers?: { default: { url: string } } } | undefined,
    connector: { name: "MetaMask" },
    isConnected: true,
    status: "connected",
  },
  stellar: {
    address: undefined as string | undefined,
    displayAddress: undefined as string | undefined,
    network: "stellar-testnet" as "stellar-testnet" | "stellar-pubnet" | undefined,
    walletName: "Freighter",
    isConnected: false,
    isConnecting: false,
    isRestored: false,
    canSign: false,
    mismatchMessage: null,
    sessionNotice: null as string | null,
    signTransaction: vi.fn(),
  },
}));

vi.mock("wagmi", () => ({
  useAccount: () => mocks.evm,
}));

vi.mock("@/providers/StellarWalletProvider", () => ({
  useStellarWallet: () => mocks.stellar,
}));

function SessionProbe() {
  const session = useWalletSessionContext();
  return (
    <output data-testid="session">
      {JSON.stringify({
        family: session.family,
        address: session.address,
        isConnected: session.isConnected,
        walletType: session.walletType,
      })}
    </output>
  );
}

describe("WalletSessionProvider security and cache isolation", () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete window.__GR_E2E_WALLET__;
    mocks.evm = {
      address: WALLET_A,
      chainId: 8453,
      chain: { name: "Base", blockExplorers: { default: { url: "https://basescan.org" } } },
      connector: { name: "MetaMask" },
      isConnected: true,
      status: "connected",
    };
    mocks.stellar = {
      address: undefined,
      displayAddress: undefined,
      network: "stellar-testnet",
      walletName: "Freighter",
      isConnected: false,
      isConnecting: false,
      isRestored: false,
      canSign: false,
      mismatchMessage: null,
      sessionNotice: null,
      signTransaction: vi.fn(),
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
  });

  afterEach(() => {
    delete window.__GR_E2E_WALLET__;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("ignores E2E wallet override in production mode even if NEXT_PUBLIC_E2E_MODE is true", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_E2E_MODE", "true");
    mocks.evm = { ...mocks.evm, address: undefined, isConnected: false, status: "disconnected" };
    window.__GR_E2E_WALLET__ = {
      family: "evm",
      address: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      chainId: 8453,
      chainName: "Base",
    };

    render(
      <WalletSessionProvider>
        <SessionProbe />
      </WalletSessionProvider>,
    );

    const parsed = JSON.parse(screen.getByTestId("session").textContent ?? "{}");
    expect(parsed.isConnected).toBe(false);
    expect(parsed.address).toBeUndefined();
  });

  it("ignores E2E wallet override when NEXT_PUBLIC_E2E_MODE is not 'true'", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_E2E_MODE", "false");
    mocks.evm = { ...mocks.evm, address: undefined, isConnected: false, status: "disconnected" };
    window.__GR_E2E_WALLET__ = {
      family: "evm",
      address: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      chainId: 8453,
    };

    render(
      <WalletSessionProvider>
        <SessionProbe />
      </WalletSessionProvider>,
    );

    const parsed = JSON.parse(screen.getByTestId("session").textContent ?? "{}");
    expect(parsed.isConnected).toBe(false);
    expect(parsed.address).toBeUndefined();
  });

  it("allows E2E wallet override only when NEXT_PUBLIC_E2E_MODE === 'true' and NODE_ENV !== 'production'", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_E2E_MODE", "true");
    mocks.evm = { ...mocks.evm, address: undefined, isConnected: false, status: "disconnected" };
    window.__GR_E2E_WALLET__ = {
      family: "evm",
      address: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      chainId: 8453,
      chainName: "Base",
    };

    render(
      <WalletSessionProvider>
        <SessionProbe />
      </WalletSessionProvider>,
    );

    const parsed = JSON.parse(screen.getByTestId("session").textContent ?? "{}");
    expect(parsed.isConnected).toBe(true);
    expect(parsed.address).toBe("0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef");
    expect(parsed.walletType).toBe("E2E wallet");
  });

  it("cancels queries and clears React Query cache immediately on EVM wallet switch", () => {
    window.localStorage.setItem(SELECTED_WALLET_FAMILY_KEY, "evm");
    const queryClient = new QueryClient();
    queryClient.setQueryData(["portfolio", WALLET_A], { totalUsd: 1234 });
    queryClient.setQueryData(["alerts", WALLET_A], [{ id: "a1" }]);

    const cancelSpy = vi.spyOn(queryClient, "cancelQueries");
    const clearSpy = vi.spyOn(queryClient, "clear");

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <WalletSessionProvider>
          <SessionProbe />
        </WalletSessionProvider>
      </QueryClientProvider>,
    );

    expect(queryClient.getQueryData(["portfolio", WALLET_A])).toEqual({ totalUsd: 1234 });

    // Switch EVM account from WALLET_A to WALLET_B
    mocks.evm = { ...mocks.evm, address: WALLET_B };
    rerender(
      <QueryClientProvider client={queryClient}>
        <WalletSessionProvider>
          <SessionProbe />
        </WalletSessionProvider>
      </QueryClientProvider>,
    );

    expect(cancelSpy).toHaveBeenCalled();
    expect(clearSpy).toHaveBeenCalled();
    expect(queryClient.getQueryData(["portfolio", WALLET_A])).toBeUndefined();
    expect(queryClient.getQueryData(["alerts", WALLET_A])).toBeUndefined();
  });

  it("clears React Query cache immediately on wallet disconnect", () => {
    window.localStorage.setItem(SELECTED_WALLET_FAMILY_KEY, "stellar");
    mocks.evm = { ...mocks.evm, address: undefined, isConnected: false, status: "disconnected" };
    mocks.stellar = {
      ...mocks.stellar,
      address: STELLAR_A,
      displayAddress: STELLAR_A,
      isConnected: true,
      canSign: true,
    };

    const queryClient = new QueryClient();
    queryClient.setQueryData(["watchlist", STELLAR_A], ["XLM"]);
    const cancelSpy = vi.spyOn(queryClient, "cancelQueries");
    const clearSpy = vi.spyOn(queryClient, "clear");

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <WalletSessionProvider>
          <SessionProbe />
        </WalletSessionProvider>
      </QueryClientProvider>,
    );

    // Switch / disconnect Stellar wallet
    mocks.stellar = {
      ...mocks.stellar,
      address: STELLAR_B,
      displayAddress: STELLAR_B,
      isConnected: true,
      canSign: true,
    };
    rerender(
      <QueryClientProvider client={queryClient}>
        <WalletSessionProvider>
          <SessionProbe />
        </WalletSessionProvider>
      </QueryClientProvider>,
    );

    expect(cancelSpy).toHaveBeenCalled();
    expect(clearSpy).toHaveBeenCalled();
    expect(queryClient.getQueryData(["watchlist", STELLAR_A])).toBeUndefined();
  });
});
