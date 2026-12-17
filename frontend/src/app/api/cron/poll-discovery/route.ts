import { NextRequest } from "next/server";
import { runCronJob } from "@/server/cron/runner";
import { pollAll } from "@/server/discovery/scheduler";

const DISCOVERY_LOCK_ID = 24602;

async function handlePollDiscovery(request: NextRequest) {
  return runCronJob(request, {
    job: "poll-discovery",
    lockId: DISCOVERY_LOCK_ID,
    handler: async () => {
      const results = await pollAll();
      let processed = 0;
      let failed = 0;
      let skipped = 0;

      for (const result of results) {
        if (result.status === "ok") processed += 1;
        else if (result.status === "error") failed += 1;
        else skipped += 1;
      }

      return {
        processed,
        failed,
        skipped,
        details: { providersPolled: results.length },
      };
    },
  });
}

export async function GET(request: NextRequest) {
  return handlePollDiscovery(request);
}

export async function POST(request: NextRequest) {
  return handlePollDiscovery(request);
}
