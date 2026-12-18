import { NextResponse } from "next/server";
import { z } from "zod";
import { getAutoModeRecord } from "@/server/autoMode/storage";
import { evaluateShadowAction, runAutoModeBacktest, type ShadowCandidate } from "@/server/autoMode/sandbox";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";

export const runtime = "nodejs";

const shadowCandidateSchema = z.object({
  id: z.string().min(1).max(120),
}).passthrough();

const bodySchema = z
  .object({
    walletAddress: z.string().trim().min(1).max(120).optional(),
    candidate: shadowCandidateSchema.optional(),
    candidates: z.array(shadowCandidateSchema).min(1).max(100).optional(),
  })
  .refine((v) => v.candidate !== undefined || v.candidates !== undefined, {
    message: "candidate or candidates is required",
  });

export const POST = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: { namespace: "auto-mode:sandbox", limit: 30, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "auto-mode.sandbox",
  },
  async ({ request, body }) => {
    const session = await resolveWalletSessionAsync(request, {
      suppliedWallet: body.walletAddress,
    });
    if (session.response) return session.response;

    const policy = getAutoModeRecord(session.wallet!).policy;
    if (!policy) {
      return jsonError({
        code: "validation_error",
        message: "auto_mode_policy_missing",
        status: 409,
      });
    }

    if (Array.isArray(body.candidates)) {
      return NextResponse.json(
        await runAutoModeBacktest(policy, body.candidates as unknown as ShadowCandidate[]),
      );
    }

    return NextResponse.json(
      await evaluateShadowAction(policy, body.candidate as unknown as ShadowCandidate),
    );
  },
);
