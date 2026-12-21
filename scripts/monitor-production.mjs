import { pathToFileURL } from "node:url";

const RUNBOOK_URL = process.env.MONITOR_RUNBOOK_URL || "https://github.com/Bokky73/cryptara/blob/main/docs/RUNBOOKS.md";

/** Posts a Slack/Discord-compatible JSON alert. Never throws: alerting must not mask the real failure. */
export async function sendWebhookAlert({ webhookUrl, severity, message, baseUrl, fetchImpl = fetch }) {
  if (!webhookUrl) return false;
  const text = `[${severity.toUpperCase()}] Cryptara production monitor: ${message} (${baseUrl}) Runbook: ${RUNBOOK_URL}`;
  try {
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, content: text, severity, message, baseUrl, runbook: RUNBOOK_URL, timestamp: new Date().toISOString() }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function runMonitor({
  baseUrl = process.env.MONITOR_BASE_URL || process.env.SMOKE_BASE_URL,
  webhookUrl = process.env.MONITOR_WEBHOOK_URL,
  fetchImpl = fetch,
} = {}) {
  try {
    await checkHealth(baseUrl, fetchImpl);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    await sendWebhookAlert({ webhookUrl, severity: /CRITICAL/.test(message) ? "critical" : "high", message, baseUrl, fetchImpl });
    return 1;
  }
}

async function checkHealth(baseUrl, fetchImpl) {
if (!baseUrl) {
  throw new Error("monitor-production: set MONITOR_BASE_URL or SMOKE_BASE_URL to the deployed app URL");
}

const response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/api/health`, {
  method: "GET",
  headers: { Accept: "application/json" },
});

if (!response.ok) {
  throw new Error(`monitor-production: health endpoint failed with HTTP ${response.status}`);
}

const body = await response.json();
const metrics = body.metrics ?? {};
const alerts = body.alerts?.status ?? {};
const triggeredAlerts = Object.entries(alerts)
  .filter(([, active]) => active === true)
  .map(([name]) => name);
const providerCircuits = Array.isArray(body.providerCircuits) ? body.providerCircuits : [];
const openCircuits = providerCircuits.filter((circuit) => circuit.state === "open");

console.log("monitor-production: first 24 hours signal snapshot");
console.log(`monitor-production: provider failure rate ${metrics.providerFailureRate ?? 0}%`);
console.log(`monitor-production: manual review rate ${metrics.manualReviewRate ?? 0}%`);
console.log(`monitor-production: decision error alert ${alerts.decisionErrorRateHigh === true}`);
console.log(`monitor-production: execution confirm failure alert ${alerts.executionConfirmFailureHigh === true}`);
console.log(`monitor-production: sample size ${JSON.stringify(metrics.sampleSize ?? {})}`);
console.log(`monitor-production: provider circuits ${providerCircuits.length}, open ${openCircuits.length}`);

if (body.mockFallbacksEnabled !== false || body.liveModeUsesMockData !== false) {
  throw new Error("monitor-production: production health reports mock fallback usage");
}

if (triggeredAlerts.length > 0) {
  throw new Error(`monitor-production: alert thresholds triggered: ${triggeredAlerts.join(", ")}`);
}

if (providerCircuits.length > 0 && openCircuits.length === providerCircuits.length) {
  throw new Error("monitor-production: every tracked provider circuit is open");
}

const serializedHealth = JSON.stringify({ providerCircuits, providerHealth: body.productionHealth?.providerHealth });
if (/https?:\/\/[^/@\s]+@|[?&](?:token|key|api_key|secret)=|\bG[A-Z2-7]{55}\b|\b0x[a-fA-F0-9]{40}\b/.test(serializedHealth)) {
  throw new Error("monitor-production: provider health leaked credentials or wallet identifiers");
}

let criticalBurn = false;
const criticalIds = [];
if (body.slos) {
  for (const slo of body.slos) {
    if (slo.insufficientData) continue;
    if (slo.burnRateShort > 10 || slo.burnRateLong > 10) {
      console.error(`monitor-production: CRITICAL burn rate for ${slo.id}`);
      criticalBurn = true;
      criticalIds.push(slo.id);
    } else if (slo.burnRateShort > 2 || slo.burnRateLong > 2) {
      console.warn(`monitor-production: WARNING burn rate for ${slo.id}`);
    }
  }
}

if (criticalBurn) {
  throw new Error(`monitor-production: CRITICAL SLO burn rate for ${criticalIds.join(", ")}`);
}

console.log("monitor-production: ok");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runMonitor());
}
