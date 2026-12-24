export interface ReadOptions {
  signal?: AbortSignal;
  headers?: HeadersInit;
  credentials?: RequestCredentials;
  /** Per-attempt timeout in milliseconds. Defaults to the client timeoutMs (15000). */
  timeoutMs?: number;
}
export interface ClientOptions extends ReadOptions {
  /** Origin or deployment prefix, without /api, a query, fragment, or userinfo. */
  baseUrl: string;
  fetch?: typeof globalThis.fetch;
  /** Additional attempts after the first, from zero to three. Default: one. */
  retries?: number;
  /** Maximum delay we are willing to wait; longer Retry-After fails without retrying early. */
  maxRetryDelayMs?: number;
  /** Maximum duration of a single attempt in milliseconds. Default: 15000. */
  timeoutMs?: number;
}
export interface IterateOptions extends ReadOptions {
  /** Maximum pages fetched before the iterator stops. Default: 100. */
  maxPages?: number;
}
export type Query = Record<string, string | number | undefined>;
export type WalletQuery = { walletAddress: string };
export type StellarNetwork = "stellar-testnet" | "stellar-mainnet";
