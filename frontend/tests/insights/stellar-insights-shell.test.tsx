import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/AppShell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => <div data-testid="app-shell">{children}</div>,
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

vi.mock("@/components/research/account-data-entries/DataEntryInspector", () => ({
  DataEntryInspector: () => <div data-testid="workspace-account-data-entries" />,
}));
vi.mock("@/components/research/account-lineage/AccountLineageWorkspace", () => ({
  AccountLineageWorkspace: () => <div data-testid="workspace-account-lineage" />,
}));
vi.mock("@/components/research/account-signers/AccountSignersWorkbench", () => ({
  AccountSignersWorkbench: () => <div data-testid="workspace-account-signers" />,
}));
vi.mock("@/components/research/authority-history/AuthorityHistory", () => ({
  AuthorityHistory: () => <div data-testid="workspace-authority-history" />,
}));
vi.mock("@/components/research/channel-continuity/ChannelContinuityInspector", () => ({
  ChannelContinuityInspector: () => <div data-testid="workspace-channel-continuity" />,
}));
vi.mock("@/components/research/claimable-balances/ClaimableExplorer", () => ({
  ClaimableExplorer: () => <div data-testid="workspace-claimable-balances" />,
}));
vi.mock("@/components/research/fee-analysis/FeeAnalysisWorkspace", () => ({
  FeeAnalysisWorkspace: () => <div data-testid="workspace-fee-analysis" />,
}));
vi.mock("@/components/research/issuer-control/IssuerControlInspector", () => ({
  IssuerControlInspector: () => <div data-testid="workspace-issuer-control" />,
}));
vi.mock("@/components/research/path-payment/PathPaymentInspector", () => ({
  PathPaymentInspector: () => <div data-testid="workspace-path-payment" />,
}));
vi.mock("@/components/research/quorum-map/QuorumExplorer", () => ({
  QuorumExplorer: () => <div data-testid="workspace-quorum-map" />,
}));
vi.mock("@/components/research/reserve-planner/ReservePlanner", () => ({
  ReservePlanner: () => <div data-testid="workspace-reserve-planner" />,
}));
vi.mock("@/components/research/signing-inspector/SigningInspector", () => ({
  SigningInspector: () => <div data-testid="workspace-signing-inspector" />,
}));
vi.mock("@/components/research/soroban-auth-footprint/SorobanAuthFootprintInspector", () => ({
  SorobanAuthFootprintInspector: () => <div data-testid="workspace-soroban-auth-footprint" />,
}));
vi.mock("@/components/research/spam-dust-review/SpamDustPanel", () => ({
  SpamDustPanel: () => <div data-testid="workspace-spam-dust-review" />,
}));
vi.mock("@/components/research/storage-lifetime/StorageLifetimeInspector", () => ({
  StorageLifetimeInspector: () => <div data-testid="workspace-storage-lifetime" />,
}));
vi.mock("@/components/research/tx-failure-diagnostics/FailureDiagnosisWorkbench", () => ({
  FailureDiagnosisWorkbench: () => <div data-testid="workspace-tx-failure-diagnostics" />,
}));
vi.mock("@/components/research/balance-reconciliation/ReconciliationWorkbench", () => ({
  ReconciliationWorkbench: () => <div data-testid="workspace-balance-reconciliation" />,
}));
vi.mock("@/components/research/stellar-holders/HolderDistribution", () => ({
  HolderDistribution: () => <div data-testid="workspace-stellar-holders" />,
}));

import AccountDataEntriesPage from "@/app/insights/account-data-entries/page";
import AccountLineagePage from "@/app/insights/account-lineage/page";
import AccountSignersPage from "@/app/insights/account-signers/page";
import AuthorityHistoryPage from "@/app/insights/authority-history/page";
import ChannelContinuityPage from "@/app/insights/channel-continuity/page";
import ClaimableBalancesPage from "@/app/insights/claimable-balances/page";
import FeeAnalysisPage from "@/app/insights/fee-analysis/page";
import IssuerControlPage from "@/app/insights/issuer-control/page";
import PathPaymentPage from "@/app/insights/path-payment/page";
import QuorumMapPage from "@/app/insights/quorum-map/page";
import ReservePlannerPage from "@/app/insights/reserve-planner/page";
import SigningInspectorPage from "@/app/insights/signing-inspector/page";
import SorobanAuthFootprintPage from "@/app/insights/soroban-auth-footprint/page";
import SpamDustReviewPage from "@/app/insights/spam-dust-review/page";
import StorageLifetimePage from "@/app/insights/storage-lifetime/page";
import TxFailureDiagnosticsPage from "@/app/insights/tx-failure-diagnostics/page";
import BalanceReconciliationPage from "@/app/insights/balance-reconciliation/page";
import StellarHoldersPage from "@/app/insights/stellar-holders/page";
import InsightsError from "@/app/insights/error";

const STELLAR_INSIGHT_PAGES: Array<{
  slug: string;
  renderPage: () => Promise<ReactNode> | ReactNode;
}> = [
  {
    slug: "account-data-entries",
    renderPage: () => AccountDataEntriesPage({ searchParams: Promise.resolve({ network: "stellar-testnet" }) }),
  },
  {
    slug: "account-lineage",
    renderPage: () => AccountLineagePage(),
  },
  {
    slug: "account-signers",
    renderPage: () => AccountSignersPage(),
  },
  {
    slug: "authority-history",
    renderPage: () => AuthorityHistoryPage(),
  },
  {
    slug: "channel-continuity",
    renderPage: () => ChannelContinuityPage({ searchParams: Promise.resolve({}) }),
  },
  {
    slug: "claimable-balances",
    renderPage: () => ClaimableBalancesPage(),
  },
  {
    slug: "fee-analysis",
    renderPage: () => FeeAnalysisPage({ searchParams: Promise.resolve({}) }),
  },
  {
    slug: "issuer-control",
    renderPage: () => IssuerControlPage(),
  },
  {
    slug: "path-payment",
    renderPage: () => PathPaymentPage(),
  },
  {
    slug: "quorum-map",
    renderPage: () => QuorumMapPage({ searchParams: Promise.resolve({}) }),
  },
  {
    slug: "reserve-planner",
    renderPage: () => ReservePlannerPage(),
  },
  {
    slug: "signing-inspector",
    renderPage: () => SigningInspectorPage({ searchParams: Promise.resolve({}) }),
  },
  {
    slug: "soroban-auth-footprint",
    renderPage: () => SorobanAuthFootprintPage(),
  },
  {
    slug: "spam-dust-review",
    renderPage: () => SpamDustReviewPage({ searchParams: Promise.resolve({}) }),
  },
  {
    slug: "storage-lifetime",
    renderPage: () => StorageLifetimePage(),
  },
  {
    slug: "tx-failure-diagnostics",
    renderPage: () => TxFailureDiagnosticsPage({ searchParams: Promise.resolve({}) }),
  },
  {
    slug: "balance-reconciliation",
    renderPage: () => BalanceReconciliationPage({ searchParams: Promise.resolve({}) }),
  },
  {
    slug: "stellar-holders",
    renderPage: () => StellarHoldersPage({ searchParams: Promise.resolve({}) }),
  },
];

describe("Stellar Insights pages inside InsightPageShell", () => {
  it.each(STELLAR_INSIGHT_PAGES)("mounts $slug cleanly inside InsightPageShell", async ({ slug, renderPage }) => {
    const element = await renderPage();
    render(element);

    expect(screen.getByTestId("app-shell")).toBeTruthy();
    expect(screen.getByTestId(`workspace-${slug}`)).toBeTruthy();
    // InsightPageShell always renders a back navigation link.
    expect(screen.getByRole("link")).toBeTruthy();
  });

  it("renders route-level insights/error.tsx boundary with retry action", () => {
    const reset = vi.fn();
    render(<InsightsError error={new Error("boom")} reset={reset} />);

    expect(screen.getByTestId("app-shell")).toBeTruthy();
    expect(screen.getByText(/This view is unavailable/i)).toBeTruthy();

    const retryButton = screen.getByRole("button", { name: /try again/i });
    fireEvent.click(retryButton);
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
