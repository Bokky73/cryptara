import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeStellarNetworkId } from "@/lib/stellar/config";
import { isTransactionHashForChain } from "@/lib/chainIdentity";
import { getRiskPublicationStatus } from "@/server/stellar/riskRegistry";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";

const querySchema = z.object({
  network: z.string().trim().min(1).max(64),
  hash: z.string().trim().min(1).max(100),
});

export const GET = withApiHandler(
  {
    querySchema,
    rateLimit: "readPublic",
    span: "stellar.registry.status",
  },
  async ({ query }) => {
    const network = normalizeStellarNetworkId(query.network);
    if (!network || !isTransactionHashForChain(query.hash, "stellar")) {
      return jsonError({
        code: "validation_error",
        message: "Invalid Stellar network or transaction hash",
        status: 400,
      });
    }
    try {
      return NextResponse.json(await getRiskPublicationStatus(network, query.hash));
    } catch (error) {
      return jsonError({
        code: "provider_timeout",
        message: error instanceof Error ? error.message : "Could not read transaction status",
        status: 502,
      });
    }
  },
);
