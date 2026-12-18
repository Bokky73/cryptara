import { NextResponse } from "next/server";
import { z } from "zod";
import { withCacheHeaders } from "@/server/cache/strategy";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";
import { listAlertDeliveries } from "@/server/storage";
import { retryAlertDelivery } from "@/server/observability/alertDeliveries";

const querySchema = z.object({
  walletAddress: z.string().optional(),
  alertId: z.string().optional(),
});

const retryBodySchema = z.object({
  deliveryId: z.string().min(1),
  walletAddress: z.string().optional(),
});

export const GET = withApiHandler(
  {
    querySchema,
    rateLimit: "alertRead",
    auth: routeGuard({ requireWalletSession: true }),
    span: "alerts.deliveries.list",
  },
  async ({ request, query }) => {
    const session = await resolveWalletSessionAsync(request, { suppliedWallet: query.walletAddress });
    if (session.response) return session.response;
    const wallet = session.wallet!;

    const deliveries = (await listAlertDeliveries(query.alertId, wallet)).map((delivery) => ({
      id: delivery.id,
      deliveryId: delivery.id,
      alertId: delivery.alertId,
      channel: delivery.channel,
      // status may be "dead_letter" for terminal failures; terminal mirrors that state.
      status: delivery.status,
      attemptCount: delivery.attemptCount,
      terminal: delivery.terminal ?? delivery.status === "dead_letter",
      ...(delivery.errorDetail ? { errorDetail: delivery.errorDetail } : {}),
      ...(delivery.providerMessageId ? { providerMessageId: delivery.providerMessageId } : {}),
      ...(delivery.nextRetryAt ? { nextRetryAt: delivery.nextRetryAt } : {}),
      ...(delivery.lastAttemptAt ? { lastAttemptAt: delivery.lastAttemptAt } : {}),
      ...(delivery.sentAt ? { sentAt: delivery.sentAt } : {}),
      createdAt: delivery.createdAt,
      // sanitizedPayload is returned without wallet secrets; adapters already sanitize.
      sanitizedPayload: delivery.sanitizedPayload,
    }));

    return withCacheHeaders(NextResponse.json(deliveries), "alerts");
  },
);

/**
 * Wallet-scoped maintainer retry for a failed, non-terminal delivery.
 * Never retries recipient/config terminal failures.
 */
export const POST = withApiHandler(
  {
    schema: retryBodySchema,
    rateLimit: "alertAcknowledge",
    auth: routeGuard({ requireWalletSession: true }),
    span: "alerts.deliveries.retry",
  },
  async ({ request, body }) => {
    const session = await resolveWalletSessionAsync(request, { suppliedWallet: body.walletAddress });
    if (session.response) return session.response;
    const wallet = session.wallet!;

    const result = await retryAlertDelivery(body.deliveryId, wallet);
    if (!result.ok) {
      return jsonError({
        code: result.status === 404 ? "not_found" : result.status === 403 ? "auth_error" : "validation_error",
        message: result.error,
        status: result.status,
      });
    }

    return withCacheHeaders(
      NextResponse.json({
        id: result.delivery.id,
        deliveryId: result.delivery.id,
        alertId: result.delivery.alertId,
        channel: result.delivery.channel,
        status: result.delivery.status,
        attemptCount: result.delivery.attemptCount,
        terminal: result.delivery.terminal ?? result.delivery.status === "dead_letter",
        ...(result.delivery.errorDetail ? { errorDetail: result.delivery.errorDetail } : {}),
        ...(result.delivery.providerMessageId ? { providerMessageId: result.delivery.providerMessageId } : {}),
        ...(result.delivery.nextRetryAt ? { nextRetryAt: result.delivery.nextRetryAt } : {}),
        ...(result.delivery.lastAttemptAt ? { lastAttemptAt: result.delivery.lastAttemptAt } : {}),
        ...(result.delivery.sentAt ? { sentAt: result.delivery.sentAt } : {}),
      }),
      "alerts",
    );
  },
);
