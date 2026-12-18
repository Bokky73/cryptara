import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("server-only", () => ({}));

import {
  listHashEvents,
  withStorageOverride,
} from "@/server/transactions/lifecycleManager";

describe("lifecycleManager AsyncLocalStorage isolation", () => {
  it("isolates concurrent storage overrides across async execution contexts", async () => {
    const [eventsA, eventsB] = await Promise.all([
      withStorageOverride(
        {
          listEvents: async (hash) => [
            {
              id: "evt_a",
              hash,
              family: "evm",
              network: "base-sepolia",
              event: "submitted",
              occurredAt: new Date().toISOString(),
            },
          ],
        },
        async () => {
          await new Promise((r) => setTimeout(r, 15));
          return listHashEvents("0x" + "a".repeat(64));
        },
      ),
      withStorageOverride(
        {
          listEvents: async (hash) => [
            {
              id: "evt_b",
              hash,
              family: "evm",
              network: "base-sepolia",
              event: "confirmed",
              occurredAt: new Date().toISOString(),
            },
          ],
        },
        async () => {
          await new Promise((r) => setTimeout(r, 5));
          return listHashEvents("0x" + "b".repeat(64));
        },
      ),
    ]);

    expect(eventsA[0]?.id).toBe("evt_a");
    expect(eventsB[0]?.id).toBe("evt_b");
  });

  it("throws immediately when withStorageOverride is called in NODE_ENV=production", () => {
    const prev = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    try {
      expect(() =>
        withStorageOverride({}, () => "nope"),
      ).toThrow(/NODE_ENV=production/);
    } finally {
      if (prev === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
      else (process.env as Record<string, string | undefined>).NODE_ENV = prev;
    }
  });

  it("has zero mutable module-level override globals", () => {
    const source = readFileSync(
      resolve(__dirname, "../../src/server/transactions/lifecycleManager.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/let\s+storageOverride/);
    expect(source).toMatch(/new AsyncLocalStorage/);
  });
});
