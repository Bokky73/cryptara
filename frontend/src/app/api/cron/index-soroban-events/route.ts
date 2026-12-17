import { NextRequest } from "next/server";
import { runCronJob } from "@/server/cron/runner";
import { createStellarRpcDataLayer } from "@/server/stellar/client";
import {
  CryptaraEventIngestor,
  MemoryStellarEventStore,
} from "@/server/stellar/eventIngestion";

const INDEX_SOROBAN_LOCK_ID = 24604;

async function handleIndexSorobanEvents(request: NextRequest) {
  return runCronJob(request, {
    job: "index-soroban-events",
    lockId: INDEX_SOROBAN_LOCK_ID,
    handler: async () => {
      const contractIds = (process.env.SOROBAN_EVENT_CONTRACT_IDS ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);

      if (contractIds.length === 0) {
        return {
          processed: 0,
          failed: 0,
          skipped: 0,
          details: { reason: "SOROBAN_EVENT_CONTRACT_IDS is not configured" },
        };
      }

      const chain = process.env.STELLAR_NETWORK?.trim() || "stellar-testnet";
      const startLedger = Number(process.env.SOROBAN_EVENT_START_LEDGER ?? 1);
      const topicNames = (process.env.SOROBAN_EVENT_TOPICS ?? "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

      const dataLayer = createStellarRpcDataLayer(chain);
      const store = new MemoryStellarEventStore();
      const ingestor = new CryptaraEventIngestor(dataLayer, store, {
        contractIds,
        topicNames,
      });

      const batch = await ingestor.ingestBatch({
        streamId: "cron",
        startLedger: Number.isFinite(startLedger) && startLedger > 0 ? startLedger : 1,
        limit: 100,
      });

      return {
        processed: batch.ingested,
        failed: 0,
        skipped: batch.deduplicated,
        details: {
          nextCursor: batch.nextCursor,
          gapRecovered: batch.gapRecovered,
        },
      };
    },
  });
}

export async function GET(request: NextRequest) {
  return handleIndexSorobanEvents(request);
}

export async function POST(request: NextRequest) {
  return handleIndexSorobanEvents(request);
}
