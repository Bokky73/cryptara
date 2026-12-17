import { NextRequest } from "next/server";
import { runCronJob } from "@/server/cron/runner";
import { listTransactionRecords } from "@/server/storage";
import {
  expireTransactionIfStale,
  pollTransaction,
} from "@/server/transactions/lifecycleManager";

const RECONCILE_LOCK_ID = 24601;
const ACTIVE_STATUSES = new Set(["submitted", "pending", "confirming", "reorged"]);

async function handleReconcileTransactions(request: NextRequest) {
  return runCronJob(request, {
    job: "reconcile-transactions",
    lockId: RECONCILE_LOCK_ID,
    handler: async ({ isExpired }) => {
      const records = await listTransactionRecords();
      const pending = records.filter((record) =>
        ACTIVE_STATUSES.has(record.lifecycleStatus),
      );

      let processed = 0;
      let failed = 0;
      let skipped = 0;

      for (const record of pending) {
        if (isExpired()) {
          skipped += pending.length - (processed + failed + skipped);
          break;
        }
        try {
          const expired = await expireTransactionIfStale(record.hash);
          if (!expired.expired) {
            await pollTransaction(record.hash, {
              network: record.network,
              familyHint: record.chainFamily,
            });
          }
          processed += 1;
        } catch {
          failed += 1;
        }
      }

      return { processed, failed, skipped };
    },
  });
}

export async function GET(request: NextRequest) {
  return handleReconcileTransactions(request);
}

export async function POST(request: NextRequest) {
  return handleReconcileTransactions(request);
}
