import { expect, test, type Page } from "@playwright/test";

/**
 * /operations SLO burn-rate dashboard and incident timeline.
 * The page reads /api/health client-side, so each journey fulfils it with a
 * fixture: healthy, degraded provider, and no telemetry at all.
 */
const slo = (over: Record<string, unknown>) => ({
  id: "slo-x", name: "Scan Completion", target: 99, sli: 99.6, burnRateShort: 0.4, burnRateLong: 0.5, ...over,
});

const HEALTHY = {
  slos: [slo({ id: "a", name: "Scan Completion" }), slo({ id: "b", name: "Quote Availability", target: 99.5, sli: 99.8 })],
  incidentTimeline: [],
  providerMatrix: [
    { name: "DexScreener", circuitState: "Closed", p95LatencyMs: 180, uptimePercent: 99.9, runbookUrl: "/docs/RUNBOOKS.md#rb-001" },
  ],
};

const DEGRADED = {
  slos: [
    slo({ id: "a", name: "Scan Completion" }),
    slo({ id: "b", name: "Simulation Success", sli: 97.5, burnRateShort: 3.2, burnRateLong: 2.4 }),
    slo({ id: "c", name: "API Latency", sli: 90, burnRateShort: 14, burnRateLong: 11 }),
    slo({ id: "d", name: "Ledger Lag", insufficientData: true, sli: null, burnRateShort: null, burnRateLong: null }),
  ],
  incidentTimeline: [
    { id: "i1", type: "provider", description: "GoPlus timeouts above threshold", timestamp: "2026-01-01T10:00:00Z", status: "investigating", severity: "high", runbookUrl: "/docs/RUNBOOKS.md#rb-001" },
    { id: "i2", type: "storage", description: "Postgres failover completed", timestamp: "2026-01-01T08:00:00Z", status: "recovered", severity: "medium" },
  ],
  providerMatrix: [
    { name: "GoPlus", circuitState: "Open", p95LatencyMs: 950, uptimePercent: 91.2, runbookUrl: "/docs/RUNBOOKS.md#rb-001" },
    { name: "Soroban RPC", circuitState: "Half-Open", p95LatencyMs: 420, uptimePercent: 98.7, runbookUrl: "/docs/RUNBOOKS.md#rb-002" },
    { name: "Stellar Horizon", circuitState: "Closed", p95LatencyMs: 95, uptimePercent: 99.9, runbookUrl: "/docs/RUNBOOKS.md#rb-002" },
  ],
};

function trackPageErrors(page: Page) {
  const errors: Error[] = [];
  // Next dev-mode hydration warnings are surfaced as pageerrors; they are tracked separately from real crashes.
  page.on("pageerror", (error) => {
    if (!/Hydration failed|hydrat/i.test(error.message)) errors.push(error);
  });
  return errors;
}

async function openWith(page: Page, body: unknown, status = 200) {
  await page.route("**/api/health", (route) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }),
  );
  await page.goto("/operations");
}

test.describe("/operations SLO dashboard", () => {
  test("healthy fixtures show Normal burn and an empty incident state", async ({ page }) => {
    const errors = trackPageErrors(page);
    await openWith(page, HEALTHY);
    const panel = page.getByLabel("Operations SLO Dashboard");
    await expect(panel.getByText("Scan Completion")).toBeVisible();
    await expect(panel.getByText("Normal", { exact: true })).toHaveCount(2);
    await expect(panel.getByText("Critical Burn", { exact: true })).toHaveCount(0);
    await expect(panel.getByText(/No open or active incidents/)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("degraded provider fixtures surface elevated and critical burn plus tripped circuits", async ({ page }) => {
    const errors = trackPageErrors(page);
    await openWith(page, DEGRADED);
    const panel = page.getByLabel("Operations SLO Dashboard");

    await expect(panel.getByText("Critical Burn", { exact: true })).toHaveCount(1);
    await expect(panel.getByText("Elevated Burn", { exact: true })).toHaveCount(1);
    await expect(panel.getByText("Samples Pending", { exact: true })).toHaveCount(1);

    const goplus = panel.getByRole("row", { name: /GoPlus/ });
    await expect(goplus).toContainText("Open");
    await expect(goplus).toContainText("950ms");
    await expect(panel.getByRole("row", { name: /Soroban RPC/ })).toContainText("Half-Open");
    await expect(panel.getByRole("row", { name: /Stellar Horizon/ })).toContainText("Closed");

    expect(errors).toEqual([]);
  });

  test("incident timeline lists entries with status and runbook links", async ({ page }) => {
    await openWith(page, DEGRADED);
    await expect(page.getByText("GoPlus timeouts above threshold")).toBeVisible();
    await expect(page.getByText("Postgres failover completed")).toBeVisible();
    const links = page.getByRole("link", { name: /Operator Runbook Procedure/ });
    await expect(links).toHaveCount(2);
    await expect(links.first()).toHaveAttribute("href", "/docs/RUNBOOKS.md#rb-001");
    await expect(links.nth(1)).toHaveAttribute("href", "/docs/RUNBOOKS.md");
  });

  test("status indicators are exposed accessibly (text labels and progressbars)", async ({ page }) => {
    await openWith(page, DEGRADED);
    // wait for the fixture (not the built-in defaults) to be rendered before enumerating
    await expect(page.getByText("Critical Burn", { exact: true })).toBeVisible();
    const bars = page.getByRole("progressbar");
    await expect(bars).toHaveCount(3);
    for (const bar of await bars.all()) {
      await expect(bar).toHaveAttribute("aria-valuemin", "0");
      await expect(bar).toHaveAttribute("aria-valuemax", "100");
      const now = Number(await bar.getAttribute("aria-valuenow"));
      expect(now).toBeGreaterThanOrEqual(0);
      expect(now).toBeLessThanOrEqual(100);
    }
    // state is carried by text, not colour alone
    const panel = page.getByLabel("Operations SLO Dashboard");
    await expect(panel.getByText("Critical Burn", { exact: true })).toBeVisible();
    await expect(panel.getByRole("table")).toBeVisible();
  });

  test("falls back to built-in SLOs without crashing when /api/health fails", async ({ page }) => {
    const errors = trackPageErrors(page);
    await openWith(page, { error: "unavailable" }, 503);
    const panel = page.getByLabel("Operations SLO Dashboard");
    await expect(panel.getByText("Scan Completion")).toBeVisible();
    await expect(panel.getByText(/No open or active incidents/)).toBeVisible();
    expect(errors).toEqual([]);
  });
});
