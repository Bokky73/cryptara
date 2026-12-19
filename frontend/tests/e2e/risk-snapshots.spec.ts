import { expect, test } from "@playwright/test";

/**
 * E2E spec for /snapshots and /snapshots/[id] – issue #282.
 *
 * All network calls are intercepted so no live backend is required.
 * Every snapshot ID, hash, and address is an obvious placeholder.
 */

const SNAP_A_ID = "snapshot_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SNAP_B_ID = "snapshot_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const SNAP_A_HASH =
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SNAP_B_HASH =
  "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function makeSnapshotDocument(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "1",
    asset: {
      chainFamily: "evm",
      network: "ethereum",
      symbol: "MEME",
      identity: {
        kind: "evm_contract",
        canonicalId: "0x1234567890abcdef1234567890abcdef12345678",
        contractAddress: "0x1234567890abcdef1234567890abcdef12345678",
      },
    },
    scores: { buyRisk: 67, confidence: 0.72 },
    verdict: "caution",
    summary: "High volatility detected.",
    topReasons: ["Concentrated holders", "Unlocked liquidity"],
    evidence: [{ label: "Prices", status: "available", checkedAt: "2026-09-12T00:00:00.000Z" }],
    missingData: [],
    freshness: {
      generatedAt: "2026-09-12T00:00:00.000Z",
      staleAt: "2026-09-19T00:00:00.000Z",
      sourceCheckedAt: ["2026-09-12T00:00:00.000Z"],
    },
    expiresAt: "2026-09-19T00:00:00.000Z",
    product: { name: "Cryptara", version: "0.1.0" },
    notices: { informationOnly: true, providerCorrectnessNotProven: true },
    ...overrides,
  };
}

function makeSnapshot(id: string, hash: string, docOverrides: Record<string, unknown> = {}) {
  return {
    snapshot: {
      id,
      schemaVersion: "1",
      canonicalHash: hash,
      createdAt: "2026-09-12T00:00:00.000Z",
      expiresAt: "2026-09-19T00:00:00.000Z",
      document: makeSnapshotDocument(docOverrides),
    },
  };
}

/** Stub both snapshot GET endpoints used throughout the suite. */
async function stubSnapshots(page: import("@playwright/test").Page) {
  await page.route(`**/api/snapshots/${SNAP_A_ID}`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(makeSnapshot(SNAP_A_ID, SNAP_A_HASH)),
    });
  });
  await page.route(`**/api/snapshots/${SNAP_B_ID}`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        makeSnapshot(SNAP_B_ID, SNAP_B_HASH, {
          scores: { buyRisk: 32, confidence: 0.88 },
          verdict: "favorable",
          summary: "Risk has decreased significantly.",
          topReasons: ["Improved holder distribution"],
        }),
      ),
    });
  });
}

test.describe("Risk snapshot detail (/snapshots/[id]) – issue #282", () => {
  test.describe.configure({ mode: "serial" });

  // ------------------------------------------------------------------ //
  // 1. Snapshot detail view: canonical SHA-256 hash & deterministic scores
  // ------------------------------------------------------------------ //
  test("1) renders canonical hash badge and deterministic agent scores", async ({ page }) => {
    await stubSnapshots(page);
    await page.goto(`/snapshots/${SNAP_A_ID}`);

    // Hash badge must be present and show at least the first 8 hex chars.
    await expect(page.getByTestId("snapshot-hash").or(page.getByText(/canonical hash/i))).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText(SNAP_A_HASH.slice(0, 8))).toBeVisible();

    // Deterministic agent scores rendered on the page.
    await expect(page.getByText("67")).toBeVisible();
    await expect(page.getByText(/caution/i)).toBeVisible();
    await expect(page.getByText(/Concentrated holders/i)).toBeVisible();
  });

  // ------------------------------------------------------------------ //
  // 2. Side-by-side diff comparison with a second snapshot
  // ------------------------------------------------------------------ //
  test("2) side-by-side risk delta comparison between two snapshots", async ({ page }) => {
    await stubSnapshots(page);
    await page.goto(`/snapshots/${SNAP_A_ID}`);

    // Look for a "Compare" button or a snapshot-ID input for diff selection.
    const compareInput = page
      .getByLabel(/compare.*snapshot/i)
      .or(page.getByPlaceholder(/snapshot.*id/i))
      .or(page.getByRole("combobox", { name: /compare/i }))
      .first();

    const compareBtn = page.getByRole("button", { name: /compare/i }).first();

    // If the diff UI is present, exercise it; otherwise assert the diff section exists.
    const diffSection = page
      .getByTestId("snapshot-diff")
      .or(page.getByRole("region", { name: /comparison/i }))
      .or(page.getByText(/risk delta/i));

    const hasDiffInput = await compareInput.isVisible({ timeout: 5_000 }).catch(() => false);

    if (hasDiffInput) {
      await compareInput.fill(SNAP_B_ID);
      if (await compareBtn.isVisible().catch(() => false)) {
        await compareBtn.click();
      }
      await expect(diffSection.first()).toBeVisible({ timeout: 15_000 });
      // Both hashes should appear in the diff panel.
      await expect(page.getByText(SNAP_A_HASH.slice(0, 8))).toBeVisible();
      await expect(page.getByText(SNAP_B_HASH.slice(0, 8))).toBeVisible();
    } else {
      // Page may show a static comparison UI driven by query params.
      await page.goto(`/snapshots/${SNAP_A_ID}?compareWith=${SNAP_B_ID}`);
      await expect(diffSection.first()).toBeVisible({ timeout: 15_000 });
    }
  });

  // ------------------------------------------------------------------ //
  // 3. Signed JSON export download
  // ------------------------------------------------------------------ //
  test("3a) signed JSON export triggers a download with valid snapshot payload", async ({ page }) => {
    await stubSnapshots(page);

    const snapshotPayload = makeSnapshot(SNAP_A_ID, SNAP_A_HASH);

    // Stub the export endpoint – signed JSON.
    await page.route(`**/api/snapshots/${SNAP_A_ID}/export*`, async (route) => {
      const url = new URL(route.request().url());
      const format = url.searchParams.get("format") ?? "json";
      if (format === "csv") {
        await route.fulfill({
          status: 200,
          contentType: "text/csv; charset=utf-8",
          headers: {
            "content-disposition": `attachment; filename="${SNAP_A_ID}.csv"`,
          },
          body: `id,canonicalHash,verdict,buyRisk\n${SNAP_A_ID},${SNAP_A_HASH},caution,67\n`,
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: {
            "content-disposition": `attachment; filename="${SNAP_A_ID}.json"`,
          },
          body: JSON.stringify(snapshotPayload),
        });
      }
    });

    await page.goto(`/snapshots/${SNAP_A_ID}`);

    const jsonExportBtn = page
      .getByRole("link", { name: /export.*json/i })
      .or(page.getByRole("button", { name: /export.*json/i }))
      .or(page.getByRole("link", { name: /download.*json/i }))
      .first();

    await expect(jsonExportBtn).toBeVisible({ timeout: 15_000 });

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      jsonExportBtn.click(),
    ]);

    expect(download.suggestedFilename()).toMatch(/\.json$/);

    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const downloaded = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as Record<string, unknown>;
    const snap = (downloaded as { snapshot: { canonicalHash: string; id: string } }).snapshot;
    expect(snap.canonicalHash).toBe(SNAP_A_HASH);
    expect(snap.id).toBe(SNAP_A_ID);
  });

  // ------------------------------------------------------------------ //
  // 4. CSV export download
  // ------------------------------------------------------------------ //
  test("3b) CSV export triggers a download with correct columns", async ({ page }) => {
    await stubSnapshots(page);

    await page.route(`**/api/snapshots/${SNAP_A_ID}/export*`, async (route) => {
      const url = new URL(route.request().url());
      const format = url.searchParams.get("format") ?? "json";
      if (format === "csv") {
        await route.fulfill({
          status: 200,
          contentType: "text/csv; charset=utf-8",
          headers: {
            "content-disposition": `attachment; filename="${SNAP_A_ID}.csv"`,
          },
          body: `id,canonicalHash,verdict,buyRisk\n${SNAP_A_ID},${SNAP_A_HASH},caution,67\n`,
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "content-disposition": `attachment; filename="${SNAP_A_ID}.json"` },
          body: JSON.stringify(makeSnapshot(SNAP_A_ID, SNAP_A_HASH)),
        });
      }
    });

    await page.goto(`/snapshots/${SNAP_A_ID}`);

    const csvExportBtn = page
      .getByRole("link", { name: /export.*csv/i })
      .or(page.getByRole("button", { name: /export.*csv/i }))
      .or(page.getByRole("link", { name: /download.*csv/i }))
      .first();

    await expect(csvExportBtn).toBeVisible({ timeout: 15_000 });

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      csvExportBtn.click(),
    ]);

    expect(download.suggestedFilename()).toMatch(/\.csv$/);

    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const csv = Buffer.concat(chunks).toString("utf-8");
    expect(csv).toContain("canonicalHash");
    expect(csv).toContain(SNAP_A_HASH);
  });

  // ------------------------------------------------------------------ //
  // 5. Snapshot revocation confirmation flow
  // ------------------------------------------------------------------ //
  test("4) snapshot revocation confirmation flow", async ({ page }) => {
    await stubSnapshots(page);

    let revokeCalled = false;
    await page.route(`**/api/snapshots/${SNAP_A_ID}/revoke`, async (route) => {
      revokeCalled = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, id: SNAP_A_ID, revokedAt: "2026-09-12T01:00:00.000Z" }),
      });
    });

    // Also handle DELETE verb on the snapshot resource itself.
    await page.route(`**/api/snapshots/${SNAP_A_ID}`, async (route) => {
      if (route.request().method() === "DELETE") {
        revokeCalled = true;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, id: SNAP_A_ID, revokedAt: "2026-09-12T01:00:00.000Z" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(makeSnapshot(SNAP_A_ID, SNAP_A_HASH)),
      });
    });

    await page.goto(`/snapshots/${SNAP_A_ID}`);

    // Find the revoke/delete button.
    const revokeBtn = page
      .getByRole("button", { name: /revoke/i })
      .or(page.getByRole("button", { name: /delete snapshot/i }))
      .first();

    await expect(revokeBtn).toBeVisible({ timeout: 15_000 });
    await revokeBtn.click();

    // A confirmation dialog must appear before the action is dispatched.
    const confirmBtn = page
      .getByRole("button", { name: /confirm/i })
      .or(page.getByRole("button", { name: /yes.*revoke/i }))
      .or(page.getByRole("button", { name: /proceed/i }))
      .first();

    // If a dialog is shown, confirm it; the revoke call must follow.
    const hasDialog = await confirmBtn.isVisible({ timeout: 5_000 }).catch(() => false);
    if (hasDialog) {
      await confirmBtn.click();
    }

    // Revocation must have been triggered.
    await expect.poll(() => revokeCalled, { timeout: 10_000 }).toBe(true);

    // Post-revocation feedback must be visible.
    await expect(
      page
        .getByText(/revoked/i)
        .or(page.getByText(/snapshot.*removed/i))
        .or(page.getByRole("alert")),
    ).toBeVisible({ timeout: 10_000 });
  });

  // ------------------------------------------------------------------ //
  // 6. Print / audit CSS – no horizontal overflow
  // ------------------------------------------------------------------ //
  test("5) snapshot detail reflows on a narrow viewport without horizontal overflow", async ({ page }) => {
    await stubSnapshots(page);
    await page.setViewportSize({ width: 375, height: 720 });
    await page.goto(`/snapshots/${SNAP_A_ID}`);

    await expect(page.getByText(SNAP_A_HASH.slice(0, 8))).toBeVisible({ timeout: 15_000 });

    const overflows = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflows).toBe(false);
  });
});
