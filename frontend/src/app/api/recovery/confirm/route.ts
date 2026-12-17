import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/server/api/withApiHandler";
import { withCacheHeaders } from "@/server/cache/strategy";
import { assertApprovalOnly } from "@/server/security/policy";
import {
  applyStaleIfExpired,
  assertPrepareAllowedByRecovery,
  assertRecoveryChainFamily,
  getRecoveryRequest,
  markRecoveryConfirmed,
  markRecoverySubmitted,
  patchRecoveryRequest,
} from "@/server/recovery";
import {
  enforceRecoveryAuthz,
  requireRecoveryWalletSession,
} from "@/server/recovery/authz";
import { isTransactionHashForChain } from "@/lib/chainIdentity";

const evmHashPattern = /^0x[a-fA-F0-9]{64}$/;
const stellarHashPattern = /^[a-fA-F0-9]{64}$/;

const bodySchema = z
  .object({
    recoveryId: z.string().min(3),
    walletAddress: z.string().min(1).optional(),
    txHash: z.string().min(8).max(80),
    chainFamily: z.enum(["evm", "stellar"]),
    userApproved: z.literal(true),
  })
  .strict();

export const POST = withApiHandler(
  {
    schema: bodySchema,
    auth: requireRecoveryWalletSession,
    rateLimit: { namespace: "recovery:confirm", limit: 12, windowMs: 60_000 },
    span: "POST /api/recovery/confirm",
  },
  async ({ request, data }) => {
    const initialAuthz = await enforceRecoveryAuthz({
      request,
      suppliedWallet: data.walletAddress,
      chainFamily: data.chainFamily,
      capability: "execution:submit",
    });

    if (!initialAuthz.ok) {
      return initialAuthz.response;
    }

    try {
      assertApprovalOnly({ userApproved: data.userApproved, autoExecute: false });
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Recovery policy failed" },
        { status: 403 },
      );
    }

    if (data.chainFamily === "evm" && !evmHashPattern.test(data.txHash)) {
      return NextResponse.json({ error: "invalid_evm_hash" }, { status: 400 });
    }

    if (data.chainFamily === "stellar" && !stellarHashPattern.test(data.txHash)) {
      return NextResponse.json({ error: "invalid_stellar_hash" }, { status: 400 });
    }

    if (data.chainFamily === "evm" && !isTransactionHashForChain(data.txHash, "evm")) {
      return NextResponse.json({ error: "hash_chain_mismatch" }, { status: 400 });
    }

    if (data.chainFamily === "stellar" && !isTransactionHashForChain(data.txHash, "stellar")) {
      return NextResponse.json({ error: "hash_chain_mismatch" }, { status: 400 });
    }

    const record = getRecoveryRequest(data.recoveryId);

    if (!record) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }

    const ownershipAuthz = await enforceRecoveryAuthz({
      request,
      suppliedWallet: data.walletAddress,
      recordWallet: record.walletAddress,
      chainFamily: data.chainFamily,
      network: record.chainId,
      capability: "execution:submit",
    });

    if (!ownershipAuthz.ok) {
      return ownershipAuthz.response;
    }

    const fresh = applyStaleIfExpired(record);

    if (fresh.status === "stale") {
      return NextResponse.json(
        {
          error: "stale_record",
          detail: "Recovery record became stale before submission. Re-prepare and submit again.",
        },
        { status: 409 },
      );
    }

    if (fresh.status === "submitted" || fresh.status === "confirmed") {
      return NextResponse.json(
        { error: "already_submitted", status: fresh.status },
        { status: 409 },
      );
    }

    if (fresh.chainFamily && fresh.chainFamily !== "any" && fresh.chainFamily !== data.chainFamily) {
      return NextResponse.json(
        { error: "chain_mismatch", expected: fresh.chainFamily, received: data.chainFamily },
        { status: 409 },
      );
    }

    try {
      assertRecoveryChainFamily(fresh.recoveryType, fresh.chainFamily);
    } catch (error) {
      return NextResponse.json(
        {
          error: "chain_family_mismatch",
          detail: error instanceof Error ? error.message : "Recovery record has invalid chain family.",
        },
        { status: 409 },
      );
    }

    // Submission continues even under incident mode (the prepare gate is for new plans, not confirms);
    // persist the bypass as a structured audit field on the record itself.
    const appliedDuringIncident = !assertPrepareAllowedByRecoverySafe();

    markRecoverySubmitted(data.recoveryId, data.txHash);
    if (appliedDuringIncident) {
      patchRecoveryRequest(data.recoveryId, { appliedDuringIncident: true });
    }
    const confirmed = markRecoveryConfirmed(data.recoveryId, data.txHash);

    if (!confirmed) {
      return NextResponse.json({ error: "patch_failed" }, { status: 500 });
    }

    return withCacheHeaders(NextResponse.json({ recovery: confirmed }), "recovery");
  },
);

function assertPrepareAllowedByRecoverySafe(): boolean {
  try {
    assertPrepareAllowedByRecovery();
    return true;
  } catch {
    return false;
  }
}
