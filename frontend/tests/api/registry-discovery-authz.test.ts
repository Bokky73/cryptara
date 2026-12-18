import { describe, expect, it, vi, beforeEach } from "vitest";
vi.mock("server-only", () => ({}));
import { NextRequest } from "next/server";
import { Keypair } from "@stellar/stellar-sdk";
import { WALLET_SESSION_COOKIE, encodeWalletCookie } from "@/server/security/walletSession";
import { POST as registryPreparePOST } from "@/app/api/stellar/registry/prepare/route";
import { POST as registryPreviewPOST } from "@/app/api/stellar/registry/preview/route";
import { POST as registrySubmitPOST } from "@/app/api/stellar/registry/submit/route";
import { POST as registryVerifyPOST } from "@/app/api/stellar/registry/verify/route";
import { GET as autoModeGET, PUT as autoModePUT } from "@/app/api/auto-mode/route";
import { POST as autoModeSandboxPOST } from "@/app/api/auto-mode/sandbox/route";
import { POST as discoveryCandidatesPOST } from "@/app/api/discovery/candidates/route";
import { POST as discoveryClassifyPOST } from "@/app/api/discovery/classify/route";
import { POST as discoveryScanPOST } from "@/app/api/discovery/scan/route";

const STELLAR_WALLET = Keypair.random().publicKey();
const OTHER_STELLAR_WALLET = Keypair.random().publicKey();
const EVM_WALLET = "0x1111111111111111111111111111111111111111";
const OTHER_EVM_WALLET = "0x2222222222222222222222222222222222222222";

function authedRequest(url: string, method: string, wallet: string, body?: unknown) {
  const cookie = encodeWalletCookie(wallet);
  return new NextRequest(url, {
    method,
    headers: {
      cookie: `${WALLET_SESSION_COOKIE}=${cookie}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function unauthedRequest(url: string, method: string, body?: unknown) {
  return new NextRequest(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("issue #231 — AuthZ & Zod validation on stellar/registry, auto-mode, and discovery", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects unauthenticated callers (401) across all protected routes", async () => {
    const cases: Array<[string, () => Promise<Response>]> = [
      ["stellar/registry/prepare", () => registryPreparePOST(unauthedRequest("https://app.test/api/stellar/registry/prepare", "POST", {}))],
      ["stellar/registry/preview", () => registryPreviewPOST(unauthedRequest("https://app.test/api/stellar/registry/preview", "POST", {}))],
      ["stellar/registry/submit", () => registrySubmitPOST(unauthedRequest("https://app.test/api/stellar/registry/submit", "POST", {}))],
      ["stellar/registry/verify", () => registryVerifyPOST(unauthedRequest("https://app.test/api/stellar/registry/verify", "POST", {}))],
      ["auto-mode GET", () => autoModeGET(unauthedRequest("https://app.test/api/auto-mode", "GET"))],
      ["auto-mode PUT", () => autoModePUT(unauthedRequest("https://app.test/api/auto-mode", "PUT", {}))],
      ["auto-mode/sandbox", () => autoModeSandboxPOST(unauthedRequest("https://app.test/api/auto-mode/sandbox", "POST", {}))],
      ["discovery/candidates", () => discoveryCandidatesPOST(unauthedRequest("https://app.test/api/discovery/candidates", "POST", {}))],
      ["discovery/classify", () => discoveryClassifyPOST(unauthedRequest("https://app.test/api/discovery/classify", "POST", {}))],
      ["discovery/scan", () => discoveryScanPOST(unauthedRequest("https://app.test/api/discovery/scan", "POST", {}))],
    ];

    for (const [name, fn] of cases) {
      const res = await fn();
      expect(res.status, `${name} should return 401`).toBe(401);
    }
  });

  it("rejects malformed inputs with 400 when authenticated", async () => {
    const prepRes = await registryPreparePOST(
      authedRequest("https://app.test/api/stellar/registry/prepare", "POST", STELLAR_WALLET, {
        network: "testnet",
        publisher: "not-a-stellar-address",
        assetKey: "USDC",
        assetLabel: "USDC",
        score: 150,
        verdict: "safe",
        report: {},
      }),
    );
    expect(prepRes.status).toBe(400);

    const submitRes = await registrySubmitPOST(
      authedRequest("https://app.test/api/stellar/registry/submit", "POST", STELLAR_WALLET, {
        network: "testnet",
        signedXdr: "short",
      }),
    );
    expect(submitRes.status).toBe(400);

    const verifyRes = await registryVerifyPOST(
      authedRequest("https://app.test/api/stellar/registry/verify", "POST", STELLAR_WALLET, {
        network: "testnet",
        hash: "",
      }),
    );
    expect(verifyRes.status).toBe(400);

    const sandboxRes = await autoModeSandboxPOST(
      authedRequest("https://app.test/api/auto-mode/sandbox", "POST", EVM_WALLET, {
        walletAddress: EVM_WALLET,
      }),
    );
    expect(sandboxRes.status).toBe(400);

    const classifyRes = await discoveryClassifyPOST(
      authedRequest("https://app.test/api/discovery/classify", "POST", EVM_WALLET, {
        candidate: { chain: "" },
      }),
    );
    expect(classifyRes.status).toBe(400);

    const scanRes = await discoveryScanPOST(
      authedRequest("https://app.test/api/discovery/scan", "POST", EVM_WALLET, {
        candidate: { chain: "ethereum", sourceUrl: "not-a-url" },
      }),
    );
    expect(scanRes.status).toBe(400);
  });

  it("rejects cross-wallet publisher/walletAddress spoofing with 403", async () => {
    const prepMismatch = await registryPreparePOST(
      authedRequest("https://app.test/api/stellar/registry/prepare", "POST", STELLAR_WALLET, {
        network: "testnet",
        publisher: OTHER_STELLAR_WALLET,
        assetKey: "USDC",
        assetLabel: "USDC",
        score: 20,
        verdict: "low_risk",
        report: {},
      }),
    );
    expect(prepMismatch.status).toBe(403);

    const previewMismatch = await registryPreviewPOST(
      authedRequest("https://app.test/api/stellar/registry/preview", "POST", STELLAR_WALLET, {
        network: "testnet",
        publisher: OTHER_STELLAR_WALLET,
        assetKey: "USDC",
        assetLabel: "USDC",
        score: 20,
        verdict: "low_risk",
        report: {},
      }),
    );
    expect(previewMismatch.status).toBe(403);

    const autoModeGetMismatch = await autoModeGET(
      authedRequest(
        `https://app.test/api/auto-mode?walletAddress=${OTHER_EVM_WALLET}`,
        "GET",
        EVM_WALLET,
      ),
    );
    expect(autoModeGetMismatch.status).toBe(403);

    const sandboxMismatch = await autoModeSandboxPOST(
      authedRequest("https://app.test/api/auto-mode/sandbox", "POST", EVM_WALLET, {
        walletAddress: OTHER_EVM_WALLET,
        candidate: { id: "cand-1" },
      }),
    );
    expect(sandboxMismatch.status).toBe(403);

    const classifyMismatch = await discoveryClassifyPOST(
      authedRequest("https://app.test/api/discovery/classify", "POST", EVM_WALLET, {
        walletAddress: OTHER_EVM_WALLET,
        candidate: { chain: "ethereum", symbol: "USDC" },
      }),
    );
    expect(classifyMismatch.status).toBe(403);

    const scanMismatch = await discoveryScanPOST(
      authedRequest("https://app.test/api/discovery/scan", "POST", EVM_WALLET, {
        walletAddress: OTHER_EVM_WALLET,
        candidate: { chain: "ethereum", symbol: "USDC" },
      }),
    );
    expect(scanMismatch.status).toBe(403);
  });
});
