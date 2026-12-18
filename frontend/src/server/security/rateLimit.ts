import { NextRequest, NextResponse } from "next/server";

type RateLimitSensitivity = "public_read" | "write" | "auth" | "kill_switch";
type RateLimitFailPolicy = "open" | "closed";

type RateLimitOptions = {
  limit: number;
  windowMs: number;
  namespace: string;
  sensitivity?: RateLimitSensitivity;
  failPolicy?: RateLimitFailPolicy;
};

export type RateLimitTelemetry = {
  storeErrors: number;
  storeTimeouts: number;
  failOpenFallbacks: number;
  failClosedRejections: number;
};

const telemetry: RateLimitTelemetry = {
  storeErrors: 0,
  storeTimeouts: 0,
  failOpenFallbacks: 0,
  failClosedRejections: 0,
};

export function getRateLimitTelemetry(): RateLimitTelemetry {
  return { ...telemetry };
}

export function resetRateLimitTelemetry(): void {
  telemetry.storeErrors = 0;
  telemetry.storeTimeouts = 0;
  telemetry.failOpenFallbacks = 0;
  telemetry.failClosedRejections = 0;
}

export function resolveFailPolicy(options: Pick<RateLimitOptions, "sensitivity" | "failPolicy">): RateLimitFailPolicy {
  if (options.failPolicy) return options.failPolicy;
  if (options.sensitivity === "auth" || options.sensitivity === "kill_switch") {
    return "closed";
  }
  return "open";
}

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
};

export interface RateLimitStore {
  consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
}

export const rateLimitProfiles = {
  tokenScan: { namespace: "scan:token", limit: 25, windowMs: 60_000 },
  portfolioReview: { namespace: "agent:portfolio", limit: 30, windowMs: 60_000 },
  executionPrepare: { namespace: "execute:prepare", limit: 20, windowMs: 60_000 },
  historyRead: { namespace: "history", limit: 80, windowMs: 60_000 },
  expensiveProviderCall: { namespace: "provider:expensive", limit: 10, windowMs: 60_000 },
  alertRead: { namespace: "alert:read", limit: 80, windowMs: 60_000 },
  alertRuleWrite: { namespace: "alert:write", limit: 30, windowMs: 60_000 },
  alertAcknowledge: { namespace: "alert:ack", limit: 30, windowMs: 60_000 },
  readPublic: { namespace: "read:public", limit: 120, windowMs: 60_000 },
  readAuthenticated: { namespace: "read:auth", limit: 80, windowMs: 60_000 },
  exportHeavy: { namespace: "export:heavy", limit: 10, windowMs: 60_000 },
  writeSensitive: { namespace: "write:sensitive", limit: 20, windowMs: 60_000 },
  healthcheck: { namespace: "healthcheck", limit: 300, windowMs: 60_000 },
} satisfies Record<string, RateLimitOptions>;

type Bucket = { count: number; resetAt: number };

function readIntEnv(name: string, fallback: number) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Bounded in-memory LRU/TTL store. Used for local dev and as a safe fallback
 * when no distributed store is configured. Memory is strictly bounded by
 * `maxKeys`; expired buckets are swept periodically and LRU entries are
 * evicted when the cap is reached.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxKeys: number;
  private readonly sweepIntervalMs: number;
  private lastSweep = 0;

  constructor(options: { maxKeys?: number; sweepIntervalMs?: number } = {}) {
    this.maxKeys = Math.max(1, options.maxKeys ?? readIntEnv("RATE_LIMIT_MAX_KEYS", 10_000));
    this.sweepIntervalMs = Math.max(1_000, options.sweepIntervalMs ?? 30_000);
  }

  private sweep(now: number) {
    if (now - this.lastSweep < this.sweepIntervalMs) return;
    this.lastSweep = now;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }

  consumeSync(key: string, limit: number, windowMs: number): RateLimitResult {
    const now = Date.now();
    this.sweep(now);

    let bucket = this.buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
    } else {
      // Refresh LRU ordering.
      this.buckets.delete(key);
    }

    bucket.count += 1;
    this.buckets.set(key, bucket);

    // Enforce the max-key cap by evicting least-recently-used entries.
    while (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next();
      if (oldest.done) break;
      this.buckets.delete(oldest.value);
    }

    const allowed = bucket.count <= limit;
    const remaining = Math.max(0, limit - bucket.count);
    const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));

    return { allowed, limit, remaining, resetAt: bucket.resetAt, retryAfterSeconds };
  }

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    return this.consumeSync(key, limit, windowMs);
  }
}

type RedisLike = {
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
};

const ATOMIC_RATE_LIMIT_LUA = `
local count = redis.call("INCR", KEYS[1])
local window = tonumber(ARGV[1])
if count == 1 then
  redis.call("PEXPIRE", KEYS[1], window)
end
local ttl = redis.call("PTTL", KEYS[1])
if ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], window)
  ttl = window
end
return { count, ttl }
`.trim();

const REDIS_TIMEOUT_MS = 1_500;

function buildRateLimitResult(count: number, ttl: number, limit: number, windowMs: number): RateLimitResult {
  const safeTtl = ttl > 0 ? ttl : windowMs;
  const now = Date.now();
  const resetAt = now + safeTtl;
  const allowed = count <= limit;
  const remaining = Math.max(0, limit - count);
  const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil(safeTtl / 1000));
  return { allowed, limit, remaining, resetAt, retryAfterSeconds };
}

function parseEvalTuple(raw: unknown, fallbackWindowMs: number): [number, number] {
  if (!Array.isArray(raw) || raw.length < 2) {
    throw new Error("Unexpected Lua rate-limit script response");
  }
  const count = Number(raw[0]);
  const ttl = Number(raw[1]);
  if (!Number.isFinite(count) || count < 1) {
    throw new Error("Invalid count returned from Lua rate-limit script");
  }
  return [count, Number.isFinite(ttl) && ttl > 0 ? ttl : fallbackWindowMs];
}

/**
 * Redis-backed store. Executes a single atomic Lua script (`EVAL`) that
 * increments the key, sets `PEXPIRE` on first hit (or if TTL is missing),
 * and returns `[count, pttl]` in 1 network round trip with zero immortal-key window.
 */
export class RedisRateLimitStore implements RateLimitStore {
  constructor(
    private readonly client: RedisLike,
    private readonly timeoutMs: number = REDIS_TIMEOUT_MS,
  ) {}

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw = await Promise.race([
        this.client.eval(ATOMIC_RATE_LIMIT_LUA, {
          keys: [key],
          arguments: [String(windowMs)],
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error(`Redis rate-limit request timed out after ${this.timeoutMs}ms`);
            err.name = "TimeoutError";
            reject(err);
          }, this.timeoutMs);
        }),
      ]);
      const [count, ttl] = parseEvalTuple(raw, windowMs);
      return buildRateLimitResult(count, ttl, limit, windowMs);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

/**
 * Upstash REST store. Executes the atomic Lua rate-limit script in a single
 * HTTP round trip with a bounded `AbortSignal.timeout(1500)`.
 */
export class UpstashRateLimitStore implements RateLimitStore {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly timeoutMs: number = REDIS_TIMEOUT_MS,
  ) {}

  private async command<T>(...args: (string | number)[]): Promise<T> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      cache: "no-store",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`Upstash command failed: ${res.status}`);
    const body = (await res.json()) as { result: T; error?: string };
    if (body.error) throw new Error(`Upstash command error: ${body.error}`);
    return body.result;
  }

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const raw = await this.command<unknown>("EVAL", ATOMIC_RATE_LIMIT_LUA, 1, key, windowMs);
    const [count, ttl] = parseEvalTuple(raw, windowMs);
    return buildRateLimitResult(count, ttl, limit, windowMs);
  }
}

type QueryFn = (sql: string, params: unknown[]) => Promise<{ rows: Array<{ count: number; reset_at: string | Date }> }>;

/**
 * Postgres-backed store using a bucket table with atomic upsert and window reset.
 * Expects a table:
 *   rate_limit_buckets(key text primary key, count integer not null, reset_at timestamptz not null)
 */
export class PostgresRateLimitStore implements RateLimitStore {
  constructor(private readonly query: QueryFn) {}

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    const resetAt = new Date(now + windowMs);
    const { rows } = await this.query(
      `INSERT INTO rate_limit_buckets (key, count, reset_at)
       VALUES ($1, 1, $2)
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN rate_limit_buckets.reset_at <= now() THEN 1 ELSE rate_limit_buckets.count + 1 END,
         reset_at = CASE WHEN rate_limit_buckets.reset_at <= now() THEN EXCLUDED.reset_at ELSE rate_limit_buckets.reset_at END
       RETURNING count, reset_at`,
      [key, resetAt],
    );
    const row = rows[0];
    const count = row?.count ?? 1;
    const rowResetAt = row ? new Date(row.reset_at).getTime() : resetAt.getTime();
    const allowed = count <= limit;
    const remaining = Math.max(0, limit - count);
    const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil((rowResetAt - now) / 1000));

    return { allowed, limit, remaining, resetAt: rowResetAt, retryAfterSeconds };
  }
}

const storeGlobal = globalThis as typeof globalThis & {
  __cryptaraRateLimitStore?: RateLimitStore;
  __cryptaraSyncRateLimitStore?: MemoryRateLimitStore;
};

function getSyncRateLimitStore(): MemoryRateLimitStore {
  storeGlobal.__cryptaraSyncRateLimitStore ??= new MemoryRateLimitStore();
  return storeGlobal.__cryptaraSyncRateLimitStore;
}

function createStore(): RateLimitStore {
  const kind = (process.env.RATE_LIMIT_STORE ?? "memory").toLowerCase();

  if (kind === "redis") {
    const url = process.env.REDIS_URL;
    if (url) {
      try {
        // Lazy require to avoid a hard dependency when not configured.
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { createClient } = require("redis") as { createClient: (opts: { url: string }) => RedisLike & { connect(): Promise<void> } };
        const client = createClient({ url });
        void client.connect();
        return new RedisRateLimitStore(client);
      } catch {
        // Fall through to memory store.
      }
    }
  }

  if (kind === "upstash") {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    if (url && token) {
      return new UpstashRateLimitStore(url, token);
    }
  }

  if (kind === "postgres") {
    const connectionString = process.env.DATABASE_URL;
    if (connectionString) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { Pool } = require("pg") as { Pool: new (opts: { connectionString: string }) => { query(sql: string, params: unknown[]): Promise<{ rows: Array<{ count: number; reset_at: string | Date }> }> } };
        const pool = new Pool({ connectionString });
        return new PostgresRateLimitStore((sql, params) => pool.query(sql, params));
      } catch {
        // Fall through to memory store.
      }
    }
  }

  return new MemoryRateLimitStore();
}

export function getRateLimitStore(): RateLimitStore {
  storeGlobal.__cryptaraRateLimitStore ??= createStore();
  return storeGlobal.__cryptaraRateLimitStore;
}

export function getClientKey(request: Request | NextRequest, namespace: string) {
  const headers = request.headers;

  // Prefer platform-verified headers that cannot be spoofed by clients.
  const vercelForwarded = headers.get("x-vercel-forwarded-for");
  if (vercelForwarded) {
    const ip = vercelForwarded.split(",").pop()?.trim();
    if (ip) return `${namespace}:${ip}`;
  }

  const cfConnectingIp = headers.get("cf-connecting-ip");
  if (cfConnectingIp) {
    return `${namespace}:${cfConnectingIp.trim()}`;
  }

  // Only trust x-forwarded-for when a trusted proxy hop count is configured.
  const trustedHops = readIntEnv("TRUSTED_PROXY_HOPS", 0);
  if (trustedHops > 0) {
    const forwardedFor = headers.get("x-forwarded-for");
    if (forwardedFor) {
      const parts = forwardedFor.split(",").map((p) => p.trim()).filter(Boolean);
      // The rightmost entries are appended by trusted proxies; pick the entry
      // that the outermost trusted proxy observed.
      const index = parts.length - trustedHops;
      const ip = parts[index] ?? parts[parts.length - 1];
      if (ip) return `${namespace}:${ip}`;
    }
  }

  const realIp = headers.get("x-real-ip");
  if (realIp) {
    return `${namespace}:${realIp.trim()}`;
  }

  return `${namespace}:local`;
}

function applyRateLimitHeaders(response: NextResponse, result: RateLimitResult) {
  response.headers.set("RateLimit-Limit", result.limit.toString());
  response.headers.set("RateLimit-Remaining", result.remaining.toString());
  response.headers.set("RateLimit-Reset", Math.max(0, Math.ceil((result.resetAt - Date.now()) / 1000)).toString());
  if (!result.allowed) {
    response.headers.set("Retry-After", result.retryAfterSeconds.toString());
  }
  return response;
}

/**
 * Synchronous guard used by route handlers: returns a 429 response when the
 * caller has exhausted its bucket, otherwise `undefined`.
 *
 * The async distributed stores remain available through `getRateLimitStore()`
 * and `checkRateLimitAsync()` for callers that can await a backend round trip.
 */
export function checkRateLimit(
  request: Request | NextRequest,
  options: RateLimitOptions,
): NextResponse | undefined {
  const key = getClientKey(request, options.namespace);
  const result = getSyncRateLimitStore().consumeSync(key, options.limit, options.windowMs);
  return result.allowed ? undefined : rateLimitResponse(result, options.namespace);
}

export function checkRateLimitProfile(
  request: Request | NextRequest,
  profile: keyof typeof rateLimitProfiles,
): NextResponse | undefined {
  return checkRateLimit(request, rateLimitProfiles[profile]);
}

/**
 * Async variant backed by the configured (possibly distributed) store.
 *
 * Fail-open vs fail-closed policy on store error/timeout:
 * - `auth` / `kill_switch` (or `failPolicy: "closed"`): fail-closed, returning
 *   `allowed: false` and incrementing `failClosedRejections`.
 * - `public_read` / `write` (or `failPolicy: "open"`, default): fail-open via
 *   the bounded in-memory fallback store and increment `failOpenFallbacks`.
 */
export async function checkRateLimitAsync(
  request: Request | NextRequest,
  options: RateLimitOptions,
  store: RateLimitStore = getRateLimitStore(),
): Promise<RateLimitResult> {
  const key = getClientKey(request, options.namespace);
  try {
    return await store.consume(key, options.limit, options.windowMs);
  } catch (error) {
    telemetry.storeErrors += 1;
    const errName = error instanceof Error ? error.name : "";
    const errMsg = error instanceof Error ? error.message.toLowerCase() : "";
    if (errName === "TimeoutError" || errName === "AbortError" || errMsg.includes("timeout") || errMsg.includes("aborted")) {
      telemetry.storeTimeouts += 1;
    }

    const policy = resolveFailPolicy(options);
    if (policy === "closed") {
      telemetry.failClosedRejections += 1;
      const now = Date.now();
      return {
        allowed: false,
        limit: options.limit,
        remaining: 0,
        resetAt: now + options.windowMs,
        retryAfterSeconds: Math.max(1, Math.ceil(options.windowMs / 1000)),
      };
    }

    telemetry.failOpenFallbacks += 1;
    return getSyncRateLimitStore().consumeSync(key, options.limit, options.windowMs);
  }
}

/**
 * Builds a 429 response for a denied rate-limit result, including standard
 * RateLimit-* and Retry-After headers.
 */
export function rateLimitResponse(result: RateLimitResult, namespace: string): NextResponse {
  const response = NextResponse.json(
    {
      error: "rate_limited",
      detail: `Too many ${namespace} requests. Try again after ${new Date(result.resetAt).toISOString()}.`,
    },
    { status: 429 },
  );
  return applyRateLimitHeaders(response, result);
}

/**
 * Attaches RateLimit-* headers to a successful response.
 */
export function withRateLimitHeaders(response: NextResponse, result: RateLimitResult): NextResponse {
  return applyRateLimitHeaders(response, result);
}
