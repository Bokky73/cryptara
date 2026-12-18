import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeStellarNetworkId } from "@/lib/stellar/config";
import { submitRiskPublication } from "@/server/stellar/riskRegistry";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";

const bodySchema = z.object({
  network: z.string().min(1).max(64),
  signedXdr: z.string().min(32).max(200_000),
});

export const POST = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: { namespace: "stellar:registry:submit", limit: 15, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "stellar.registry.submit",
  },
  async ({ body }) => {
    const network = normalizeStellarNetworkId(body.network);
    if (!network) {
      return jsonError({ code: "validation_error", message: "Unsupported Stellar network", status: 400 });
    }
    try {
      return NextResponse.json(await submitRiskPublication(network, body.signedXdr));
    } catch (error) {
      return jsonError({
        code: "submission_failure",
        message: error instanceof Error ? error.message : "Could not submit registry transaction",
        status: 502,
      });
    }
  },
);
