import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiHandler } from "@/server/api/withApiHandler";
import { withCacheHeaders } from "@/server/cache/strategy";
import { assertApprovalOnly } from "@/server/security/policy";
import {
  createRecoveryRequest,
  getPolicyVersion,
  getIncidentMode,
  getRecoveryConsequences,
} from "@/server/recovery";
import {
  enforceRecoveryAuthz,
  requireRecoveryWalletSession,
} from "@/server/recovery/authz";
import { validateContractAddressForChain } from "@/server/security/inputValidation";

const bodySchema = z
  .object({
    walletAddress: z.string().min(1).optional(),
    network: z.string().min(1).optional(),
    chainFamily: z.enum(["evm", "stellar"]).optional(),
    agent: z.enum(["execution", "decision"]).optional(),
    reason: z.string().min(1).max(280).optional(),
    contractAddress: z.string().max(128).optional(),
    consumer: z.string().max(128).optional(),
  })
  .strict();

export const POST = withApiHandler(
  {
    schema: bodySchema,
    auth: requireRecoveryWalletSession,
    rateLimit: { namespace: "recovery:revoke", limit: 10, windowMs: 60_000 },
    span: "POST /api/recovery/revoke",
  },
  async ({ request, data }) => {
    const chainFamily = data.chainFamily ?? "evm";

    const authz = await enforceRecoveryAuthz({
      request,
      suppliedWallet: data.walletAddress,
      chainFamily,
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

    if (
      data.contractAddress &&
      data.chainFamily &&
      !validateContractAddressForChain(data.contractAddress, data.network)
    ) {
      return NextResponse.json({ error: "contract_address_mismatch_chain" }, { status: 400 });
    }

    const record = createRecoveryRequest({
      walletAddress: authz.wallet,
      recoveryType: "revoke_agent",
      chainId: data.network,
      chainFamily,
      asset: data.contractAddress,
      consumer: data.consumer,
      status: "prepared",
      incidentMode: getIncidentMode().enabled,
      consequences: getRecoveryConsequences({
        recoveryType: "revoke_agent",
        chainFamily,
      }),
      reason: data.reason,
      policyVersion: getPolicyVersion(),
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      preparedAt: new Date().toISOString(),
    });

    return withCacheHeaders(NextResponse.json({ recovery: record }), "recovery");
  },
);
