import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

import {
  assertSafeOutboundUrl,
  assertSafeOutboundUrlAsync,
} from "@/server/security/urlSafety";
import {
  sendAlertHttpRequest,
  withTransportOverride,
} from "@/server/observability/delivery/http";
import { deliverSlackAlert } from "@/server/observability/delivery/slack";
import { deliverPagerDutyAlert } from "@/server/observability/delivery/pagerduty";
import { deliverDiscordAlert } from "@/server/observability/delivery/discord";
import { deliverEmailAlert } from "@/server/observability/delivery/email";
import {
  assertChannelCircuitClosed,
  getChannelCircuitState,
  recordChannelFailure,
  recordChannelSuccess,
  resetChannelCircuits,
} from "@/server/observability/delivery/circuitBreaker";
import { deliverAlertToChannel } from "@/server/observability/alertDeliveries";
import { PUT as putPreferences } from "@/app/api/alerts/preferences/route";
import {
  WALLET_SESSION_COOKIE,
  encodeWalletCookie,
} from "@/server/security/walletSession";

const samplePayload = {
  severity: "critical" as const,
  summary: "Rug pull risk detected",
  triggerType: "critical_risk" as const,
  observationKey: "risk_score",
  beforeValue: 20,
  afterValue: 92,
  walletHint: "0x1234…abcd",
  sourceLabels: ["On-chain"],
  evidenceLinks: ["https://etherscan.io/tx/0xabc"],
};

const sampleAlert = {
  walletAddress: "0x1111111111111111111111111111111111111111",
  triggerType: "critical_risk" as const,
  severity: "critical" as const,
};

const SSRF_PAYLOADS = [
  "https://127.0.0.1/hook",
  "https://169.254.169.254/latest/meta-data/",
  "https://[::ffff:127.0.0.1]/hook",
  "http://hooks.example.com/webhook",
];

describe("Observability delivery SSRF & circuit breakers", () => {
  beforeEach(() => {
    resetChannelCircuits();
    delete process.env.ALERT_SLACK_WEBHOOK_URL;
    delete process.env.ALERT_PAGERDUTY_ROUTING_KEY;
    delete process.env.ALERT_PAGERDUTY_EVENTS_URL;
    delete process.env.ALERT_DISCORD_WEBHOOK_URL;
    delete process.env.ALERT_EMAIL_WEBHOOK_URL;
    delete process.env.ALERT_EMAIL_WEBHOOK_SECRET;
  });

  it("blocks SSRF payloads synchronously and via DNS rebinding checks", async () => {
    for (const url of SSRF_PAYLOADS) {
      expect(() => assertSafeOutboundUrl(url)).toThrow(/Unsafe outbound URL/);
    }

    expect(assertSafeOutboundUrl("https://hooks.slack.com/services/T00/B00/XXX")).toContain(
      "https://hooks.slack.com",
    );

    await expect(
      assertSafeOutboundUrlAsync("https://rebind.example.com/hook", async () => [
        { address: "127.0.0.1" },
      ]),
    ).rejects.toThrow(/non-public address/);

    await expect(
      assertSafeOutboundUrlAsync("https://rebind.example.com/hook", async () => [
        { address: "169.254.169.254" },
      ]),
    ).rejects.toThrow(/non-public address/);
  });

  it("blocks SSRF payloads at preference-save time (PUT /api/alerts/preferences)", async () => {
    const wallet = "0x1111111111111111111111111111111111111111";
    const sessionCookie = encodeWalletCookie(wallet);

    for (const badUrl of SSRF_PAYLOADS) {
      const req = new NextRequest("http://localhost/api/alerts/preferences", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          cookie: `${WALLET_SESSION_COOKIE}=${sessionCookie}`,
        },
        body: JSON.stringify({
          walletAddress: wallet,
          chainFamily: "evm",
          network: "ethereum",
          channels: {
            slack: {
              enabled: true,
              minimumSeverity: "high",
              webhookUrl: badUrl,
            },
          },
        }),
      });

      const res = await putPreferences(req);
      expect(res.status).toBe(400);
    }
  });

  it("blocks SSRF payloads at delivery time across all outbound adapters", async () => {
    const transportSpy = vi.fn(async () => ({
      status: 200,
      headers: {},
      bodyText: "ok",
    }));

    await withTransportOverride(transportSpy, async () => {
      for (const badUrl of SSRF_PAYLOADS) {
        await expect(sendAlertHttpRequest({ url: badUrl })).rejects.toThrow(/Unsafe outbound URL/);

        await expect(
          deliverSlackAlert(samplePayload, sampleAlert, { webhookUrl: badUrl }),
        ).rejects.toThrow(/Unsafe outbound URL/);

        await expect(
          deliverPagerDutyAlert(samplePayload, sampleAlert, {
            routingKey: "rk_test",
            eventsUrl: badUrl,
          }),
        ).rejects.toThrow(/Unsafe outbound URL/);

        process.env.ALERT_DISCORD_WEBHOOK_URL = badUrl;
        await expect(deliverDiscordAlert(samplePayload, sampleAlert)).rejects.toThrow(
          /Unsafe outbound URL/,
        );

        process.env.ALERT_EMAIL_WEBHOOK_URL = badUrl;
        process.env.ALERT_EMAIL_WEBHOOK_SECRET = "secret";
        await expect(deliverEmailAlert(samplePayload, sampleAlert)).rejects.toThrow(
          /Unsafe outbound URL/,
        );
      }
    });

    expect(transportSpy).not.toHaveBeenCalled();
  });

  it("delivers Slack Block Kit and PagerDuty Events v2 payloads", async () => {
    const requests: Array<{ url: string; body?: string }> = [];

    await withTransportOverride(
      async (req) => {
        requests.push({ url: req.url, body: req.body });
        if (req.url.includes("slack.com")) {
          return { status: 200, headers: {} as Record<string, string>, bodyText: "ok" };
        }
        return {
          status: 202,
          headers: { "content-type": "application/json" },
          bodyText: JSON.stringify({ status: "success", dedup_key: "pd_dedup_123" }),
        };
      },
      async () => {
        const slackRes = await deliverSlackAlert(samplePayload, sampleAlert, {
          webhookUrl: "https://hooks.slack.com/services/T00/B00/XXX",
        });
        expect(slackRes).toEqual({});

        const pdRes = await deliverPagerDutyAlert(samplePayload, sampleAlert, {
          routingKey: "pd_routing_key",
          dedupKey: "pd_dedup_123",
        });
        expect(pdRes).toEqual({ providerMessageId: "pd_dedup_123" });
      },
    );

    expect(requests).toHaveLength(2);
    const slackBody = JSON.parse(requests[0].body!);
    expect(slackBody.blocks[0].type).toBe("header");
    const pdBody = JSON.parse(requests[1].body!);
    expect(pdBody.event_action).toBe("trigger");
    expect(pdBody.payload.severity).toBe("critical");
  });

  it("isolates per-channel circuit breakers when one channel has sustained 5xx failures", async () => {
    process.env.ALERT_DISCORD_WEBHOOK_URL = "https://discord.com/api/webhooks/123/abc";
    process.env.ALERT_SLACK_WEBHOOK_URL = "https://hooks.slack.com/services/T00/B00/XXX";

    await withTransportOverride(
      async (req) => {
        if (req.url.includes("discord.com")) {
          return { status: 503, headers: {}, bodyText: "unavailable" };
        }
        return { status: 200, headers: {}, bodyText: "ok" };
      },
      async () => {
        // Trip discord circuit breaker (5 consecutive retryable failures)
        for (let i = 0; i < 5; i += 1) {
          const res = await deliverAlertToChannel("discord", samplePayload, sampleAlert, {
            withRetry: false,
          });
          expect(res.status).toBe("failed");
        }

        expect(getChannelCircuitState("discord").state).toBe("open");
        expect(getChannelCircuitState("slack").state).toBe("closed");

        // Discord fails fast without hitting transport
        const openRes = await deliverAlertToChannel("discord", samplePayload, sampleAlert, {
          withRetry: false,
        });
        expect(openRes.status).toBe("failed");
        expect(openRes.errorDetail).toMatch(/Circuit breaker is open/i);

        // Slack remains completely healthy
        const slackRes = await deliverAlertToChannel("slack", samplePayload, sampleAlert, {
          withRetry: false,
        });
        expect(slackRes.status).toBe("delivered");
      },
    );

    // Verify half_open -> closed recovery
    recordChannelFailure("pagerduty", { failureThreshold: 2, resetTimeoutMs: 1000 }, 1000);
    recordChannelFailure("pagerduty", { failureThreshold: 2, resetTimeoutMs: 1000 }, 1000);
    expect(() =>
      assertChannelCircuitClosed("pagerduty", { resetTimeoutMs: 1000 }, 1500),
    ).toThrow(/Circuit breaker is open/);
    expect(() =>
      assertChannelCircuitClosed("pagerduty", { resetTimeoutMs: 1000 }, 2500),
    ).not.toThrow();
    expect(getChannelCircuitState("pagerduty").state).toBe("half_open");
    recordChannelSuccess("pagerduty");
    expect(getChannelCircuitState("pagerduty").state).toBe("closed");
  });
});
