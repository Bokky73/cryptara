import { NextResponse } from "next/server";
import { z } from "zod";
import { rescanWatchlistEntry, listWatchlistHistory } from "@/server/discovery/watchlist";
import { getWatchlistEntry, ensureStorageReady } from "@/server/storage";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";

const bodySchema = z.object({
  walletAddress: z.string().min(1).max(80).optional(),
});

const historyQuerySchema = z.object({
  walletAddress: z.string().min(1).max(80).optional(),
});

export const POST = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: { namespace: "watchlist:rescan", limit: 15, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "watchlist.rescan",
  },
  async ({ request, body, params }) => {
    await ensureStorageReady();

    const session = await resolveWalletSessionAsync(request, { suppliedWallet: body.walletAddress });
    if (session.response) return session.response;

    const { id } = params;
    const entry = await getWatchlistEntry(id);
    if (!entry) {
      return jsonError({ code: "not_found", message: "Watchlist entry not found.", status: 404 });
    }
    if (entry.walletAddress.toLowerCase() !== session.wallet!.toLowerCase()) {
      return jsonError({
        code: "auth_error",
        message: "Watchlist entry does not belong to the active wallet session.",
        status: 403,
      });
    }

    try {
      const result = await rescanWatchlistEntry(id, { walletAddress: session.wallet! });

      if (!result.ok) {
        return jsonError({ code: "not_found", message: result.error, status: 404 });
      }

      return NextResponse.json({
        entry: result.entry,
        newRun: result.newRun,
        classification: result.scan?.classification ?? result.newRun?.classification,
        classificationReasons: result.scan?.classificationReasons ?? result.newRun?.classificationReasons,
        confidence: result.scan?.confidence ?? result.newRun?.confidence,
        executionGuarantees: {
          serverCanSign: false,
          autoExecute: false,
          transactionPrepared: false,
        },
      });
    } catch (error) {
      return jsonError({
        code: "internal_error",
        message: error instanceof Error ? error.message : "Rescan failed",
        status: 500,
      });
    }
  },
);

export const GET = withApiHandler(
  {
    querySchema: historyQuerySchema,
    rateLimit: { namespace: "watchlist:history", limit: 30, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "watchlist.history",
  },
  async ({ request, query, params }) => {
    await ensureStorageReady();

    const session = await resolveWalletSessionAsync(request, { suppliedWallet: query.walletAddress });
    if (session.response) return session.response;

    const { id } = params;
    const entry = await getWatchlistEntry(id);
    if (!entry) {
      return jsonError({ code: "not_found", message: "Watchlist entry not found.", status: 404 });
    }
    if (entry.walletAddress.toLowerCase() !== session.wallet!.toLowerCase()) {
      return jsonError({
        code: "auth_error",
        message: "Watchlist entry does not belong to the active wallet session.",
        status: 403,
      });
    }

    return NextResponse.json({ runs: await listWatchlistHistory(id) });
  },
);
