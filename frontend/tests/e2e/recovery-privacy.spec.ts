import { expect, test } from "../../e2e/fixtures/test";
import { setWalletSessionCookie } from "../../e2e/fixtures/auth";
import { EVM_WALLET, STELLAR_WALLET, evmTokens } from "../../e2e/fixtures/tokens";

const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
const DEMO_SPENDER = "0x3ED3E93047b4bCF2e6Ab0744Db08a132d0c97D7d";
const DEMO_EVM_TOKEN = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const TRUSTLINE_ASSET = "USDC:GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ERASURE_SHA256 = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
const AUDIT_HASH = "c0ffee1234567890abcdef1234567890abcdef1234567890abcdef1234567890";

function recoveryRecord(overrides: Record<string, unknown>) {
  return {
    id: "rec_fixture",
    walletAddress: EVM_WALLET,
    recoveryType: "revoke_allowance",
    chainId: "ethereum-sepolia",
    chainFamily: "evm",
    status: "prepared",
    consequences: ["Sets the token allowance to zero so the spender can no longer move funds."],
    requestedAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:05:00.000Z",
    ...overrides,
  };
}

function collectPageErrors(page: import("@playwright/test").Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  return errors;
}

test.describe("Recovery and privacy control center", () => {
  test.describe.configure({ timeout: 90_000 });
  test.beforeEach(async ({ page }) => {
    // WalletConnect AppKit probes its hosted project-limits endpoint on boot.
    // Fixture responses keep the run deterministic and avoid external 403 noise.
    await page.route("https://api.web3modal.org/**", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });
  });

  test("lists EVM allowance and prepares an emergency revoke review", async ({ page, context }) => {
    const errors = collectPageErrors(page);
    await setWalletSessionCookie(context, BASE_URL, EVM_WALLET);

    const allowanceRecord = recoveryRecord({
      id: "rec_allowance",
      asset: evmTokens.meme.address,
      consumer: DEMO_SPENDER,
      amount: "0",
      isInfiniteApproval: true,
    });

    await page.route(/\/api\/recovery(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          requests: [allowanceRecord],
          incidentMode: null,
          staleCount: 0,
          policyVersion: "v1",
        }),
      });
    });

    let preparedBody: Record<string, unknown> | null = null;
    await page.route(/\/api\/recovery\/allowance$/, async (route) => {
      preparedBody = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          recovery: recoveryRecord({
            id: "rec_prepared_allowance",
            asset: preparedBody.asset,
            consumer: preparedBody.consumer,
            amount: "0",
          }),
        }),
      });
    });

    const hydrated = page.waitForRequest((request) => /\/api\/recovery(\?.*)?$/.test(request.url()));
    await page.goto("/recovery");
    await hydrated;
    await page.getByLabel("Connected wallet").fill(EVM_WALLET);

    await expect(page.getByRole("heading", { name: "Revoke EVM allowance" })).toBeVisible();
    await expect(page.getByText("Recovery history")).toBeVisible();
    await expect(page.getByText(evmTokens.meme.address)).toBeVisible();
    await expect(page.getByText(DEMO_SPENDER)).toBeVisible();

    const revokeCard = page.locator("article", { has: page.getByRole("heading", { name: "Revoke EVM allowance" }) });
    await revokeCard.getByRole("button", { name: "Prepare in wallet" }).click();

    const dialog = page.getByText("Confirm onchain broadcast").locator("..");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: /revoke allowance/i })).toBeVisible();
    await expect(page.getByText("Prepared recovery")).toBeVisible();
    await expect(page.getByText(/Consequences \(do not hide reserve/)).toBeVisible();
    await expect(page.getByText(/Sets the token allowance to zero/).first()).toBeVisible();

    expect(preparedBody).toMatchObject({
      walletAddress: EVM_WALLET,
      action: "revoke",
      chainFamily: "evm",
      asset: DEMO_EVM_TOKEN,
      consumer: DEMO_SPENDER,
    });

    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("Confirm onchain broadcast")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("lists Stellar trustlines and prepares trustline removal review", async ({ page, context }) => {
    const errors = collectPageErrors(page);
    await setWalletSessionCookie(context, BASE_URL, STELLAR_WALLET);

    const trustlineRecord = recoveryRecord({
      id: "rec_trustline",
      walletAddress: STELLAR_WALLET,
      recoveryType: "remove_trustline",
      chainId: "stellar-testnet",
      chainFamily: "stellar",
      asset: TRUSTLINE_ASSET,
      consequences: ["Removes the trustline and releases the XLM base reserve."],
    });

    await page.route(/\/api\/recovery(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          requests: [trustlineRecord],
          incidentMode: null,
          staleCount: 0,
          policyVersion: "v1",
        }),
      });
    });

    await page.route(/\/api\/recovery\/trustline$/, async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          recovery: recoveryRecord({
            id: "rec_prepared_trustline",
            walletAddress: STELLAR_WALLET,
            recoveryType: "remove_trustline",
            chainId: "stellar-testnet",
            chainFamily: "stellar",
            asset: body.asset,
          }),
        }),
      });
    });

    const hydrated = page.waitForRequest((request) => /\/api\/recovery(\?.*)?$/.test(request.url()));
    await page.goto("/recovery");
    await hydrated;
    await page.getByLabel("Connected wallet").fill(STELLAR_WALLET);

    await expect(page.getByRole("heading", { name: "Remove Stellar trustline" })).toBeVisible();
    await expect(page.getByText("Recovery history")).toBeVisible();
    await expect(page.getByText(TRUSTLINE_ASSET)).toBeVisible();

    const trustlineCard = page.locator("article", { has: page.getByRole("heading", { name: "Remove Stellar trustline" }) });
    await trustlineCard.getByRole("button", { name: "Prepare in wallet" }).click();

    const dialog = page.getByText("Confirm onchain broadcast").locator("..");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: /remove trustline/i })).toBeVisible();
    await expect(dialog.getByText(/64-char hex/)).toBeVisible();

    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("Confirm onchain broadcast")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("downloads a redacted privacy audit bundle and displays the erasure SHA-256 receipt", async ({ page, context }) => {
    const errors = collectPageErrors(page);
    await setWalletSessionCookie(context, BASE_URL, EVM_WALLET);

    await page.route(/\/api\/recovery(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ requests: [], incidentMode: null, staleCount: 0, policyVersion: "v1" }),
      });
    });

    await page.route(/\/api\/wallet-privacy\/audit-export$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          bundle: {
            version: "1.0",
            generatedAt: "2024-01-01T00:00:00.000Z",
            product: { name: "cryptara", version: "0.1.0" },
            scope: { walletHash: "hashed-wallet", chainFamily: "evm", recordIds: [] },
            decisions: [],
            approvals: [],
            transactions: [],
            manifest: { algorithm: "sha256", sha256: AUDIT_HASH },
          },
          hash: AUDIT_HASH,
        }),
      });
    });

    await page.route(/\/api\/wallet-privacy\/delete$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          deletedAt: "2024-01-01T00:10:00.000Z",
          walletAddress: EVM_WALLET,
          receipt: {
            sha256: ERASURE_SHA256,
            body: {
              receiptId: "receipt_fixture_001",
              totalDeleted: 7,
              totalAnonymized: 2,
              residueCheckPassed: true,
            },
          },
        }),
      });
    });

    const hydrated = page.waitForRequest((request) => /\/api\/recovery(\?.*)?$/.test(request.url()));
    await page.goto("/recovery");
    await hydrated;
    await page.getByLabel("Connected wallet").fill(EVM_WALLET);

    await page.getByRole("button", { name: "Audit export" }).click();
    const exportDialog = page.getByRole("dialog", { name: "Audit bundle privacy preview" });
    await expect(exportDialog).toBeVisible();
    await expect(exportDialog.getByText(/PII redaction is ON/)).toBeVisible();

    await exportDialog.getByRole("checkbox").check();
    const downloadPromise = page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: "Download JSON bundle" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^cryptara-audit-\d{4}-\d{2}-\d{2}\.json$/);
    const downloadedPath = await download.path();
    const downloadedText = await import("node:fs/promises").then((fs) => fs.readFile(downloadedPath!, "utf8"));
    expect(downloadedText).toContain(AUDIT_HASH);
    await expect(page.getByText(new RegExp(`Redacted JSON bundle downloaded \\(hash ${AUDIT_HASH.slice(0, 12)}`))).toBeVisible();

    await page.getByRole("button", { name: "Erase wallet data" }).click();
    const eraseDialog = page.getByRole("dialog");
    await expect(eraseDialog.getByRole("heading", { name: "Permanently erase wallet data" })).toBeVisible();
    await eraseDialog.getByPlaceholder("Type ERASE or last 4 digits").fill("ERASE");
    await eraseDialog.getByRole("button", { name: "Confirm Erase" }).click();

    await expect(page.getByText("Erasure Receipt Verified")).toBeVisible();
    await expect(page.getByText(`Receipt SHA-256: ${ERASURE_SHA256}`)).toBeVisible();
    await expect(page.getByText("Receipt ID: receipt_fixture_001")).toBeVisible();
    await expect(page.getByText("Records deleted: 7")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("prompts unauthenticated visitors without exposing recovery controls", async ({ page }) => {
    const errors = collectPageErrors(page);
    await page.route(/\/api\/recovery(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: "auth_error", reason: "wallet_session_required" }),
      });
    });

    await page.goto("/recovery");

    await expect(page.getByText(/Connect a wallet to inspect and prepare recovery actions/)).toBeVisible();
    await expect(page.getByLabel("Connected wallet")).toHaveValue("");
    for (const button of await page.getByRole("button", { name: "Prepare in wallet" }).all()) {
      await expect(button).toBeDisabled();
    }
    await expect(page.getByRole("button", { name: "Erase wallet data" })).toBeDisabled();
    await expect(page.getByRole("heading", { name: "Recovery history" })).toHaveCount(0);
    await expect(page.getByText("Erasure Receipt Verified")).toHaveCount(0);
    await expect(page.getByText(EVM_WALLET)).toHaveCount(0);
    // The unauthenticated recovery probe is expected to return 401; the browser
    // logs that response as a resource error, which is not an application error.
    expect(errors.filter((line) => !line.includes("status of 401"))).toEqual([]);
  });
});
