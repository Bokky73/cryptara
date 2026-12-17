import { NextRequest } from "next/server";
import { runCronJob } from "@/server/cron/runner";
import { listAlertDeliveries } from "@/server/storage";
import { retryAlertDelivery } from "@/server/observability/alertDeliveries";

const DELIVER_ALERTS_LOCK_ID = 24603;

async function handleDeliverAlerts(request: NextRequest) {
  return runCronJob(request, {
    job: "deliver-alerts",
    lockId: DELIVER_ALERTS_LOCK_ID,
    handler: async ({ isExpired }) => {
      const now = Date.now();
      const deliveries = await listAlertDeliveries();
      const due = deliveries.filter((delivery) => {
        if (delivery.status === "pending") return true;
        if (delivery.status === "failed" && delivery.nextRetryAt) {
          return new Date(delivery.nextRetryAt).getTime() <= now;
        }
        return false;
      });

      let processed = 0;
      let failed = 0;
      let skipped = 0;

      for (const delivery of due) {
        if (isExpired()) {
          skipped += due.length - (processed + failed + skipped);
          break;
        }
        try {
          const outcome = await retryAlertDelivery(
            delivery.id,
            delivery.walletAddress,
          );
          if (outcome.ok && outcome.delivery.status === "delivered") {
            processed += 1;
          } else if (outcome.ok && outcome.delivery.status === "skipped") {
            skipped += 1;
          } else {
            failed += 1;
          }
        } catch {
          failed += 1;
        }
      }

      return { processed, failed, skipped };
    },
  });
}

export async function GET(request: NextRequest) {
  return handleDeliverAlerts(request);
}

export async function POST(request: NextRequest) {
  return handleDeliverAlerts(request);
}
