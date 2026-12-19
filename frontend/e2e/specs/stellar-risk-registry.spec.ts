/**
 * Stellar wallet session + Soroban Risk Registry publish wizard E2E — issue #284
 *
 * Covers (all under APP_MODE=test with mocked Stellar wallet provider):
 *   1. Connecting a test Stellar G... account sets the dual-chain header badge.
 *   2. After a Stellar scan, the publish wizard (Preview → Sign → Submit →
 *      Verified hash link) can be stepped through end-to-end.
 *   3. When the simulated wallet rejects the signature the UI recovers
 *      gracefully (shows an error, does not crash, does not submit).
 *
 * Run:
 *   npm --prefix frontend run test:e2e -- tests/e2e/stellar-risk-registry.spec.ts
 */

import { test, expect } from "../fixtures/test";
import { installMockStellarWallet, mockStellarWalletSession } from "../fixtures/mockStellarWallet";
import { STELLAR_WALLET } from "../fixtures/tokens";
import { mockStellarTokenScanResult } from "../fixtures/mock-data";

// Abbreviated stellar contract address used as a scanned asset.
const ASSET_CONTRACT = "CDLZFC3SYJYDZT7K4VJHRJ6J3Z5H3KJY3J3Z5H3KJY3J3Z5H3KJY3J3Z5";
const MOCK_TX_HASH = "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899";

test.describe("Stellar wallet session and Risk Registry wizard (issue #284)", () => {
  // ---------------------------------------------------------- happy path --
  test.describe("happy path: connect → scan → preview → sign → submit → verify", () => {
    test.beforeEach(async ({ page }) => {
      // Inject mock Freighter wallet into the browser context.
      await installMockStellarWallet(page, {
        address: STELLAR_WALLET,
        network: "stellar-testnet",
      });
      await mockStellarWalletSession(page);

      // Free scan API
      await page.route("**/api/scan/token", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(mockStellarTokenScanResult()),
        }),
      );

      // Registry preview: returns a minimal PreviewData payload.
      await page.route("**/api/stellar/registry/preview", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            xdr: "AAAAAgAAAABe==",
            network: "stellar-testnet",
            networkPassphrase: "Test SDF Network ; September 2015",
            contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4",
            publisher: STELLAR_WALLET,
            assetId: ASSET_CONTRACT,
            reportHash: "abc123reporthashabc123reporthashabc123reporthashabc123reporthashabc1",
            expiresAt: Date.now() + 120_000,
            fee: 100,
            footprint: { readOnly: 2, readWrite: 1, hasRestoreEntry: false },
            simulationPassed: true,
            resourceUsage: { instructions: 50000, readBytes: 1024, writeBytes: 256 },
            assetLabel: "RST",
            score: 23,
            verdict: "favorable",
          }),
        }),
      );

      // Registry submit: returns a transaction hash.
      await page.route("**/api/stellar/registry/submit", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ hash: MOCK_TX_HASH, status: "SUCCESS" }),
        }),
      );

      // Registry verify: confirms on-chain hash matches.
      await page.route("**/api/stellar/registry/verify", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            stage: "success",
            hash: MOCK_TX_HASH,
            ledger: 54321,
            hashMatch: true,
            onchainReportHash: "abc123reporthashabc123reporthashabc123reporthashabc123reporthashabc1",
            localReportHash: "abc123reporthashabc123reporthashabc123reporthashabc123reporthashabc1",
            detail: "On-chain report hash matches the local publication payload.",
            events: [{}],
          }),
        }),
      );

      // Registry history (fire-and-forget in the component).
      await page.route("**/api/stellar/registry/history", (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
      );
    });

    test("restored Stellar address appears in header after wallet install", async ({ page }) => {
      await page.goto("/dashboard");

      // The header should display a truncated version of the Stellar address.
      const headerBtn = page.getByRole("banner").getByRole("button", { name: /GDXHOK/i });
      await expect(headerBtn).toBeVisible({ timeout: 10_000 });
    });

    test("full publish wizard: Preview → sign → submit → verified hash link", async ({
      page,
    }) => {
      // ---- Run a Stellar scan to get the publish button ----
      await page.goto("/scan");

      const chainSelect = page.locator("select").first();
      await chainSelect.selectOption("stellar-testnet");
      await page.locator('input[placeholder*="DexScreener"]').fill(ASSET_CONTRACT);
      await page.getByRole("button", { name: "Run token agents" }).first().click();

      await expect(page.getByText("AI Risk Report")).toBeVisible({ timeout: 15_000 });

      // ---- Step 1: Start preview (simulating) ----
      // The publish button renders inside the risk report card.
      await page.getByRole("button", { name: "Start preview" }).click();

      // Publication preview panel appears with the asset details.
      await expect(page.getByText("Publication preview")).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText("RST")).toBeVisible();
      await expect(page.getByText("favorable")).toBeVisible();

      // ---- Step 2: Sign & submit ----
      await page.getByRole("button", { name: "Sign with wallet & submit" }).click();

      // ---- Step 3+4: Submit + verify ----
      // The component shows "Verified" state on success.
      await expect(
        page.getByText("Published on Stellar Testnet"),
      ).toBeVisible({ timeout: 15_000 });

      // Hash match must be "Verified".
      await expect(page.getByText("Verified").first()).toBeVisible();

      // A link to the explorer with the tx hash must exist.
      const explorerLink = page.getByRole("link", {
        name: /View transaction on Stellar explorer/i,
      });
      await expect(explorerLink).toBeVisible();
      await expect(explorerLink).toHaveAttribute("href", new RegExp(MOCK_TX_HASH));
    });
  });

  // ------------------------------------------- rejection / recovery path --
  test.describe("user-cancelled signing recovery", () => {
    test("graceful recovery when wallet rejects the signature", async ({ page }) => {
      // Install a wallet that throws on signTransaction.
      await page.addInitScript(({ address }: { address: string }) => {
        window.__GR_E2E_WALLET__ = {
          family: "stellar",
          address,
          network: "stellar-testnet",
          walletName: "Freighter (e2e-reject)",
        };
        window.localStorage.setItem("cryptara:selected-wallet-family:v1", "stellar");
        window.localStorage.setItem(
          "cryptara:stellar-display-session:v1",
          JSON.stringify({
            version: 1,
            walletId: "freighter",
            walletName: "Freighter (e2e-reject)",
            adapter: "freighter",
            address,
            network: "stellar-testnet",
          }),
        );
      }, { address: STELLAR_WALLET });

      // Override signTransaction to simulate user rejection.
      await page.addInitScript(() => {
        window.__GR_E2E_SIGN_REJECT__ = true;
      });

      await mockStellarWalletSession(page);

      // Scan API
      await page.route("**/api/scan/token", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(mockStellarTokenScanResult()),
        }),
      );

      // Preview API – returns valid preview so the Sign button is available.
      await page.route("**/api/stellar/registry/preview", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            xdr: "AAAAAgAAAABe==",
            network: "stellar-testnet",
            networkPassphrase: "Test SDF Network ; September 2015",
            contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4",
            publisher: STELLAR_WALLET,
            assetId: ASSET_CONTRACT,
            reportHash: "abc123reporthashabc123reporthashabc123reporthashabc123reporthashabc1",
            expiresAt: Date.now() + 120_000,
            fee: 100,
            footprint: { readOnly: 2, readWrite: 1, hasRestoreEntry: false },
            simulationPassed: true,
            assetLabel: "RST",
            score: 23,
            verdict: "favorable",
          }),
        }),
      );

      // Submit must NOT be called — if it is the test will fail via the error body.
      const submitCalls: string[] = [];
      await page.route("**/api/stellar/registry/submit", (route) => {
        submitCalls.push(route.request().url());
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "submit should not have been called" }),
        });
      });

      // Inject a StellarWalletProvider signTransaction shim that rejects.
      await page.addInitScript(() => {
        // The StellarWalletProvider reads window.__GR_STELLAR_SIGN_FN__ when
        // __GR_E2E_WALLET__ is present.  We override it to throw.
        window.__GR_STELLAR_SIGN_FN__ = async () => {
          throw new Error("User declined the request");
        };
      });

      await page.goto("/scan");

      const chainSelect = page.locator("select").first();
      await chainSelect.selectOption("stellar-testnet");
      await page.locator('input[placeholder*="DexScreener"]').fill(ASSET_CONTRACT);
      await page.getByRole("button", { name: "Run token agents" }).first().click();
      await expect(page.getByText("AI Risk Report")).toBeVisible({ timeout: 15_000 });

      await page.getByRole("button", { name: "Start preview" }).click();
      await expect(page.getByText("Publication preview")).toBeVisible({ timeout: 10_000 });

      await page.getByRole("button", { name: "Sign with wallet & submit" }).click();

      // The UI must show an error state; not crash or leave submit called.
      await expect(
        page.getByText(/failed|declined|error/i).first(),
      ).toBeVisible({ timeout: 10_000 });

      // The start-preview button must reappear so the user can retry.
      await expect(
        page.getByRole("button", { name: "Start preview" }),
      ).toBeVisible({ timeout: 5_000 });

      // No submit was fired.
      expect(submitCalls).toHaveLength(0);
    });
  });
});
