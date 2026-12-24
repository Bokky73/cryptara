import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const isDev = process.env.NODE_ENV !== "production";

const connectSrc = [
  "'self'",
  "https://soroban-testnet.stellar.org",
  "https://horizon-testnet.stellar.org",
  "https://horizon.stellar.org",
  "https://mainnet.sorobanrpc.com",
  "https://arb1.arbitrum.io",
  "https://mainnet.optimism.io",
  "https://polygon-rpc.com",
  "https://rpc.sepolia.org",
  "https://api.web3modal.org",
  "wss://soroban-testnet.stellar.org",
  "wss://horizon-testnet.stellar.org",
  "wss://horizon.stellar.org",
  "wss://mainnet.sorobanrpc.com",
];

export function middleware(request: NextRequest) {
  const nonce = crypto.randomUUID();

  const scriptSrc = isDev
    ? ["'self'", `'nonce-${nonce}'`, "'unsafe-inline'", "'unsafe-eval'"]
    : ["'self'", `'nonce-${nonce}'`];

  const csp = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSrc.join(" ")}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  response.headers.set("Content-Security-Policy", csp);
  response.headers.set("x-nonce", nonce);

  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!api|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
