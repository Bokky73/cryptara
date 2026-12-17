import "server-only";
import type { Alert, AlertDelivery } from "@/server/types";
import {
  HttpTransportError,
  sendAlertHttpRequest,
  throwForHttpStatus,
} from "@/server/observability/delivery/http";
import { assertSafeOutboundUrl } from "@/server/security/urlSafety";

export type SlackDeliverySuccess = {
  providerMessageId?: string;
};

export function buildSlackBlockKitPayload(
  payload: AlertDelivery["sanitizedPayload"],
): { text: string; blocks: Array<Record<string, unknown>> } {
  const headerText = `Alert · ${payload.severity.toUpperCase()}`;
  const blocks: Array<Record<string, unknown>> = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: headerText,
        emoji: false,
      },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: payload.summary,
      },
    },
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*Trigger:*\n\`${payload.triggerType}\`` },
        { type: "mrkdwn", text: `*Observation:*\n\`${payload.observationKey}\`` },
        {
          type: "mrkdwn",
          text: `*Before → after:*\n${payload.beforeValue} → ${payload.afterValue}`,
        },
        ...(payload.walletHint
          ? [{ type: "mrkdwn", text: `*Wallet:*\n${payload.walletHint}` }]
          : []),
      ],
    },
  ];

  const contextElements: Array<Record<string, unknown>> = [];
  if (payload.sourceLabels?.length) {
    contextElements.push({
      type: "mrkdwn",
      text: `Sources: ${payload.sourceLabels.join(", ")}`,
    });
  }
  if (payload.evidenceLinks.length) {
    contextElements.push({
      type: "mrkdwn",
      text: `Evidence: ${payload.evidenceLinks.join(", ")}`,
    });
  }
  if (contextElements.length > 0) {
    blocks.push({ type: "context", elements: contextElements });
  }

  return {
    text: `${headerText}: ${payload.summary}`,
    blocks,
  };
}

/**
 * Deliver via Slack incoming webhook using Block Kit formatting.
 * Slack incoming webhooks return HTTP 200 with body `"ok"` or `{ "ok": true }`.
 */
export async function deliverSlackAlert(
  payload: AlertDelivery["sanitizedPayload"],
  _alert: Pick<Alert, "walletAddress" | "triggerType" | "severity">,
  options: { webhookUrl?: string; signal?: AbortSignal } = {},
): Promise<SlackDeliverySuccess | { skipped: true; reason: string }> {
  const webhookUrl =
    options.webhookUrl?.trim() || process.env.ALERT_SLACK_WEBHOOK_URL?.trim();

  if (!webhookUrl) {
    return {
      skipped: true,
      reason: "ALERT_SLACK_WEBHOOK_URL is not configured",
    };
  }

  const safeUrl = assertSafeOutboundUrl(webhookUrl);
  const body = JSON.stringify(buildSlackBlockKitPayload(payload));

  const response = await sendAlertHttpRequest({
    url: safeUrl,
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/plain",
    },
    body,
    signal: options.signal,
  });

  if (response.status < 200 || response.status >= 300) {
    throwForHttpStatus(response.status);
  }

  const trimmed = response.bodyText.trim();
  if (trimmed === "ok") {
    return {};
  }

  try {
    const parsed = JSON.parse(trimmed) as { ok?: unknown; ts?: unknown };
    if (parsed.ok === true) {
      return typeof parsed.ts === "string" && parsed.ts.trim()
        ? { providerMessageId: parsed.ts.trim() }
        : {};
    }
  } catch {
    // fall through to malformed error
  }

  throw new HttpTransportError(
    "malformed",
    "Slack webhook returned 2xx without an ok acknowledgement.",
    { retryable: false, terminal: true, status: response.status },
  );
}
