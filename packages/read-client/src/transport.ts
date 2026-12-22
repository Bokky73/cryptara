import { CompatibilityError, ReadClientError, httpError } from "./errors.js";
import type { ClientOptions, Query, ReadOptions } from "./types.js";
import type { Validator } from "./validation.js";

const DEFAULT_TIMEOUT_MS = 15000;
const BASE_BACKOFF_MS = 250;

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(signal?.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

/** Full-jitter exponential backoff capped at maxDelayMs. */
function backoffDelay(attempt: number, maxDelayMs: number): number {
  return Math.random() * Math.min(maxDelayMs, BASE_BACKOFF_MS * 2 ** attempt);
}

/** Returns the parsed Retry-After delay in milliseconds, or null when the header is absent or invalid. */
function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  if (/^\d+(?:\.\d+)?$/.test(header.trim())) return Number(header.trim()) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function retryDelay(header: string | null, attempt: number, maxDelayMs: number): number {
  return parseRetryAfter(header) ?? backoffDelay(attempt, maxDelayMs);
}

/**
 * Creates the internal HTTP transport function configured with bounded retries,
 * per-attempt timeouts, jittered backoff and credentials handling.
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
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(defaultTimeoutMs) || defaultTimeoutMs <= 0) {
    throw new ReadClientError("configuration", "Invalid timeoutMs configuration.");
  }
  const fetcher = options.fetch ?? globalThis.fetch;
  if (!fetcher) throw new ReadClientError("configuration", "Provide a fetch implementation.");
  const root = base.href.replace(/\/$/, "");
  return async function get<T>(path: string, query: Query, validate: Validator<T>, request: ReadOptions = {}): Promise<T> {
    const timeoutMs = request.timeoutMs ?? defaultTimeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new ReadClientError("configuration", "Invalid timeoutMs configuration.");
    }
    const signals = [options.signal, request.signal].filter((v): v is AbortSignal => !!v);
    const callerSignal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    const url = new URL(root + path);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    const headers = new Headers(options.headers);
    new Headers(request.headers).forEach((v, k) => headers.set(k, v));
    headers.set("Accept", "application/json");
    for (let attempt = 0; ; attempt++) {
      callerSignal?.throwIfAborted();
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal;
      const retryable = attempt < retries;
      let response: Response | undefined;
      try {
        response = await fetcher(url, { method: "GET", headers, signal,
          credentials: request.credentials ?? options.credentials ?? "omit", redirect: "error", cache: "no-store" });
      } catch {
        callerSignal?.throwIfAborted();
        if (!retryable) {
          throw timeoutSignal.aborted
            ? new ReadClientError("transport", "Read API request timed out.")
            : new ReadClientError("transport", "Read API could not be reached.");
        }
        // Network failure or per-attempt timeout: wait with full-jitter backoff, then retry.
        await wait(backoffDelay(attempt, maxDelay), callerSignal);
        continue;
      }
      callerSignal?.throwIfAborted();
      if (timeoutSignal.aborted) {
        if (!retryable) throw new ReadClientError("transport", "Read API request timed out.");
        await response.body?.cancel();
        await wait(backoffDelay(attempt, maxDelay), callerSignal);
        continue;
      }
      const delay = retryDelay(response.headers.get("Retry-After"), attempt, maxDelay);
      if ([429, 502, 503, 504].includes(response.status) && retryable && delay <= maxDelay) {
        await response.body?.cancel();
        await wait(delay, callerSignal);
        continue;
      }
      let value: unknown;
      try { value = await response.json(); }
      catch {
        callerSignal?.throwIfAborted();
        if (timeoutSignal.aborted) {
          if (!retryable) throw new ReadClientError("transport", "Read API request timed out.");
          await wait(backoffDelay(attempt, maxDelay), callerSignal);
          continue;
        }
        if (!response.ok) throw httpError(response.status, undefined);
        throw new CompatibilityError("response.json");
      }
      callerSignal?.throwIfAborted();
      if (!response.ok) throw httpError(response.status, value);
      return validate(value);
    }
  };
}
export type Transport = ReturnType<typeof createTransport>;
