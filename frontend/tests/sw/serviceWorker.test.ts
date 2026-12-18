import { describe, expect, it, vi } from "vitest";

const listeners: Record<string, (event: any) => void> = {};
const cacheStore = new Map<string, Set<string>>();
const postedMessages: any[] = [];

const cachesMock = {
  open: vi.fn(async (name: string) => {
    if (!cacheStore.has(name)) cacheStore.set(name, new Set());
    return {
      addAll: vi.fn(async (urls: string[]) => {
        urls.forEach((u) => cacheStore.get(name)!.add(u));
      }),
    };
  }),
  keys: vi.fn(async () => Array.from(cacheStore.keys())),
  delete: vi.fn(async (name: string) => cacheStore.delete(name)),
};

const selfMock: any = {
  location: { origin: "https://example.com" },
  addEventListener: vi.fn((type: string, cb: (event: any) => void) => {
    listeners[type] = cb;
  }),
  skipWaiting: vi.fn(async () => undefined),
  clients: {
    claim: vi.fn(async () => undefined),
    matchAll: vi.fn(async () => [{ postMessage: (msg: any) => postedMessages.push(msg) }]),
  },
};

(globalThis as any).self = selfMock;
(globalThis as any).caches = cachesMock;

vi.mock("../../src/sw/cacheVersion", () => ({ CACHE_VERSION: "v2" }));
vi.mock("../../src/sw/strategies", () => ({
  APP_SHELL_URLS: ["/"],
  cacheFirst: vi.fn(async () => new Response("cached")),
  isNetworkOnlyApi: (pathname: string) => pathname.startsWith("/api/"),
  isNeverCached: (request: Request) =>
    request.method !== "GET" || request.url.includes("/api/wallet-session/"),
  networkOnly: vi.fn(async () => new Response("network")),
  shellNavigation: vi.fn(async () => new Response("shell")),
}));

await import("../../src/sw/serviceWorker");

describe("serviceWorker", () => {
  it("compiles and registers install/activate/fetch listeners", () => {
    expect(listeners.install).toBeTypeOf("function");
    expect(listeners.activate).toBeTypeOf("function");
    expect(listeners.fetch).toBeTypeOf("function");
  });

  it("purges old cache versions on activate and notifies clients", async () => {
    cacheStore.set("v1", new Set(["/old"]));
    cacheStore.set("v2", new Set(["/"]));
    let waitPromise: Promise<unknown> | undefined;
    listeners.activate({ waitUntil: (p: Promise<unknown>) => (waitPromise = p) });
    await waitPromise;
    expect(cacheStore.has("v1")).toBe(false);
    expect(cacheStore.has("v2")).toBe(true);
    expect(postedMessages.some((m) => m.type === "SW_CACHE_UPDATED")).toBe(true);
  });

  it("bypasses cache for POST/DELETE and wallet-session requests", () => {
    const respondWith = vi.fn();
    listeners.fetch({
      request: new Request("https://example.com/api/wallet-session/abc", { method: "DELETE" }),
      respondWith,
    });
    expect(respondWith).toHaveBeenCalled();

    const respondWithPost = vi.fn();
    listeners.fetch({
      request: new Request("https://example.com/api/items", { method: "POST" }),
      respondWith: respondWithPost,
    });
    expect(respondWithPost).toHaveBeenCalled();
  });
});
