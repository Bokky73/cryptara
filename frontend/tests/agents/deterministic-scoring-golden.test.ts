import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
vi.mock("server-only", () => ({}));
import { runOnchainAgent } from "@/server/agents/onchain";
import { runDecisionAgent } from "@/server/agents/decision";
import { buildAgentResult } from "@/server/agents/shared";
import { normalizeJson } from "@/lib/snapshots/canonicalJson";
import type { AgentResult } from "@/server/types";

const NOW = new Date("2026-07-06T12:00:00.000Z");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

// ---------------------------------------------------------------------------
// Fixtures (no network, no LLM, fixed clock)
// ---------------------------------------------------------------------------

function cleanSecurity(overrides: Record<string, unknown> = {}) {
  return {
    is_honeypot: "0", cannot_sell_all: "0", is_blacklisted: "0", trading_cooldown: "0",
    owner_change_balance: "0", is_mintable: "0", transfer_pausable: "0", is_proxy: "0", hidden_owner: "0",
    buy_tax: "0", sell_tax: "0",
    creator_address: "0x9999999999999999999999999999999999999999",
    owner_address: "0x9999999999999999999999999999999999999999",
    creator_percent: "0.10", owner_percent: "0.10",
    holders: [
      { address: "0x1000000000000000000000000000000000000001", percent: "0.08", is_contract: "0", is_locked: "0" },
      { address: "0x1000000000000000000000000000000000000002", percent: "0.06", is_contract: "0", is_locked: "0" },
    ],
    lp_holders: [{ address: "0x000000000000000000000000000000000000dEaD", percent: "0.95", is_contract: "1", is_locked: "1" }],
    ...overrides,
  };
}

function pair(overrides: Record<string, unknown> = {}) {
  return {
    chainId: "base", dexId: "uniswap", url: "https://dexscreener.com/base/fixture",
    pairAddress: "0x4444444444444444444444444444444444444444",
    liquidity: { usd: 1_250_000 }, volume: { h24: 175_000 }, priceChange: { h24: 2.4 },
    fdv: 12_000_000, marketCap: 10_000_000, pairCreatedAt: NOW.getTime() - 120 * 86_400_000,
    ...overrides,
  };
}

const creatorOk = async () => ({
  creatorAddress: "0x9999999999999999999999999999999999999999",
  ownerAddress: "0x9999999999999999999999999999999999999999",
  creatorPercent: 10, ownerPercent: 10, dexTransferCount: 0, dexTransferValueUsd: 0, checked: true,
});

const evmInput = { chain: "base", contractAddress: "0x3333333333333333333333333333333333333333" };

function onchain(security: Record<string, unknown>, p: Record<string, unknown> = {}) {
  return runOnchainAgent(evmInput, {
    fetchSecurity: async () => security as never,
    fetchPairs: async () => [pair(p)] as never,
    fetchCreatorActivity: creatorOk as never,
  });
}

function agent(
  name: AgentResult["agent"],
  riskScore: number,
  opts: Partial<Pick<AgentResult, "findings" | "recommendedAction" | "confidence" | "blockingReasons">> & { available?: boolean } = {},
): AgentResult {
  const available = opts.available !== false;
  return buildAgentResult({
    agent: name,
    score: riskScore,
    verdict: `${name} fixture`,
    summary: `${name} fixture summary`,
    findings: opts.findings ?? [],
    sources: [{ label: `${name} fixture source`, status: available ? "connected" : "unavailable", checkedAt: NOW.toISOString(), reliability: available ? 0.85 : 0.1 }],
    confidence: opts.confidence ?? (available ? 0.78 : 0.18),
    recommendedAction: opts.recommendedAction ?? (riskScore >= 75 ? "avoid" : riskScore >= 50 ? "manual_review" : "hold"),
    blockingReasons: opts.blockingReasons,
    missingData: available ? undefined : [{ field: `${name} source`, reason: "Provider timed out.", impact: "high", requiredFor: "coverage" }],
  });
}

const stellarBlueChip = () => [
  agent("onchain", 12, { findings: [{ label: "Issuer controls", severity: "low", detail: "Issuer is locked; no clawback." }] }),
  agent("news", 14),
  agent("social", 16),
];
const stellarClawback = () => [
  agent("onchain", 88, {
    findings: [{ label: "Clawback enabled", severity: "critical", detail: "Issuer can claw back balances." }],
    blockingReasons: ["Critical finding: Clawback enabled"],
  }),
  agent("news", 14),
  agent("social", 16),
];

function canonicalHash(result: AgentResult): string {
  // createdAt and generated timestamps are excluded; everything else must be reproducible.
  const { createdAt: _c, ...rest } = result;
  void _c;
  const json = JSON.stringify(normalizeJson(JSON.parse(JSON.stringify(rest, (k, v) => (k === "createdAt" || k === "checkedAt" ? undefined : v)))));
  return createHash("sha256").update(json).digest("hex");
}

const LOW = new Set(["hold", "watch"]);
const summary = (r: AgentResult) => ({
  score: r.riskScore,
  confidence: Number(r.confidence.toFixed(4)),
  action: r.recommendedAction,
  level: r.riskLevel,
});

// ---------------------------------------------------------------------------
// Golden verdicts
// ---------------------------------------------------------------------------

describe("deterministic scoring golden fixtures", () => {
  it("high-safety EVM blue chip resolves to a non-blocking verdict", async () => {
    const onchainResult = await onchain(cleanSecurity());
    const decision = runDecisionAgent({ results: [onchainResult], context: { mode: "token_scan", establishedAsset: true } });
    expect(summary(onchainResult)).toMatchInlineSnapshot(`
      {
        "action": "hold",
        "confidence": 0.64,
        "level": "low",
        "score": 16,
      }
    `);
    expect(summary(decision)).toMatchInlineSnapshot(`
      {
        "action": "watch",
        "confidence": 0.6073,
        "level": "low",
        "score": 16,
      }
    `);
    expect(LOW.has(decision.recommendedAction)).toBe(true);
  });

  it("high-safety Stellar asset resolves to a non-blocking verdict", () => {
    const decision = runDecisionAgent({ results: stellarBlueChip(), context: { mode: "token_scan", establishedAsset: true } });
    expect(summary(decision)).toMatchInlineSnapshot(`
      {
        "action": "watch",
        "confidence": 0.8394,
        "level": "low",
        "score": 12,
      }
    `);
    expect(LOW.has(decision.recommendedAction)).toBe(true);
  });

  it("honeypot is blocked", async () => {
    const o = await onchain(cleanSecurity({ is_honeypot: "1", cannot_sell_all: "1" }));
    const decision = runDecisionAgent({ results: [o] });
    expect(summary(decision)).toMatchInlineSnapshot(`
      {
        "action": "avoid",
        "confidence": 0.6773,
        "level": "critical",
        "score": 82,
      }
    `);
    expect(decision.recommendedAction).toBe("avoid");
    expect(o.riskScore).toBeGreaterThanOrEqual(75);
  });

  it("thin-liquidity rug token is never allowed", async () => {
    const o = await onchain(
      cleanSecurity({ lp_holders: [{ address: "0x5555555555555555555555555555555555555555", percent: "0.10", is_contract: "0", is_locked: "0" }] }),
      { liquidity: { usd: 12_000 }, volume: { h24: 8_000 }, fdv: 4_000_000, pairCreatedAt: NOW.getTime() - 86_400_000 },
    );
    const decision = runDecisionAgent({ results: [o] });
    expect(summary(decision)).toMatchInlineSnapshot(`
      {
        "action": "manual_review",
        "confidence": 0.6773,
        "level": "high",
        "score": 52,
      }
    `);
    expect(["manual_review", "avoid"]).toContain(decision.recommendedAction);
  });

  it("clawback-enabled Stellar asset is blocked despite benign news and social", () => {
    const decision = runDecisionAgent({ results: stellarClawback() });
    expect(summary(decision)).toMatchInlineSnapshot(`
      {
        "action": "avoid",
        "confidence": 0.6845,
        "level": "critical",
        "score": 75,
      }
    `);
    expect(["avoid", "manual_review"]).toContain(decision.recommendedAction);
    expect(decision.riskScore).toBeGreaterThanOrEqual(50);
  });
});

// ---------------------------------------------------------------------------
// Degraded providers: honesty invariants
// ---------------------------------------------------------------------------

describe("degraded-provider honesty", () => {
  const healthy = () => [agent("onchain", 12), agent("news", 14), agent("social", 16)];
  const outages = (n: number) =>
    healthy().map((r, i) => (i < n ? agent(r.agent, 12, { available: false }) : r));

  it("confidence never rises and missing-data warnings appear as providers drop", () => {
    const runs = [0, 1, 2, 3].map((n) => runDecisionAgent({ results: outages(n) }));
    for (let i = 1; i < runs.length; i++) {
      expect(runs[i].confidence).toBeLessThanOrEqual(runs[i - 1].confidence);
    }
    expect(runs[3].confidence).toBeLessThan(runs[0].confidence);
    expect(runs[0].missingData.length).toBeLessThan(runs[1].missingData.length);
    for (const r of runs.slice(1)) expect(r.missingData.length).toBeGreaterThan(0);
    expect(runs.map(summary)).toMatchInlineSnapshot(`
      [
        {
          "action": "watch",
          "confidence": 0.8394,
          "level": "low",
          "score": 13,
        },
        {
          "action": "watch",
          "confidence": 0.64,
          "level": "low",
          "score": 13,
        },
        {
          "action": "manual_review",
          "confidence": 0.5315,
          "level": "high",
          "score": 66,
        },
        {
          "action": "manual_review",
          "confidence": 0.28,
          "level": "high",
          "score": 72,
        },
      ]
    `);
  });

  it("an outage never makes risk look lower or the action more permissive than the healthy baseline", () => {
    const rank = ["hold", "watch", "reduce_exposure", "manual_review", "avoid"];
    const base = runDecisionAgent({ results: healthy() });
    for (const n of [1, 2, 3]) {
      const d = runDecisionAgent({ results: outages(n) });
      expect(d.riskScore).toBeGreaterThanOrEqual(base.riskScore);
      expect(d.confidence).toBeLessThan(base.confidence);
      expect(rank.indexOf(d.recommendedAction)).toBeGreaterThanOrEqual(rank.indexOf(base.recommendedAction));
    }
    const total = runDecisionAgent({ results: outages(3) });
    expect(LOW.has(total.recommendedAction)).toBe(false);
    expect(total.riskLevel).not.toBe("low");
  });

  it("losing the provider that carried the critical finding cannot clear the block", () => {
    const blocked = runDecisionAgent({ results: stellarClawback() });
    const degraded = runDecisionAgent({
      results: [agent("onchain", 88, { available: false, findings: stellarClawback()[0].findings }), agent("news", 14), agent("social", 16)],
    });
    expect(["avoid", "manual_review"]).toContain(blocked.recommendedAction);
    expect(["avoid", "manual_review"]).toContain(degraded.recommendedAction);
  });

  it("no results at all demands manual review", () => {
    const d = runDecisionAgent({ results: [] });
    expect(d.recommendedAction).toBe("manual_review");
    expect(d.missingData.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Numeric hygiene, weights and reproducibility
// ---------------------------------------------------------------------------

describe("weights, numeric hygiene and reproducibility", () => {
  it("weights sum to ~1 and every contribution is finite", () => {
    const d = runDecisionAgent({ results: [agent("onchain", 40), agent("news", 30), agent("social", 20), agent("portfolio", 50)], context: { mode: "holding_review", userAlreadyOwnsToken: true, holdingAllocationPercent: 10 } });
    const w = d.rawSignals?.weightedScore as { details: Array<{ weight: number; contribution: number; score: number }> };
    expect(w.details.length).toBeGreaterThan(0);
    const total = w.details.reduce((s, x) => s + x.weight, 0);
    expect(total).toBeGreaterThan(0.99);
    expect(total).toBeLessThan(1.01);
    for (const x of w.details) {
      expect(Number.isFinite(x.weight)).toBe(true);
      expect(Number.isFinite(x.contribution)).toBe(true);
      expect(x.weight).toBeGreaterThan(0);
    }
  });

  it("never emits NaN/Infinity and keeps score and confidence in range", () => {
    const sets = [stellarBlueChip(), stellarClawback(), [], [agent("onchain", 0, { available: false })], [agent("onchain", 100), agent("news", 100), agent("social", 100)]];
    for (const results of sets) {
      const d = runDecisionAgent({ results });
      expect(Number.isFinite(d.riskScore)).toBe(true);
      expect(d.riskScore).toBeGreaterThanOrEqual(0);
      expect(d.riskScore).toBeLessThanOrEqual(100);
      expect(d.confidence).toBeGreaterThanOrEqual(0);
      expect(d.confidence).toBeLessThanOrEqual(1);
      expect(JSON.stringify(d)).not.toMatch(/NaN|Infinity/);
    }
  });

  it("is input-order independent for score and action", () => {
    const a = runDecisionAgent({ results: stellarBlueChip() });
    const b = runDecisionAgent({ results: [...stellarBlueChip()].reverse() });
    expect(summary(a)).toEqual(summary(b));
  });

  it("repeated runs give identical scores and identical canonical SHA-256", async () => {
    const run = async () => {
      const o = await onchain(cleanSecurity({ is_honeypot: "1", cannot_sell_all: "1" }));
      return { onchain: o, decision: runDecisionAgent({ results: [o, ...stellarBlueChip().slice(1)] }) };
    };
    const [r1, r2] = [await run(), await run()];
    expect(r1.decision.riskScore).toBe(r2.decision.riskScore);
    expect(r1.onchain.riskScore).toBe(r2.onchain.riskScore);
    expect(canonicalHash(r1.decision)).toBe(canonicalHash(r2.decision));
    expect(canonicalHash(r1.onchain)).toBe(canonicalHash(r2.onchain));
    expect(canonicalHash(r1.decision)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the canonical hash changes when a score changes (drift detector)", () => {
    const a = runDecisionAgent({ results: stellarBlueChip() });
    const drifted = runDecisionAgent({ results: [agent("onchain", 13), agent("news", 14), agent("social", 16)] });
    expect(canonicalHash(a)).not.toBe(canonicalHash(drifted));
  });
});
