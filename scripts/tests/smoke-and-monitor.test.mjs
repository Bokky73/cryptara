import assert from "node:assert/strict";
import { runSmoke } from "../smoke-api.mjs";
import { runMonitor, sendWebhookAlert } from "../monitor-production.mjs";

const GOOD_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "content-security-policy": "default-src 'self'",
};

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function smokeFetch({ headers = GOOD_HEADERS, killSwitchStatus = 401 } = {}) {
  return async (url, init = {}) => {
    const { pathname } = new URL(url);
    const now = Date.now();
    switch (pathname) {
      case "/":
        return new Response("<html></html>", { status: 200, headers });
      case "/api/health":
        return json({ ok: true, agentReadiness: {}, mockFallbacksEnabled: false, storage: { schema: { tables: ["agent_runs"] } } }, 200, headers);
      case "/api/agents/portfolio":
        return json({ agent: "portfolio", recommendedAction: "hold", dataQuality: {} });
      case "/api/agents/onchain":
        return json({ error: "invalid" }, 400);
      case "/api/agents/news":
        return json({ agent: "news", confidence: 0.4 });
      case "/api/agents/social":
        return json({ agent: "social", rawSignals: { providerDataAvailable: false } });
      case "/api/agents/decision":
        return json({ agent: "decision", recommendedAction: "manual_review" });
      case "/api/execute/prepare":
        return json({ requiresApproval: false, policy: { autoExecute: false }, audit: { serverCanSign: false } });
      case "/api/scan/token":
        return json({ dataQuality: { mode: "unavailable", mockSources: 0 } });
      case "/api/x402/deep-scan":
        return json({}, 402, { "payment-required": "x" });
      case "/api/x402/terms":
        return json({ priceUsd: "0.05", network: "base", asset: "USDC", payTo: "0xabc", available: true });
      case "/api/wallet-session/nonce":
        return json({ nonce: "n".repeat(32), family: "evm", issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 300_000).toISOString() });
      case "/api/auto-mode/kill-switch":
        return json({ error: "unauthorized" }, killSwitchStatus);
      default:
        return json({}, 404);
    }
  };
}

const silent = (fn) => async () => {
  const { log, error, warn } = console;
  console.log = console.error = console.warn = () => {};
  try { return await fn(); } finally { Object.assign(console, { log, error, warn }); }
};

const tests = {
  "smoke passes with all headers and endpoints healthy": async () => {
    await runSmoke({ baseUrl: "http://x", fetchImpl: smokeFetch() });
  },
  "smoke fails when HSTS header is missing": async () => {
    const { "strict-transport-security": _omit, ...headers } = GOOD_HEADERS;
    await assert.rejects(runSmoke({ baseUrl: "http://x", fetchImpl: smokeFetch({ headers }) }), /strict-transport-security/);
  },
  "smoke fails when CSP is missing": async () => {
    const { "content-security-policy": _omit, ...headers } = GOOD_HEADERS;
    await assert.rejects(runSmoke({ baseUrl: "http://x", fetchImpl: smokeFetch({ headers }) }), /content-security-policy/);
  },
  "smoke fails when kill-switch accepts anonymous callers": async () => {
    await assert.rejects(runSmoke({ baseUrl: "http://x", fetchImpl: smokeFetch({ killSwitchStatus: 200 }) }), /kill-switch.*expected 401/);
  },
  "monitor returns 0 on healthy response without alerting": async () => {
    let webhookCalls = 0;
    const fetchImpl = async (url) => {
      if (String(url).includes("hooks.test")) { webhookCalls += 1; return new Response("ok"); }
      return json({ ok: true, mockFallbacksEnabled: false, liveModeUsesMockData: false });
    };
    assert.equal(await runMonitor({ baseUrl: "http://x", webhookUrl: "http://hooks.test/a", fetchImpl }), 0);
    assert.equal(webhookCalls, 0);
  },
  "monitor returns 1 and dispatches webhook with severity and runbook on failure": async () => {
    const sent = [];
    const fetchImpl = async (url, init) => {
      if (String(url).includes("hooks.test")) { sent.push(JSON.parse(init.body)); return new Response("ok"); }
      return json({ ok: false }, 500);
    };
    assert.equal(await runMonitor({ baseUrl: "http://x", webhookUrl: "http://hooks.test/a", fetchImpl }), 1);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].severity);
    assert.match(sent[0].runbook, /RUNBOOKS\.md/);
  },
  "monitor marks SLO burn as critical": async () => {
    const sent = [];
    const fetchImpl = async (url, init) => {
      if (String(url).includes("hooks.test")) { sent.push(JSON.parse(init.body)); return new Response("ok"); }
      return json({ ok: true, mockFallbacksEnabled: false, liveModeUsesMockData: false, slos: [{ id: "api", burnRateShort: 20, burnRateLong: 1 }] });
    };
    assert.equal(await runMonitor({ baseUrl: "http://x", webhookUrl: "http://hooks.test/a", fetchImpl }), 1);
    assert.equal(sent[0].severity, "critical");
  },
  "webhook alert is a no-op without a URL and never throws": async () => {
    assert.equal(await sendWebhookAlert({ severity: "high", message: "m", baseUrl: "b" }), false);
    const failing = async () => { throw new Error("network"); };
    assert.equal(await sendWebhookAlert({ webhookUrl: "http://h", severity: "high", message: "m", baseUrl: "b", fetchImpl: failing }), false);
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try {
    await silent(fn)();
    console.log(`ok - ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`not ok - ${name}\n  ${error.message}`);
  }
}
process.exit(failed ? 1 : 0);
