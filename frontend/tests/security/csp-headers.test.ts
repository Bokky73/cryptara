import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const EXPECTED_CONNECT_SRC = [
  "https://soroban-testnet.stellar.org",
  "https://horizon-testnet.stellar.org",
  "https://horizon.stellar.org",
  "https://mainnet.sorobanrpc.com",
  "https://arb1.arbitrum.io",
  "https://mainnet.optimism.io",
  "https://polygon-rpc.com",
  "https://rpc.sepolia.org",
];

function parseDirectives(header: string): Record<string, string> {
  return header.split(";").reduce<Record<string, string>>((acc, part) => {
    const trimmed = part.trim();
    if (!trimmed) return acc;
    const [name, ...values] = trimmed.split(/\s+/);
    acc[name] = values.join(" ");
    return acc;
  }, {});
}

async function loadMiddleware() {
  vi.resetModules();
  const mod = await import("../../src/middleware");
  return mod.middleware;
}

describe("CSP headers", () => {
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
  });

  it("permits all supported Stellar and EVM L2 RPC origins in connect-src (production)", async () => {
    process.env.NODE_ENV = "production";
    const middleware = await loadMiddleware();
    const response = middleware(new NextRequest("https://example.com/"));
    const csp = response.headers.get("Content-Security-Policy") ?? "";
    const directives = parseDirectives(csp);

    for (const origin of EXPECTED_CONNECT_SRC) {
      expect(directives["connect-src"]).toContain(origin);
    }
  });

  it("uses a per-request nonce in production script-src without 'unsafe-inline'", async () => {
    process.env.NODE_ENV = "production";
    const middleware = await loadMiddleware();

    const first = middleware(new NextRequest("https://example.com/"));
    const second = middleware(new NextRequest("https://example.com/"));

    const firstNonce = first.headers.get("x-nonce");
    const secondNonce = second.headers.get("x-nonce");

    expect(firstNonce).toBeTruthy();
    expect(secondNonce).toBeTruthy();
    expect(firstNonce).not.toBe(secondNonce);

    const directives = parseDirectives(
      first.headers.get("Content-Security-Policy") ?? ""
    );
    expect(directives["script-src"]).toContain(`'nonce-${firstNonce}'`);
    expect(directives["script-src"]).not.toContain("'unsafe-inline'");
  });

  it("keeps a working development script-src configuration", async () => {
    process.env.NODE_ENV = "development";
    const middleware = await loadMiddleware();
    const response = middleware(new NextRequest("https://example.com/"));
    const nonce = response.headers.get("x-nonce");
    const directives = parseDirectives(
      response.headers.get("Content-Security-Policy") ?? ""
    );

    expect(nonce).toBeTruthy();
    expect(directives["script-src"]).toContain(`'nonce-${nonce}'`);
    expect(directives["script-src"]).toContain("'unsafe-eval'");
  });
});
