import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { NextRequest, NextResponse } from "next/server";

export const CRON_MAX_DURATION_MS = 24_000;

export type CronJobSummary = {
  processed: number;
  failed: number;
  skipped: number;
  details?: Record<string, unknown>;
};

export type CronLockProvider = {
  tryAcquire(lockId: number): Promise<boolean>;
  release(lockId: number): Promise<void>;
};

const lockProviderStore = new AsyncLocalStorage<CronLockProvider>();
const inMemoryLocks = new Set<number>();

export function withCronLockProvider<T>(
  provider: CronLockProvider,
  fn: () => T,
): T {
  if (process.env.NODE_ENV === "production") {
    throw new Error("withCronLockProvider cannot be used when NODE_ENV=production.");
  }
  return lockProviderStore.run(provider, fn);
}

/**
 * Constant-time Bearer token check against `process.env.CRON_SECRET`.
 * Fails closed when CRON_SECRET is unset or empty.
 */
export function verifyCronAuthorization(request: NextRequest): boolean {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected) return false;

  const header = request.headers.get("authorization");
  if (!header) return false;

  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const provided = match[1].trim();
  if (!provided) return false;

  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  return timingSafeEqual(expectedDigest, providedDigest);
}

type PgPoolLike = {
  connect(): Promise<{
    query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
    release(): void;
  }>;
};

let cachedPgPool: PgPoolLike | null = null;

function getPgPool(): PgPoolLike | null {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) return null;
  if (cachedPgPool) return cachedPgPool;

  try {
    const req = createRequire(import.meta.url);
    const pg = req("pg") as { Pool: new (opts: { connectionString: string; max?: number }) => PgPoolLike };
    cachedPgPool = new pg.Pool({ connectionString, max: 2 });
    return cachedPgPool;
  } catch {
    return null;
  }
}

async function acquireAdvisoryLock(lockId: number): Promise<{
  acquired: boolean;
  release: () => Promise<void>;
}> {
  const injected = lockProviderStore.getStore();
  if (injected) {
    const acquired = await injected.tryAcquire(lockId);
    return {
      acquired,
      release: async () => {
        if (acquired) await injected.release(lockId);
      },
    };
  }

  const pool = getPgPool();
  if (pool) {
    const client = await pool.connect();
    try {
      const result = await client.query(
        "SELECT pg_try_advisory_lock($1) AS acquired",
        [lockId],
      );
      const acquired = result.rows[0]?.acquired === true;
      if (!acquired) {
        client.release();
        return { acquired: false, release: async () => {} };
      }
      return {
        acquired: true,
        release: async () => {
          try {
            await client.query("SELECT pg_advisory_unlock($1)", [lockId]);
          } finally {
            client.release();
          }
        },
      };
    } catch (error) {
      client.release();
      throw error;
    }
  }

  if (inMemoryLocks.has(lockId)) {
    return { acquired: false, release: async () => {} };
  }
  inMemoryLocks.add(lockId);
  return {
    acquired: true,
    release: async () => {
      inMemoryLocks.delete(lockId);
    },
  };
}

export async function runCronJob(
  request: NextRequest,
  options: {
    job: string;
    lockId: number;
    maxDurationMs?: number;
    handler: (ctx: { deadlineMs: number; isExpired: () => boolean }) => Promise<CronJobSummary>;
  },
): Promise<NextResponse> {
  if (!verifyCronAuthorization(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const startedAt = Date.now();
  const maxDurationMs = Math.min(options.maxDurationMs ?? CRON_MAX_DURATION_MS, CRON_MAX_DURATION_MS);
  const deadlineMs = startedAt + maxDurationMs;

  const lock = await acquireAdvisoryLock(options.lockId);
  if (!lock.acquired) {
    return NextResponse.json(
      {
        ok: true,
        job: options.job,
        lockAcquired: false,
        processed: 0,
        failed: 0,
        skipped: 1,
        durationMs: Date.now() - startedAt,
      },
      { status: 200 },
    );
  }

  try {
    const summary = await options.handler({
      deadlineMs,
      isExpired: () => Date.now() >= deadlineMs,
    });
    return NextResponse.json(
      {
        ok: true,
        job: options.job,
        lockAcquired: true,
        processed: summary.processed,
        failed: summary.failed,
        skipped: summary.skipped,
        durationMs: Date.now() - startedAt,
        ...(summary.details ? { details: summary.details } : {}),
      },
      { status: 200 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Cron job execution failed";
    return NextResponse.json(
      {
        ok: false,
        job: options.job,
        error: message,
        durationMs: Date.now() - startedAt,
      },
      { status: 500 },
    );
  } finally {
    await lock.release();
  }
}
