import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeStellarNetworkId } from "@/lib/stellar/config";
import { isTransactionHashForChain } from "@/lib/chainIdentity";
import { verifyRiskPublication } from "@/server/stellar/riskVerify";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";

const bodySchema = z.object({
  network: z.string().min(1).max(64),
  hash: z.string().min(1).max(100),
  localReportHash: z.string().max(128).optional(),
  assetKey: z.string().min(1).max(180).optional(),
});

export const POST = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: { namespace: "stellar:registry:verify", limit: 30, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "stellar.registry.verify",
  },
  async ({ body }) => {
    const network = normalizeStellarNetworkId(body.network);
    if (!network || !isTransactionHashForChain(body.hash, "stellar")) {
      return jsonError({
        code: "validation_error",
        message: "Invalid Stellar network or transaction hash",
        status: 400,
      });
    }

    try {
      const outcome = await verifyRiskPublication(network, body.hash, {
        localReportHash: body.localReportHash,
        assetKey: body.assetKey,
      });

      return NextResponse.json({ ok: true, ...outcome });
    } catch (error) {
      return jsonError({
        code: "submission_failure",
        message: error instanceof Error ? error.message : "Could not verify registry transaction",
        status: 502,
      });
    }
  },
);
