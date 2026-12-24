import { array, number, oneOf, optional, record, shape, text } from "./validation.js";
import type { Transport } from "./transport.js";
import type { IterateOptions, ReadOptions, WalletQuery } from "./types.js";
import { resolveMaxPages } from "./history.js";

const classification = ["watch", "risky", "scam", "early_opportunity"] as const;
const scanStatus = ["completed", "partial", "failed", "stale"] as const;
const assetType = ["native", "classic", "contract", "issuer_account", "sac", "sep41"] as const;
const sources = ["dexscreener", "stellar_market", "manual", "manual_watchlist"] as const;

export const watchlistEntrySchema = shape({
  id: text, walletAddress: text, identityKey: text, chain: text, source: oneOf(sources), createdAt: text,
  network: optional(text), assetKey: optional(text), issuer: optional(text), contractAddress: optional(text),
  pairAddress: optional(text), symbol: optional(text), tokenName: optional(text), note: optional(text),
  assetType: optional(oneOf(assetType)),
  lastScannedAt: optional(text), latestScanRunId: optional(text),
  latestClassification: optional(oneOf(classification)),
  latestScore: optional(number),
  latestStatus: optional(oneOf(scanStatus)),
  successfulScanRunIds: optional(array(text)),
});

export const watchlistSchema = shape({ entries: array(watchlistEntrySchema) });
export type Watchlist = ReturnType<typeof watchlistSchema>;
export type WatchlistEntry = Watchlist["entries"][number];

/** Shared contract for the scan metadata the watchlist UI renders beside an entry. */
export const watchlistScanRunSchema = shape({
  id: text, entryId: text, walletAddress: text, identityKey: text,
  classification: oneOf(classification), classificationReasons: array(text),
  confidence: number, score: number, scannedAt: text, status: oneOf(scanStatus),
  agentRunId: optional(text), previousRunId: optional(text),
  riskReport: optional(record), sourceLineage: optional(array(record)), missingData: optional(array(record)),
});
export type WatchlistScanRun = ReturnType<typeof watchlistScanRunSchema>;

export type WatchlistQuery = Partial<WalletQuery> & { cursor?: string; limit?: number };

/**
 * Iterates over all watchlist pages with cursor pagination.
 *
 * Stops on the last page, an empty or malformed cursor, a repeated cursor,
 * cancellation, or the maxPages safety cap.
 *
 * @param get Transport function.
 * @param query Query parameters including optional starting cursor and limit.
 * @param options Cancellation signal and maxPages cap.
 * @returns Async generator yielding watchlist entries.
 */
export async function* iterateWatchlist(
  get: Transport,
  query: WatchlistQuery = {},
  options: IterateOptions = {},
): AsyncGenerator<WatchlistEntry> {
  const { maxPages, signal, ...readOptions } = options;
  const pageLimit = resolveMaxPages(maxPages);
  let cursor = typeof query.cursor === "string" && query.cursor.length > 0 ? query.cursor : undefined;
  const seen = new Set<string>();
  if (cursor) seen.add(cursor);
  for (let page = 0; page < pageLimit; page++) {
    signal?.throwIfAborted();
    const response = await get("/api/watchlist", { ...query, cursor }, watchlistSchema, { ...readOptions, signal });
    for (const entry of response.entries) {
      signal?.throwIfAborted();
      yield entry;
    }
    const next = response.nextCursor;
    if (typeof next !== "string" || next.length === 0 || seen.has(next)) return;
    seen.add(next);
    cursor = next;
  }
}

/**
 * Creates the watchlist resource client.
 *
 * @param get Transport function.
 * @returns Object exposing watchlist query methods.
 */
export const watchlistClient = (get: Transport) => ({
  list: (query: WatchlistQuery = {}, options?: ReadOptions) => get("/api/watchlist", query, watchlistSchema, options),
  iterateWatchlist: (query: WatchlistQuery = {}, options?: IterateOptions) => iterateWatchlist(get, query, options),
});
