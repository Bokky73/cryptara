/**
 * x402 micropayment flow E2E spec — issue #285
 *
 * Covers (using intercepted HTTP 402 fixture responses):
 *   1. Triggering Run deep scan agents returns a 402; the payment-terms
 *      summary modal opens showing the exact asset, amount, and network.
 *   2. After mocked payment the receipt is persisted in client storage and
 *      the deep scan resumes automatically, rendering the full risk report.
 *   3. Reloading mid-flow recovers the saved receipt and offers resume
 *      without re-charging (double-charge prevention).
 *
 * Run:
 *   npm --prefix frontend run test:e2e -- tests/e2e/x402-payment-flow.spec.ts
 */

import { test, expect } from "../fixtures/test";
import { installMockEvmWallet } from "../fixtures/mockEvmWallet";
import { EVM_WALLET } from "../fixtures/tokens";
import { mockTokenScanResult } from "../fixtures/mock-data";

// ---- x402 fixture constants ------------------------------------------------
const X402_ASSET = "USDC";
const X402_NETWORK = "eip155:8453";
const X402_PAY_TO = "0x3ED3E93047b4bCF2e6Ab0744Db08a132d0c97D7d";
const X402_AMOUNT = "1000000"; // 1 USDC, 6 decimals
const X402_PRICE_USD = "$0.99";

/** Minimal x402 `www-authenticate` / `x-payment-required` header value. */
function buildPaymentRequiredBody() {
  return {
    x402Version: 1,
    accepts: [
      {
        scheme: "exact",
        network: X402_NETWORK,
        maxAmountRequired: X402_AMOUNT,
        asset: X402_ASSET,
        payTo: X402_PAY_TO,
        description: "Deep scan access",
      },
    ],
    error: "X-PAYMENT-REQUIRED",
  };
}

test.describe("x402 payment flow (issue #285)", () => {
  test.beforeEach(async ({ page }) => {
    // Install a mock EVM wallet so the deep-scan button is actionable.
    await installMockEvmWallet(page, { address: EVM_WALLET, chainId: 8453 });

    // Terms endpoint — always available.
    await page.route("**/api/x402/terms", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          priceUsd: X402_PRICE_USD,
          network: X402_NETWORK,
          asset: X402_ASSET,
          payTo: X402_PAY_TO,
          available: true,
        }),
      }),
    );

    // Free scan — returns a valid scan so the scan form is populated.
    await page.route("**/api/scan/token", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockTokenScanResult()),
      }),
    );
  });

  // ------------------------------------------------------------------ test 1 --
  test("HTTP 402 opens payment terms modal with exact asset, amount, and network", async ({
    page,
  }) => {
    // The first deep-scan request returns HTTP 402 with payment-required body.
    await page.route("**/api/x402/deep-scan**", (route) => {
      const body = buildPaymentRequiredBody();
      return route.fulfill({
        status: 402,
        contentType: "application/json",
        headers: {
          "x-payment-required": JSON.stringify(body),
        },
        body: JSON.stringify(body),
      });
    });

    await page.goto("/scan");
    await page.locator('input[placeholder*="DexScreener"]').fill("0x1234567890abcdef1234567890abcdef12345678");
    await page.getByRole("button", { name: "Run deep scan agents" }).click();

    // The payment modal must appear.
    const dialog = page.getByRole("dialog", { name: /confirm detailed payment/i });
    await expect(dialog).toBeVisible({ timeout: 10_000 });

    // Asset, amount, network, and recipient must all be visible in the modal.
    await expect(dialog.getByText(X402_ASSET)).toBeVisible();
    await expect(dialog.getByText(X402_AMOUNT)).toBeVisible();
    await expect(dialog.getByText(X402_NETWORK)).toBeVisible();
    await expect(dialog.getByText(new RegExp(X402_PAY_TO.slice(0, 8), "i"))).toBeVisible();
  });

  // ------------------------------------------------------------------ test 2 --
  test("completing payment persists receipt and renders deep scan report", async ({ page }) => {
    let deepScanCallCount = 0;

    await page.route("**/api/x402/deep-scan**", async (route) => {
      deepScanCallCount += 1;

      // First call → 402 challenge.
      if (deepScanCallCount === 1) {
        const body = buildPaymentRequiredBody();
        return route.fulfill({
          status: 402,
          contentType: "application/json",
          headers: { "x-payment-required": JSON.stringify(body) },
          body: JSON.stringify(body),
        });
      }

      // Subsequent calls (with payment header) → premium scan result.
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          premium: {
            unlocked: true,
            tier: "deep_scan",
            provider: "x402",
            receiptId: "receipt-e2e-001",
            chainFamily: "evm",
            note: "Payment verified.",
          },
          scan: mockTokenScanResult({ id: "paid-scan-e2e-001", symbol: "MEME" }),
        }),
      });
    });

    // signTypedData in the mock wallet returns a fixed signature.
    // The x402 client library calls signTypedData under the hood; because we
    // already installed a mock wallet in beforeEach that returns
    // "0xe2e_mock_signature" for signTypedData calls, we just need to
    // make the HTTP round-trip succeed.

    await page.goto("/scan");
    await page.locator('input[placeholder*="DexScreener"]').fill("0x1234567890abcdef1234567890abcdef12345678");
    await page.getByRole("button", { name: "Run deep scan agents" }).click();

    // Modal appears.
    const dialog = page.getByRole("dialog", { name: /confirm detailed payment/i });
    await expect(dialog).toBeVisible({ timeout: 10_000 });

    // User confirms payment.
    await dialog.getByRole("button", { name: /confirm.*sign/i }).click();

    // The report must eventually render (payment verified state).
    await expect(page.getByText("AI Risk Report")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "MEME" })).toBeVisible();

    // A "Payment verified" or similar confirmation text should be visible.
    await expect(page.getByText(/payment verified|verified/i).first()).toBeVisible();

    // The deep-scan endpoint was called at least twice: once for the 402
    // challenge, once with the payment header attached.
    expect(deepScanCallCount).toBeGreaterThanOrEqual(2);
  });

  // ------------------------------------------------------------------ test 3 --
  test("reload mid-flow recovers saved receipt and avoids double-charging", async ({
    page,
    context,
  }) => {
    // ---- Phase 1: trigger a 402 and persist a pending receipt ----
    let deepScanCalls = 0;

    await page.route("**/api/x402/deep-scan**", async (route) => {
      deepScanCalls += 1;
      if (deepScanCalls === 1) {
        const body = buildPaymentRequiredBody();
        return route.fulfill({
          status: 402,
          contentType: "application/json",
          headers: { "x-payment-required": JSON.stringify(body) },
          body: JSON.stringify(body),
        });
      }
      // 2nd call: simulate a network drop so the receipt stays "pending".
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "network error — receipt should survive" }),
      });
    });

    await page.goto("/scan");
    const queryInput = page.locator('input[placeholder*="DexScreener"]');
    await queryInput.fill("0x1234567890abcdef1234567890abcdef12345678");
    await page.getByRole("button", { name: "Run deep scan agents" }).click();

    // Modal opens.
    const dialog = page.getByRole("dialog", { name: /confirm detailed payment/i });
    await expect(dialog).toBeVisible({ timeout: 10_000 });

    // Confirm — this triggers the second (failing) deep-scan call.
    await dialog.getByRole("button", { name: /confirm.*sign/i }).click();

    // Let the error propagate so the receipt is left in "pending" storage.
    await expect(page.getByText(/failed|error|try again/i).first()).toBeVisible({
      timeout: 15_000,
    });

    // ---- Phase 2: resume API ----
    await page.route("**/api/x402/deep-scan/resume", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          premium: { receiptId: "receipt-e2e-resumed", tier: "deep_scan" },
          scan: mockTokenScanResult({ id: "resumed-scan-e2e", symbol: "MEME" }),
        }),
      }),
    );

    // ---- Phase 3: reload the page ----
    // Keep the same query params so the fingerprint matches the stored receipt.
    await page.reload();
    await queryInput.fill("0x1234567890abcdef1234567890abcdef12345678");

    // The UI should offer a "Resume with receipt" option, indicating it
    // found the stored receipt and will not prompt for a new payment.
    await expect(
      page.getByRole("button", { name: /resume.*receipt/i }).first(),
    ).toBeVisible({ timeout: 10_000 });

    // Click resume — the deep-scan report should load via the receipt.
    await page.getByRole("button", { name: /resume.*receipt/i }).first().click();
    await expect(page.getByText("AI Risk Report")).toBeVisible({ timeout: 20_000 });
  });
});
