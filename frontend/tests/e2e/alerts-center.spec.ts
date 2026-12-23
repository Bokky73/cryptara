import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../../e2e/fixtures/test";
import { setWalletSessionCookie } from "../../e2e/fixtures/auth";
import { installMockEvmWallet, mockEvmWalletSession } from "../../e2e/fixtures/mockEvmWallet";
import { EVM_WALLET } from "../../e2e/fixtures/tokens";

const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

type AlertSeverity = "low" | "medium" | "high" | "critical";
type AlertStatus = "triggered" | "acknowledged" | "recovered";

type MockAlert = {
  id: string;
  walletAddress: string;
  ruleId: string;
  triggerType: string;
  observationKey: string;
  status: AlertStatus;
  severity: AlertSeverity;
  message: string;
  beforeValue: number;
  afterValue: number;
  triggeredAt: string;
  acknowledgedAt?: string;
  evidenceBefore: Record<string, unknown>;
  evidenceAfter: Record<string, unknown>;
  evidenceData: Record<string, unknown>;
  deliveryCount: number;
  observableHistoryCount: number;
  deliverySummary: {
    delivered: string[];
    failed: Array<{ channel: string; error: string }>;
    skipped: Array<{ channel: string; reason: string }>;
    pending: string[];
  };
  matchingRule: { triggerType: string; severity: AlertSeverity };
};

function mockAlert(input: {
  id: string;
  triggerType: string;
  observationKey: string;
  severity: AlertSeverity;
  message: string;
  triggeredAt: string;
}): MockAlert {
  return {
    id: input.id,
    walletAddress: EVM_WALLET,
    ruleId: `rule_${input.id}`,
    triggerType: input.triggerType,
    observationKey: input.observationKey,
    status: "triggered",
    severity: input.severity,
    message: input.message,
    beforeValue: 40,
    afterValue: 80,
    triggeredAt: input.triggeredAt,
    evidenceBefore: {
      runId: `run_before_${input.id}`,
      agent: "risk",
      label: "Before",
      detail: "Score before update",
      sourceLabels: ["Base RPC"],
    },
    evidenceAfter: {
      runId: `run_after_${input.id}`,
      agent: "risk",
      label: "After",
      detail: "Score after update",
      sourceLabels: ["Base RPC"],
      sourceSnapshotHash: `sha256:after-${input.id}`,
    },
    evidenceData: {
      runId: `run_after_${input.id}`,
      observationId: `obs_after_${input.id}`,
      sourceSnapshotHashAfter: `sha256:after-${input.id}`,
      evidenceAfterObservationId: `obs_after_${input.id}`,
      evidenceAfterHash: `sha256:after-${input.id}`,
      deteriorationObservationIds: [],
    },
    deliveryCount: 1,
    observableHistoryCount: 2,
    deliverySummary: {
      delivered: ["in_app"],
      failed: [],
      skipped: [],
      pending: [],
    },
    matchingRule: { triggerType: input.triggerType, severity: input.severity },
  };
}

function alertHistoryPayload(alerts: MockAlert[]) {
  return {
    walletAddress: EVM_WALLET,
    alerts,
    counts: {
      triggered: alerts.filter((alert) => alert.status === "triggered").length,
      recovered: alerts.filter((alert) => alert.status === "recovered").length,
      acknowledged: alerts.filter((alert) => alert.status === "acknowledged").length,
    },
  };
}

const basePreferences = {
  id: "pref_e2e",
  walletAddress: EVM_WALLET,
  chainFamily: "evm",
  network: "legacy-evm",
  channels: {
    in_app: { enabled: true, minimumSeverity: "low" },
    email: { enabled: false, minimumSeverity: "high" },
    telegram: { enabled: false, minimumSeverity: "high" },
    discord: { enabled: false, minimumSeverity: "high" },
    slack: { enabled: false, minimumSeverity: "high" },
    pagerduty: { enabled: false, minimumSeverity: "critical" },
  },
  quietHours: { enabled: false, start: "22:00", end: "07:00", timeZone: "UTC" },
  digestCadence: "off",
  dedupeWindowMinutes: 30,
  updatedAt: "2026-01-02T00:00:00.000Z",
};

async function setRangeValue(locator: Locator, value: number) {
  await locator.evaluate((element, next) => {
    const input = element as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, String(next));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

function historySection(page: Page) {
  return page.getByRole("heading", { name: "Alert history" }).locator("xpath=ancestor::section[1]");
}

test.describe("Alerts center (issue #279)", () => {
  test("creates an alert rule via AlertRuleForm and persists it in the rules list", async ({ page, context, request }) => {
    await installMockEvmWallet(page);
    await mockEvmWalletSession(page, EVM_WALLET);
    await setWalletSessionCookie(context, BASE_URL, EVM_WALLET);
    await request.post(`${BASE_URL}/api/dev/reset`);

    await page.goto("/alerts");
    await expect(page.getByRole("heading", { name: "Alert rules + history" })).toBeVisible();

    const form = page.locator("form").filter({ has: page.getByRole("heading", { name: "New alert rule" }) });
    await expect(form.getByRole("button", { name: "Create rule" })).toBeEnabled();
    await form.getByLabel("Trigger").selectOption("liquidity_drop");
    await expect(form.getByText("Trigger when onchain pair liquidity")).toBeVisible();

    await form.getByLabel("Observation key (optional)").fill("onchain:base:0xabc");
    await setRangeValue(form.locator("label", { hasText: "Threshold" }).locator('input[type="range"]'), 25000);
    await setRangeValue(form.locator("label", { hasText: "Hysteresis" }).locator('input[type="range"]'), 5000);
    await setRangeValue(form.locator("label", { hasText: "Cooldown minutes" }).locator('input[type="range"]'), 30);
    await form.getByRole("button", { name: "High", exact: true }).click();

    const createResponse = page.waitForResponse(
      (response) => response.url().includes("/api/alerts/rules") && response.request().method() === "POST",
    );
    await form.getByRole("button", { name: "Create rule" }).click();
    const response = await createResponse;

    expect(response.ok()).toBeTruthy();
    expect(response.request().postDataJSON()).toMatchObject({
      walletAddress: EVM_WALLET,
      triggerType: "liquidity_drop",
      observationKey: "onchain:base:0xabc",
      threshold: 25000,
      hysteresis: 5000,
      cooldownMinutes: 30,
      severity: "high",
      enabled: true,
    });
    await expect(form.getByText(/Saved/)).toBeVisible();

    const scopedRule = page.locator("article").filter({ hasText: "Scoped to onchain:base:0xabc" });
    await expect(scopedRule).toBeVisible({ timeout: 15_000 });
    await expect(scopedRule).toContainText("liquidity drop");
    await expect(scopedRule).toContainText("high");

    await page.reload();
    await expect(page.getByRole("heading", { name: /Active rules \(\d+\)/ })).toBeVisible();
    await expect(page.locator("article").filter({ hasText: "Scoped to onchain:base:0xabc" })).toContainText("liquidity drop");
  });

  test("filters alerts by severity, acknowledges an alert, and keeps status after reload", async ({ page, context }) => {
    await installMockEvmWallet(page);
    await mockEvmWalletSession(page, EVM_WALLET);
    await setWalletSessionCookie(context, BASE_URL, EVM_WALLET);

    const alerts: MockAlert[] = [
      mockAlert({
        id: "al_critical",
        triggerType: "critical_risk",
        observationKey: "scan:base:0x111",
        severity: "critical",
        message: "Critical risk threshold breached",
        triggeredAt: "2026-01-02T10:00:00.000Z",
      }),
      mockAlert({
        id: "al_high",
        triggerType: "liquidity_drop",
        observationKey: "scan:base:0x222",
        severity: "high",
        message: "Liquidity dropped below threshold",
        triggeredAt: "2026-01-02T09:00:00.000Z",
      }),
      mockAlert({
        id: "al_low",
        triggerType: "portfolio_concentration",
        observationKey: "portfolio:base",
        severity: "low",
        message: "Concentration drift detected",
        triggeredAt: "2026-01-02T08:00:00.000Z",
      }),
    ];

    await page.route(/\/api\/alerts\/alerts(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(alertHistoryPayload(alerts)),
      });
    });
    await page.route("**/api/alerts/alerts/*/acknowledge", async (route) => {
      const url = route.request().url();
      const alertId = decodeURIComponent(url.split("/").slice(-2)[0]);
      const target = alerts.find((alert) => alert.id === alertId);
      if (target) {
        target.status = "acknowledged";
        target.acknowledgedAt = "2026-01-02T10:05:00.000Z";
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(target ?? {}),
      });
    });
    await page.route("**/api/alerts/deliveries**", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) });
    });
    await page.route("**/api/alerts/preferences**", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(basePreferences) });
    });
    await page.route("**/api/alerts/rules**", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) });
    });

    await page.goto("/alerts");
    await expect(page.getByRole("heading", { name: "Alert history" })).toBeVisible();
    await expect(page.getByText("Critical risk threshold breached")).toBeVisible();
    await expect(page.getByText("Liquidity dropped below threshold")).toBeVisible();
    await expect(page.getByText("Concentration drift detected")).toBeVisible();

    const history = historySection(page);

    await history.getByRole("button", { name: "Critical", exact: true }).click();
    await expect(page.getByText("Critical risk threshold breached")).toBeVisible();
    await expect(page.getByText("Liquidity dropped below threshold")).toHaveCount(0);
    await expect(page.getByText("Concentration drift detected")).toHaveCount(0);

    await history.getByRole("button", { name: "Warning", exact: true }).click();
    await expect(page.getByText("Liquidity dropped below threshold")).toBeVisible();
    await expect(page.getByText("Critical risk threshold breached")).toHaveCount(0);
    await expect(page.getByText("Concentration drift detected")).toHaveCount(0);

    await history.getByRole("button", { name: "All", exact: true }).click();
    const criticalCard = page.locator("article").filter({ hasText: "Critical risk threshold breached" });
    await expect(criticalCard).toBeVisible();

    const acknowledgeResponse = page.waitForResponse(
      (response) => response.url().includes("/api/alerts/alerts/") && response.url().endsWith("/acknowledge"),
    );
    await criticalCard.getByRole("button", { name: "Acknowledge", exact: true }).click();
    expect((await acknowledgeResponse).ok()).toBeTruthy();

    await expect(history.getByText("1 acknowledged")).toBeVisible();
    await expect(criticalCard.getByRole("button", { name: "Acknowledge", exact: true })).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole("heading", { name: "Alert history" })).toBeVisible();
    await expect(historySection(page).getByText("1 acknowledged")).toBeVisible({ timeout: 10_000 });

    const reloadedCritical = page.locator("article").filter({ hasText: "Critical risk threshold breached" });
    await expect(reloadedCritical.getByRole("button", { name: "Acknowledge", exact: true })).toHaveCount(0);

    await historySection(page).getByRole("button", { name: /Unacknowledged/ }).click();
    await expect(page.getByText("Critical risk threshold breached")).toHaveCount(0);
    await expect(page.getByText("Liquidity dropped below threshold")).toBeVisible();
  });

  test("configures the quiet-hours window and shows delivery health indicators", async ({ page, context }) => {
    await installMockEvmWallet(page);
    await mockEvmWalletSession(page, EVM_WALLET);
    await setWalletSessionCookie(context, BASE_URL, EVM_WALLET);

    const prefs = structuredClone(basePreferences);

    await page.route("**/api/alerts/preferences**", async (route) => {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        Object.assign(prefs, body, { updatedAt: "2026-01-02T11:00:00.000Z" });
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(prefs) });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(prefs) });
    });
    await page.route(/\/api\/alerts\/alerts(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(alertHistoryPayload([])),
      });
    });
    await page.route("**/api/alerts/rules**", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) });
    });

    await page.goto("/alerts");
    await expect(page.getByRole("heading", { name: "Notification preferences" })).toBeVisible();

    await expect(page.getByText("Active & syncing")).toBeVisible();
    await expect(page.getByText("SMTP reachable")).toBeVisible();
    await expect(page.getByText("Rate limit backoff (1 retry pending)")).toBeVisible();
    await expect(page.getByText("Webhook 404 - endpoint missing")).toBeVisible();
    await expect(page.getByText("delivered", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("retrying", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("failed", { exact: true }).first()).toBeVisible();

    await page.getByLabel("Quiet hours").check();
    await page.getByLabel("Time zone").fill("America/New_York");
    await page.getByLabel("Quiet start").fill("23:00");
    await page.getByLabel("Quiet end").fill("06:30");

    const preview = page.getByText("Timezone Preview:").locator("..");
    await expect(preview).toBeVisible();
    await expect(preview).toContainText(/Critical alerts always bypass quiet hours/);
    await expect(page.getByText(/Quiet Hours Configured \(23:00 - 06:30 America\/New_York\)/)).toBeVisible();

    const saveResponse = page.waitForResponse(
      (response) => response.url().includes("/api/alerts/preferences") && response.request().method() === "PUT",
    );
    await page.getByRole("button", { name: "Save preferences" }).click();
    const response = await saveResponse;

    expect(response.ok()).toBeTruthy();
    expect(response.request().postDataJSON()).toMatchObject({
      quietHours: {
        enabled: true,
        start: "23:00",
        end: "06:30",
        timeZone: "America/New_York",
      },
    });
    await expect(page.getByText(/Saved/).last()).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Notification preferences" })).toBeVisible();
    await expect(page.getByLabel("Quiet hours")).toBeChecked();
    await expect(page.getByLabel("Time zone")).toHaveValue("America/New_York");
    await expect(page.getByText(/Quiet Hours Configured \(23:00 - 06:30 America\/New_York\)/)).toBeVisible();
    await expect(page.getByText("Timezone Preview:")).toBeVisible();
  });
});
