import { CompatibilityError, ReadClientError, httpError } from "./errors.js";
import type { CachedResponse, ClientOptions, EtagStore, Query, ReadOptions } from "./types.js";
import type { Validator } from "./validation.js";

const DEFAULT_ETAG_CACHE_SIZE = 100;

/** In-memory LRU store: Map insertion order tracks recency, oldest entries evict first. */
function createLruStore(maxEntries: number): EtagStore {
  const entries = new Map<string, CachedResponse>();
  return {
    get(key) {
      const entry = entries.get(key);
      if (entry) {
        entries.delete(key);
        entries.set(key, entry);
      }
      return entry;
    },
    set(key, entry) {
      if (entries.has(key)) entries.delete(key);
      entries.set(key, entry);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    delete(key) {
      entries.delete(key);
    },
  };
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(signal?.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
function retryDelay(header: string | null, attempt: number): number {
  if (!header) return 250 * 2 ** attempt;
  if (/^\d+(?:\.\d+)?$/.test(header)) return Number(header) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 250 * 2 ** attempt;
}
/**
 * Creates the internal HTTP transport function configured with bounded retries,
 * conditional ETag caching, lifecycle hooks and credentials handling.
 *
 * @param options Client configuration options.
 * @returns Transport function for GET requests against the API.
 */
export function createTransport(options: ClientOptions) {
  let base: URL;
  try { base = new URL(options.baseUrl); } catch { throw new ReadClientError("configuration", "Provide an absolute HTTP(S) base URL."); }
  if (!["https:", "http:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new ReadClientError("configuration", "Base URL must use HTTP(S) without credentials, query or fragment.");
  }
  const retries = options.retries ?? 1;
  const maxDelay = options.maxRetryDelayMs ?? 5000;
  if (!Number.isInteger(retries) || retries < 0 || retries > 3 || !Number.isFinite(maxDelay) || maxDelay < 0 || maxDelay > 30000) {
    throw new ReadClientError("configuration", "Invalid bounded retry configuration.");
  }
  const cacheSize = options.etagCacheSize ?? DEFAULT_ETAG_CACHE_SIZE;
  if (!Number.isInteger(cacheSize) || cacheSize < 1) {
    throw new ReadClientError("configuration", "Invalid etagCacheSize configuration.");
  }
  const store = options.etagStore ?? createLruStore(cacheSize);
  const hooks = options.hooks;
  const fetcher = options.fetch ?? globalThis.fetch;
  if (!fetcher) throw new ReadClientError("configuration", "Provide a fetch implementation.");
  const root = base.href.replace(/\/$/, "");
  return async function get<T>(path: string, query: Query, validate: Validator<T>, request: ReadOptions = {}): Promise<T> {
    const signals = [options.signal, request.signal].filter((v): v is AbortSignal => !!v);
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    const url = new URL(root + path);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    const headers = new Headers(options.headers);
    new Headers(request.headers).forEach((v, k) => headers.set(k, v));
    headers.set("Accept", "application/json");
    const metaPath = url.pathname;
    const cacheKey = url.href;
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      hooks?.onRequest?.({ path: metaPath, attempt });
      const cached = store.get(cacheKey);
      const attemptHeaders = new Headers(headers);
      if (cached) attemptHeaders.set("If-None-Match", cached.etag);
      const startedAt = Date.now();
      let response: Response;
      try {
        response = await fetcher(url, { method: "GET", headers: attemptHeaders, signal,
          credentials: request.credentials ?? options.credentials ?? "omit", redirect: "error", cache: "no-store" });
      } catch {
        signal?.throwIfAborted();
        const error = new ReadClientError("transport", "Read API could not be reached.");
        hooks?.onError?.({ path: metaPath, attempt, durationMs: Date.now() - startedAt, kind: error.kind });
        throw error;
      }
      signal?.throwIfAborted();
      const requestId = response.headers.get("x-request-id") ?? undefined;
      const durationMs = Date.now() - startedAt;
      if (response.status === 304) {
        if (!cached) {
          const error = new ReadClientError("compatibility", "Conditional response had no cached payload.");
          hooks?.onError?.({ path: metaPath, attempt, status: 304, durationMs, kind: error.kind, requestId });
          throw error;
        }
        await response.body?.cancel();
        let cachedValue: T;
        try { cachedValue = validate(cached.value); }
        catch (error) {
          const kind = error instanceof ReadClientError ? error.kind : "compatibility";
          hooks?.onError?.({ path: metaPath, attempt, status: 304, durationMs, kind, requestId });
          throw error;
        }
        hooks?.onResponse?.({ path: metaPath, attempt, status: 304, durationMs, requestId, fromCache: true });
        return cachedValue;
      }
      const delay = retryDelay(response.headers.get("Retry-After"), attempt);
      if ([429, 502, 503, 504].includes(response.status) && attempt < retries && delay <= maxDelay) {
        await response.body?.cancel();
        hooks?.onRetry?.({ path: metaPath, attempt, status: response.status, delayMs: delay });
        await wait(delay, signal);
        continue;
      }
      let value: unknown;
      try { value = await response.json(); }
      catch {
        signal?.throwIfAborted();
        if (!response.ok) {
          const error = httpError(response.status, undefined);
          hooks?.onError?.({ path: metaPath, attempt, status: response.status, durationMs, kind: error.kind, requestId: error.requestId ?? requestId });
          throw error;
        }
        const error = new CompatibilityError("response.json");
        hooks?.onError?.({ path: metaPath, attempt, status: response.status, durationMs, kind: error.kind, requestId });
        throw error;
      }
      signal?.throwIfAborted();
      if (!response.ok) {
        const error = httpError(response.status, value);
        hooks?.onError?.({ path: metaPath, attempt, status: response.status, durationMs, kind: error.kind, requestId: error.requestId ?? requestId });
        throw error;
      }
      let validated: T;
      try { validated = validate(value); }
      catch (error) {
        const kind = error instanceof ReadClientError ? error.kind : "compatibility";
        hooks?.onError?.({ path: metaPath, attempt, status: response.status, durationMs, kind, requestId });
        throw error;
      }
      const etag = response.headers.get("etag");
      if (etag) store.set(cacheKey, { etag, value: validated });
      hooks?.onResponse?.({ path: metaPath, attempt, status: response.status, durationMs, requestId, fromCache: false });
      return validated;
    }
  };
}
export type Transport = ReturnType<typeof createTransport>;
