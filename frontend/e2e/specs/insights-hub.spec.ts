/**
 * Insights Hub E2E spec — issue #283
 *
 * Covers:
 *   1. /insights hub loads and shows the search input and pinned modules.
 *   2. Keyword search filters the module list (soroban, allowance, liquidity).
 *   3. Representative Stellar workbench (/insights/storage-lifetime) renders
 *      InsightPageShell with zero console errors.
 *   4. Representative EVM workbench (/insights/allowance-inventory) renders
 *      InsightPageShell with zero console errors.
 *   5. Cmd/Ctrl+K CommandPalette opens, accepts an Insights query, and
 *      navigates to the targeted page.
 *
 * Run:
 *   npm --prefix frontend run test:e2e -- tests/e2e/insights-hub.spec.ts
 */

import { test, expect } from "../fixtures/test";

test.describe("Insights Hub discovery and workbenches (issue #283)", () => {
  // ------------------------------------------------------------------ setup --
  test.beforeEach(async ({ page }) => {
    // Suppress real API traffic – insights pages only need the shell to render.
    await page.route("**/api/insights/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
    );
  });

  // -------------------------------------------------------- hub page renders --
  test("hub page renders heading, search input, and pinned modules", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/insights");

    await expect(page.getByRole("heading", { name: "Insights Hub" })).toBeVisible();
    await expect(page.getByLabel("Search insights modules")).toBeVisible();

    // Pinned section must appear (at least one pinned module exists in the hub).
    await expect(page.getByRole("heading", { name: "Pinned favorites" })).toBeVisible();

    // No JS console errors on initial render.
    expect(
      consoleErrors.filter((e) => !/favicon/i.test(e)),
      `Unexpected console errors: ${JSON.stringify(consoleErrors)}`,
    ).toHaveLength(0);
  });

  // ------------------------------------------------- keyword search: soroban --
  test("search for 'soroban' shows Soroban modules and hides unrelated ones", async ({ page }) => {
    await page.goto("/insights");

    const searchInput = page.getByLabel("Search insights modules");
    await searchInput.fill("soroban");

    // Soroban-related module must appear.
    await expect(page.getByText("Soroban Auth Footprint")).toBeVisible();

    // A purely EVM module ("Proxy Inspector") should not be visible.
    await expect(page.getByText("Proxy Inspector")).toHaveCount(0);
  });

  // ----------------------------------------------- keyword search: allowance --
  test("search for 'allowance' surfaces Allowance Inventory module", async ({ page }) => {
    await page.goto("/insights");

    await page.getByLabel("Search insights modules").fill("allowance");

    await expect(page.getByText("Allowance Inventory")).toBeVisible();
  });

  // ------------------------------------------------ keyword search: liquidity --
  test("search for 'liquidity' surfaces Liquidity Depth module", async ({ page }) => {
    await page.goto("/insights");

    await page.getByLabel("Search insights modules").fill("liquidity");

    await expect(page.getByText("Liquidity Depth")).toBeVisible();
  });

  // --------------------------------------------- empty search shows no match --
  test("search with no matches shows empty-state message", async ({ page }) => {
    await page.goto("/insights");

    await page.getByLabel("Search insights modules").fill("zzznomatch999");

    await expect(page.getByText(/No modules match/i)).toBeVisible();
  });

  // ---------------------------------------- Stellar workbench: storage-lifetime --
  test("storage-lifetime workbench renders InsightPageShell with zero console errors", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/insights/storage-lifetime");

    // The page must have a visible heading or form element that confirms the
    // InsightPageShell rendered correctly.
    await expect(page.getByLabel("Contract ID")).toBeVisible({ timeout: 10_000 });

    // No JS console errors.
    expect(
      consoleErrors.filter((e) => !/favicon/i.test(e)),
      `Console errors on /insights/storage-lifetime: ${JSON.stringify(consoleErrors)}`,
    ).toHaveLength(0);
  });

  // ------------------------------------------- EVM workbench: issuer-control --
  test("issuer-control workbench renders with zero console errors", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/insights/issuer-control");

    await expect(page.getByRole("button", { name: "Inspect issuer controls" })).toBeVisible({
      timeout: 10_000,
    });

    expect(
      consoleErrors.filter((e) => !/favicon/i.test(e)),
      `Console errors on /insights/issuer-control: ${JSON.stringify(consoleErrors)}`,
    ).toHaveLength(0);
  });

  // ---------------------------------------- EVM workbench: allowance-inventory --
  test("allowance-inventory workbench renders with zero console errors", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/insights/allowance-inventory");

    await expect(
      page.getByRole("heading", { name: "Token allowance inventory" }),
    ).toBeVisible({ timeout: 10_000 });

    expect(
      consoleErrors.filter((e) => !/favicon/i.test(e)),
      `Console errors on /insights/allowance-inventory: ${JSON.stringify(consoleErrors)}`,
    ).toHaveLength(0);
  });

  // ------------------------------------------ EVM workbench: proxy-inspector --
  test("proxy-inspector workbench renders with zero console errors", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto("/insights/proxy-inspector");

    await expect(page.getByRole("button", { name: "Inspect proxy" })).toBeVisible({
      timeout: 10_000,
    });

    expect(
      consoleErrors.filter((e) => !/favicon/i.test(e)),
      `Console errors on /insights/proxy-inspector: ${JSON.stringify(consoleErrors)}`,
    ).toHaveLength(0);
  });

  // ------------------------------------------------- CommandPalette shortcut --
  test("Ctrl+K opens CommandPalette and navigates to an Insights page", async ({ page }) => {
    await page.goto("/insights");

    // Open the palette via keyboard shortcut.
    await page.keyboard.press("Control+k");

    // The palette dialog must appear.
    const dialog = page.getByRole("dialog", { name: "Quick navigation" });
    await expect(dialog).toBeVisible({ timeout: 5_000 });

    // Type an insights query.
    await page.keyboard.type("storage");

    // A result for storage-lifetime should appear inside the dialog.
    await expect(dialog.getByText(/storage/i)).toBeVisible();

    // Press Enter to navigate to the first result.
    await page.keyboard.press("Enter");

    // We should have navigated away from /insights to some /insights/* route.
    await expect(page).toHaveURL(/\/insights\//);
  });

  // ----------------------------------- CommandPalette via Search button click --
  test("Search button opens CommandPalette and closes on Escape", async ({ page }) => {
    await page.goto("/insights");

    await page.getByRole("button", { name: "Search routes and insights" }).click();

    const dialog = page.getByRole("dialog", { name: "Quick navigation" });
    await expect(dialog).toBeVisible({ timeout: 5_000 });

    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
  });
});
