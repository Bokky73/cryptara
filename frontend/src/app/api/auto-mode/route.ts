import { NextResponse } from "next/server";
import { z } from "zod";
import { AUTO_MODE_POLICY_SCHEMA_VERSION } from "@/server/autoMode/policy";
import {
  getAutoModeSnapshot,
  saveAutoModePolicy,
} from "@/server/autoMode/storage";
import { withCacheHeaders } from "@/server/cache/strategy";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";

const stopConditionsSchema = z.object({
  stopLossPercent: z.number().positive().max(100),
  takeProfitPercent: z.number().positive(),
  pauseOnCriticalRisk: z.literal(true),
  pauseOnSourceCoverageLoss: z.literal(true),
});

const policySchema = z.object({
  schemaVersion: z.literal(AUTO_MODE_POLICY_SCHEMA_VERSION),
  policyVersion: z.number().int().positive(),
  walletAddress: z.string().trim().min(1).max(120),
  maxDailyValueUsd: z.number().positive(),
  maxRiskScore: z.number().min(0).max(100),
  maxTradePercent: z.number().positive().max(100),
  maxSlippageBps: z.number().min(0).max(10_000),
  maxPriceImpactBps: z.number().min(0).max(10_000),
  allowedChains: z.array(z.string().trim().min(1).max(120)).min(1).max(50),
  allowedAssets: z.array(z.string().trim().min(1).max(240)).min(1).max(250),
  minStableReservePercent: z.number().min(0).max(100),
  stopConditions: stopConditionsSchema,
});

const querySchema = z.object({
  walletAddress: z.string().trim().min(1).max(120).optional(),
});

const updateSchema = z.object({
  walletAddress: z.string().trim().min(1).max(120),
  policy: policySchema,
  requestedEnabled: z.boolean(),
  explanationAccepted: z.boolean(),
  confirmExpansion: z.boolean().optional().default(false),
});

export const GET = withApiHandler(
  {
    querySchema,
    rateLimit: "alertRead",
    auth: routeGuard({ requireWalletSession: true }),
    span: "auto-mode.get",
  },
  async ({ request, query }) => {
    const session = await resolveWalletSessionAsync(request, {
      suppliedWallet: query.walletAddress,
    });
    if (session.response) return session.response;

    return withCacheHeaders(
      NextResponse.json(getAutoModeSnapshot(session.wallet!)),
      "rules",
    );
  },
);

export const PUT = withApiHandler(
  {
    schema: updateSchema,
    rateLimit: "alertRuleWrite",
    auth: routeGuard({ requireWalletSession: true }),
    span: "auto-mode.put",
  },
  async ({ request, body }) => {
    const session = await resolveWalletSessionAsync(request, {
      suppliedWallet: body.walletAddress,
    });
    if (session.response) return session.response;

    try {
      const result = saveAutoModePolicy({
        walletAddress: session.wallet!,
        policy: body.policy,
        requestedEnabled: body.requestedEnabled,
        explanationAccepted: body.explanationAccepted,
        expansionConfirmed: body.confirmExpansion,
      });

      if (!result.saved) {
        return NextResponse.json(
          {
            error: "policy_expansion_confirmation_required",
            expansionReasons: result.expansion.reasons,
            detail:
              "This change expands auto-mode authority. Review the changes and explicitly confirm before saving; a new wallet authorization will still be required.",
          },
          { status: 409 },
        );
      }

      return withCacheHeaders(
        NextResponse.json(getAutoModeSnapshot(session.wallet!)),
        "rules",
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "auto_mode_policy_update_failed";
      const status = message === "policy_wallet_mismatch" ? 403 : 400;
      return jsonError({
        code: status === 403 ? "auth_error" : "validation_error",
        message,
        status,
      });
    }
  },
);
