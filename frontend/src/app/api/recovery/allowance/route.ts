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
import { validateContractAddressForChain } from "@/server/security/inputValidation";

const bodySchema = z
  .object({
    walletAddress: z.string().min(1).optional(),
    action: z.enum(["reduce", "revoke"]),
    network: z.string().min(1).optional(),
    chainFamily: z.literal("evm"),
    asset: z.string().min(1).max(128),
    consumer: z.string().min(1).max(128),
    currentAllowance: z.string().max(64).optional(),
    newAllowance: z.string().max(64).optional(),
    isInfiniteApproval: z.boolean().optional(),
    expectedFeeUsd: z.string().max(16).optional(),
    lastVerifiedBlockNumber: z.number().int().positive().optional(),
    reason: z.string().min(1).max(280).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.action === "reduce" && !value.newAllowance) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["newAllowance"],
        message: "Reduce action must specify a new non-zero allowance.",
      });
    }
    if (value.network && !validateContractAddressForChain(value.asset, value.network)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["asset"],
        message: "Asset address does not match the selected chain.",
      });
    }
  });

export const POST = withApiHandler(
  {
    schema: bodySchema,
    auth: requireRecoveryWalletSession,
    rateLimit: { namespace: "recovery:allowance", limit: 12, windowMs: 60_000 },
    span: "POST /api/recovery/allowance",
  },
  async ({ request, data }) => {
    const authz = await enforceRecoveryAuthz({
      request,
      suppliedWallet: data.walletAddress,
      chainFamily: "evm",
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

    const recoveryType = data.action === "reduce" ? "reduce_allowance" : "revoke_allowance";

    const record = createRecoveryRequest({
      walletAddress: authz.wallet,
      recoveryType,
      chainId: data.network,
      chainFamily: "evm",
      asset: data.asset,
      consumer: data.consumer,
      amount: data.action === "reduce" ? data.newAllowance : "0",
      status: "prepared",
      incidentMode: getIncidentMode().enabled,
      consequences: getRecoveryConsequences({
        recoveryType,
        chainFamily: "evm",
        asset: data.asset,
        consumer: data.consumer,
        evmExpectedFeeUsd: data.expectedFeeUsd,
        isInfiniteApproval: data.isInfiniteApproval,
        currentAllowance: data.currentAllowance,
        newAllowance: data.newAllowance,
      }),
      lastVerifiedBlockNumber: data.lastVerifiedBlockNumber,
      reason: data.reason,
      reservedNativeAmount: undefined,
      expectedFee: data.expectedFeeUsd,
      policyVersion: getPolicyVersion(),
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      preparedAt: new Date().toISOString(),
    });

    return withCacheHeaders(NextResponse.json({ recovery: record }), "recovery");
  },
);
