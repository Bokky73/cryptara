import { NextResponse } from "next/server";
import { z } from "zod";
import { withCacheHeaders } from "@/server/cache/strategy";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";
import { updateAlert, getAlert, createAlertDelivery, updateAlertDelivery } from "@/server/storage";
import { buildSanitizedAlertPayload } from "@/server/observability/alertSanitize";

const bodySchema = z
  .object({
    // Wallet is informational; the cookie-derived session wallet is the
    // authoritative scope used for both lookup and update.
    walletAddress: z.string().min(1).optional(),
  })
  .passthrough();

export const POST = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: "alertAcknowledge",
    auth: routeGuard({ requireWalletSession: true }),
    span: "alerts.acknowledge",
  },
  async ({ request, body, params }) => {
    const session = await resolveWalletSessionAsync(request, {
      suppliedWallet: body.walletAddress,
    });
    if (session.response) return session.response;
    const wallet = session.wallet!;

    const anyAlert = await getAlert(params.id);
    if (!anyAlert) {
      return jsonError({ code: "not_found", message: "alert not found", status: 404 });
    }
    if (anyAlert.walletAddress.toLowerCase() !== wallet.toLowerCase()) {
      return jsonError({
        code: "auth_error",
        message: "Alert does not belong to the active wallet session.",
        status: 403,
      });
    }

    const alert = anyAlert;
    if (alert.status === "acknowledged") {
      return withCacheHeaders(NextResponse.json(alert), "alerts");
    }
    if (alert.status === "recovered") {
      return withCacheHeaders(
        jsonError({ code: "validation_error", message: "Alert already recovered", status: 409 }),
        "alerts",
      );
    }

    const acknowledgedAt = new Date().toISOString();
    const updated = await updateAlert(alert.id, wallet, { status: "acknowledged", acknowledgedAt });
    if (!updated) {
      return jsonError({ code: "internal_error", message: "alert could not be updated", status: 500 });
    }

    const sanitized = buildSanitizedAlertPayload(updated, undefined, { walletAddressHint: wallet });
    const delivery = await createAlertDelivery({
      alertId: updated.id,
      walletAddress: wallet,
      channel: "in_app",
      status: "delivered",
      sanitizedPayload: { ...sanitized, summary: `Acknowledged: ${sanitized.summary}` },
      attemptCount: 1,
      sentAt: acknowledgedAt,
    });
    await updateAlertDelivery(delivery.id, wallet, { sentAt: acknowledgedAt });

    return withCacheHeaders(NextResponse.json(updated), "alerts");
  },
);
