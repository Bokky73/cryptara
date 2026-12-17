import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("server-only", () => ({}));

import {
  sendAlertHttpRequest,
  withTransportOverride,
} from "@/server/observability/delivery/http";

describe("delivery/http AsyncLocalStorage isolation", () => {
  it("isolates concurrent transport overrides across async execution contexts", async () => {
    const [resA, resB] = await Promise.all([
      withTransportOverride(
        async (req) => ({
          status: 200,
          headers: {},
          bodyText: `A:${req.url}`,
        }),
        async () => {
          await new Promise((r) => setTimeout(r, 15));
          return sendAlertHttpRequest({ url: "https://a.example.test/hook" });
        },
      ),
      withTransportOverride(
        async (req) => ({
          status: 202,
          headers: {},
          bodyText: `B:${req.url}`,
        }),
        async () => {
          await new Promise((r) => setTimeout(r, 5));
          return sendAlertHttpRequest({ url: "https://b.example.test/hook" });
        },
      ),
    ]);

    expect(resA.status).toBe(200);
    expect(resA.bodyText).toBe("A:https://a.example.test/hook");
    expect(resB.status).toBe(202);
    expect(resB.bodyText).toBe("B:https://b.example.test/hook");
  });

  it("throws immediately when withTransportOverride is called in NODE_ENV=production", () => {
    const prev = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    try {
      expect(() =>
        withTransportOverride(
          async () => ({ status: 200, headers: {}, bodyText: "" }),
          () => "nope",
        ),
      ).toThrow(/NODE_ENV=production/);
    } finally {
      if (prev === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
      else (process.env as Record<string, string | undefined>).NODE_ENV = prev;
    }
  });

  it("has zero mutable module-level override globals", () => {
    const source = readFileSync(
      resolve(__dirname, "../../src/server/observability/delivery/http.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/let\s+injectedTransport/);
    expect(source).toMatch(/new AsyncLocalStorage/);
  });
});
