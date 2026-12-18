import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeStellarNetworkId } from "@/lib/stellar/config";
import { isStellarAccountAddress } from "@/lib/chainIdentity";
import { getRiskPublicationPreview } from "@/server/stellar/riskPreview";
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
  verdict: z.string().regex(/^[a-zA-Z0-9_]{1,32}$/),
  evidenceUri: z.string().max(512).default(""),
  updatedAt: z.number().int().positive().optional(),
  report: z.unknown(),
});

export const POST = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: { namespace: "stellar:registry:preview", limit: 15, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "stellar.registry.preview",
  },
  async ({ request, body }) => {
    const session = await resolveWalletSessionAsync(request, { suppliedWallet: body.publisher });
    if (session.response) return session.response;

    const network = normalizeStellarNetworkId(body.network);
    if (!network) {
      return jsonError({ code: "validation_error", message: "Unsupported Stellar network", status: 400 });
    }

    try {
      const preview = await getRiskPublicationPreview(network, {
        ...body,
        report: body.report ?? {},
        updatedAt: body.updatedAt ?? Math.floor(Date.now() / 1000),
      });

      return NextResponse.json({ ok: true, ...preview });
    } catch (error) {
      return jsonError({
        code: "simulation_failure",
        message: error instanceof Error ? error.message : "Could not preview registry transaction",
        status: 502,
      });
    }
  },
);
