export interface ReadOptions {
  signal?: AbortSignal;
  headers?: HeadersInit;
  credentials?: RequestCredentials;
  /** Per-attempt timeout in milliseconds. Defaults to the client timeoutMs (15000). */
  timeoutMs?: number;
}
/** Sanitized metadata passed to lifecycle hooks. Never includes headers, cookies or tokens. */
export interface RequestMeta {
  path: string;
  attempt: number;
}
export interface ResponseMeta extends RequestMeta {
  status: number;
  durationMs: number;
  requestId?: string;
  fromCache: boolean;
}
export interface RetryMeta extends RequestMeta {
  status?: number;
  delayMs: number;
}
export interface ErrorMeta extends RequestMeta {
  status?: number;
  durationMs: number;
  kind: string;
  requestId?: string;
}
export interface TransportHooks {
  onRequest?: (meta: RequestMeta) => void;
  onResponse?: (meta: ResponseMeta) => void;
  onRetry?: (meta: RetryMeta) => void;
  onError?: (meta: ErrorMeta) => void;
}
/** Cached validated response body and its ETag validator. */
export interface CachedResponse {
  etag: string;
  value: unknown;
}
/** Pluggable ETag cache store keyed by request URL. */
export interface EtagStore {
  get(key: string): CachedResponse | undefined;
  set(key: string, entry: CachedResponse): void;
  delete?(key: string): void;
}
export interface ClientOptions extends ReadOptions {
  /** Origin or deployment prefix, without /api, a query, fragment, or userinfo. */
  baseUrl: string;
  fetch?: typeof globalThis.fetch;
  /** Additional attempts after the first, from zero to three. Default: one. */
  retries?: number;
  /** Maximum delay we are willing to wait; longer Retry-After fails without retrying early. */
  maxRetryDelayMs?: number;
<<<<<<< HEAD
  /** Maximum duration of a single attempt in milliseconds. Default: 15000. */
  timeoutMs?: number;
}
export interface IterateOptions extends ReadOptions {
  /** Maximum pages fetched before the iterator stops. Default: 100. */
  maxPages?: number;
=======
  /** Optional lifecycle hooks for logging, metrics and tracing. */
  hooks?: TransportHooks;
  /** Optional custom ETag store. Defaults to an in-memory LRU cache. */
  etagStore?: EtagStore;
  /** Maximum entries in the default in-memory ETag cache. Default: 100. */
  etagCacheSize?: number;
>>>>>>> origin/pr-365
}
export type Query = Record<string, string | number | undefined>;
export type WalletQuery = { walletAddress: string };
export type StellarNetwork = "stellar-testnet" | "stellar-mainnet";
