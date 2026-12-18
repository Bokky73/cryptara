import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/server/api/withApiHandler";
import { withCacheHeaders } from "@/server/cache/strategy";
import { assertApprovalOnly } from "@/server/security/policy";
import {
  createRecoveryRequest,
  getRecoveryConsequences,
  getPolicyVersion,
  getIncidentMode,
} from "@/server/recovery";
import {
  enforceRecoveryAuthz,
  requireRecoveryWalletSession,
} from "@/server/recovery/authz";

const bodySchema = z
  .object({
    walletAddress: z.string().min(1).optional(),
    network: z.string().min(1),
    asset: z.string().min(3).max(180),
    consumer: z.string().max(64).optional(),
    // Issuer G-address is surfaced separately as the asset's auth authority.
    reserveXlm: z.string().max(16).optional(),
    expectedFeeXlm: z.string().max(16).optional(),
    lastVerifiedLedger: z.number().int().positive().optional(),
    issuerRevocable: z.boolean().optional(),
    issuerClawback: z.boolean().optional(),
    reason: z.string().min(1).max(280).optional(),
  })
  .strict();

export const POST = withApiHandler(
  {
    schema: bodySchema,
    auth: requireRecoveryWalletSession,
    rateLimit: { namespace: "recovery:trustline", limit: 12, windowMs: 60_000 },
    span: "POST /api/recovery/trustline",
  },
  async ({ request, data }) => {
    const authz = await enforceRecoveryAuthz({
      request,
      suppliedWallet: data.walletAddress,
      chainFamily: "stellar",
      network: data.network,
      capability: "execution:prepare",
    });

    if (!authz.ok) {
      return authz.response;
    }

    try {
      assertApprovalOnly({ autoExecute: false });
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Recovery policy failed" },
        { status: 403 },
      );
    }

    const record = createRecoveryRequest({
      walletAddress: authz.wallet,
      recoveryType: "remove_trustline",
      chainId: data.network,
      chainFamily: "stellar",
      asset: data.asset,
      consumer: data.consumer,
      status: "prepared",
      incidentMode: getIncidentMode().enabled,
      consequences: getRecoveryConsequences({
        recoveryType: "remove_trustline",
        chainFamily: "stellar",
        asset: data.asset,
        consumer: data.consumer,
        stellarReserveXlm: data.reserveXlm,
        stellarExpectedFeeXlm: data.expectedFeeXlm,
        issuerRevocable: data.issuerRevocable,
        issuerClawback: data.issuerClawback,
      }),
      lastVerifiedLedger: data.lastVerifiedLedger,
      reservedNativeAmount: data.reserveXlm,
      expectedFee: data.expectedFeeXlm,
      reason: data.reason,
      policyVersion: getPolicyVersion(),
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      preparedAt: new Date().toISOString(),
    });

    return withCacheHeaders(NextResponse.json({ recovery: record }), "recovery");
  },
);
