import { NextResponse } from "next/server";
import { getWatchlistEntry, removeWatchlistEntry } from "@/server/storage";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { evaluateCapability, routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";

export const AUTHZ_CAPABILITY = "watchlist:write" as const;

export const DELETE = withApiHandler(
  {
    rateLimit: { namespace: "watchlist:delete", limit: 30, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "watchlist.delete",
  },
  async ({ request, params }) => {
    const session = await resolveWalletSessionAsync(request);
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
    const authz = evaluateCapability(
      { kind: "wallet", walletAddress: session.wallet, walletHash: "route" },
      AUTHZ_CAPABILITY,
      { walletAddress: entry.walletAddress, id },
    );
    if (!authz.allowed) {
      return jsonError({ code: "auth_error", message: "Forbidden", status: 403, details: { reason: authz.reason } });
    }
    return NextResponse.json({ ok: await removeWatchlistEntry(id) });
  },
);
