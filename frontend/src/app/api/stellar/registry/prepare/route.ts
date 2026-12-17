import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeStellarNetworkId } from "@/lib/stellar/config";
import { isStellarAccountAddress } from "@/lib/chainIdentity";
import { prepareRiskPublication } from "@/server/stellar/riskRegistry";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";

const bodySchema = z.object({
  network: z.string().min(1).max(64),
  publisher: z.string().refine(isStellarAccountAddress, "Expected Stellar G-address"),
  assetKey: z.string().min(1).max(180),
  assetLabel: z.string().min(1).max(180),
  score: z.number().int().min(0).max(100),
  confidenceBps: z.number().int().min(0).max(10000).default(5000),
  verdict: z.string().regex(/^[a-zA-Z0-9_]{1,32}$/),
  evidenceUri: z.string().max(512).default(""),
  updatedAt: z.number().int().positive().optional(),
  report: z.unknown(),
});

export const POST = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: { namespace: "stellar:registry:prepare", limit: 15, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "stellar.registry.prepare",
  },
  async ({ request, body }) => {
    const session = await resolveWalletSessionAsync(request, { suppliedWallet: body.publisher });
    if (session.response) return session.response;

    const network = normalizeStellarNetworkId(body.network);
    if (!network) {
      return jsonError({ code: "validation_error", message: "Unsupported Stellar network", status: 400 });
    }
    try {
      return NextResponse.json(
        await prepareRiskPublication(network, {
          ...body,
          report: body.report ?? {},
          updatedAt: body.updatedAt ?? Math.floor(Date.now() / 1000),
        }),
      );
    } catch (error) {
      return jsonError({
        code: "submission_failure",
        message: error instanceof Error ? error.message : "Could not prepare registry transaction",
        status: 502,
      });
    }
  },
);
