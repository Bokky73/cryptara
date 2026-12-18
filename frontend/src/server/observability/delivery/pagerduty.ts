import "server-only";
import type { Alert, AlertDelivery, AlertSeverity } from "@/server/types";
import {
  HttpTransportError,
  sendAlertHttpRequest,
  throwForHttpStatus,
} from "@/server/observability/delivery/http";
import { assertSafeOutboundUrl } from "@/server/security/urlSafety";

export type PagerDutyDeliverySuccess = {
  providerMessageId: string;
};

const DEFAULT_PAGERDUTY_EVENTS_URL = "https://events.pagerduty.com/v2/enqueue";

function mapPagerDutySeverity(
  severity: AlertSeverity,
): "critical" | "error" | "warning" | "info" {
  switch (severity) {
    case "critical":
      return "critical";
    case "high":
      return "error";
    case "medium":
      return "warning";
    case "low":
    default:
      return "info";
  }
}

export function buildPagerDutyEventsV2Payload(
  payload: AlertDelivery["sanitizedPayload"],
  routingKey: string,
  dedupKey?: string,
): Record<string, unknown> {
  return {
    routing_key: routingKey,
    event_action: "trigger",
    ...(dedupKey ? { dedup_key: dedupKey } : {}),
    payload: {
      summary: payload.summary.slice(0, 1024),
      source: "cryptara",
      severity: mapPagerDutySeverity(payload.severity),
      custom_details: {
        triggerType: payload.triggerType,
        observationKey: payload.observationKey,
        beforeValue: payload.beforeValue,
        afterValue: payload.afterValue,
        walletHint: payload.walletHint,
        sourceLabels: payload.sourceLabels,
        evidenceLinks: payload.evidenceLinks,
      },
    },
  };
}

/**
 * Deliver via PagerDuty Events API v2 (`enqueue`).
 * Claims delivered only on 2xx with `{ status: "success", dedup_key }`.
 */
export async function deliverPagerDutyAlert(
  payload: AlertDelivery["sanitizedPayload"],
  _alert: Pick<Alert, "walletAddress" | "triggerType" | "severity">,
  options: {
    routingKey?: string;
    eventsUrl?: string;
    dedupKey?: string;
    signal?: AbortSignal;
  } = {},
): Promise<PagerDutyDeliverySuccess | { skipped: true; reason: string }> {
  const routingKey =
    options.routingKey?.trim() || process.env.ALERT_PAGERDUTY_ROUTING_KEY?.trim();

  if (!routingKey) {
    return {
      skipped: true,
      reason: "ALERT_PAGERDUTY_ROUTING_KEY is not configured",
    };
  }

  const eventsUrl =
    options.eventsUrl?.trim() ||
    process.env.ALERT_PAGERDUTY_EVENTS_URL?.trim() ||
    DEFAULT_PAGERDUTY_EVENTS_URL;

  const safeUrl = assertSafeOutboundUrl(eventsUrl);
  const body = JSON.stringify(
    buildPagerDutyEventsV2Payload(payload, routingKey, options.dedupKey),
  );

  const response = await sendAlertHttpRequest({
    url: safeUrl,
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body,
    signal: options.signal,
  });

  if (response.status < 200 || response.status >= 300) {
    throwForHttpStatus(response.status);
  }

  try {
    const parsed = JSON.parse(response.bodyText) as {
      status?: unknown;
      dedup_key?: unknown;
    };
    if (
      parsed.status === "success" &&
      typeof parsed.dedup_key === "string" &&
      parsed.dedup_key.trim()
    ) {
      return { providerMessageId: parsed.dedup_key.trim() };
    }
  } catch {
    // fall through to malformed error
  }

  throw new HttpTransportError(
    "malformed",
    "PagerDuty Events v2 response was missing status:success with dedup_key.",
    { retryable: false, terminal: true, status: response.status },
  );
}
