import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { NextRequest } from "next/server";
import {
  assertExternalFetchAllowed,
  assertSafeOutboundUrl,
  assertSafeOutboundUrlAsync,
  assertSep1FetchAllowed,
  canonicalizeNumericIpv4,
  evaluateUrlSafety,
  getHostname,
  ipv4FromIpv6,
  isAllowedContentType,
  isPrivateOrLocalHost,
  isPublicIpAddress,
} from "@/server/security/urlSafety";
import {
  MemoryRateLimitStore,
  checkRateLimit,
  checkRateLimitAsync,
  getClientKey,
  getRateLimitTelemetry,
  rateLimitResponse,
  resetRateLimitTelemetry,
  resolveFailPolicy,
  withRateLimitHeaders,
  type RateLimitStore,
} from "@/server/security/rateLimit";
import {
  WALLET_SESSION_COOKIE,
  decodeWalletCookie,
  encodeWalletCookie,
  mintWalletChallenge,
  resolveWalletSessionAsync,
  revokeWalletSession,
  verifyWalletChallenge,
  setWalletSessionStore,
} from "@/server/security/walletSession";
import { routeGuard } from "@/server/security/authz/routeGuard";
import { NextResponse } from "next/server";

const EVM = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
const REVOKE_EVM = "0xabababababababababababababababababababab";
const OTHER_EVM = "0x1234567890123456789012345678901234567890";
const STELLAR = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

// ---------------------------------------------------------------------------
// urlSafety
// ---------------------------------------------------------------------------

describe("urlSafety: SSRF vectors", () => {
  const blockedHosts = [
    "127.0.0.1", "127.255.255.254", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "localhost", "LOCALHOST.", "foo.localhost", "metadata.google.internal", "svc.internal", "printer.local",
    "[::1]", "[::]", "[fc00::1]", "[fd12:3456::1]", "[fe80::1]", "[ff02::1]",
    "[::ffff:169.254.169.254]", "[::ffff:127.0.0.1]", "[::ffff:a9fe:a9fe]", "[::127.0.0.1]",
    "[64:ff9b::7f00:1]", "[2002:7f00:1::1]", "[2001:db8::1]",
    // numeric obfuscation: decimal, octal, hex, abbreviated
    "2130706433", "0177.0.0.1", "0x7f.0.0.1", "0x7f000001", "127.1", "2852039166", "0251.0376.0251.0376",
  ];

  it.each(blockedHosts)("treats %s as private/local", (host) => {
    expect(isPrivateOrLocalHost(host)).toBe(true);
  });

  it.each(blockedHosts.filter((h) => !h.endsWith("local") && !h.endsWith("internal") && !h.includes("localhost") && !h.includes("LOCALHOST")))(
    "evaluateUrlSafety rejects http://%s/",
    (host) => {
      const result = evaluateUrlSafety(`http://${host}/`);
      expect(result.safe).toBe(false);
    },
  );

  it("allows ordinary public hosts and IPs", () => {
    expect(isPrivateOrLocalHost("example.com")).toBe(false);
    expect(isPrivateOrLocalHost("8.8.8.8")).toBe(false);
    expect(isPrivateOrLocalHost("[2606:4700:4700::1111]")).toBe(false);
    expect(isPublicIpAddress("1.1.1.1")).toBe(true);
    expect(isPublicIpAddress("not-an-ip")).toBe(false);
  });

  it("blocks empty and zone-id hosts", () => {
    expect(isPrivateOrLocalHost("")).toBe(true);
    expect(isPrivateOrLocalHost("fe80::1%eth0")).toBe(true);
  });

  it("canonicalizes numeric IPv4 and extracts embedded IPv4", () => {
    expect(canonicalizeNumericIpv4("2130706433")).toBe("127.0.0.1");
    expect(canonicalizeNumericIpv4("example.com")).toBeUndefined();
    expect(canonicalizeNumericIpv4("")).toBeUndefined();
    expect(ipv4FromIpv6("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(ipv4FromIpv6("::ffff:a00:1")).toBe("10.0.0.1");
    expect(ipv4FromIpv6("2002:c0a8:101::")).toBe("192.168.1.1");
    expect(ipv4FromIpv6("2606:4700::1")).toBeUndefined();
  });

  it("flags protocol, credentials, punycode, lookalikes, invalid URLs and redirect limits", () => {
    expect(evaluateUrlSafety("ftp://example.com/").issues).toContain("unsupported protocol");
    expect(evaluateUrlSafety("https://user:pw@example.com/").issues).toContain("credentials in URL");
    expect(evaluateUrlSafety("https://xn--pple-43d.com/").issues).toContain("punycode or homograph-like hostname");
    expect(evaluateUrlSafety("https://examp1e.com.evil.io/", "example.com").issues).toContain("suspicious official-domain similarity");
    expect(evaluateUrlSafety("https://example.com/", "example.com").safe).toBe(true);
    expect(evaluateUrlSafety("https://example.com/", undefined, 9).issues).toContain("redirect limit outside allowed range");
    expect(evaluateUrlSafety("not a url")).toMatchObject({ safe: false, issues: ["invalid URL"] });
    expect(evaluateUrlSafety("https://www.example.com/a/").normalizedUrl).toBe("https://www.example.com/a");
    expect(getHostname("https://www.Example.com/x")).toBe("example.com");
    expect(getHostname("nope")).toBeUndefined();
    expect(getHostname()).toBeUndefined();
  });

  it("enforces content-type and size sandbox rules", () => {
    expect(isAllowedContentType("application/json; charset=utf-8")).toBe(true);
    expect(isAllowedContentType("application/octet-stream")).toBe(false);
    expect(isAllowedContentType(null)).toBe(false);
    expect(assertExternalFetchAllowed("https://example.com/a", "application/json", 10).allowed).toBe(true);
    const bad = assertExternalFetchAllowed("https://example.com/a", "image/png", 5_000_000);
    expect(bad.allowed).toBe(false);
    expect(bad.issues).toEqual(expect.arrayContaining(["content type not allowed", "response size limit exceeded"]));
    expect(assertSep1FetchAllowed("https://example.com/.well-known/stellar.toml", "text/plain", 100).allowed).toBe(true);
    expect(assertSep1FetchAllowed("http://example.com/stellar.toml").issues).toContain("SEP-1 metadata must be fetched via HTTPS");
    expect(assertSep1FetchAllowed("https://example.com/s", "text/plain", 300_000).allowed).toBe(false);
    expect(assertSep1FetchAllowed("https://example.com/s", "image/png").allowed).toBe(false);
  });

  it("assertSafeOutboundUrl requires https and rejects private targets", () => {
    expect(assertSafeOutboundUrl("https://hooks.example.com/a/")).toBe("https://hooks.example.com/a");
    expect(() => assertSafeOutboundUrl("http://example.com")).toThrow(/HTTPS required/);
    expect(() => assertSafeOutboundUrl("https://169.254.169.254/latest")).toThrow(/private or localhost/);
    expect(() => assertSafeOutboundUrl("nope")).toThrow(/invalid URL/);
  });

  it("rejects DNS rebinding: public name resolving to a private or mapped address", async () => {
    await expect(assertSafeOutboundUrlAsync("https://rebind.example.com/", async () => [{ address: "10.0.0.5" }])).rejects.toThrow(/non-public address/);
    await expect(assertSafeOutboundUrlAsync("https://rebind.example.com/", async () => [{ address: "93.184.216.34" }, { address: "::ffff:169.254.169.254" }])).rejects.toThrow(/non-public/);
    await expect(assertSafeOutboundUrlAsync("https://ok.example.com/x", async () => [{ address: "93.184.216.34" }])).resolves.toBe("https://ok.example.com/x");
    await expect(assertSafeOutboundUrlAsync("https://gone.example.com/", async () => { throw new Error("ENOTFOUND"); })).rejects.toThrow("ENOTFOUND");
  });

  it("skips DNS for literal public IPs", async () => {
    const dns = vi.fn();
    await expect(assertSafeOutboundUrlAsync("https://8.8.8.8/", dns)).resolves.toBe("https://8.8.8.8");
    expect(dns).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// rateLimit
// ---------------------------------------------------------------------------

const req = (headers: Record<string, string> = {}) => new Request("https://app.test/api/x", { headers });

describe("rateLimit", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    resetRateLimitTelemetry();
  });

  it("ignores untrusted X-Forwarded-For (spoofing) by default", () => {
    const a = getClientKey(req({ "x-forwarded-for": "9.9.9.9" }), "ns");
    const b = getClientKey(req({ "x-forwarded-for": "8.8.8.8" }), "ns");
    expect(a).toBe("ns:local");
    expect(b).toBe("ns:local");
    expect(getClientKey(req({ "x-forwarded-for": "9.9.9.9", "x-real-ip": "5.5.5.5" }), "ns")).toBe("ns:5.5.5.5");
  });

  it("trusts X-Forwarded-For only for the configured hop count, resisting client-prepended entries", () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    expect(getClientKey(req({ "x-forwarded-for": "6.6.6.6, 1.2.3.4" }), "ns")).toBe("ns:1.2.3.4");
    vi.stubEnv("TRUSTED_PROXY_HOPS", "2");
    expect(getClientKey(req({ "x-forwarded-for": "6.6.6.6, 1.2.3.4, 10.0.0.1" }), "ns")).toBe("ns:1.2.3.4");
    // fewer entries than hops: fall back to the last entry
    expect(getClientKey(req({ "x-forwarded-for": "1.2.3.4" }), "ns")).toBe("ns:1.2.3.4");
    // garbage env falls back to untrusted
    vi.stubEnv("TRUSTED_PROXY_HOPS", "abc");
    expect(getClientKey(req({ "x-forwarded-for": "1.2.3.4" }), "ns")).toBe("ns:local");
  });

  it("prefers platform-verified headers", () => {
    expect(getClientKey(req({ "x-vercel-forwarded-for": "1.1.1.1, 2.2.2.2", "x-forwarded-for": "9.9.9.9" }), "ns")).toBe("ns:2.2.2.2");
    expect(getClientKey(req({ "cf-connecting-ip": " 3.3.3.3 " }), "ns")).toBe("ns:3.3.3.3");
  });

  it("resets the bucket after the window and denies inside it", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const store = new MemoryRateLimitStore();
    expect(store.consumeSync("k", 2, 1000)).toMatchObject({ allowed: true, remaining: 1 });
    expect(store.consumeSync("k", 2, 1000)).toMatchObject({ allowed: true, remaining: 0 });
    const denied = store.consumeSync("k", 2, 1000);
    expect(denied).toMatchObject({ allowed: false, remaining: 0 });
    expect(denied.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    vi.advanceTimersByTime(1001);
    expect(store.consumeSync("k", 2, 1000)).toMatchObject({ allowed: true, remaining: 1 });
  });

  it("evicts least-recently-used keys beyond maxKeys", () => {
    const store = new MemoryRateLimitStore({ maxKeys: 2 });
    store.consumeSync("a", 1, 60_000);
    store.consumeSync("b", 1, 60_000);
    store.consumeSync("c", 1, 60_000);
    // "a" was evicted so it starts a fresh bucket
    expect(store.consumeSync("a", 1, 60_000).allowed).toBe(true);
  });

  it("checkRateLimit returns a 429 with headers once exhausted", async () => {
    const opts = { namespace: `t-${Math.random()}`, limit: 1, windowMs: 60_000 };
    expect(checkRateLimit(req(), opts)).toBeUndefined();
    const res = checkRateLimit(req(), opts)!;
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).not.toBeNull();
    expect(res.headers.get("RateLimit-Limit")).toBe("1");
    expect((await res.json()).error).toBe("rate_limited");
  });

  it("withRateLimitHeaders annotates success responses without Retry-After", () => {
    const res = withRateLimitHeaders(NextResponse.json({}), { allowed: true, limit: 5, remaining: 4, resetAt: Date.now() + 5000, retryAfterSeconds: 0 });
    expect(res.headers.get("RateLimit-Remaining")).toBe("4");
    expect(res.headers.get("Retry-After")).toBeNull();
    expect(rateLimitResponse({ allowed: false, limit: 1, remaining: 0, resetAt: Date.now(), retryAfterSeconds: 1 }, "x").status).toBe(429);
  });

  it("falls back per failure policy when the store throws", async () => {
    const broken: RateLimitStore = { consume: async () => { throw Object.assign(new Error("redis timeout"), { name: "TimeoutError" }); } } as RateLimitStore;
    const open = await checkRateLimitAsync(req(), { namespace: `open-${Math.random()}`, limit: 5, windowMs: 1000 }, broken);
    expect(open.allowed).toBe(true); // fail-open via bounded memory fallback
    const closed = await checkRateLimitAsync(req(), { namespace: "auth", limit: 5, windowMs: 1000, sensitivity: "auth" }, broken);
    expect(closed).toMatchObject({ allowed: false, remaining: 0 });
    const explicitOpen = await checkRateLimitAsync(req(), { namespace: `eo-${Math.random()}`, limit: 5, windowMs: 1000, sensitivity: "auth", failPolicy: "open" }, broken);
    expect(explicitOpen.allowed).toBe(true);
    const t = getRateLimitTelemetry();
    expect(t.storeErrors).toBe(3);
    expect(t.storeTimeouts).toBe(3);
    expect(t.failOpenFallbacks).toBe(2);
    expect(t.failClosedRejections).toBe(1);
    expect(resolveFailPolicy({ sensitivity: "kill_switch" })).toBe("closed");
    expect(resolveFailPolicy({})).toBe("open");
  });

  it("uses the store result when healthy", async () => {
    const r = { allowed: true, limit: 3, remaining: 2, resetAt: 1, retryAfterSeconds: 0 };
    const store = { consume: vi.fn(async () => r) } as unknown as RateLimitStore;
    expect(await checkRateLimitAsync(req(), { namespace: "n", limit: 3, windowMs: 1 }, store)).toBe(r);
  });
});

// ---------------------------------------------------------------------------
// walletSession
// ---------------------------------------------------------------------------

function sessionRequest(cookieValue?: string) {
  const headers: Record<string, string> = {};
  if (cookieValue !== undefined) headers.cookie = `${WALLET_SESSION_COOKIE}=${encodeURIComponent(cookieValue)}`;
  return new NextRequest("https://app.test/api/x", { headers });
}

describe("walletSession", () => {
  beforeEach(() => setWalletSessionStore(undefined));
  afterEach(() => vi.restoreAllMocks());

  it("normalizes EVM addresses to lowercase but preserves case-sensitive Stellar addresses", () => {
    const evm = encodeWalletCookie("0xDEADBEEFdeadbeefdeadbeefdeadbeefDEADBEEF");
    expect(decodeWalletCookie(evm)).toBe(EVM);
    const stellar = encodeWalletCookie(STELLAR);
    expect(decodeWalletCookie(stellar)).toBe(STELLAR);
  });

  it("rejects mutated signatures, swapped wallets, wrong versions and malformed cookies", () => {
    const cookie = encodeWalletCookie(EVM);
    const [v, w, sig] = cookie.split(":");
    const flipped = sig.slice(0, -1) + (sig.endsWith("0") ? "1" : "0");
    expect(decodeWalletCookie(`${v}:${w}:${flipped}`)).toBeUndefined();
    expect(decodeWalletCookie(`${v}:${OTHER_EVM}:${sig}`)).toBeUndefined();
    expect(decodeWalletCookie(`v1:${w}:${sig}`)).toBeUndefined();
    expect(decodeWalletCookie(`${v}:${w}:${sig}:extra`)).toBeUndefined();
    expect(decodeWalletCookie(`${v}:${w}:${sig.slice(0, 8)}`)).toBeUndefined();
    expect(decodeWalletCookie(`${v}::${sig}`)).toBeUndefined();
    expect(decodeWalletCookie("")).toBeUndefined();
    expect(decodeWalletCookie(null)).toBeUndefined();
  });

  it("rejects a revoked session id", () => {
    const cookie = encodeWalletCookie(REVOKE_EVM);
    expect(decodeWalletCookie(cookie)).toBe(REVOKE_EVM);
    revokeWalletSession(cookie);
    expect(decodeWalletCookie(cookie)).toBeUndefined();
  });

  it("rejects expired and replayed challenges", async () => {
    const challenge = mintWalletChallenge({ walletAddress: EVM, family: "evm", origin: "https://app.cryptara.io" });
    const expired = { ...challenge, expiresAt: new Date(Date.now() - 1000).toISOString() };
    const r = await verifyWalletChallenge({ challenge: expired, walletAddress: EVM, family: "evm", signature: "0x00", origin: "https://app.cryptara.io" });
    expect(r.ok).toBe(false);
    const first = await verifyWalletChallenge({ challenge, walletAddress: EVM, family: "evm", signature: undefined, origin: "https://app.cryptara.io" });
    expect(first.error).toBe("signature_missing");
    const replay = await verifyWalletChallenge({ challenge, walletAddress: EVM, family: "evm", signature: undefined, origin: "https://app.cryptara.io" });
    expect(replay.error).toBe("nonce_already_used");
  });
});

// ---------------------------------------------------------------------------
// routeGuard
// ---------------------------------------------------------------------------

describe("routeGuard", () => {
  beforeEach(() => setWalletSessionStore(undefined));

  it("returns 401 when the session cookie is missing", async () => {
    await expect(routeGuard({ requireWalletSession: true })(sessionRequest())).rejects.toMatchObject({ status: 401, code: "auth_error" });
  });

  it("returns 401 for a tampered cookie", async () => {
    const bad = encodeWalletCookie(EVM).replace(/.$/, (c) => (c === "0" ? "1" : "0"));
    await expect(routeGuard({ requireWalletSession: true })(sessionRequest(bad))).rejects.toMatchObject({ status: 401 });
  });

  it("returns 403 when the supplied wallet does not match the session", async () => {
    const guard = routeGuard({ requireWalletSession: true, suppliedWallet: () => OTHER_EVM });
    await expect(guard(sessionRequest(encodeWalletCookie(EVM)))).rejects.toMatchObject({ status: 403, code: "auth_error" });
  });

  it("passes through a valid session, matching wallet case-insensitively for EVM", async () => {
    const guard = routeGuard({ requireWalletSession: true, suppliedWallet: () => EVM.toUpperCase().replace("0X", "0x"), capability: "portfolio:read" });
    const out = await guard(sessionRequest(encodeWalletCookie(EVM)));
    expect(out.wallet).toBe(EVM);
    expect(out.subject.walletAddress).toBe(EVM);
  });

  it("passes a Stellar session through with its exact-case address", async () => {
    const out = await routeGuard({ requireWalletSession: true, suppliedWallet: () => STELLAR })(sessionRequest(encodeWalletCookie(STELLAR)));
    expect(out.wallet).toBe(STELLAR);
  });

  it("denies capabilities to anonymous callers when no session is required", async () => {
    const res = await routeGuard({ capability: "execution:submit" })(new NextRequest("https://app.test/api/x")).catch((e) => e);
    expect([401, 403]).toContain(res.status);
  });

  it("allows session-less access when neither session nor capability is required", async () => {
    const out = await routeGuard()(new NextRequest("https://app.test/api/x"));
    expect(out.wallet).toBeUndefined();
  });

  it("rejects revoked sessions via resolveWalletSessionAsync", async () => {
    const cookie = encodeWalletCookie("0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd");
    expect(decodeWalletCookie(cookie)).toBeDefined();
    revokeWalletSession(cookie);
    const r = await resolveWalletSessionAsync(sessionRequest(cookie));
    expect(r.response?.status).toBe(401);
  });
});
