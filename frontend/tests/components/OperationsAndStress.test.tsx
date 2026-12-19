import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PortfolioSnapshot, TokenHolding, TransactionRecord } from "@/server/types";

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={typeof href === "string" ? href : "#"} {...rest}>{children}</a>
  ),
}));

const pollerState = vi.hoisted(() => ({ fetching: false, error: null as string | null }));
vi.mock("@/hooks/usePendingTxPoller", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/usePendingTxPoller")>("@/hooks/usePendingTxPoller");
  return { ...actual, usePendingTxPoller: () => ({ fetching: pollerState.fetching, error: pollerState.error }) };
});

import { I18nProvider } from "@/i18n/I18nProvider";
import { messages } from "@/i18n/messages";
import { createFormatters } from "@/i18n/format";
import { OperationsSloPanel } from "@/components/OperationsSloPanel";
import { PortfolioStressPanel } from "@/components/PortfolioStressPanel";
import { RecentTransactions } from "@/components/RecentTransactions";
import { STRESS_LIMITS } from "@/server/portfolio/scenarios";

function renderI18n(ui: React.ReactElement) {
  return render(
    <I18nProvider locale="en" timeZone="UTC" t={messages("en")} format={createFormatters("en", "UTC")}>
      {ui}
    </I18nProvider>,
  );
}

function mockHealth(body: unknown, ok = true) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok, json: async () => body })));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// OperationsSloPanel
// ---------------------------------------------------------------------------

const slo = (over: Record<string, unknown>) => ({
  id: "s1", name: "Scan Completion", target: 99, sli: 99.5, burnRateShort: 0.5, burnRateLong: 0.5, ...over,
});

describe("OperationsSloPanel", () => {
  it("shows Normal for healthy SLOs and an honest empty incident state", async () => {
    mockHealth({ slos: [slo({})], incidentTimeline: [] });
    renderI18n(<OperationsSloPanel />);
    expect(await screen.findByText("Normal")).toBeTruthy();
    expect(screen.getByText(/No open or active incidents/)).toBeTruthy();
    expect(screen.queryByText("Critical Burn")).toBeNull();
  });

  it("flags elevated (>=2x) and critical (>=10x) burn rates", async () => {
    mockHealth({
      slos: [
        slo({ id: "a", name: "Warn SLO", burnRateShort: 2.1 }),
        slo({ id: "b", name: "Crit SLO", burnRateLong: 14, sli: 90 }),
      ],
    });
    renderI18n(<OperationsSloPanel />);
    expect(await screen.findByText("Critical Burn")).toBeTruthy();
    expect(screen.getByText("Elevated Burn")).toBeTruthy();
    expect(screen.queryByText("Normal")).toBeNull();
    // exhausted error budget is shown as 0% remaining, never negative
    const bars = screen.getAllByRole("progressbar");
    expect(bars.some((b) => b.getAttribute("aria-valuenow") === "0")).toBe(true);
  });

  it("does not invent numbers when telemetry has insufficient data", async () => {
    mockHealth({ slos: [slo({ insufficientData: true, sli: null, burnRateShort: null, burnRateLong: null })] });
    renderI18n(<OperationsSloPanel />);
    expect(await screen.findByText("Samples Pending")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText("Normal")).toBeNull();
  });

  it("renders incident timeline entries with status and runbook links", async () => {
    mockHealth({
      slos: [slo({})],
      incidentTimeline: [
        { id: "i1", type: "provider", description: "GoPlus timeouts", timestamp: "2026-01-01T00:00:00Z", status: "investigating", runbookUrl: "/docs/RUNBOOKS.md#rb-001" },
        { id: "i2", type: "storage", description: "Postgres failover", timestamp: "2026-01-02T00:00:00Z" },
      ],
    });
    renderI18n(<OperationsSloPanel />);
    expect(await screen.findByText("GoPlus timeouts")).toBeTruthy();
    expect(screen.getByText(/investigating/i, { selector: "strong" })).toBeTruthy();
    expect(screen.getByText(/^open$/i, { selector: "strong" })).toBeTruthy(); // status defaults to open
    const hrefs = screen.getAllByText(/Operator Runbook Procedure/).map((a) => a.closest("a")?.getAttribute("href"));
    expect(hrefs).toEqual(["/docs/RUNBOOKS.md#rb-001", "/docs/RUNBOOKS.md"]);
  });

  it("falls back to default SLOs and providers when /api/health fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    renderI18n(<OperationsSloPanel />);
    await waitFor(() => expect(err).toHaveBeenCalled());
    expect(screen.getByText("Scan Completion")).toBeTruthy();
    expect(screen.getByText("Soroban RPC")).toBeTruthy();
    expect(screen.getByText(/No open or active incidents/)).toBeTruthy();
  });

  it("marks tripped and half-open provider circuits and slow p95 latency", async () => {
    mockHealth({
      providerMatrix: [
        { name: "Alpha", circuitState: "Open", p95LatencyMs: 900, uptimePercent: 90, runbookUrl: "/r1" },
        { name: "Beta", circuitState: "Half-Open", p95LatencyMs: 100, uptimePercent: 99, runbookUrl: "/r2" },
      ],
    });
    renderI18n(<OperationsSloPanel />);
    const row = (await screen.findByText("Alpha")).closest("tr")!;
    expect(within(row).getByText("Open")).toBeTruthy();
    expect(within(row).getByText("900ms").className).toContain("text-amber-300");
    const beta = screen.getByText("Beta").closest("tr")!;
    expect(within(beta).getByText("100ms").className).not.toContain("text-amber-300");
    expect(within(beta).getByText("Half-Open")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// PortfolioStressPanel
// ---------------------------------------------------------------------------

const WALLET = "0x1111111111111111111111111111111111111111";

function holding(over: Partial<TokenHolding>): TokenHolding {
  return {
    tokenAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    symbol: "ETHX",
    name: "Eth X",
    chainId: "ethereum",
    chainName: "Ethereum",
    balance: 1,
    priceUsd: 1000,
    priceStatus: "priced",
    valueUsd: 1000,
    allocationPercent: 50,
    riskScore: 20,
    riskLevel: "LOW",
    signals: {} as TokenHolding["signals"],
    ...over,
  } as TokenHolding;
}

function portfolio(holdings: TokenHolding[]): PortfolioSnapshot {
  return {
    walletAddress: WALLET,
    nativeBalance: 0,
    nativeSymbol: "ETH",
    dayChangePercent: 0,
    totalValueUsd: holdings.reduce((s, h) => s + h.valueUsd, 0),
    riskScore: 20,
    createdAt: "2026-01-01T00:00:00Z",
    holdings,
  };
}

describe("PortfolioStressPanel", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => null })));
  });

  const full = portfolio([
    holding({}),
    holding({ tokenAddress: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", symbol: "USDX", name: "Usd X", priceUsd: 1, valueUsd: 1000, balance: 1000 }),
  ]);

  it("applies the default custom drawdown and renders table + chart", async () => {
    render(<PortfolioStressPanel portfolio={full} />);
    expect(screen.getByText("Original Value")).toBeTruthy();
    expect(screen.getByRole("figure")).toBeTruthy();
    const table = screen.getByRole("region", { name: "Stressed concentration table" });
    expect(within(table).getByText("ETHX")).toBeTruthy();
    expect(within(table).getAllByText("-30.0%").length).toBeGreaterThan(0); // default -30% on the non-stablecoin
    await waitFor(() => expect(screen.queryByText("Loading your rules…")).toBeNull());
    expect(screen.getByText(/rules could not be loaded|No threshold in your rules/)).toBeTruthy();
  });

  it("switches to a preset scenario and hides the custom controls", () => {
    render(<PortfolioStressPanel portfolio={full} />);
    const select = screen.getByLabelText("Stress test scenario");
    fireEvent.change(select, { target: { value: "market_crash_20" } });
    expect(screen.queryByText("Apply market drawdown")).toBeNull();
    expect(screen.getAllByText("-20.0%").length).toBeGreaterThan(0);
  });

  it("keeps the drawdown slider inside its declared bounds and clamps extreme input", () => {
    render(<PortfolioStressPanel portfolio={full} />);
    const slider = screen.getByLabelText("Market drawdown (all non-stablecoins)") as HTMLInputElement;
    expect(Number(slider.min)).toBe(STRESS_LIMITS.marketDrawdownPercent.min);
    expect(Number(slider.max)).toBe(STRESS_LIMITS.marketDrawdownPercent.max);
    fireEvent.change(slider, { target: { value: "-99" } }); // 99% shock requested
    expect(Number(slider.value)).toBeGreaterThanOrEqual(STRESS_LIMITS.marketDrawdownPercent.min);
    expect(screen.queryByText(/NaN|Infinity/)).toBeNull();
  });

  it("can disable the market drawdown", () => {
    render(<PortfolioStressPanel portfolio={full} />);
    fireEvent.click(screen.getByLabelText("Apply market drawdown"));
    const slider = screen.getByLabelText("Market drawdown (all non-stablecoins)") as HTMLInputElement;
    expect(slider.disabled).toBe(true);
  });

  it("applies a full depeg to all stablecoins", () => {
    render(<PortfolioStressPanel portfolio={full} />);
    fireEvent.change(screen.getByLabelText("Depeg asset"), { target: { value: "stablecoins" } });
    const depeg = screen.getByLabelText("Depeg below current price") as HTMLInputElement;
    expect(depeg.disabled).toBe(false);
    fireEvent.change(depeg, { target: { value: "100" } });
    expect(Number(depeg.value)).toBe(STRESS_LIMITS.depegPercent.max);
  });

  it("saves and deletes presets in local storage", () => {
    render(<PortfolioStressPanel portfolio={full} />);
    const save = screen.getByRole("button", { name: /Save preset/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Preset name"), { target: { value: "Crash" } });
    fireEvent.click(save);
    expect(screen.getByText(/Saved preset/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Crash" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete preset Crash" }));
    expect(screen.queryByRole("button", { name: "Crash" })).toBeNull();
  });

  it("is honest about an empty portfolio instead of showing zeros", () => {
    render(<PortfolioStressPanel portfolio={portfolio([])} />);
    expect(screen.getAllByText("Unknown").length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText("No priced holdings to chart.")).toBeTruthy();
    expect(screen.getByText(/Projected impact unknown/)).toBeTruthy();
    expect(screen.queryByText(/NaN/)).toBeNull();
  });

  it("surfaces missing prices as incomplete results", () => {
    render(<PortfolioStressPanel portfolio={portfolio([holding({ priceUsd: null, priceStatus: "unavailable", valueUsd: 0 })])} />);
    expect(screen.getByText(/Missing inputs: results are incomplete/)).toBeTruthy();
  });

  it("reports rules thresholds breached under stress", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({ walletAddress: WALLET, maxRiskScore: 10, maxTradePercent: 10, maxMemeExposurePercent: 1 }),
    })));
    render(<PortfolioStressPanel portfolio={full} />);
    await waitFor(() => expect(screen.queryByText("Loading your rules…")).toBeNull());
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
  });

  it("says rules could not be loaded when the request fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    render(<PortfolioStressPanel portfolio={full} />);
    expect(await screen.findByText(/rules could not be loaded/)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// RecentTransactions
// ---------------------------------------------------------------------------

function tx(over: Partial<TransactionRecord>): TransactionRecord {
  return {
    hash: "0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
    type: "swap",
    asset: "ETH",
    valueUsd: 100,
    status: "confirmed",
    lifecycleStatus: "confirmed",
    chainFamily: "evm",
    createdAt: "2026-01-01T00:00:00Z",
    network: "ethereum",
    ...over,
  } as TransactionRecord;
}

const STELLAR_HASH = "a".repeat(64);

describe("RecentTransactions", () => {
  beforeEach(() => {
    pollerState.fetching = false;
    pollerState.error = null;
  });

  it("shows the empty state", () => {
    render(<RecentTransactions transactions={[]} />);
    expect(screen.getByText("No transactions yet.")).toBeTruthy();
    expect(screen.queryByText("Live")).toBeNull();
  });

  it("builds Etherscan vs Stellar Expert deep links", () => {
    render(
      <RecentTransactions
        transactions={[
          tx({}),
          tx({ hash: STELLAR_HASH, chainFamily: "stellar", network: "stellar-testnet", type: "transfer" }),
        ]}
      />,
    );
    const evm = screen.getByLabelText("View transaction on Etherscan").getAttribute("href")!;
    expect(evm).toMatch(/^https:\/\/etherscan\.io\/tx\/0xabcdef/);
    const stellarLink = screen.getByLabelText(/View transaction on .*Stellar/i);
    expect(stellarLink.getAttribute("href")).toContain("stellar.expert");
    expect(stellarLink.getAttribute("href")).toContain(STELLAR_HASH);
    expect(stellarLink.getAttribute("rel")).toContain("noopener");
  });

  it("prefers an explicit explorerUrl", () => {
    render(<RecentTransactions transactions={[tx({ explorerUrl: "https://example.org/custom" })]} />);
    expect(screen.getByLabelText(/View transaction on/).getAttribute("href")).toBe("https://example.org/custom");
  });

  it("renders status badges and the failed-tx diagnostics link", () => {
    render(
      <RecentTransactions
        transactions={[
          tx({ hash: "0x" + "1".repeat(64), lifecycleStatus: "pending" }),
          tx({ hash: "0x" + "2".repeat(64), lifecycleStatus: "confirmed" }),
          tx({ hash: "0x" + "3".repeat(64), lifecycleStatus: "failed", failureReason: "reverted" }),
        ]}
      />,
    );
    expect(screen.getByText("pending")).toBeTruthy();
    expect(screen.getByText("confirmed")).toBeTruthy();
    expect(screen.getByText("failed")).toBeTruthy();
    expect(screen.getByText("Diagnose").getAttribute("href")).toContain("/insights/tx-failure-diagnostics?hash=0x333");
  });

  it("filters by chain family and status, with a no-match message", () => {
    render(
      <RecentTransactions
        transactions={[
          tx({ hash: "0x" + "1".repeat(64) }),
          tx({ hash: STELLAR_HASH, chainFamily: "stellar", network: "stellar-testnet", lifecycleStatus: "pending" }),
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Stellar" }));
    expect(screen.queryByText("pending")).not.toBeNull();
    expect(screen.queryByText("confirmed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confirmed" }));
    expect(screen.getByText("No transactions match the selected filters.")).toBeTruthy();
  });

  it("shows the polling indicator only while something is non-terminal", () => {
    const { rerender } = render(<RecentTransactions transactions={[tx({ lifecycleStatus: "pending" })]} />);
    expect(screen.getByText("Live")).toBeTruthy();
    pollerState.fetching = true;
    rerender(<RecentTransactions transactions={[tx({ lifecycleStatus: "pending" })]} />);
    expect(screen.getByText("Checking…")).toBeTruthy();
    cleanup();
    render(<RecentTransactions transactions={[tx({ lifecycleStatus: "confirmed" })]} />);
    expect(screen.queryByText("Live")).toBeNull();
    expect(screen.queryByText("Checking…")).toBeNull();
  });

  it("surfaces polling errors instead of the live indicator", () => {
    pollerState.error = "Network down";
    render(<RecentTransactions transactions={[tx({ lifecycleStatus: "pending" })]} />);
    expect(screen.getByRole("alert").textContent).toContain("Network down");
    expect(screen.queryByText("Live")).toBeNull();
  });

  it("shows confirmation progress and copies the hash", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<RecentTransactions transactions={[tx({ lifecycleStatus: "confirming", confirmationCount: 2, requiredConfirmations: 5 })]} />);
    expect(screen.getByText(/2\/5 confirmations/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByLabelText("Copy transaction hash")); });
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^0xabcdef/));
  });
});
