import { describe, expect, it, vi, beforeEach } from "vitest";
vi.mock("server-only", () => ({}));
import { NextRequest } from "next/server";
import { WALLET_SESSION_COOKIE, encodeWalletCookie } from "@/server/security/walletSession";
import { POST as alertAckPOST } from "@/app/api/alerts/alerts/[id]/acknowledge/route";
import { POST as alertDeliveryRetryPOST } from "@/app/api/alerts/deliveries/route";
import { PUT as alertPrefsPUT } from "@/app/api/alerts/preferences/route";
import { POST as watchlistImportPOST } from "@/app/api/watchlist/import/route";
import { DELETE as watchlistDeleteDELETE } from "@/app/api/watchlist/[id]/route";
import { POST as watchlistRescanPOST } from "@/app/api/watchlist/[id]/rescan/route";
import { POST as snapshotsCreatePOST } from "@/app/api/snapshots/route";
import { POST as snapshotsRevokePOST } from "@/app/api/snapshots/[id]/revoke/route";
import { PATCH as approvalPatchPATCH } from "@/app/api/history/approvals/[id]/route";
import {
  addWatchlistEntry,
  createAlert,
  createAlertDelivery,
  createApprovalRecord,
  ensureStorageReady,
} from "@/server/storage";

const OWNER_WALLET = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ATTACKER_WALLET = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function reqWithWallet(
  url: string,
  method: string,
  wallet: string | null,
  body?: unknown,
  contentType = "application/json",
) {
  const headers: Record<string, string> = {};
  if (wallet) {
    headers.cookie = `${WALLET_SESSION_COOKIE}=${encodeWalletCookie(wallet)}`;
  }
  if (body !== undefined) {
    headers["content-type"] = contentType;
  }
  return new NextRequest(url, {
    method,
    headers,
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}

describe("issue #230 — session AuthZ & owner scoping across user mutating routes", () => {
  let alertId: string;
  let deliveryId: string;
  let watchlistId: string;
  let approvalId: string;

  beforeEach(async () => {
    vi.restoreAllMocks();
    await ensureStorageReady();

    const alert = await createAlert({
      ruleId: "rule-test",
      walletAddress: OWNER_WALLET,
      triggerType: "critical_risk",
      observationKey: "obs-test",
      severity: "high",
      status: "triggered",
      title: "Test alert",
      detail: "Detail",
      beforeValue: 10,
      afterValue: 90,
      evidenceLinks: [],
    });
    alertId = alert.id;

    const delivery = await createAlertDelivery({
      alertId,
      walletAddress: OWNER_WALLET,
      channel: "in_app",
      status: "failed",
      sanitizedPayload: {
        triggerType: "critical_risk",
        severity: "high",
        summary: "Failed delivery",
        beforeValue: 10,
        afterValue: 90,
        observationKey: "obs-test",
        evidenceLinks: [],
      },
      attemptCount: 1,
      errorDetail: "temporary_timeout",
    });
    deliveryId = delivery.id;

    const wl = await addWatchlistEntry({
      walletAddress: OWNER_WALLET,
      chain: "base",
      contractAddress: "0xcccccccccccccccccccccccccccccccccccccccc",
      symbol: "TEST",
      source: "manual",
      identityKey: "base:0xcccccccccccccccccccccccccccccccccccccccc",
    });
    watchlistId = wl.entry.id;

    const approval = await createApprovalRecord({
      walletAddress: OWNER_WALLET,
      chainFamily: "evm",
      network: "base",
      txHash: "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
      action: "hold",
      asset: "TEST",
      valueUsd: 100,
      status: "prepared",
    });
    approvalId = approval.id;
  });

  it("alerts/[id]/acknowledge enforces 401 / 403 / 200", async () => {
    const ctx = { params: Promise.resolve({ id: alertId }) };
    const r401 = await alertAckPOST(reqWithWallet("https://app.test/api/alerts/alerts/1/acknowledge", "POST", null, {}), ctx);
    expect(r401.status).toBe(401);

    const r403 = await alertAckPOST(reqWithWallet("https://app.test/api/alerts/alerts/1/acknowledge", "POST", ATTACKER_WALLET, {}), ctx);
    expect(r403.status).toBe(403);

    const r200 = await alertAckPOST(reqWithWallet("https://app.test/api/alerts/alerts/1/acknowledge", "POST", OWNER_WALLET, {}), ctx);
    expect(r200.status).toBe(200);
  });

  it("alerts/deliveries POST enforces 401 / 403", async () => {
    const r401 = await alertDeliveryRetryPOST(
      reqWithWallet("https://app.test/api/alerts/deliveries", "POST", null, { deliveryId }),
    );
    expect(r401.status).toBe(401);

    const r403 = await alertDeliveryRetryPOST(
      reqWithWallet("https://app.test/api/alerts/deliveries", "POST", ATTACKER_WALLET, {
        deliveryId,
        walletAddress: OWNER_WALLET,
      }),
    );
    expect(r403.status).toBe(403);
  });

  it("alerts/preferences PUT enforces 401 / 403 / 200", async () => {
    const payload = { walletAddress: OWNER_WALLET, digestCadence: "daily" };
    const r401 = await alertPrefsPUT(reqWithWallet("https://app.test/api/alerts/preferences", "PUT", null, payload));
    expect(r401.status).toBe(401);

    const r403 = await alertPrefsPUT(reqWithWallet("https://app.test/api/alerts/preferences", "PUT", ATTACKER_WALLET, payload));
    expect(r403.status).toBe(403);

    const r200 = await alertPrefsPUT(reqWithWallet("https://app.test/api/alerts/preferences", "PUT", OWNER_WALLET, payload));
    expect(r200.status).toBe(200);
  });

  it("watchlist/import POST enforces 401 / 403 / 200", async () => {
    const url = `https://app.test/api/watchlist/import?wallet=${OWNER_WALLET}`;
    const body = { entries: [] };
    const r401 = await watchlistImportPOST(reqWithWallet(url, "POST", null, body));
    expect(r401.status).toBe(401);

    const r403 = await watchlistImportPOST(reqWithWallet(url, "POST", ATTACKER_WALLET, body));
    expect(r403.status).toBe(403);

    const r200 = await watchlistImportPOST(reqWithWallet(url, "POST", OWNER_WALLET, body));
    expect(r200.status).toBe(200);
  });

  it("watchlist/[id] DELETE enforces 401 / 403 / 200", async () => {
    const ctx = { params: Promise.resolve({ id: watchlistId }) };
    const r401 = await watchlistDeleteDELETE(reqWithWallet(`https://app.test/api/watchlist/${watchlistId}`, "DELETE", null), ctx);
    expect(r401.status).toBe(401);

    const r403 = await watchlistDeleteDELETE(reqWithWallet(`https://app.test/api/watchlist/${watchlistId}`, "DELETE", ATTACKER_WALLET), ctx);
    expect(r403.status).toBe(403);

    const r200 = await watchlistDeleteDELETE(reqWithWallet(`https://app.test/api/watchlist/${watchlistId}`, "DELETE", OWNER_WALLET), ctx);
    expect(r200.status).toBe(200);
  });

  it("watchlist/[id]/rescan POST enforces 401 / 403", async () => {
    const ctx = { params: Promise.resolve({ id: watchlistId }) };
    const r401 = await watchlistRescanPOST(reqWithWallet(`https://app.test/api/watchlist/${watchlistId}/rescan`, "POST", null, {}), ctx);
    expect(r401.status).toBe(401);

    const r403 = await watchlistRescanPOST(reqWithWallet(`https://app.test/api/watchlist/${watchlistId}/rescan`, "POST", ATTACKER_WALLET, {}), ctx);
    expect(r403.status).toBe(403);
  });

  it("snapshots POST and snapshots/[id]/revoke POST enforce 401 / 403 / 201 / 200", async () => {
    const sampleReport = {
      symbol: "TEST",
      chain: "base",
      input: {
        query: "0xcccccccccccccccccccccccccccccccccccccccc",
        chain: "base",
        contractAddress: "0xcccccccccccccccccccccccccccccccccccccccc",
        symbol: "TEST",
        tokenName: "Test Token",
        source: "contract_address",
      },
      overallRiskScore: 15,
      opportunityScore: 85,
      verdict: "buy_small",
      summary: "Low risk token",
      reasons: ["Verified contract"],
      suggestedAction: { type: "hold", fromToken: "TEST", toToken: "USDC", percent: 0 },
      riskBreakdown: [],
      sources: [{ label: "Provider A", status: "connected", detail: "Live" }],
      dataQuality: { mode: "live", connectedSources: 1, unavailableSources: 0, mockSources: 0, sourceCount: 1, reliability: 0.9, detail: "Live" },
      scannedAt: "2026-08-25T12:00:00Z",
      riskReport: {
        id: "rep-1",
        chain: "base",
        contractAddress: "0xcccccccccccccccccccccccccccccccccccccccc",
        symbol: "TEST",
        tokenName: "Test Token",
        buyRisk: 15,
        confidence: 0.9,
        verdict: "buy_small",
        summary: "Low risk token",
        topReasons: ["Verified contract"],
        input: {
          query: "0xcccccccccccccccccccccccccccccccccccccccc",
          chain: "base",
          contractAddress: "0xcccccccccccccccccccccccccccccccccccccccc",
          symbol: "TEST",
          tokenName: "Test Token",
          source: "contract_address",
        },
        agentCards: [],
        sources: [{ label: "Provider A", status: "connected", detail: "Live", checkedAt: "2026-08-25T11:59:45Z", reliability: 0.9 }],
        missingData: [],
        createdAt: "2026-08-25T12:00:00Z",
      },
    };

    const r401Create = await snapshotsCreatePOST(
      reqWithWallet("https://app.test/api/snapshots", "POST", null, { report: sampleReport }),
    );
    expect(r401Create.status).toBe(401);

    const r201Create = await snapshotsCreatePOST(
      reqWithWallet("https://app.test/api/snapshots", "POST", OWNER_WALLET, { report: sampleReport }),
    );
    expect(r201Create.status).toBe(201);
    const created = (await r201Create.json()) as { id: string; revocationToken: string };

    const revokeCtx = { params: Promise.resolve({ id: created.id }) };
    const r401Revoke = await snapshotsRevokePOST(
      reqWithWallet(`https://app.test/api/snapshots/${created.id}/revoke`, "POST", null, {
        revocationToken: created.revocationToken,
      }),
      revokeCtx,
    );
    expect(r401Revoke.status).toBe(401);

    const r403Revoke = await snapshotsRevokePOST(
      reqWithWallet(`https://app.test/api/snapshots/${created.id}/revoke`, "POST", ATTACKER_WALLET, {
        revocationToken: created.revocationToken,
      }),
      revokeCtx,
    );
    expect(r403Revoke.status).toBe(403);

    const r200Revoke = await snapshotsRevokePOST(
      reqWithWallet(`https://app.test/api/snapshots/${created.id}/revoke`, "POST", OWNER_WALLET, {
        revocationToken: created.revocationToken,
      }),
      revokeCtx,
    );
    expect(r200Revoke.status).toBe(200);
  });

  it("history/approvals/[id] PATCH enforces 401 / 403 / 200", async () => {
    const ctx = { params: Promise.resolve({ id: approvalId }) };
    const body = { status: "confirmed" };
    const r401 = await approvalPatchPATCH(reqWithWallet(`https://app.test/api/history/approvals/${approvalId}`, "PATCH", null, body), ctx);
    expect(r401.status).toBe(401);

    const r403 = await approvalPatchPATCH(reqWithWallet(`https://app.test/api/history/approvals/${approvalId}`, "PATCH", ATTACKER_WALLET, body), ctx);
    expect(r403.status).toBe(403);

    const r200 = await approvalPatchPATCH(reqWithWallet(`https://app.test/api/history/approvals/${approvalId}`, "PATCH", OWNER_WALLET, body), ctx);
    expect(r200.status).toBe(200);
  });
});
