import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { verifyMessage } from "viem";
import { Keypair, Networks, Operation, Memo, MemoText, Account, TransactionBuilder, Transaction } from "@stellar/stellar-sdk";

/**
 * Server-controlled wallet session used by the alert APIs. Holds the
 * authenticated wallet in an HttpOnly cookie so request bodies/query
 * strings cannot override the wallet scope.
 *
 * Audit #38: the cookie is ONLY minted after the wallet proves
 * ownership of `walletAddress` via a server-issued signature challenge.
 * This module exposes challenge mint + verify helpers used by
 * `/api/wallet-session` POST and `/api/wallet-session/nonce` POST.
 *
 * Issue #36 hardening:
 *  - Challenge nonces are stored server-side with a 5-minute TTL and
 *    atomically consumed on first successful verification, preventing
 *    capture-and-replay across instances or environments.
 *  - Domain/origin binding is enforced: EVM challenges embed the
 *    expected `origin` and `chainId`; Stellar challenges embed the
 *    expected `networkPassphrase`. Mismatches are rejected.
 *  - Active session tokens can be explicitly revoked (e.g. on
 *    disconnect or security incident) via `revokeWalletSession()`.
 *    Revoked tokens are stored in a blacklist with a TTL equal to the
 *    remaining session window and consulted on every decode.
 */

export const WALLET_SESSION_COOKIE = "gr_wallet_session";
export const WALLET_CHALLENGE_COOKIE = "gr_wallet_challenge";
export const WALLET_SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours
export const WALLET_CHALLENGE_TTL_SECONDS = 60 * 5; // 5 minutes
// SESSION_VERSION / CHALLENGE_VERSION kept for reference but not exported to
// avoid leaking the internal cookie format in public types.
const SESSION_VERSION = "v2";
const CHALLENGE_VERSION = "v2";
const DEVELOPMENT_COOKIE_SECRET = "cryptara-development-only-cookie-secret";

export type WalletFamily = "evm" | "stellar";

export interface WalletChallenge {
  /** Random 16-byte hex nonce — tied to the cookie so it cannot be reused. */
  nonce: string;
  family: WalletFamily;
  walletAddress: string;
  /** ISO 8601 issuance timestamp. */
  issuedAt: string;
  /** ISO 8601 expiry timestamp — server-side clock. */
  expiresAt: string;
  /**
   * EVM: textual EIP-191 personal_sign payload.
   * Stellar: base64 transaction XDR envelope that the wallet signs via
   * SEP-10 lite (zero-amount self-payment with the nonce as memo and
   * a `timebounds` window matching the cookie TTL).
   */
  challengeBody: string;
  /** Stellar: network passphrase the challenge was built for. */
  network: string;
  /**
   * Issue #36: origin the nonce was issued for (EVM) or empty string
   * (Stellar). Verified during claim to prevent cross-site replay.
   */
  origin: string;
}

export interface WalletChallengeClaim {
  walletAddress: string;
  family: WalletFamily;
  nonce: string;
  /** EVM: 0x-prefixed signature over the EIP-191 personal_sign payload. */
  signature?: string;
  /** Stellar: signed transaction envelope in base64 XDR. */
  signedTxXdr?: string;
  network?: string;
}

export interface WalletChallengeVerifyResult {
  ok: boolean;
  error?: string;
}

// ---------------------------------------------------------------------------
// Issue #36 & #233: Distributed WalletSessionStore for nonces and revocations
// ---------------------------------------------------------------------------

export type NonceEntry = {
  expiresAt: number; // Unix ms
  walletAddress: string;
  family: WalletFamily;
  network: string;
  origin: string;
};

type SessionRevokeEntry = {
  expiresAt: number; // Unix ms — purge after this point
};

export interface WalletSessionStore {
  registerNonce(nonce: string, entry: NonceEntry): Promise<void>;
  consumeNonce(
    nonce: string,
    walletAddress: string,
    family: WalletFamily,
    network: string,
  ): Promise<NonceEntry | undefined>;
  revokeToken(tokenKey: string, expiresAt: number): Promise<void>;
  isTokenRevoked(tokenKey: string): Promise<boolean>;
  revokeWallet(walletAddress: string, expiresAt: number): Promise<void>;
  isWalletRevoked(walletAddress: string): Promise<boolean>;
}

type WalletSessionGlobal = typeof globalThis & {
  __cryptaraNonceStore?: Map<string, NonceEntry>;
  __cryptaraRevokedSessions?: Map<string, SessionRevokeEntry>;
  __cryptaraRevokedWallets?: Map<string, SessionRevokeEntry>;
  __cryptaraWalletSessionStore?: WalletSessionStore;
};

function getNonceStore(): Map<string, NonceEntry> {
  const g = globalThis as WalletSessionGlobal;
  if (!g.__cryptaraNonceStore) g.__cryptaraNonceStore = new Map();
  return g.__cryptaraNonceStore;
}

function getRevokedSessions(): Map<string, SessionRevokeEntry> {
  const g = globalThis as WalletSessionGlobal;
  if (!g.__cryptaraRevokedSessions) g.__cryptaraRevokedSessions = new Map();
  return g.__cryptaraRevokedSessions;
}

function getRevokedWallets(): Map<string, SessionRevokeEntry> {
  const g = globalThis as WalletSessionGlobal;
  if (!g.__cryptaraRevokedWallets) g.__cryptaraRevokedWallets = new Map();
  return g.__cryptaraRevokedWallets;
}

/** Remove expired entries to keep memory footprint bounded. */
function pruneExpiredNonces(): void {
  const now = Date.now();
  const store = getNonceStore();
  for (const [key, entry] of store) {
    if (entry.expiresAt <= now) store.delete(key);
  }
}

function pruneExpiredRevocations(): void {
  const now = Date.now();
  const store = getRevokedSessions();
  for (const [key, entry] of store) {
    if (entry.expiresAt <= now) store.delete(key);
  }
  const wallets = getRevokedWallets();
  for (const [key, entry] of wallets) {
    if (entry.expiresAt <= now) wallets.delete(key);
  }
}

function registerNonceSync(nonce: string, entry: NonceEntry): void {
  pruneExpiredNonces();
  getNonceStore().set(nonce, entry);
}

function consumeNonceSync(
  nonce: string,
  walletAddress: string,
  family: WalletFamily,
  network: string,
): NonceEntry | undefined {
  pruneExpiredNonces();
  const store = getNonceStore();
  const entry = store.get(nonce);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    store.delete(nonce);
    return undefined;
  }
  if (
    entry.walletAddress !== walletAddress ||
    entry.family !== family ||
    entry.network !== network
  ) {
    return undefined;
  }
  store.delete(nonce); // atomic consume — now single-use
  return entry;
}

/**
 * In-memory WalletSessionStore backed by globalThis Maps.
 * Used in unit tests and local development when no Redis/Postgres store is configured.
 */
export class MemoryWalletSessionStore implements WalletSessionStore {
  async registerNonce(nonce: string, entry: NonceEntry): Promise<void> {
    registerNonceSync(nonce, entry);
  }

  async consumeNonce(
    nonce: string,
    walletAddress: string,
    family: WalletFamily,
    network: string,
  ): Promise<NonceEntry | undefined> {
    return consumeNonceSync(nonce, walletAddress, family, network);
  }

  async revokeToken(tokenKey: string, expiresAt: number): Promise<void> {
    pruneExpiredRevocations();
    getRevokedSessions().set(tokenKey, { expiresAt });
  }

  async isTokenRevoked(tokenKey: string): Promise<boolean> {
    pruneExpiredRevocations();
    const entry = getRevokedSessions().get(tokenKey);
    return Boolean(entry && entry.expiresAt > Date.now());
  }

  async revokeWallet(walletAddress: string, expiresAt: number): Promise<void> {
    pruneExpiredRevocations();
    getRevokedWallets().set(walletAddress, { expiresAt });
  }

  async isWalletRevoked(walletAddress: string): Promise<boolean> {
    pruneExpiredRevocations();
    const entry = getRevokedWallets().get(walletAddress);
    return Boolean(entry && entry.expiresAt > Date.now());
  }
}

type RedisSessionClient = {
  set(key: string, value: string, ...args: unknown[]): Promise<unknown>;
  get(key: string): Promise<string | null>;
  getdel?(key: string): Promise<string | null>;
  del(key: string): Promise<unknown>;
  pexpire?(key: string, ms: number): Promise<unknown>;
  eval?(script: string, numKeys: number, ...args: unknown[]): Promise<unknown>;
};

/**
 * Redis-backed WalletSessionStore (compatible with ioredis and node-redis).
 * Uses atomic GETDEL (or Lua GET+DEL fallback) to prevent concurrent nonce replay.
 */
export class RedisWalletSessionStore implements WalletSessionStore {
  constructor(private readonly client: RedisSessionClient) {}

  private nonceKey(nonce: string): string {
    return `cryptara:ws:nonce:${nonce}`;
  }

  private tokenKey(tokenKey: string): string {
    return `cryptara:ws:revoked:token:${tokenKey}`;
  }

  private walletKey(walletAddress: string): string {
    return `cryptara:ws:revoked:wallet:${walletAddress}`;
  }

  private async setWithTtl(key: string, value: string, expiresAt: number): Promise<void> {
    const ttlMs = Math.max(1_000, expiresAt - Date.now());
    await this.client.set(key, value, "PX", ttlMs);
    if (this.client.pexpire) {
      await this.client.pexpire(key, ttlMs).catch(() => undefined);
    }
  }

  private async atomicGetDel(key: string): Promise<string | null> {
    if (typeof this.client.getdel === "function") {
      return this.client.getdel(key);
    }
    if (typeof this.client.eval === "function") {
      const res = await this.client.eval(
        "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]); end; return v",
        1,
        key,
      );
      return typeof res === "string" ? res : null;
    }
    const value = await this.client.get(key);
    if (value !== null) {
      await this.client.del(key);
    }
    return value;
  }

  async registerNonce(nonce: string, entry: NonceEntry): Promise<void> {
    await this.setWithTtl(this.nonceKey(nonce), JSON.stringify(entry), entry.expiresAt);
  }

  async consumeNonce(
    nonce: string,
    walletAddress: string,
    family: WalletFamily,
    network: string,
  ): Promise<NonceEntry | undefined> {
    const raw = await this.atomicGetDel(this.nonceKey(nonce));
    if (!raw) return undefined;
    try {
      const entry = JSON.parse(raw) as NonceEntry;
      if (entry.expiresAt <= Date.now()) return undefined;
      if (
        entry.walletAddress !== walletAddress ||
        entry.family !== family ||
        entry.network !== network
      ) {
        return undefined;
      }
      return entry;
    } catch {
      return undefined;
    }
  }

  async revokeToken(tokenKey: string, expiresAt: number): Promise<void> {
    await this.setWithTtl(this.tokenKey(tokenKey), "1", expiresAt);
  }

  async isTokenRevoked(tokenKey: string): Promise<boolean> {
    return (await this.client.get(this.tokenKey(tokenKey))) !== null;
  }

  async revokeWallet(walletAddress: string, expiresAt: number): Promise<void> {
    await this.setWithTtl(this.walletKey(walletAddress), "1", expiresAt);
  }

  async isWalletRevoked(walletAddress: string): Promise<boolean> {
    return (await this.client.get(this.walletKey(walletAddress))) !== null;
  }
}

/**
 * Upstash REST-backed WalletSessionStore using atomic GETDEL for single-use nonces.
 */
export class UpstashWalletSessionStore implements WalletSessionStore {
  constructor(
    private readonly url: string,
    private readonly token: string,
  ) {}

  private async command<T>(...args: (string | number)[]): Promise<T> {
    const res = await fetch(`${this.url}/${args.map((a) => encodeURIComponent(String(a))).join("/")}`, {
      headers: { Authorization: `Bearer ${this.token}` },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Upstash command failed: ${res.status}`);
    const body = (await res.json()) as { result: T };
    return body.result;
  }

  async registerNonce(nonce: string, entry: NonceEntry): Promise<void> {
    const ttlMs = Math.max(1_000, entry.expiresAt - Date.now());
    await this.command("SET", `cryptara:ws:nonce:${nonce}`, JSON.stringify(entry), "PX", ttlMs);
  }

  async consumeNonce(
    nonce: string,
    walletAddress: string,
    family: WalletFamily,
    network: string,
  ): Promise<NonceEntry | undefined> {
    const raw = await this.command<string | null>("GETDEL", `cryptara:ws:nonce:${nonce}`);
    if (!raw) return undefined;
    try {
      const entry = JSON.parse(raw) as NonceEntry;
      if (entry.expiresAt <= Date.now()) return undefined;
      if (
        entry.walletAddress !== walletAddress ||
        entry.family !== family ||
        entry.network !== network
      ) {
        return undefined;
      }
      return entry;
    } catch {
      return undefined;
    }
  }

  async revokeToken(tokenKey: string, expiresAt: number): Promise<void> {
    const ttlMs = Math.max(1_000, expiresAt - Date.now());
    await this.command("SET", `cryptara:ws:revoked:token:${tokenKey}`, "1", "PX", ttlMs);
  }

  async isTokenRevoked(tokenKey: string): Promise<boolean> {
    const res = await this.command<string | null>("GET", `cryptara:ws:revoked:token:${tokenKey}`);
    return res !== null;
  }

  async revokeWallet(walletAddress: string, expiresAt: number): Promise<void> {
    const ttlMs = Math.max(1_000, expiresAt - Date.now());
    await this.command("SET", `cryptara:ws:revoked:wallet:${walletAddress}`, "1", "PX", ttlMs);
  }

  async isWalletRevoked(walletAddress: string): Promise<boolean> {
    const res = await this.command<string | null>("GET", `cryptara:ws:revoked:wallet:${walletAddress}`);
    return res !== null;
  }
}

type PgQueryFn = (
  sql: string,
  params: unknown[],
) => Promise<{ rows: Array<Record<string, unknown>> }>;

/**
 * PostgreSQL-backed WalletSessionStore using atomic DELETE ... RETURNING for nonces.
 */
export class PostgresWalletSessionStore implements WalletSessionStore {
  constructor(private readonly query: PgQueryFn) {}

  async registerNonce(nonce: string, entry: NonceEntry): Promise<void> {
    await this.query(
      `INSERT INTO wallet_session_nonces (nonce, wallet_address, family, network, origin, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (nonce) DO UPDATE SET
         wallet_address = EXCLUDED.wallet_address,
         family = EXCLUDED.family,
         network = EXCLUDED.network,
         origin = EXCLUDED.origin,
         expires_at = EXCLUDED.expires_at`,
      [nonce, entry.walletAddress, entry.family, entry.network, entry.origin, new Date(entry.expiresAt)],
    );
  }

  async consumeNonce(
    nonce: string,
    walletAddress: string,
    family: WalletFamily,
    network: string,
  ): Promise<NonceEntry | undefined> {
    const { rows } = await this.query(
      `DELETE FROM wallet_session_nonces
       WHERE nonce = $1
         AND wallet_address = $2
         AND family = $3
         AND network = $4
         AND expires_at > now()
       RETURNING wallet_address, family, network, origin, expires_at`,
      [nonce, walletAddress, family, network],
    );
    const row = rows[0];
    if (!row) return undefined;
    return {
      walletAddress: String(row.wallet_address),
      family: row.family as WalletFamily,
      network: String(row.network),
      origin: String(row.origin ?? ""),
      expiresAt: new Date(row.expires_at as string | Date).getTime(),
    };
  }

  async revokeToken(tokenKey: string, expiresAt: number): Promise<void> {
    await this.query(
      `INSERT INTO wallet_session_revocations (key, kind, expires_at)
       VALUES ($1, 'token', $2)
       ON CONFLICT (key) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
      [tokenKey, new Date(expiresAt)],
    );
  }

  async isTokenRevoked(tokenKey: string): Promise<boolean> {
    const { rows } = await this.query(
      `SELECT 1 FROM wallet_session_revocations
       WHERE key = $1 AND kind = 'token' AND expires_at > now()
       LIMIT 1`,
      [tokenKey],
    );
    return rows.length > 0;
  }

  async revokeWallet(walletAddress: string, expiresAt: number): Promise<void> {
    await this.query(
      `INSERT INTO wallet_session_revocations (key, kind, expires_at)
       VALUES ($1, 'wallet', $2)
       ON CONFLICT (key) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
      [walletAddress, new Date(expiresAt)],
    );
  }

  async isWalletRevoked(walletAddress: string): Promise<boolean> {
    const { rows } = await this.query(
      `SELECT 1 FROM wallet_session_revocations
       WHERE key = $1 AND kind = 'wallet' AND expires_at > now()
       LIMIT 1`,
      [walletAddress],
    );
    return rows.length > 0;
  }
}

function createWalletSessionStore(): WalletSessionStore {
  const kind = (process.env.WALLET_SESSION_STORE ?? process.env.RATE_LIMIT_STORE ?? "memory").toLowerCase();

  if (kind === "upstash" || (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN && kind !== "memory")) {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    if (url && token) {
      return new UpstashWalletSessionStore(url, token);
    }
  }

  if (kind === "redis" && process.env.REDIS_URL) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { createClient } = require("redis") as {
        createClient: (opts: { url: string }) => RedisSessionClient & { connect(): Promise<void> };
      };
      const client = createClient({ url: process.env.REDIS_URL });
      void client.connect();
      return new RedisWalletSessionStore(client);
    } catch {
      // Fall through to memory store.
    }
  }

  if (kind === "postgres" && process.env.DATABASE_URL) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { Pool } = require("pg") as {
        Pool: new (opts: { connectionString: string }) => {
          query(sql: string, params: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
        };
      };
      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      return new PostgresWalletSessionStore((sql, params) => pool.query(sql, params));
    } catch {
      // Fall through to memory store.
    }
  }

  return new MemoryWalletSessionStore();
}

export function getWalletSessionStore(): WalletSessionStore {
  const g = globalThis as WalletSessionGlobal;
  g.__cryptaraWalletSessionStore ??= createWalletSessionStore();
  return g.__cryptaraWalletSessionStore;
}

export function setWalletSessionStore(store?: WalletSessionStore): void {
  const g = globalThis as WalletSessionGlobal;
  g.__cryptaraWalletSessionStore = store;
}

function registerNonce(nonce: string, entry: NonceEntry): void {
  registerNonceSync(nonce, entry);
  const store = getWalletSessionStore();
  if (!(store instanceof MemoryWalletSessionStore)) {
    void store.registerNonce(nonce, entry).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Cookie helpers
// ---------------------------------------------------------------------------

function normalizeWallet(input: string | null | undefined): string | undefined {
  if (!input) return undefined;
  const trimmed = input.trim();
  if (!trimmed.length) return undefined;

  // EVM wallets are 0x-prefixed hex; lowercasing is idempotent and
  // canonical. Stellar StrKey addresses are case-sensitive Base32, so
  // lowercasing them produces an invalid encoding — we must preserve
  // the address exactly as supplied.
  if (/^0[xX]/.test(trimmed)) return trimmed.toLowerCase();

  return trimmed;
}

const SESSION_VERSION_V2 = "v2";

function computeWalletHmac(wallet: string): string {
  const secret = process.env.SESSION_SECRET || "cryptara-session-hmac-secret-key-32b";
  return crypto.createHmac("sha256", secret).update(wallet).digest("hex").slice(0, 16);
}

function walletHmacMatches(wallet: string, signature: string): boolean {
  const expected = Buffer.from(computeWalletHmac(wallet));
  const observed = Buffer.from(signature);
  return expected.length === observed.length &&
    crypto.timingSafeEqual(expected, observed);
}

/**
 * Build the cookie value. We attach a v2 version prefix and HMAC signature.
 */
export function encodeWalletCookie(wallet: string): string {
  const normalized = normalizeWallet(wallet) || wallet;
  const sig = computeWalletHmac(normalized);
  return `${SESSION_VERSION_V2}:${normalized}:${sig}`;
}

/**
 * Resolve the wallet carried by a session cookie, or `undefined` when the
 * cookie is absent, malformed, not authentically signed by this server, or
 * explicitly revoked.
 *
 * Issue #36: revoked tokens are blacklisted in `__cryptaraRevokedSessions`
 * and rejected here before returning the wallet.
 */
export function decodeWalletCookie(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  if (!value.startsWith(`${SESSION_VERSION_V2}:`)) return undefined;

  // Exactly `v2:<wallet>:<signature>`. A wallet containing a colon would
  // split into more parts and fail the signature check below anyway, but
  // rejecting it up front keeps the parse unambiguous.
  const parts = value.split(":");
  if (parts.length !== 3) return undefined;

  const [, wallet, signature] = parts;
  if (!wallet || !signature) return undefined;
  if (!walletHmacMatches(wallet, signature)) return undefined;

  // Issue #36: reject explicitly revoked session tokens.
  pruneExpiredRevocations();
  const tokenKey = `${wallet}:${signature}`;
  if (getRevokedSessions().has(tokenKey)) return undefined;

  const normalized = normalizeWallet(wallet);
  if (!normalized) return undefined;
  if (getRevokedWallets().has(normalized)) return undefined;

  return normalized;
}

/**
 * Distributed-aware async variant of `decodeWalletCookie` that also checks
 * the configured `WalletSessionStore` (Redis/Upstash/Postgres) for token
 * and wallet-level revocations.
 */
export async function decodeWalletCookieAsync(
  value: string | null | undefined,
): Promise<string | undefined> {
  const localWallet = decodeWalletCookie(value);
  if (!localWallet || !value) return undefined;

  const store = getWalletSessionStore();
  if (store instanceof MemoryWalletSessionStore) {
    return localWallet;
  }

  const [, wallet, signature] = value.split(":");
  const tokenKey = `${wallet}:${signature}`;
  const [tokenRevoked, walletRevoked] = await Promise.all([
    store.isTokenRevoked(tokenKey),
    store.isWalletRevoked(localWallet),
  ]);
  if (tokenRevoked || walletRevoked) return undefined;

  return localWallet;
}

/**
 * Issue #36: Explicitly revoke an active session token.
 * Records the token in a blacklist so subsequent `decodeWalletCookie`
 * calls on the same value return `undefined`.
 * Also emits a redacted audit log entry.
 *
 * @param cookieValue  The raw value of the `gr_wallet_session` cookie.
 * @param reason       Short description logged for the audit trail.
 */
export function revokeWalletSession(cookieValue: string, reason = "explicit_revocation"): void {
  if (!cookieValue) return;
  const parts = cookieValue.split(":");
  if (parts.length !== 3) return;
  const [, wallet, signature] = parts;
  if (!wallet || !signature) return;

  pruneExpiredRevocations();
  const tokenKey = `${wallet}:${signature}`;
  // Keep the blacklist entry alive for the full session window so a
  // just-revoked token cannot outlive the purge cycle.
  const expiresAt = Date.now() + WALLET_SESSION_TTL_SECONDS * 1000;
  getRevokedSessions().set(tokenKey, { expiresAt });

  const store = getWalletSessionStore();
  if (!(store instanceof MemoryWalletSessionStore)) {
    void store.revokeToken(tokenKey, expiresAt).catch(() => undefined);
  }

  // Redacted audit log — wallet is hashed, raw value is never logged.
  const walletHash = crypto.createHash("sha256").update(wallet).digest("hex").slice(0, 12);
  console.info(`[walletSession] revoke wallet=sha256:${walletHash}... reason=${reason} at=${new Date().toISOString()}`);
}

/**
 * Issue #233: Revoke all active sessions for a wallet address (e.g. on
 * privacy erasure) and emit a structured revocation audit log.
 */
export async function revokeWalletSessionsForAddress(
  walletAddress: string,
  reason = "privacy_erasure",
): Promise<void> {
  const normalized = normalizeWallet(walletAddress);
  if (!normalized) return;

  pruneExpiredRevocations();
  const expiresAt = Date.now() + WALLET_SESSION_TTL_SECONDS * 1000;
  getRevokedWallets().set(normalized, { expiresAt });

  const store = getWalletSessionStore();
  await store.revokeWallet(normalized, expiresAt);

  const walletHash = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  console.info(
    JSON.stringify({
      event: "wallet_session_revoked_for_wallet",
      walletHash: `sha256:${walletHash}`,
      reason,
      revokedAt: new Date().toISOString(),
    }),
  );
}

function rawHex(byteLength: number): string {
  return crypto.randomBytes(byteLength).toString("hex");
}

// Stellar MEMO_TEXT accepts at most 28 UTF-8 bytes. We round the nonce
// to 14 raw bytes (28 hex chars) so it fits inside the envelope memo.
const STELLAR_MEMO_NONCE_BYTES = 14;
const NONCE_BYTE_LENGTH = 16;

function cookieSecret() {
  return process.env.WALLET_SESSION_COOKIE_SECRET?.trim() ||
    DEVELOPMENT_COOKIE_SECRET;
}

function signCookiePayload(payload: string) {
  return crypto
    .createHmac("sha256", cookieSecret())
    .update(payload)
    .digest("base64url");
}

function verifyCookiePayload(payload: string, signature: string) {
  const expected = Buffer.from(signCookiePayload(payload));
  const observed = Buffer.from(signature);
  return expected.length === observed.length &&
    crypto.timingSafeEqual(expected, observed);
}

function encodeChallengeCookie(challenge: WalletChallenge): string {
  const payload = Buffer.from(JSON.stringify(challenge), "utf8").toString("base64url");
  return `${CHALLENGE_VERSION}.${payload}.${signCookiePayload(payload)}`;
}

function decodeChallenge(value: string | null | undefined): WalletChallenge | undefined {
  if (!value) return undefined;
  const [version, payload, signature] = value.split(".");
  if (
    version !== CHALLENGE_VERSION ||
    !payload ||
    !signature ||
    !verifyCookiePayload(payload, signature)
  ) return undefined;

  try {
    const challenge = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as Partial<WalletChallenge>;
    const wallet = normalizeWallet(challenge.walletAddress);
    if (
      !wallet ||
      (challenge.family !== "evm" && challenge.family !== "stellar") ||
      !challenge.nonce ||
      !challenge.issuedAt ||
      !challenge.expiresAt ||
      !challenge.challengeBody ||
      typeof challenge.network !== "string"
    ) return undefined;
    return { ...challenge, walletAddress: wallet, origin: challenge.origin ?? "" } as WalletChallenge;
  } catch {
    return undefined;
  }
}

/**
 * Decide whether the API deployment is allowed to mint session cookies.
 * Defaults to enabled in non-production; in production the operator must
 * opt-in explicitly via `ALLOW_WALLET_SESSION_COOKIE=1`.
 */
export function isWalletSessionCookieAllowed(): boolean {
  if (process.env.NODE_ENV === "production") {
    return (
      process.env.ALLOW_WALLET_SESSION_COOKIE === "1" &&
      (process.env.WALLET_SESSION_COOKIE_SECRET?.trim().length ?? 0) >= 32
    );
  }
  if (process.env.ALLOW_WALLET_SESSION_COOKIE === "1") return true;
  return true;
}

/**
 * Authoritative server-side wallet resolution for the alert APIs. Reads
 * the HttpOnly cookie; rejects any user-supplied wallet address that does
 * not match the session wallet. Returns either `{ wallet }` for downstream
 * handlers, or `{ response }` which is a 401/403 NextResponse.
 */
export type WalletSessionResolution =
  | { wallet: string; response?: undefined }
  | { wallet?: undefined; response: NextResponse };

function forbidden(reason: "missing" | "mismatch"): NextResponse {
  if (reason === "missing") {
    return NextResponse.json(
      {
        error: "wallet_session_required",
        detail: "Connect your wallet on the client before calling alert APIs.",
      },
      { status: 401 },
    );
  }

  return NextResponse.json(
    {
      error: "wallet_session_mismatch",
      detail: "The supplied wallet does not match the active wallet session.",
    },
    { status: 403 },
  );
}

export function readWalletSessionCookie(request: Request | NextRequest): string | undefined {
  // Some test runners construct bare fetch Request objects without the
  // `cookies` helper, so we read from the header directly.
  const header = request.headers.get("cookie") ?? "";

  for (const piece of header.split(";")) {
    const [rawKey, ...rest] = piece.split("=");
    if (rawKey && rawKey.trim() === WALLET_SESSION_COOKIE) {
      // NextResponse percent-encodes cookie values. The signature is checked
      // after decoding, so this accepts nothing that was not signed.
      try {
        return decodeWalletCookie(decodeURIComponent(rest.join("=")));
      } catch {
        return undefined;
      }
    }
  }

  return undefined;
}

/** Read the raw (un-decoded) session cookie value for revocation purposes. */
export function readRawSessionCookieValue(request: Request | NextRequest): string | undefined {
  const header = request.headers.get("cookie") ?? "";
  for (const piece of header.split(";")) {
    const [rawKey, ...rest] = piece.split("=");
    if (rawKey && rawKey.trim() === WALLET_SESSION_COOKIE) {
      return rest.join("=");
    }
  }
  return undefined;
}

export async function readWalletSessionCookieAsync(
  request: Request | NextRequest,
): Promise<string | undefined> {
  const raw = readRawSessionCookieValue(request);
  if (!raw) return undefined;
  try {
    return await decodeWalletCookieAsync(decodeURIComponent(raw));
  } catch {
    return undefined;
  }
}

export function resolveWalletSession(
  request: Request | NextRequest,
  options: { suppliedWallet?: string | null } = {},
): WalletSessionResolution {
  const sessionWallet = readWalletSessionCookie(request);

  if (!sessionWallet) return { response: forbidden("missing") };
  if (options.suppliedWallet && normalizeWallet(options.suppliedWallet) !== sessionWallet) {
    return { response: forbidden("mismatch") };
  }

  return { wallet: sessionWallet };
}

export async function resolveWalletSessionAsync(
  request: Request | NextRequest,
  options: { suppliedWallet?: string | null } = {},
): Promise<WalletSessionResolution> {
  const sessionWallet = await readWalletSessionCookieAsync(request);

  if (!sessionWallet) return { response: forbidden("missing") };
  if (options.suppliedWallet && normalizeWallet(options.suppliedWallet) !== sessionWallet) {
    return { response: forbidden("mismatch") };
  }

  return { wallet: sessionWallet };
}

/**
 * Convenience for handlers that read a walletAddress query/body field
 * alongside a session. Returns a wallet if everything matches, else a
 * 403 response. Useful when the client still sends the wallet for
 * transparency but the server remains authoritative.
 */
export function resolveWalletSessionFromSupplied(
  request: Request | NextRequest,
  suppliedWallet: string | null | undefined,
): WalletSessionResolution {
  return resolveWalletSession(request, { suppliedWallet });
}

/**
 * Apply a wallet cookie to a NextResponse.
 */
export function applyWalletCookie(response: NextResponse, wallet: string) {
  response.cookies.set({
    name: WALLET_SESSION_COOKIE,
    value: encodeWalletCookie(wallet),
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: WALLET_SESSION_TTL_SECONDS,
  });

  return response;
}

export function clearWalletCookie(response: NextResponse) {
  response.cookies.set({
    name: WALLET_SESSION_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });

  return response;
}

// ---------------- Signature Challenge ----------------

const STELLAR_FALLBACK_PASSPHRASE = Networks.TESTNET;

/**
 * Issue a wallet-ownership challenge. The returned challenge ships to
 * the client (sans `challengeBody` for non-EVM callers, which we
 * separately encode) AND is bound to an HttpOnly cookie carrying the
 * nonce + family + walletAddress + issuedAt + expiresAt. Subsequent
 * claims must present a valid signature for the same nonce and family.
 *
 * Issue #36: the nonce is also registered in the server-side nonce
 * store (`__cryptaraNonceStore`) with a 5-minute TTL and origin/domain
 * binding so it cannot be replayed across origins or networks.
 */
export function mintWalletChallenge(input: {
  walletAddress: string;
  family: WalletFamily;
  network?: string;
  /** Request origin for cross-origin replay prevention (EVM only). */
  origin?: string;
}): WalletChallenge {
  const normalizedWallet = normalizeWallet(input.walletAddress);
  if (!normalizedWallet) throw new Error("wallet_address_required");
  // EVM nonces are arbitrary-length hex (16 raw bytes = 32 hex chars).
  // Stellar MEMO_TEXT is capped at 28 UTF-8 bytes, so we shrink the
  // nonce to 14 raw bytes (28 hex chars) on that path to stay inside
  // the envelope memo.
  const nonce = input.family === "stellar" ? rawHex(STELLAR_MEMO_NONCE_BYTES) : rawHex(NONCE_BYTE_LENGTH);
  const issuedAt = new Date();
  const expiresAt = new Date(issuedAt.getTime() + WALLET_CHALLENGE_TTL_SECONDS * 1000);
  const network = input.network ?? (input.family === "stellar" ? STELLAR_FALLBACK_PASSPHRASE : "");
  const origin = input.origin ?? "";

  let challengeBody: string;
  if (input.family === "evm") {
    challengeBody = [
      "Sign in to Cryptara",
      "",
      `Wallet: ${normalizedWallet}`,
      `Nonce: ${nonce}`,
      `Issued At: ${issuedAt.toISOString()}`,
      `Expires At: ${expiresAt.toISOString()}`,
      // Issue #36: embed origin so a signature cannot be replayed to a
      // different deployment or cross-site attacker's server.
      `Origin: ${origin}`,
    ].join("\n");
  } else {
    // SEP-10 lite: zero-amount self-payment with the nonce as MEMO_TEXT,
    // and a tight timebounds so the second of signing must fall inside
    // [issuedAt, expiresAt]. The wallet signs the resulting envelope
    // via `signTransaction`; the server parses the returned envelope
    // and verifies the signature against the claimed public key.
    const source = new Account(normalizedWallet, "0");
    const builder = new TransactionBuilder(source, {
      fee: "100",
      networkPassphrase: network,
      memo: new Memo(MemoText, nonce),
      timebounds: {
        minTime: Math.floor(issuedAt.getTime() / 1000),
        maxTime: Math.floor(expiresAt.getTime() / 1000),
      },
    });
    builder.addOperation(
      // SEP-10 §"Challenge Transaction" canonical challenge uses
      // `manageData` (zero-value, no balance transfer) instead of a
      // payment. The nonce lives in MEMO_TEXT for server-side lookup
      // via `tx.memo.value`. The operation nickname "auth" lines up
      // with the SEP-10 wallet-auth vocabulary.
      Operation.manageData({
        name: "auth",
        value: "Cryptara wallet auth",
      }),
    );
    const tx = builder.build();
    challengeBody = tx.toEnvelope().toXDR("base64");
  }

  const challenge: WalletChallenge = {
    nonce,
    family: input.family,
    walletAddress: normalizedWallet,
    issuedAt: issuedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    challengeBody,
    network,
    origin,
  };

  // Issue #36: register the nonce server-side for atomic consume on verify.
  registerNonce(nonce, {
    expiresAt: expiresAt.getTime(),
    walletAddress: normalizedWallet,
    family: input.family,
    network,
    origin,
  });

  return challenge;
}

/**
 * Verify a claimed challenge signature against the supplied public
 * address. Returns `{ ok: false, error: <code> }` on any mismatch so the
 * caller can surface a typed response without leaking signature bytes.
 *
 * Issue #36: the nonce is atomically consumed from the server-side store
 * before any cryptographic verification. If the nonce is absent (already
 * consumed or expired) the call fails immediately with `nonce_already_used`.
 * This prevents capture-and-replay of a valid signature.
 *
 * Returns a Promise because viem's `verifyMessage` is itself async;
 * callers must `await` the result.
 */
export async function verifyWalletChallenge(input: {
  challenge: WalletChallenge;
  walletAddress: string;
  family: WalletFamily;
  signature?: string;
  signedTxXdr?: string;
  network?: string;
  /** Origin the request was submitted from — must match the challenge origin. */
  origin?: string;
}): Promise<WalletChallengeVerifyResult> {
  const claimWallet = normalizeWallet(input.walletAddress);
  if (!claimWallet) return { ok: false, error: "wallet_missing" };
  if (claimWallet !== input.challenge.walletAddress) return { ok: false, error: "wallet_mismatch" };
  if (input.challenge.family !== input.family) return { ok: false, error: "family_mismatch" };

  // Treat a malformed expiresAt (garbage / NaN) as already-expired
  // so a tampered cookie cannot bypass the freshness gate.
  const expiresAt = Date.parse(input.challenge.expiresAt);
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
    return { ok: false, error: "challenge_expired" };
  }

  const network = input.network || input.challenge.network || (input.family === "stellar" ? STELLAR_FALLBACK_PASSPHRASE : "");

  // Issue #36 & #233: atomic nonce consume — fails if already used or expired.
  const consumed = await getWalletSessionStore().consumeNonce(
    input.challenge.nonce,
    claimWallet,
    input.family,
    network,
  );
  if (!consumed) {
    return { ok: false, error: "nonce_already_used" };
  }

  // Issue #36: enforce origin binding for EVM challenges so a signature
  // issued for one deployment cannot be replayed against another.
  if (input.family === "evm" && consumed.origin) {
    const requestOrigin = input.origin ?? "";
    if (requestOrigin !== consumed.origin) {
      return { ok: false, error: "origin_mismatch" };
    }
  }

  if (input.family === "evm") {
    if (!input.signature) return { ok: false, error: "signature_missing" };
    try {
      // viem's `verifyMessage` returns a Promise<boolean>; await it so the
      // success/failure branch is the actual cryptographic result, not the
      // Promise object that is always truthy.
      const valid = await verifyMessage({
        address: claimWallet as `0x${string}`,
        message: input.challenge.challengeBody,
        signature: input.signature as `0x${string}`,
      });

      return valid ? { ok: true } : { ok: false, error: "evm_signature_invalid" };
    } catch (error) {
      return { ok: false, error: `evm_verify_failed:${errorMessage(error)}` };
    }
  }

  // Stellar: SEP-10 lite envelope signed with the wallet's source
  // account. TransactionBuilder.fromXDR is the supported static API in
  // @stellar/stellar-sdk v16 (no Transaction.fromXDR). The returned
  // `source` is an Account for non-muxed sources, whose `accountId()`
  // returns the StrKey-encoded address.
  if (!input.signedTxXdr) return { ok: false, error: "signed_tx_missing" };

  // Issue #36: enforce network passphrase binding so a Stellar signature
  // produced on testnet cannot be replayed on mainnet (or vice versa).
  if (consumed.network && network !== consumed.network) {
    return { ok: false, error: "network_passphrase_mismatch" };
  }

  try {
    // TransactionBuilder.fromXDR returns a Transaction OR a
    // FeeBumpTransaction (the latter has no `.memo`); we reject FeeBump
    // envelopes explicitly so the failure code is honest.
    const parsed = TransactionBuilder.fromXDR(input.signedTxXdr, network);
    if (!(parsed instanceof Transaction)) {
      return { ok: false, error: "stellar_fee_bump_unsupported" };
    }
    const tx = parsed;

    const memo = tx.memo;
    if (!memo || memo.type !== MemoText) return { ok: false, error: "stellar_memo_wrong_type" };
    // MemoText.value may be a Buffer (deserialized off the wire) or a
    // string (in-freshly-built envelopes). Normalize to UTF-8 string
    // before comparison so the nonce match survives both shapes.
    const memoValue =
      typeof memo.value === "string"
        ? memo.value
        : memo.value instanceof Uint8Array
          ? Buffer.from(memo.value).toString("utf-8")
          : "";
    if (memoValue !== input.challenge.nonce) return { ok: false, error: "stellar_memo_mismatch" };

    // Defense in depth: the wallet also refuses to sign past the
    // envelope's maxTime, but the server checks the same bound so a
    // tampered cookie cannot bypass expiry.
    if (tx.timeBounds && typeof tx.timeBounds.maxTime === "number" && tx.timeBounds.maxTime < Math.floor(Date.now() / 1000)) {
      return { ok: false, error: "stellar_timebound_expired" };
    }

    // The proof of ownership is the cryptographic signature: ed25519
    // `Keypair.verify(txHash, sig)` succeeds ONLY when the holder of
    // `claimWallet`'s private key signed the message. There is no
    // path by which an attacker can produce a valid signature against
    // `claimWallet`'s pubkey without owning its secret. The signature
    // base `tx.hash()` includes the source account, the memo, time
    // bounds, and operations, so cross-checks against `tx.memo.value`
    // (above) and `tx.timeBounds.maxTime` (above) are the actual
    // envelope-level guards.
    const txHash = tx.hash();
    const keyPair = Keypair.fromPublicKey(claimWallet);
    const decorations = tx.signatures;
    const valid = decorations.some((sig) => {
      try {
        const rawSignature = sig.signature as unknown;
        const signature =
          typeof rawSignature === "function"
            ? (rawSignature as () => Uint8Array)()
            : rawSignature instanceof Uint8Array
              ? rawSignature
              : rawSignature && typeof rawSignature === "object" && "value" in rawSignature
                ? (rawSignature as { value: Uint8Array }).value
                : undefined;
        if (!signature) return false;
        return keyPair.verify(Buffer.from(txHash), Buffer.from(signature));
      } catch {
        return false;
      }
    });

    return valid ? { ok: true } : { ok: false, error: "stellar_signature_invalid" };
  } catch (error) {
    return { ok: false, error: `stellar_parse_failed:${errorMessage(error)}` };
  }
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function readChallengeCookie(request: Request | NextRequest): WalletChallenge | undefined {
  const header = request.headers.get("cookie") ?? "";

  for (const piece of header.split(";")) {
    const [rawKey, ...rest] = piece.split("=");

    if (rawKey && rawKey.trim() === WALLET_CHALLENGE_COOKIE) {
      return decodeChallenge(rest.join("="));
    }
  }

  return undefined;
}

export function applyChallengeCookie(response: NextResponse, challenge: WalletChallenge) {
  response.cookies.set({
    name: WALLET_CHALLENGE_COOKIE,
    value: encodeChallengeCookie(challenge),
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: WALLET_CHALLENGE_TTL_SECONDS,
  });

  return response;
}

export function clearChallengeCookie(response: NextResponse) {
  response.cookies.set({
    name: WALLET_CHALLENGE_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });

  return response;
}
