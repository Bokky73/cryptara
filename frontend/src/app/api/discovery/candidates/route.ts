import { NextResponse } from "next/server";
import { z } from "zod";
import { listDiscoveryCandidates } from "@/server/discovery/pipeline";
import { fetchLiveDiscoveryCandidates, isOfflineSnapshot } from "@/server/discovery/sources";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";

const bodySchema = z.object({
  chain: z.string().min(1).max(64).optional(),
  provider: z.enum(["dexscreener", "stellar_market", "manual"]).default("manual"),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const querySchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

function encodeCursor(candidate: { chain: string; pairAddress?: string }): string {
  return Buffer.from(JSON.stringify({ chain: candidate.chain, pairAddress: candidate.pairAddress ?? "" }), "utf8")
    .toString("base64url");
}

function decodeCursor(cursor: string): { chain: string; pairAddress: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof parsed?.chain !== "string" || typeof parsed?.pairAddress !== "string") {
      return null;
    }
    return { chain: parsed.chain, pairAddress: parsed.pairAddress };
  } catch {
    return null;
  }
}

function compareCandidates(
  a: { chain: string; pairAddress?: string },
  b: { chain: string; pairAddress?: string },
): number {
  if (a.chain !== b.chain) {
    return a.chain < b.chain ? -1 : 1;
  }
  const pairA = a.pairAddress ?? "";
  const pairB = b.pairAddress ?? "";
  if (pairA !== pairB) {
    return pairA < pairB ? -1 : 1;
  }
  return 0;
}

export const POST = withApiHandler(
  {
    schema: { body: bodySchema, query: querySchema },
    rateLimit: { namespace: "discovery:candidates", limit: 30, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "discovery.candidates",
  },
  async ({ body, query }) => {
    const rawCursor = query.cursor ?? body.cursor;
    const effectiveLimit = query.limit ?? body.limit;
    const cursor = rawCursor ? decodeCursor(rawCursor) : null;

    if (rawCursor && !cursor) {
      return jsonError({ code: "validation_error", message: "invalid_cursor", status: 400 });
    }

    const candidates = await listDiscoveryCandidates(body.chain, {
      listCandidates: async (chain) => {
        const live = await fetchLiveDiscoveryCandidates(chain);
        return body.provider === "manual"
          ? live.candidates
          : live.candidates.filter((candidate) => candidate.source === body.provider);
      },
    });

    const ordered = [...candidates].sort(compareCandidates);
    const startIndex = cursor
      ? ordered.findIndex((candidate) => compareCandidates(candidate, cursor) > 0)
      : 0;
    const pageStart = startIndex === -1 ? ordered.length : startIndex;
    const page = ordered.slice(pageStart, pageStart + effectiveLimit);
    const hasMore = pageStart + effectiveLimit < ordered.length;
    const nextCursor = hasMore && page.length > 0 ? encodeCursor(page[page.length - 1]) : null;

    return NextResponse.json({
      candidates: page,
      nextCursor,
      origin: {
        source: page.some((candidate) => isOfflineSnapshot(candidate))
          ? "offline_snapshot"
          : "live_provider",
        fetchedAt: new Date().toISOString(),
      },
    });
  },
);
