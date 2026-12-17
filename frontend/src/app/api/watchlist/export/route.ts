import { WATCHLIST_CSV_HEADERS, escapeWatchlistCsv } from "@/server/discovery/watchlistCsv";
import { NextResponse } from "next/server";
import { z } from "zod";
import { listWatchlist } from "@/server/discovery/watchlist";
import { withApiHandler } from "@/server/api/withApiHandler";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";
import { WatchlistExportFormat, WatchlistExportRow } from "@/server/types";

const querySchema = z.object({
  wallet: z.string().trim().min(1).max(120),
  format: z.enum(["json", "csv"]).default("json"),
});

export const GET = withApiHandler(
  {
    querySchema,
    rateLimit: "exportHeavy",
    auth: routeGuard({ requireWalletSession: true }),
    span: "watchlist.export",
  },
  async ({ request, query }) => {
    const session = await resolveWalletSessionAsync(request, { suppliedWallet: query.wallet });
    if (session.response) return session.response;
    const wallet = session.wallet!;

    const entries = await listWatchlist(wallet);

    const exportedRows: WatchlistExportRow[] = entries.map((entry) => ({
      version: "1.0.0",
      chain: entry.chain,
      network: entry.network,
      assetType: entry.assetType,
      contractAddress: entry.contractAddress,
      pairAddress: entry.pairAddress,
      symbol: entry.symbol,
      tokenName: entry.tokenName,
      assetKey: entry.assetKey,
      issuer: entry.issuer,
      source: entry.source,
      note: entry.note,
      createdAt: entry.createdAt,
    }));

    if (query.format === "csv") {
      const headers = WATCHLIST_CSV_HEADERS;
      const csvRows = exportedRows.map((row) => headers.map((header) => escapeWatchlistCsv(row[header])).join(","));
      const csvString = [headers.join(","), ...csvRows].join("\n");

      return new NextResponse(csvString, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="watchlist_${wallet}.csv"`,
        },
      });
    }

    const exportData: WatchlistExportFormat = {
      version: "1.0.0",
      walletAddress: wallet,
      exportedAt: new Date().toISOString(),
      entries: exportedRows,
    };

    return NextResponse.json(exportData);
  },
);
