/**
 * Optional React Query bindings for @cryptara/read-client.
 * Import from "@cryptara/read-client/react". Requires `react` and `@tanstack/react-query` (optional peers);
 * the root entry point never imports this module, so Node consumers stay React-free.
 */
import { useQuery, type UseQueryOptions, type QueryClient } from "@tanstack/react-query";
import type { ReadClient } from "../client.js";

/** Canonical stale times (ms). */
export const CRYPTARA_STALE_TIME = {
  portfolio: 30_000,
  history: 60_000,
  alerts: 15_000,
  watchlist: 30_000,
  snapshot: 5 * 60_000,
} as const;

const norm = (wallet: string | undefined | null) => (wallet ?? "").trim().toLowerCase();

/**
 * Hierarchical keys: every wallet-scoped key extends its resource root, so
 * `invalidateQueries({ queryKey: cryptaraQueryKeys.watchlist.all })` also clears every wallet's entry.
 */
export const cryptaraQueryKeys = {
  all: ["cryptara"] as const,
  portfolio: {
    all: ["cryptara", "portfolio"] as const,
    wallet: (wallet: string, chain?: string) => ["cryptara", "portfolio", norm(wallet), chain ?? null] as const,
  },
  history: {
    all: ["cryptara", "history"] as const,
    wallet: (wallet: string, params: { cursor?: string; limit?: number } = {}) =>
      ["cryptara", "history", norm(wallet), params.cursor ?? null, params.limit ?? null] as const,
  },
  alerts: {
    all: ["cryptara", "alerts"] as const,
    wallet: (wallet: string) => ["cryptara", "alerts", norm(wallet)] as const,
  },
  watchlist: {
    all: ["cryptara", "watchlist"] as const,
    wallet: (wallet: string) => ["cryptara", "watchlist", norm(wallet)] as const,
  },
  snapshot: {
    all: ["cryptara", "snapshot"] as const,
    id: (id: string) => ["cryptara", "snapshot", id] as const,
  },
} as const;

type Opts<T> = Omit<UseQueryOptions<T>, "queryKey" | "queryFn" | "enabled"> & { enabled?: boolean };
const enabled = (guard: boolean, o?: { enabled?: boolean }) => guard && o?.enabled !== false;

export function useCryptaraPortfolio(client: ReadClient, wallet: string | undefined, chain?: string, options?: Opts<Awaited<ReturnType<ReadClient["portfolio"]["get"]>>>) {
  return useQuery({
    staleTime: CRYPTARA_STALE_TIME.portfolio,
    ...options,
    queryKey: cryptaraQueryKeys.portfolio.wallet(wallet ?? "", chain),
    queryFn: ({ signal }) => client.portfolio.get({ walletAddress: wallet as string, chain }, { signal }),
    enabled: enabled(Boolean(wallet), options),
  });
}

export function useCryptaraHistory(client: ReadClient, wallet: string | undefined, params: { cursor?: string; limit?: number } = {}, options?: Opts<Awaited<ReturnType<ReadClient["history"]["transactions"]>>>) {
  return useQuery({
    staleTime: CRYPTARA_STALE_TIME.history,
    ...options,
    queryKey: cryptaraQueryKeys.history.wallet(wallet ?? "", params),
    queryFn: ({ signal }) => client.history.transactions({ walletAddress: wallet as string, ...params }, { signal }),
    enabled: enabled(Boolean(wallet), options),
  });
}

export function useCryptaraAlerts(client: ReadClient, wallet: string | undefined, options?: Opts<Awaited<ReturnType<ReadClient["alerts"]["list"]>>>) {
  return useQuery({
    staleTime: CRYPTARA_STALE_TIME.alerts,
    ...options,
    queryKey: cryptaraQueryKeys.alerts.wallet(wallet ?? ""),
    queryFn: ({ signal }) => client.alerts.list({ walletAddress: wallet as string }, { signal }),
    enabled: enabled(Boolean(wallet), options),
  });
}

export function useCryptaraWatchlist(client: ReadClient, wallet: string | undefined, options?: Opts<Awaited<ReturnType<ReadClient["watchlist"]["list"]>>>) {
  return useQuery({
    staleTime: CRYPTARA_STALE_TIME.watchlist,
    ...options,
    queryKey: cryptaraQueryKeys.watchlist.wallet(wallet ?? ""),
    queryFn: ({ signal }) => client.watchlist.list({ walletAddress: wallet as string }, { signal }),
    enabled: enabled(Boolean(wallet), options),
  });
}

export function useCryptaraSnapshot(client: ReadClient, id: string | undefined, options?: Opts<Awaited<ReturnType<ReadClient["snapshots"]["get"]>>>) {
  return useQuery({
    staleTime: CRYPTARA_STALE_TIME.snapshot,
    ...options,
    queryKey: cryptaraQueryKeys.snapshot.id(id ?? ""),
    queryFn: ({ signal }) => client.snapshots.get(id as string, { signal }),
    enabled: enabled(Boolean(id), options),
  });
}

/** Invalidate a resource for one wallet, or for all wallets when `wallet` is omitted. */
export function invalidateCryptara(queryClient: QueryClient, resource: "portfolio" | "history" | "alerts" | "watchlist", wallet?: string) {
  const root = cryptaraQueryKeys[resource].all;
  return queryClient.invalidateQueries({ queryKey: wallet ? [...root, norm(wallet)] : root });
}
