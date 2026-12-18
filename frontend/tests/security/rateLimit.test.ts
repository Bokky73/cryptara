import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RedisRateLimitStore,
  UpstashRateLimitStore,
  checkRateLimitAsync,
  getRateLimitTelemetry,
  resetRateLimitTelemetry,
} from "@/server/security/rateLimit";

describe("rateLimit atomic stores and timeouts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetRateLimitTelemetry();
  });

  it("RedisRateLimitStore executes a single atomic EVAL call returning [count, pttl]", async () => {
    const evalSpy = vi.fn().mockResolvedValue([1, 60_000]);
    const store = new RedisRateLimitStore({ eval: evalSpy });

    const res = await store.consume("scan:token:1.2.3.4", 25, 60_000);

    expect(evalSpy).toHaveBeenCalledTimes(1);
    expect(evalSpy).toHaveBeenCalledWith(
      expect.stringContaining('redis.call("INCR", KEYS[1])'),
      { keys: ["scan:token:1.2.3.4"], arguments: ["60000"] },
    );
    expect(res.allowed).toBe(true);
    expect(res.remaining).toBe(24);
    expect(res.limit).toBe(25);
  });

  it("UpstashRateLimitStore executes a single atomic EVAL request with AbortSignal.timeout(1500)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ result: [2, 55_000] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const store = new UpstashRateLimitStore("https://upstash.example.com", "secret-token");
    const res = await store.consume("scan:token:1.2.3.4", 5, 60_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://upstash.example.com");
    expect(init.method).toBe("POST");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const parsedBody = JSON.parse(String(init.body)) as unknown[];
    expect(parsedBody[0]).toBe("EVAL");
    expect(parsedBody[2]).toBe(1);
    expect(parsedBody[3]).toBe("scan:token:1.2.3.4");
    expect(parsedBody[4]).toBe(60_000);
    expect(res.allowed).toBe(true);
    expect(res.remaining).toBe(3);
  });

  it("aborts hung Redis requests within timeout and increments fallback telemetry on public reads", async () => {
    const hangingClient = {
      eval: () => new Promise<unknown>(() => {}),
    };
    const store = new RedisRateLimitStore(hangingClient, 30);
    const req = new Request("https://app.example.com/api/scan");

    const res = await checkRateLimitAsync(
      req,
      { namespace: "scan:token", limit: 10, windowMs: 60_000, sensitivity: "public_read" },
      store,
    );

    expect(res.allowed).toBe(true);
    const stats = getRateLimitTelemetry();
    expect(stats.storeErrors).toBe(1);
    expect(stats.storeTimeouts).toBe(1);
    expect(stats.failOpenFallbacks).toBe(1);
    expect(stats.failClosedRejections).toBe(0);
  });

  it("fails closed on auth/kill_switch routes when Redis times out", async () => {
    const hangingClient = {
      eval: () => new Promise<unknown>(() => {}),
    };
    const store = new RedisRateLimitStore(hangingClient, 30);
    const req = new Request("https://app.example.com/api/auth/kill-switch");

    const res = await checkRateLimitAsync(
      req,
      { namespace: "auth:kill", limit: 10, windowMs: 60_000, sensitivity: "kill_switch" },
      store,
    );

    expect(res.allowed).toBe(false);
    expect(res.remaining).toBe(0);
    const stats = getRateLimitTelemetry();
    expect(stats.storeErrors).toBe(1);
    expect(stats.storeTimeouts).toBe(1);
    expect(stats.failOpenFallbacks).toBe(0);
    expect(stats.failClosedRejections).toBe(1);
  });
});
