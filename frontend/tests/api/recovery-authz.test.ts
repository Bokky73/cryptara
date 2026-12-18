import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as postAllowance } from "@/app/api/recovery/allowance/route";
import { POST as postConfirm } from "@/app/api/recovery/confirm/route";
import { POST as postPause } from "@/app/api/recovery/pause/route";
import { POST as postRevoke } from "@/app/api/recovery/revoke/route";
import { POST as postTrustline } from "@/app/api/recovery/trustline/route";
import { encodeWalletCookie, WALLET_SESSION_COOKIE } from "@/server/security/walletSession";

const EVM_OWNER = "0x1111111111111111111111111111111111111111";
const EVM_OTHER = "0x2222222222222222222222222222222222222222";
const EVM_ASSET = "0x3333333333333333333333333333333333333333";
const EVM_SPENDER = "0x4444444444444444444444444444444444444444";
const EVM_TX_HASH = `0x${"a".repeat(64)}`;

const STELLAR_OWNER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const STELLAR_OTHER = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

function buildJsonRequest(
  path: string,
  body: Record<string, unknown>,
  sessionWallet?: string,
): NextRequest {
  const headers = new Headers({
    "content-type": "application/json",
    "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 1}`,
  });
  if (sessionWallet) {
    headers.set("cookie", `${WALLET_SESSION_COOKIE}=${encodeURIComponent(encodeWalletCookie(sessionWallet))}`);
  }
  return new NextRequest(`http://localhost:3000${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("recovery mutation endpoints AuthZ and ownership", () => {
  it("returns 401 on missing wallet session for all 5 recovery endpoints", async () => {
    const allowanceRes = await postAllowance(
      buildJsonRequest("/api/recovery/allowance", {
        walletAddress: EVM_OWNER,
        action: "revoke",
        chainFamily: "evm",
        asset: EVM_ASSET,
        consumer: EVM_SPENDER,
      }),
    );
    expect(allowanceRes.status).toBe(401);

    const pauseRes = await postPause(
      buildJsonRequest("/api/recovery/pause", {
        walletAddress: EVM_OWNER,
        chainFamily: "evm",
      }),
    );
    expect(pauseRes.status).toBe(401);

    const revokeRes = await postRevoke(
      buildJsonRequest("/api/recovery/revoke", {
        walletAddress: EVM_OWNER,
        chainFamily: "evm",
      }),
    );
    expect(revokeRes.status).toBe(401);

    const trustlineRes = await postTrustline(
      buildJsonRequest("/api/recovery/trustline", {
        walletAddress: STELLAR_OWNER,
        network: "stellar-testnet",
        asset: `USDC:${STELLAR_OWNER}`,
      }),
    );
    expect(trustlineRes.status).toBe(401);

    const confirmRes = await postConfirm(
      buildJsonRequest("/api/recovery/confirm", {
        recoveryId: "rec_missing_session",
        walletAddress: EVM_OWNER,
        txHash: EVM_TX_HASH,
        chainFamily: "evm",
        userApproved: true,
      }),
    );
    expect(confirmRes.status).toBe(401);
  });

  it("returns 403 on cross-wallet requests and chain-family mismatches", async () => {
    const crossAllowance = await postAllowance(
      buildJsonRequest(
        "/api/recovery/allowance",
        {
          walletAddress: EVM_OTHER,
          action: "revoke",
          chainFamily: "evm",
          asset: EVM_ASSET,
          consumer: EVM_SPENDER,
        },
        EVM_OWNER,
      ),
    );
    expect(crossAllowance.status).toBe(403);

    const wrongChainAllowance = await postAllowance(
      buildJsonRequest(
        "/api/recovery/allowance",
        {
          action: "revoke",
          chainFamily: "evm",
          asset: EVM_ASSET,
          consumer: EVM_SPENDER,
        },
        STELLAR_OWNER,
      ),
    );
    expect(wrongChainAllowance.status).toBe(403);

    const crossPause = await postPause(
      buildJsonRequest(
        "/api/recovery/pause",
        { walletAddress: EVM_OTHER, chainFamily: "evm" },
        EVM_OWNER,
      ),
    );
    expect(crossPause.status).toBe(403);

    const crossRevoke = await postRevoke(
      buildJsonRequest(
        "/api/recovery/revoke",
        { walletAddress: EVM_OTHER, chainFamily: "evm" },
        EVM_OWNER,
      ),
    );
    expect(crossRevoke.status).toBe(403);

    const crossTrustline = await postTrustline(
      buildJsonRequest(
        "/api/recovery/trustline",
        {
          walletAddress: STELLAR_OTHER,
          network: "stellar-testnet",
          asset: `USDC:${STELLAR_OWNER}`,
        },
        STELLAR_OWNER,
      ),
    );
    expect(crossTrustline.status).toBe(403);

    const wrongChainTrustline = await postTrustline(
      buildJsonRequest(
        "/api/recovery/trustline",
        {
          network: "stellar-testnet",
          asset: `USDC:${STELLAR_OWNER}`,
        },
        EVM_OWNER,
      ),
    );
    expect(wrongChainTrustline.status).toBe(403);
  });

  it("binds prepared recovery records to the authenticated session wallet and enforces confirm ownership", async () => {
    const allowanceRes = await postAllowance(
      buildJsonRequest(
        "/api/recovery/allowance",
        {
          walletAddress: EVM_OWNER,
          action: "revoke",
          chainFamily: "evm",
          asset: EVM_ASSET,
          consumer: EVM_SPENDER,
        },
        EVM_OWNER,
      ),
    );
    expect(allowanceRes.status).toBe(200);
    const allowanceJson = (await allowanceRes.json()) as {
      recovery: { id: string; walletAddress: string };
    };
    expect(allowanceJson.recovery.walletAddress.toLowerCase()).toBe(EVM_OWNER.toLowerCase());

    // Another authenticated wallet must not be able to confirm EVM_OWNER's recovery record.
    const crossConfirm = await postConfirm(
      buildJsonRequest(
        "/api/recovery/confirm",
        {
          recoveryId: allowanceJson.recovery.id,
          txHash: EVM_TX_HASH,
          chainFamily: "evm",
          userApproved: true,
        },
        EVM_OTHER,
      ),
    );
    expect(crossConfirm.status).toBe(403);

    // Owner confirmation succeeds.
    const ownerConfirm = await postConfirm(
      buildJsonRequest(
        "/api/recovery/confirm",
        {
          recoveryId: allowanceJson.recovery.id,
          walletAddress: EVM_OWNER,
          txHash: EVM_TX_HASH,
          chainFamily: "evm",
          userApproved: true,
        },
        EVM_OWNER,
      ),
    );
    expect(ownerConfirm.status).toBe(200);

    const pauseRes = await postPause(
      buildJsonRequest("/api/recovery/pause", { chainFamily: "evm" }, EVM_OWNER),
    );
    expect(pauseRes.status).toBe(200);

    const revokeRes = await postRevoke(
      buildJsonRequest("/api/recovery/revoke", { chainFamily: "evm" }, EVM_OWNER),
    );
    expect(revokeRes.status).toBe(200);

    const trustlineRes = await postTrustline(
      buildJsonRequest(
        "/api/recovery/trustline",
        {
          network: "stellar-testnet",
          asset: `USDC:${STELLAR_OWNER}`,
        },
        STELLAR_OWNER,
      ),
    );
    expect(trustlineRes.status).toBe(200);
  });
});
