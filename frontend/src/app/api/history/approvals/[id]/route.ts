import type { AgentRecommendedAction } from "@/server/types";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withCacheHeaders } from "@/server/cache/strategy";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";
import { createTransactionRecord, getTransactionRecord, listApprovalRecords } from "@/server/storage";

const statusSchema = z.enum([
  "prepared",
  "user_rejected",
  "submitted",
  "confirmed",
  "failed",
  "replaced",
  "expired",
  "pending",
]);

const bodySchema = z.object({
  status: statusSchema,
  txHash: z.string().optional(),
  reason: z.string().optional(),
  // Stellar-specific fields for status updates
  stellarSequenceNumber: z.string().optional(),
  stellarFeeCharged: z.number().optional(),
  stellarOperationCount: z.number().optional(),
  stellarLedger: z.number().optional(),
  stellarResultXdr: z.string().optional(),
});

export const PATCH = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: { namespace: "approvals:patch", limit: 20, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "history.approvals.patch",
  },
  async ({ request, body, params }) => {
    const session = await resolveWalletSessionAsync(request);
    if (session.response) return session.response;
    const wallet = session.wallet!;

    const { id } = params;

    // Find the existing transaction record or approval record
    const existingApproval = await findApprovalRecord(id);

    if (!existingApproval) {
      return jsonError(
        { code: "not_found", message: `No approval record found with id: ${id}`, status: 404 },
        { legacy: { error: "approval_not_found" } },
      );
    }

    if (existingApproval.walletAddress.toLowerCase() !== wallet.toLowerCase()) {
      return jsonError({
        code: "auth_error",
        message: "Approval record does not belong to the active wallet session.",
        status: 403,
      });
    }

    // Build the updated status record
    const txHash = body.txHash ?? existingApproval.txHash;
    const status = body.status;

    // If the transaction hash isn't recorded yet, create a transaction record
    if (body.txHash && !(await getTransactionRecord(body.txHash))) {
      const isStellar = status === "submitted" || status === "confirmed" || status === "failed";
      await createTransactionRecord({
        hash: body.txHash,
        type: existingApproval.action === "create_trustline" ? "trustline_create" : "approval",
        decisionAction: existingApproval.action as AgentRecommendedAction | undefined,
        asset: existingApproval.asset ?? "Approval update",
        valueUsd: existingApproval.valueUsd ?? 0,
        status: status === "confirmed" ? "confirmed" : "submitted",
        chainFamily: isStellar ? "stellar" : "evm",
        network: existingApproval.network ?? "unknown",
        walletAddress: existingApproval.walletAddress,
        userApproved: true,
        decisionId: existingApproval.decisionId,
        stellarDetails: isStellar
          ? {
              sequence: body.stellarSequenceNumber,
              feeCharged: body.stellarFeeCharged,
              operationCount: body.stellarOperationCount,
              ledger: body.stellarLedger,
              resultXdr: body.stellarResultXdr,
            }
          : undefined,
      });
    }

    // Update the existing transaction record if hash matches
    const existingTx = body.txHash ? await getTransactionRecord(body.txHash) : undefined;
    if (existingTx) {
      await createTransactionRecord({
        ...existingTx,
        status:
          status === "confirmed"
            ? "confirmed"
            : status === "failed"
              ? "failed"
              : status === "user_rejected"
                ? "user_rejected"
                : status === "replaced"
                  ? "replaced"
                  : status === "expired"
                    ? "expired"
                    : existingTx.status,
      });
    }

    return withCacheHeaders(
      NextResponse.json({
        id,
        status,
        previousStatus: existingApproval.status,
        updatedAt: new Date().toISOString(),
        reason: body.reason,
        transactionHash: txHash,
      }),
      "history",
    );
  },
);

// Find an approval record by id using the storage API
async function findApprovalRecord(id: string): Promise<{
  id: string;
  walletAddress: string;
  decisionId?: string;
  txHash: string;
  network?: string;
  action?: string;
  asset?: string;
  valueUsd?: number;
  status: string;
  createdAt: string;
} | null> {
  const records = await listApprovalRecords();
  const found = records.find((record) => record.id === id);
  if (!found) return null;

  return {
    id: found.id,
    walletAddress: found.walletAddress,
    decisionId: found.decisionId,
    txHash: found.txHash,
    network: found.network,
    action: found.action,
    asset: found.asset,
    valueUsd: found.valueUsd,
    status: found.status,
    createdAt: found.createdAt,
  };
}
