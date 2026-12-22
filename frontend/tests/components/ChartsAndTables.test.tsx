import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={typeof href === "string" ? href : "#"} {...rest}>
      {children}
    </a>
  ),
}));

import { I18nProvider } from "@/i18n/I18nProvider";
import { messages } from "@/i18n/messages";
import { createFormatters } from "@/i18n/format";
import { TrendChart } from "@/components/TrendChart";
import { AgentScoreTrendCard } from "@/components/AgentScoreTrendCard";
import { TokenTable } from "@/components/TokenTable";
import { DataTable, type DataTableColumn } from "@/components/layout/DataTable";
import type { TokenHolding } from "@/server/types";

class ResizeObserverMock {
  private callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element) {
    this.callback(
      [
        {
          target,
          contentRect: { width: 640, height: 320, top: 0, left: 0, right: 640, bottom: 320, x: 0, y: 0 },
        } as ResizeObserverEntry,
      ],
      this as unknown as ResizeObserver,
    );
  }
  unobserve() {}
  disconnect() {}
}

function mockMatchMedia(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function renderI18n(ui: React.ReactElement) {
  return render(
    <I18nProvider locale="en" timeZone="UTC" t={messages("en")} format={createFormatters("en", "UTC")}>
      {ui}
    </I18nProvider>,
  );
}

function expectNoNaN(container: HTMLElement) {
  const attrs = Array.from(container.querySelectorAll("*")).flatMap((node) =>
    Array.from(node.attributes).map((attr) => attr.value),
  );
  expect(attrs.some((value) => value.includes("NaN"))).toBe(false);
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 640 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 320 });
  mockMatchMedia(false);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const trendPoints = [
  { date: "2026-01-01T00:00:00Z", buyRisk: 20, confidence: 80 },
  { date: "2026-01-02T00:00:00Z", buyRisk: 45, confidence: 65 },
  { date: "2026-01-03T00:00:00Z", buyRisk: 60, confidence: 50 },
];

const agentPoints = [
  { date: "2026-01-01T00:00:00Z", score: 72, confidence: 0.85, runId: "r1" },
  { date: "2026-01-02T00:00:00Z", score: 78, confidence: 0.9, runId: "r2" },
];

// ---------------------------------------------------------------------------
// TrendChart
// ---------------------------------------------------------------------------

describe("TrendChart", () => {
  it("shows loading, error, and empty states", () => {
    const { rerender } = renderI18n(<TrendChart data={[]} loading />);
    expect(screen.getByText("Loading trend data...")).toBeTruthy();

    rerender(
      <I18nProvider locale="en" timeZone="UTC" t={messages("en")} format={createFormatters("en", "UTC")}>
        <TrendChart data={[]} error="Provider timeout" />
      </I18nProvider>,
    );
    expect(screen.getByRole("alert").textContent).toContain("Provider timeout");

    rerender(
      <I18nProvider locale="en" timeZone="UTC" t={messages("en")} format={createFormatters("en", "UTC")}>
        <TrendChart data={[]} />
      </I18nProvider>,
    );
    expect(screen.getByText(/No trend data yet/)).toBeTruthy();
  });

  it("renders a single-point series without NaN SVG coordinates", async () => {
    const { container } = renderI18n(<TrendChart data={[trendPoints[0]]} />);
    expect(await screen.findByText("Buy Risk & Confidence Over Time")).toBeTruthy();
    await waitFor(() => expect(container.querySelector("svg")).toBeTruthy());
    expectNoNaN(container);
    expect(screen.getByText(/showing 1 snapshots/)).toBeTruthy();
  });

  it("renders a flat-value series without NaN SVG coordinates", async () => {
    const flat = trendPoints.map((point) => ({ ...point, buyRisk: 50, confidence: 50 }));
    const { container } = renderI18n(<TrendChart data={flat} />);
    await screen.findByText("Buy Risk & Confidence Over Time");
    await waitFor(() => expect(container.querySelector("svg")).toBeTruthy());
    expectNoNaN(container);
  });

  it("toggles between chart and accessible table view", async () => {
    renderI18n(<TrendChart data={trendPoints} />);
    await screen.findByText("Buy Risk & Confidence Over Time");

    const chartButton = screen.getByRole("button", { name: /Chart/ });
    const tableButton = screen.getByRole("button", { name: /Data Table/ });
    expect(chartButton.getAttribute("aria-pressed")).toBe("true");
    expect(tableButton.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(tableButton);
    expect(tableButton.getAttribute("aria-pressed")).toBe("true");

    const table = screen.getByRole("table", { name: "Risk and confidence trajectory table" });
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((header) => header.getAttribute("scope"))).toEqual(["col", "col", "col", "col"]);
    expect(within(table).getByText("60%")).toBeTruthy();
    expect(within(table).getByText("High")).toBeTruthy();

    fireEvent.click(chartButton);
    expect(screen.queryByRole("table", { name: "Risk and confidence trajectory table" })).toBeNull();
  });

  it("formats the chart tooltip with risk, confidence, and zone", async () => {
    const { container } = renderI18n(<TrendChart data={trendPoints} />);
    await screen.findByText("Buy Risk & Confidence Over Time");
    await waitFor(() => expect(container.querySelector("svg")).toBeTruthy());

    const surface = container.querySelector(".recharts-surface");
    expect(surface).toBeTruthy();
    fireEvent.mouseMove(surface as Element, { clientX: 200, clientY: 120 });
    fireEvent.mouseEnter(surface as Element, { clientX: 200, clientY: 120 });

    const tooltip = await screen.findByText("Buy Risk:");
    expect(tooltip).toBeTruthy();
    const zone = screen.getByText("Zone:");
    expect(zone.parentElement?.textContent).toMatch(/Low Risk|Medium Risk|High Risk/);
    expect(screen.getByText("Confidence:")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// AgentScoreTrendCard
// ---------------------------------------------------------------------------

describe("AgentScoreTrendCard", () => {
  it("renders the empty state when there are no points", async () => {
    renderI18n(<AgentScoreTrendCard agent="alpha" displayName="Alpha Agent" scoreKind="risk" points={[]} />);
    expect(await screen.findByText("No data points yet.")).toBeTruthy();
    expect(screen.getByText("Alpha Agent")).toBeTruthy();
  });

  it("renders a single point without a view toggle or NaN coordinates", async () => {
    const { container } = renderI18n(
      <AgentScoreTrendCard agent="alpha" displayName="Alpha Agent" scoreKind="risk" points={[agentPoints[0]]} />,
    );
    expect(await screen.findByText("Alpha Agent")).toBeTruthy();
    expect(screen.getByText("72/100")).toBeTruthy();
    expect(screen.getByText(/Confidence: 85%/)).toBeTruthy();
    expect(screen.queryByRole("group")).toBeNull();
    expectNoNaN(container);
  });

  it("renders a flat series without NaN SVG coordinates", async () => {
    const flat = agentPoints.map((point) => ({ ...point, score: 55 }));
    const { container } = renderI18n(
      <AgentScoreTrendCard agent="alpha" displayName="Alpha Agent" scoreKind="risk" points={flat} />,
    );
    await screen.findByText("Alpha Agent");
    await waitFor(() => expect(container.querySelector("svg")).toBeTruthy());
    expectNoNaN(container);
  });

  it("toggles between chart and table views with accessible headers", async () => {
    renderI18n(<AgentScoreTrendCard agent="alpha" displayName="Alpha Agent" scoreKind="risk" points={agentPoints} />);
    await screen.findByText("Alpha Agent");

    const group = screen.getByRole("group", { name: "Alpha Agent view mode" });
    const chartButton = within(group).getByTitle("View chart");
    const tableButton = within(group).getByTitle("View table");
    expect(chartButton.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(tableButton);
    expect(tableButton.getAttribute("aria-pressed")).toBe("true");

    const table = screen.getByRole("table", { name: "Alpha Agent score history" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.getAttribute("scope"))).toEqual([
      "col",
      "col",
      "col",
    ]);
    expect(within(table).getByText("78")).toBeTruthy();
    expect(within(table).getByText("90%")).toBeTruthy();

    fireEvent.click(chartButton);
    expect(screen.queryByRole("table", { name: "Alpha Agent score history" })).toBeNull();
  });

  it("formats the tooltip score and confidence", async () => {
    const { container } = renderI18n(
      <AgentScoreTrendCard agent="alpha" displayName="Alpha Agent" scoreKind="trust" points={agentPoints} />,
    );
    await screen.findByText("Alpha Agent");
    await waitFor(() => expect(container.querySelector("svg")).toBeTruthy());

    const surface = container.querySelector(".recharts-surface");
    expect(surface).toBeTruthy();
    fireEvent.mouseMove(surface as Element, { clientX: 60, clientY: 60 });
    fireEvent.mouseEnter(surface as Element, { clientX: 60, clientY: 60 });

    expect(await screen.findByText("Score:")).toBeTruthy();
    expect(screen.getByText("Confidence:")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// DataTable
// ---------------------------------------------------------------------------

type Person = { id: string; name: string; score: number };

const people: Person[] = Array.from({ length: 7 }, (_, index) => ({
  id: `p${index + 1}`,
  name: `Person ${String.fromCharCode(71 - index)}`,
  score: (index * 13) % 50,
}));

const personColumns: DataTableColumn<Person>[] = [
  { key: "name", header: "Name", sortable: true, sortValue: (row) => row.name, accessor: (row) => row.name },
  {
    key: "score",
    header: "Score",
    numeric: true,
    sortable: true,
    sortValue: (row) => row.score,
    accessor: (row) => row.score,
  },
  { key: "hidden", header: "Internal", hideOnMobile: true, accessor: () => "secret" },
];

describe("DataTable", () => {
  it("renders an empty state", () => {
    render(<DataTable columns={personColumns} rows={[]} rowKey={(row) => row.id} emptyMessage="Nothing here" />);
    expect(screen.getByText("Nothing here")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("exposes scoped column headers and sorts ascending and descending", () => {
    render(<DataTable columns={personColumns} rows={people.slice(0, 3)} rowKey={(row) => row.id} ariaLabel="People" />);
    const table = screen.getByRole("table", { name: "People" });
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.every((header) => header.getAttribute("scope") === "col")).toBe(true);
    expect(headers[0].getAttribute("aria-sort")).toBe("none");

    fireEvent.click(within(headers[1]).getByRole("button"));
    expect(headers[1].getAttribute("aria-sort")).toBe("ascending");
    const ascending = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[1].textContent);
    expect(ascending).toEqual([...ascending].sort((a, b) => Number(a) - Number(b)));

    fireEvent.click(within(headers[1]).getByRole("button"));
    expect(headers[1].getAttribute("aria-sort")).toBe("descending");
    const descending = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[1].textContent);
    expect(descending).toEqual([...descending].sort((a, b) => Number(b) - Number(a)));
  });

  it("paginates rows with previous and next controls", () => {
    render(
      <DataTable
        columns={personColumns}
        rows={people}
        rowKey={(row) => row.id}
        ariaLabel="Paged people"
        pageSize={3}
      />,
    );
    const table = screen.getByRole("table", { name: "Paged people" });
    expect(within(table).getAllByRole("row")).toHaveLength(4);
    expect(screen.getByText("Page 1 of 3")).toBeTruthy();

    const previous = screen.getByRole("button", { name: "Previous" });
    const next = screen.getByRole("button", { name: "Next" });
    expect((previous as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(next);
    expect(screen.getByText("Page 2 of 3")).toBeTruthy();
    expect(within(table).getByText("Person D")).toBeTruthy();

    fireEvent.click(previous);
    expect(screen.getByText("Page 1 of 3")).toBeTruthy();
  });

  it("transforms rows into a mobile card stack and hides mobile-hidden columns", () => {
    mockMatchMedia(true);
    render(<DataTable columns={personColumns} rows={people.slice(0, 2)} rowKey={(row) => row.id} ariaLabel="Mobile people" />);
    const list = screen.getByRole("list", { name: "Mobile people" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).queryByText("Internal")).toBeNull();
    expect(within(list).getAllByText("Name")).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// TokenTable
// ---------------------------------------------------------------------------

const holdings: TokenHolding[] = [
  { tokenAddress: "0xaaa", symbol: "GOAT", name: "Goat Token", balance: 100, priceUsd: 2, valueUsd: 200, allocationPercent: 20, riskScore: 70 },
  { tokenAddress: "0xbbb", symbol: "USDC", name: "USD Coin", balance: 500, priceUsd: 1, valueUsd: 500, allocationPercent: 50, riskScore: 10 },
  { tokenAddress: "0xccc", symbol: "MEME", name: "Meme Coin", balance: 50, priceUsd: 6, valueUsd: 300, allocationPercent: 30, riskScore: 45 },
];

describe("TokenTable", () => {
  it("renders holdings with scoped headers and empty state support", () => {
    const { rerender } = render(<TokenTable holdings={holdings} />);
    const table = screen.getByRole("table", { name: "Token exposure by holding" });
    expect(within(table).getAllByRole("columnheader").every((h) => h.getAttribute("scope") === "col")).toBe(true);
    expect(within(table).getByText("GOAT")).toBeTruthy();
    expect(within(table).getByText("USD Coin")).toBeTruthy();

    rerender(<TokenTable holdings={[]} />);
    expect(screen.getByText("No token holdings yet.")).toBeTruthy();
  });

  it("sorts tokens by risk ascending and descending", () => {
    render(<TokenTable holdings={holdings} />);
    const table = screen.getByRole("table", { name: "Token exposure by holding" });
    const riskHeader = within(table).getByRole("button", { name: /Risk/ });

    fireEvent.click(riskHeader);
    const riskHeaderCell = within(table).getByRole("columnheader", { name: /Risk/ });
    expect(within(table).getAllByRole("columnheader")[4].getAttribute("aria-sort")).toBe("ascending");
    let symbols = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[0].textContent);
    expect(symbols.map((text) => text?.startsWith("USDC") ? "USDC" : text?.startsWith("MEME") ? "MEME" : "GOAT")).toEqual([
      "USDC",
      "MEME",
      "GOAT",
    ]);

    fireEvent.click(riskHeader);
    expect(riskHeaderCell.getAttribute("aria-sort")).toBe("descending");
    symbols = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[0].textContent);
    expect(symbols.map((text) => text?.startsWith("USDC") ? "USDC" : text?.startsWith("MEME") ? "MEME" : "GOAT")).toEqual([
      "GOAT",
      "MEME",
      "USDC",
    ]);
  });

  it("disables unselected compare boxes at the four-token limit", () => {
    render(
      <TokenTable
        holdings={holdings}
        selectedTokens={["0xaaa", "0xddd", "0xeee", "0xfff"]}
        onToggleCompare={() => undefined}
      />,
    );
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes).toHaveLength(3);
    expect(boxes[0].disabled).toBe(false);
    expect(boxes[1].disabled).toBe(true);
    expect(boxes[2].disabled).toBe(true);
  });
});
