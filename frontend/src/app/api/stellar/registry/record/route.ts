import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeStellarNetworkId } from "@/lib/stellar/config";
import { createCacheKey, getOrLoad, RISK_REGISTRY_CACHE_TAG, serverCache, stellarRiskCacheTag } from "@/server/cache";
import { withCacheStatus } from "@/server/cache/strategy";
import { readRiskRecord } from "@/server/stellar/riskRegistry";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";

const querySchema = z.object({
  network: z.string().trim().min(1).max(64),
  assetKey: z.string().trim().min(1).max(180),
});

export const GET = withApiHandler(
  {
    querySchema,
    rateLimit: "readPublic",
    span: "stellar.registry.record",
  },
  async ({ query }) => {
    const network = normalizeStellarNetworkId(query.network);
    if (!network) {
      return jsonError({ code: "validation_error", message: "Invalid request", status: 400 });
    }
    try {
      const cached = await getOrLoad({
        store: serverCache,
        key: createCacheKey({ chainFamily: "stellar", network, resource: "risk-record", params: { assetKey: query.assetKey } }),
        loader: () => readRiskRecord(network, query.assetKey),
        ttlMs: 60_000,
        staleMs: 60_000,
        tags: [RISK_REGISTRY_CACHE_TAG, stellarRiskCacheTag(network, query.assetKey)],
      });
      if (cached.state === "negative") {
        return jsonError({ code: "provider_timeout", message: "risk_registry_unavailable", status: 503 });
      }
      return withCacheStatus(NextResponse.json({ record: cached.value }), cached.state);
    } catch (error) {
      return jsonError({
        code: "provider_timeout",
        message: error instanceof Error ? error.message : "Could not read risk record",
        status: 502,
      });
    }
  },
);
