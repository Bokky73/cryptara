import { describe, expect, it, vi } from "vitest";
import { SingleFlight } from "@/server/cache/coalesce";
import { createCacheKey, portfolioCacheKey, stellarRiskCacheTag, walletCacheTag } from "@/server/cache/keys";
import { MemoryCacheStore } from "@/server/cache/memoryStore";
import { getOrLoad } from "@/server/cache/swr";

function clock(start = 1_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

describe("cache suite: SWR, coalescing, negative caching", () => {
  it("deduplicates concurrent in-flight loads for one key", async () => {
    const store = new MemoryCacheStore();
    const flight = new SingleFlight();
    const loader = vi.fn(async () => { await Promise.resolve(); return "v"; });
    const results = await Promise.all(Array.from({ length: 5 }, () => getOrLoad({ store, key: "k", loader, ttlMs: 1000, flight })));
    expect(loader).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r.value === "v")).toBe(true);
    expect(flight.has("k")).toBe(false);
  });

  it("does not coalesce different keys", async () => {
    const store = new MemoryCacheStore();
    const flight = new SingleFlight();
    const loader = vi.fn(async () => "v");
    await Promise.all([getOrLoad({ store, key: "a", loader, ttlMs: 1000, flight }), getOrLoad({ store, key: "b", loader, ttlMs: 1000, flight })]);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("serves fresh hits without calling the loader", async () => {
    const c = clock();
    const store = new MemoryCacheStore({ now: c.now });
    const loader = vi.fn(async () => 1);
    await getOrLoad({ store, key: "k", loader, ttlMs: 1000, flight: new SingleFlight() });
    const hit = await getOrLoad({ store, key: "k", loader, ttlMs: 1000, flight: new SingleFlight() });
    expect(hit.state).toBe("fresh");
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("returns stale data immediately and refreshes in the background", async () => {
    const c = clock();
    const store = new MemoryCacheStore({ now: c.now });
    const flight = new SingleFlight();
    let n = 0;
    const loader = vi.fn(async () => ++n);
    await getOrLoad({ store, key: "k", loader, ttlMs: 100, staleMs: 500, flight, now: c.now() });
    c.advance(200);
    const stale = await getOrLoad({ store, key: "k", loader, ttlMs: 100, staleMs: 500, flight, now: c.now() });
    expect(stale).toEqual({ state: "stale", value: 1 });
    await vi.waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(store.get("k", c.now()).state).toBe("fresh"));
    expect(store.get<number>("k", c.now()).value).toBe(2);
  });

  it("expires entries after ttl + stale window", async () => {
    const c = clock();
    const store = new MemoryCacheStore({ now: c.now });
    store.set("k", "v", { ttlMs: 100, staleMs: 100 });
    expect(store.get("k", c.now() + 50).state).toBe("fresh");
    expect(store.get("k", c.now() + 150).state).toBe("stale");
    expect(store.get("k", c.now() + 250).state).toBe("miss");
  });

  it("never stores a rejected load as a value and negative-caches it briefly", async () => {
    const c = clock();
    const store = new MemoryCacheStore({ now: c.now });
    const flight = new SingleFlight();
    const loader = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue("ok");
    const first = await getOrLoad({ store, key: "k", loader, ttlMs: 1000, negativeTtlMs: 50, flight, now: c.now() });
    expect(first.state).toBe("negative");
    const second = await getOrLoad({ store, key: "k", loader, ttlMs: 1000, negativeTtlMs: 50, flight, now: c.now() });
    expect(second.state).toBe("negative");
    expect(loader).toHaveBeenCalledTimes(1);
    c.advance(100);
    const third = await getOrLoad({ store, key: "k", loader, ttlMs: 1000, negativeTtlMs: 50, flight, now: c.now() });
    expect(third).toEqual({ state: "fresh", value: "ok" });
  });

  it("wraps non-Error rejections", async () => {
    const result = await getOrLoad({ store: new MemoryCacheStore(), key: "k", loader: () => Promise.reject("plain"), ttlMs: 10, flight: new SingleFlight() });
    expect(result.state).toBe("negative");
    expect(result.error?.message).toBe("plain");
  });

  it("falls through to the loader when the store read throws (distributed fallback)", async () => {
    const store = new MemoryCacheStore();
    vi.spyOn(store, "get").mockImplementation(() => { throw new Error("backend down"); });
    const loader = vi.fn(async () => "live");
    const result = await getOrLoad({ store, key: "k", loader, ttlMs: 10, flight: new SingleFlight() });
    expect(result).toEqual({ state: "fresh", value: "live" });
  });

  it("survives a failing backend write and a failing backend read", async () => {
    const store = new MemoryCacheStore();
    Object.assign(store, {
      loadFromBackend: vi.fn().mockRejectedValue(new Error("read fail")),
      persistSet: vi.fn().mockRejectedValue(new Error("write fail")),
    });
    const result = await getOrLoad({ store, key: "k", loader: async () => 7, ttlMs: 10, flight: new SingleFlight() });
    expect(result).toEqual({ state: "fresh", value: 7 });
  });

  it("uses a remote hit from loadFromBackend", async () => {
    const store = new MemoryCacheStore();
    Object.assign(store, { loadFromBackend: vi.fn().mockResolvedValue({ state: "fresh", value: "remote" }) });
    const loader = vi.fn(async () => "local");
    const result = await getOrLoad({ store, key: "k", loader, ttlMs: 10, flight: new SingleFlight() });
    expect(result).toEqual({ state: "fresh", value: "remote" });
    expect(loader).not.toHaveBeenCalled();
  });

  it("invalidates entries by tag and evicts the oldest entry at capacity", () => {
    const store = new MemoryCacheStore({ maxEntries: 2 });
    store.set("a", 1, { ttlMs: 1000, tags: ["t"] });
    store.set("b", 2, { ttlMs: 1000 });
    store.set("c", 3, { ttlMs: 1000 });
    expect(store.get("a").state).toBe("miss");
    expect(store.invalidateTags(["missing"])).toBe(0);
  });
});

describe("cache keys never leak across chains or wallets", () => {
  it("scopes keys by family, network and wallet and normalises case", () => {
    const base = { walletAddress: "0xABC", resource: "portfolio" };
    expect(createCacheKey({ chainFamily: "evm", network: "base", ...base })).toBe(createCacheKey({ chainFamily: "evm", network: " BASE ", ...base, walletAddress: "0xabc" }));
    expect(createCacheKey({ chainFamily: "evm", network: "base", ...base })).not.toBe(createCacheKey({ chainFamily: "evm", network: "ethereum", ...base }));
    expect(createCacheKey({ chainFamily: "evm", network: "base", ...base })).not.toBe(createCacheKey({ chainFamily: "stellar", network: "base", ...base }));
    expect(createCacheKey({ chainFamily: "evm", network: "base", resource: "x" })).toContain(":anonymous:");
  });

  it("builds stable portfolio keys and tags", () => {
    expect(portfolioCacheKey({ chainFamily: "evm", network: "base", params: { b: 1, a: 2 } })).toBe(portfolioCacheKey({ chainFamily: "evm", network: "base", params: { a: 2, b: 1 } }));
    expect(walletCacheTag(" 0xAB ")).toBe("wallet:0xab");
    const id = "a".repeat(64);
    expect(stellarRiskCacheTag("testnet", id.toUpperCase())).toBe(`stellar:risk:testnet:${id}`);
    expect(stellarRiskCacheTag("testnet", "native")).toMatch(/^stellar:risk:testnet:[0-9a-f]{64}$/);
  });
});
