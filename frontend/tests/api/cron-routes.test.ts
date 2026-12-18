import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

import { withCronLockProvider } from "@/server/cron/runner";
import {
  GET as getReconcile,
  POST as postReconcile,
} from "@/app/api/cron/reconcile-transactions/route";
import {
  GET as getDiscovery,
  POST as postDiscovery,
} from "@/app/api/cron/poll-discovery/route";
import {
  GET as getDeliverAlerts,
  POST as postDeliverAlerts,
} from "@/app/api/cron/deliver-alerts/route";
import {
  GET as getIndexSoroban,
  POST as postIndexSoroban,
} from "@/app/api/cron/index-soroban-events/route";

const ROUTES = [
  { name: "reconcile-transactions", path: "/api/cron/reconcile-transactions", GET: getReconcile, POST: postReconcile },
  { name: "poll-discovery", path: "/api/cron/poll-discovery", GET: getDiscovery, POST: postDiscovery },
  { name: "deliver-alerts", path: "/api/cron/deliver-alerts", GET: getDeliverAlerts, POST: postDeliverAlerts },
  { name: "index-soroban-events", path: "/api/cron/index-soroban-events", GET: getIndexSoroban, POST: postIndexSoroban },
] as const;

describe("/api/cron/* worker routes", () => {
  beforeEach(() => {
    process.env.CRON_SECRET = "test-cron-secret-value";
    delete process.env.SOROBAN_EVENT_CONTRACT_IDS;
  });

  it("rejects unauthorized requests with 401 across all 4 cron routes (GET & POST)", async () => {
    for (const route of ROUTES) {
      // Missing header
      const noAuth = new NextRequest(`http://localhost${route.path}`, { method: "POST" });
      expect((await route.POST(noAuth)).status).toBe(401);
      expect((await route.GET(noAuth)).status).toBe(401);

      // Wrong token
      const badToken = new NextRequest(`http://localhost${route.path}`, {
        method: "POST",
        headers: { authorization: "Bearer wrong-secret" },
      });
      expect((await route.POST(badToken)).status).toBe(401);

      // Non-Bearer scheme
      const basicAuth = new NextRequest(`http://localhost${route.path}`, {
        method: "GET",
        headers: { authorization: "Basic dXNlcjpwYXNz" },
      });
      expect((await route.GET(basicAuth)).status).toBe(401);
    }

    // Missing CRON_SECRET env fails closed
    delete process.env.CRON_SECRET;
    for (const route of ROUTES) {
      const req = new NextRequest(`http://localhost${route.path}`, {
        method: "POST",
        headers: { authorization: "Bearer test-cron-secret-value" },
      });
      expect((await route.POST(req)).status).toBe(401);
    }
  });

  it("executes authorized requests and returns structured JSON summaries", async () => {
    for (const route of ROUTES) {
      const req = new NextRequest(`http://localhost${route.path}`, {
        method: "POST",
        headers: { authorization: "Bearer test-cron-secret-value" },
      });
      const res = await route.POST(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.job).toBe(route.name);
      expect(body.lockAcquired).toBe(true);
      expect(typeof body.processed).toBe("number");
      expect(typeof body.failed).toBe("number");
      expect(typeof body.skipped).toBe("number");
      expect(typeof body.durationMs).toBe("number");
      expect(body.durationMs).toBeLessThan(25_000);
    }
  });

  it("prevents overlapping concurrent runs when advisory lock is held", async () => {
    const acquiredLocks = new Set<number>();

    await withCronLockProvider(
      {
        tryAcquire: async (lockId) => {
          if (acquiredLocks.has(lockId)) return false;
          acquiredLocks.add(lockId);
          return true;
        },
        release: async (lockId) => {
          acquiredLocks.delete(lockId);
        },
      },
      async () => {
        // Simulate lock already held by another worker
        acquiredLocks.add(24601);

        const req = new NextRequest("http://localhost/api/cron/reconcile-transactions", {
          method: "POST",
          headers: { authorization: "Bearer test-cron-secret-value" },
        });
        const res = await postReconcile(req);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.ok).toBe(true);
        expect(body.lockAcquired).toBe(false);
        expect(body.skipped).toBe(1);
        expect(body.processed).toBe(0);
      },
    );
  });
});
