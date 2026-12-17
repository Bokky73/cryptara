import { describe, expect, it, vi, afterEach } from "vitest";
import { fetchWithTimeout } from "@/server/http/fetchWithTimeout";

describe("fetchWithTimeout", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("aborts a stalled upstream within the configured timeout", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new Error("aborted"));
        });
      });
    }) as typeof fetch;

    try {
      const started = Date.now();
      await expect(fetchWithTimeout("https://example.invalid/stall", {}, 50)).rejects.toBeTruthy();
      expect(Date.now() - started).toBeLessThan(1_000);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("still aborts when the caller-provided signal aborts", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new Error("aborted"));
        });
      });
    }) as typeof fetch;

    try {
      const controller = new AbortController();
      const promise = fetchWithTimeout("https://example.invalid/stall", { signal: controller.signal }, 5_000);
      controller.abort(new Error("caller aborted"));
      await expect(promise).rejects.toBeTruthy();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
