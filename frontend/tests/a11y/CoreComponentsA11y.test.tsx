import axe, { type RunOptions } from "axe-core";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Preview as TransactionPreviewData } from "@/server/types";
import { renderWithProviders } from "@/test/renderWithProviders";

const walletState = vi.hoisted(() => ({
  connected: true,
  address: "0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/scan",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: ReactNode; href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("next/image", () => ({
  default: ({ alt = "", priority: _priority, ...props }: { alt?: string; priority?: boolean } & Record<string, unknown>) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img alt={alt} {...props} />
  ),
}));

vi.mock("@/components/WalletConnectButton", () => ({
  WalletConnectButton: () => <button type="button">Connect Wallet</button>,
}));

vi.mock("@/components/OfflineBanner", () => ({ OfflineBanner: () => null }));
vi.mock("@/components/StellarRiskPublishButton", () => ({
  StellarRiskPublishButton: () => <button type="button">Publish risk snapshot</button>,
}));
vi.mock("@/components/RiskSnapshotActions", () => ({
  RiskSnapshotActions: () => null,
}));
vi.mock("@/components/TokenComparisonDrawer", () => ({
  TokenComparisonDrawer: () => null,
}));
vi.mock("@/lib/apiClient", () => ({
  apiRequest: async () => ({ entry: { id: "new-entry" } }),
  listWatchlist: async () => ({ entries: [] }),
  toApiClientError: (cause: unknown) => ({
    kind: "client",
    code: "error",
    message: cause instanceof Error ? cause.message : "Request failed",
    retryable: false,
    recoveryAction: "stop",
  }),
}));
vi.mock("@/components/ThemeToggle", () => ({
  ThemeToggle: () => (
    <button type="button" aria-label="Toggle theme">
      Theme
    </button>
  ),
}));
vi.mock("@/components/commandPalette/CommandTrigger", () => ({
  CommandTrigger: () => (
    <button type="button" aria-label="Open command palette">
      Commands
    </button>
  ),
}));
vi.mock("@/i18n/LocaleSelect", () => ({ LocaleSelect: () => null }));

vi.mock("@/hooks/useWalletSession", () => ({
  useWalletSession: () => ({
    address: walletState.address,
    isConnected: walletState.connected,
    family: "evm",
  }),
}));

vi.mock("@/hooks/useSigning", () => ({
  usePreviewSigningVerdict: () => ({ verdict: null, isVerifying: false }),
  useX402PaymentReceipts: () => ({
    findReceipt: async () => null,
    savePending: vi.fn(),
    markSettled: vi.fn(),
    discard: vi.fn(),
  }),
}));

vi.mock("wagmi", async () => {
  const actual = await vi.importActual<typeof import("wagmi")>("wagmi");
  return {
    ...actual,
    useAccount: () => ({
      address: walletState.address,
      isConnected: walletState.connected,
      chainId: 8453,
      chain: { id: 8453, name: "Base" },
    }),
    useWalletClient: () => ({ data: undefined }),
    usePublicClient: () => undefined,
    useSwitchChain: () => ({ switchChainAsync: vi.fn() }),
  };
});

import { AlertRuleForm } from "@/components/AlertRuleForm";
import { AppShell } from "@/components/AppShell";
import { OperationsSloPanel } from "@/components/OperationsSloPanel";
import { RecoveryClient } from "@/components/RecoveryClient";
import { TokenScanClient } from "@/components/TokenScanClient";
import { TransactionPreview } from "@/components/TransactionPreview";
import { WatchlistAddForm, WatchlistManager } from "@/components/WatchlistClient";

const AXE_OPTIONS: RunOptions = {
  runOnly: {
    type: "tag",
    values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
  },
  // jsdom has no layout or CSS pipeline, so axe-core cannot compute rendered
  // foreground/background colors. Contrast is enforced by `npm run test:contrast`.
  rules: {
    "color-contrast": { enabled: false },
  },
};

function formatViolations(violations: axe.Result[]): string {
  return violations
    .map((violation) => {
      const nodes = violation.nodes.map((node) => `      ${node.html}`).join("\n");
      return `    [${violation.impact}] ${violation.id}: ${violation.help}\n${nodes}`;
    })
    .join("\n");
}

async function expectNoSeriousA11yViolations(container: HTMLElement, context: string) {
  const results = await axe.run(container, AXE_OPTIONS);
  const blocking = results.violations.filter(
    (violation) => violation.impact === "critical" || violation.impact === "serious",
  );

  expect(
    blocking,
    `${context} has ${blocking.length} critical/serious WCAG 2.2 AA violation(s):\n${formatViolations(blocking)}`,
  ).toEqual([]);
}

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 500): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: new Headers({ "content-type": "application/json" }),
  } as unknown as Response;
}

const fetchMock = vi.fn();

beforeEach(() => {
  // axe-core probes canvas APIs in jsdom; return null instead of letting jsdom
  // emit its "Not implemented: getContext" warning for every test.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
  walletState.connected = true;
  walletState.address = "0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18";
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/health")) {
      return jsonResponse({
        slos: [
          { id: "s1", name: "Scan Completion", target: 99, sli: 99.5, burnRateShort: 0.5, burnRateLong: 0.5 },
        ],
        incidentTimeline: [],
        providerMatrix: [
          { name: "Alpha", circuitState: "Closed", p95LatencyMs: 120, uptimePercent: 99.9, runbookUrl: "/r1" },
        ],
      });
    }
    if (url.includes("/api/recovery")) {
      return jsonResponse({ requests: [], staleCount: 0, incidentMode: null });
    }
    if (url.includes("/api/x402/terms")) {
      return jsonResponse({ available: false });
    }
    return jsonResponse({});
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Core component WCAG 2.2 AA regression suite", () => {
  it("AppShell exposes landmarks, skip link, and accessible navigation", async () => {
    const { container } = renderWithProviders(
      <AppShell>
        <h1>Scan</h1>
      </AppShell>,
    );

    await expectNoSeriousA11yViolations(container, "AppShell");
  });

  it("TokenScanClient has labeled scan controls", async () => {
    const { container } = renderWithProviders(<TokenScanClient initialQuery="0x1234567890abcdef1234567890abcdef12345678" />);

    await waitFor(() => expect(screen.getByRole("button", { name: /run token agents/i })).toBeTruthy());
    await expectNoSeriousA11yViolations(container, "TokenScanClient");
  });

  it("TransactionPreview has accessible review controls and risk disclosure", async () => {
    const preview: TransactionPreviewData = {
      title: "Swap MEME to USDC",
      action: "swap",
      fromToken: "MEME",
      toToken: "USDC",
      percent: 25,
      estimatedValueUsd: 120,
      currentRiskScore: 30,
      projectedRiskScore: 42,
      requiresApproval: true,
      network: "Base",
      targetContract: "0x1234567890abcdef1234567890abcdef12345678",
      contractVerified: true,
      explorerUrl: "https://basescan.org/address/0x1234567890abcdef1234567890abcdef12345678",
      slippageBps: 100,
      gasEstimateUsd: 0.25,
      policyStatus: { allowed: true, violations: [] },
    };
    const { container } = renderWithProviders(<TransactionPreview preview={preview} />);

    await waitFor(() => expect(screen.getByText("Swap MEME to USDC")).toBeTruthy());
    await expectNoSeriousA11yViolations(container, "TransactionPreview");
  });

  it("RecoveryClient has labeled wallet and confirmation controls", async () => {
    const { container } = renderWithProviders(
      <RecoveryClient initialWallet="0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18" />,
    );

    await waitFor(() => expect(screen.getByText(/Emergency pause, revoke and recovery/)).toBeTruthy());
    await expectNoSeriousA11yViolations(container, "RecoveryClient");

    fireEvent.click(screen.getByRole("button", { name: /Erase wallet data/ }));
    await screen.findByRole("dialog");
    await expectNoSeriousA11yViolations(container, "RecoveryClient erase dialog");
  });

  it("WatchlistClient has accessible add form and item selection cards", async () => {
    const wallet = "0x742d35Cc6634C0532925a3b844Bc9e7595f2bD18";
    const { container } = renderWithProviders(
      <>
        <WatchlistAddForm wallet={wallet} />
        <WatchlistManager
          wallet={wallet}
          items={[
            {
              entry: {
                id: "wl-1",
                walletAddress: wallet,
                identityKey: "base:0x1234567890abcdef1234567890abcdef12345678",
                chain: "base",
                contractAddress: "0x1234567890abcdef1234567890abcdef12345678",
                symbol: "MEME",
                tokenName: "Meme Token",
                source: "manual",
                createdAt: "2026-01-01T00:00:00.000Z",
                latestScore: 61,
                latestStatus: "completed",
              },
              recentRuns: [],
              totalRuns: 0,
            },
          ]}
        />
      </>,
    );

    await waitFor(() => expect(screen.getByText("MEME")).toBeTruthy());
    await expectNoSeriousA11yViolations(container, "WatchlistClient");
  });

  it("AlertRuleForm labels every control and associates its error region", async () => {
    const { container } = renderWithProviders(<AlertRuleForm />);

    await expectNoSeriousA11yViolations(container, "AlertRuleForm");
  });

  it("OperationsSloPanel has accessible headings, tables, and progress meters", async () => {
    const { container } = renderWithProviders(<OperationsSloPanel />);

    await waitFor(() => expect(screen.getByText("Scan Completion")).toBeTruthy());
    await expectNoSeriousA11yViolations(container, "OperationsSloPanel");
  });
});
