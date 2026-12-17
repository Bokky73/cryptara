import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
vi.mock("server-only", () => ({}));
import { NextRequest } from "next/server";
import {
  WALLET_SESSION_COOKIE,
  encodeWalletCookie,
  decodeWalletCookieAsync,
  mintWalletChallenge,
  verifyWalletChallenge,
  resolveWalletSessionAsync,
  revokeWalletSession,
  revokeWalletSessionsForAddress,
  getWalletSessionStore,
  setWalletSessionStore,
  MemoryWalletSessionStore,
  RedisWalletSessionStore,
  UpstashWalletSessionStore,
  PostgresWalletSessionStore,
} from "@/server/security/walletSession";
import { DELETE as privacyDeleteDELETE } from "@/app/api/wallet-privacy/delete/route";

const EVM_WALLET = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";

function clearStores() {
  const g = globalThis as typeof globalThis & {
    __cryptaraNonceStore?: Map<string, unknown>;
    __cryptaraRevokedSessions?: Map<string, unknown>;
    __cryptaraRevokedWallets?: Map<string, unknown>;
  };
  g.__cryptaraNonceStore?.clear();
  g.__cryptaraRevokedSessions?.clear();
  g.__cryptaraRevokedWallets?.clear();
  setWalletSessionStore(undefined);
}

describe("issue #233 — distributed WalletSessionStore & privacy erasure revocation", () => {
  beforeEach(clearStores);
  afterEach(() => {
    vi.restoreAllMocks();
    clearStores();
  });

  it("prevents concurrent nonce replay races (only one of parallel verifications consumes the nonce)", async () => {
    const challenge = mintWalletChallenge({
      walletAddress: EVM_WALLET,
      family: "evm",
      origin: "https://app.cryptara.io",
    });

    const [r1, r2] = await Promise.all([
      verifyWalletChallenge({
        challenge,
        walletAddress: EVM_WALLET,
        family: "evm",
        signature: undefined,
        origin: "https://app.cryptara.io",
      }),
      verifyWalletChallenge({
        challenge,
        walletAddress: EVM_WALLET,
        family: "evm",
        signature: undefined,
        origin: "https://app.cryptara.io",
      }),
    ]);

    const errors = [r1.error, r2.error].sort();
    expect(errors).toEqual(["nonce_already_used", "signature_missing"]);
  });

  it("supports RedisWalletSessionStore with atomic GETDEL", async () => {
    const kv = new Map<string, string>();
    const redisStore = new RedisWalletSessionStore({
      async set(key, value) {
        kv.set(key, value);
        return "OK";
      },
      async get(key) {
        return kv.get(key) ?? null;
      },
      async getdel(key) {
        const val = kv.get(key) ?? null;
        kv.delete(key);
        return val;
      },
      async del(key) {
        kv.delete(key);
        return 1;
      },
    });
    setWalletSessionStore(redisStore);

    const entry = {
      expiresAt: Date.now() + 60_000,
      walletAddress: EVM_WALLET,
      family: "evm" as const,
      network: "",
      origin: "https://app.cryptara.io",
    };
    await getWalletSessionStore().registerNonce("nonce-redis-1", entry);

    const [first, second] = await Promise.all([
      getWalletSessionStore().consumeNonce("nonce-redis-1", EVM_WALLET, "evm", ""),
      getWalletSessionStore().consumeNonce("nonce-redis-1", EVM_WALLET, "evm", ""),
    ]);

    expect(first).toBeDefined();
    expect(second).toBeUndefined();

    const cookie = encodeWalletCookie(EVM_WALLET);
    const [, wallet, sig] = cookie.split(":");
    await redisStore.revokeToken(`${wallet}:${sig}`, Date.now() + 60_000);
    expect(await decodeWalletCookieAsync(cookie)).toBeUndefined();
  });

  it("supports UpstashWalletSessionStore using GETDEL", async () => {
    const kv = new Map<string, string>();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      const parts = url.split("/").slice(3).map(decodeURIComponent);
      const [cmd, key, val] = parts;
      if (cmd === "SET") {
        kv.set(key, val);
        return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
      }
      if (cmd === "GETDEL") {
        const res = kv.get(key) ?? null;
        kv.delete(key);
        return new Response(JSON.stringify({ result: res }), { status: 200 });
      }
      if (cmd === "GET") {
        return new Response(JSON.stringify({ result: kv.get(key) ?? null }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: null }), { status: 200 });
    });

    const upstash = new UpstashWalletSessionStore("https://upstash.test", "token");
    await upstash.registerNonce("nonce-up-1", {
      expiresAt: Date.now() + 60_000,
      walletAddress: EVM_WALLET,
      family: "evm",
      network: "",
      origin: "",
    });
    const consumed = await upstash.consumeNonce("nonce-up-1", EVM_WALLET, "evm", "");
    const replayed = await upstash.consumeNonce("nonce-up-1", EVM_WALLET, "evm", "");
    expect(consumed?.walletAddress).toBe(EVM_WALLET);
    expect(replayed).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("supports PostgresWalletSessionStore using atomic DELETE ... RETURNING", async () => {
    const nonces = new Map<string, Record<string, unknown>>();
    const revocations = new Map<string, { kind: string; expires_at: Date }>();

    const pgStore = new PostgresWalletSessionStore(async (sql, params) => {
      if (sql.includes("INSERT INTO wallet_session_nonces")) {
        const [nonce, wallet_address, family, network, origin, expires_at] = params;
        nonces.set(String(nonce), { wallet_address, family, network, origin, expires_at });
        return { rows: [] };
      }
      if (sql.includes("DELETE FROM wallet_session_nonces")) {
        const [nonce, wallet_address, family, network] = params;
        const row = nonces.get(String(nonce));
        if (
          row &&
          row.wallet_address === wallet_address &&
          row.family === family &&
          row.network === network &&
          (row.expires_at as Date).getTime() > Date.now()
        ) {
          nonces.delete(String(nonce));
          return { rows: [row] };
        }
        return { rows: [] };
      }
      if (sql.includes("INSERT INTO wallet_session_revocations")) {
        const [key, expires_at] = params;
        const kind = sql.includes("'wallet'") ? "wallet" : "token";
        revocations.set(String(key), { kind, expires_at: expires_at as Date });
        return { rows: [] };
      }
      if (sql.includes("SELECT 1 FROM wallet_session_revocations")) {
        const [key] = params;
        const rec = revocations.get(String(key));
        return { rows: rec && rec.expires_at.getTime() > Date.now() ? [{ "?column?": 1 }] : [] };
      }
      return { rows: [] };
    });

    await pgStore.registerNonce("pg-nonce-1", {
      expiresAt: Date.now() + 60_000,
      walletAddress: EVM_WALLET,
      family: "evm",
      network: "",
      origin: "",
    });
    expect(await pgStore.consumeNonce("pg-nonce-1", EVM_WALLET, "evm", "")).toBeDefined();
    expect(await pgStore.consumeNonce("pg-nonce-1", EVM_WALLET, "evm", "")).toBeUndefined();

    await pgStore.revokeWallet(EVM_WALLET, Date.now() + 60_000);
    expect(await pgStore.isWalletRevoked(EVM_WALLET)).toBe(true);
  });

  it("immediately rejects revoked sessions and privacy-erased wallets", async () => {
    setWalletSessionStore(new MemoryWalletSessionStore());
    const cookie = encodeWalletCookie(EVM_WALLET);
    const reqBefore = new NextRequest("https://app.cryptara.io/api/watchlist", {
      headers: { cookie: `${WALLET_SESSION_COOKIE}=${cookie}` },
    });
    const ok = await resolveWalletSessionAsync(reqBefore);
    expect(ok.wallet).toBe(EVM_WALLET);

    // Revoke via privacy erasure endpoint
    const deleteReq = new NextRequest(
      `https://app.cryptara.io/api/wallet-privacy/delete?walletAddress=${EVM_WALLET}`,
      {
        method: "DELETE",
        headers: { cookie: `${WALLET_SESSION_COOKIE}=${cookie}` },
      },
    );
    const deleteRes = await privacyDeleteDELETE(deleteReq);
    expect(deleteRes.status).toBe(200);

    // Subsequent requests with the same cookie must be rejected with 401
    const reqAfter = new NextRequest("https://app.cryptara.io/api/watchlist", {
      headers: { cookie: `${WALLET_SESSION_COOKIE}=${cookie}` },
    });
    const rejected = await resolveWalletSessionAsync(reqAfter);
    expect(rejected.wallet).toBeUndefined();
    expect(rejected.response?.status).toBe(401);
  });

  it("revokeWalletSession and revokeWalletSessionsForAddress emit structured audit logs", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const cookie = encodeWalletCookie(EVM_WALLET);
    revokeWalletSession(cookie, "unit_test");
    await revokeWalletSessionsForAddress(EVM_WALLET, "privacy_erasure");

    expect(infoSpy).toHaveBeenCalledTimes(2);
    const secondCall = String(infoSpy.mock.calls[1][0]);
    const parsed = JSON.parse(secondCall);
    expect(parsed.event).toBe("wallet_session_revoked_for_wallet");
    expect(parsed.reason).toBe("privacy_erasure");
    expect(parsed.walletHash).toMatch(/^sha256:/);
  });
});
