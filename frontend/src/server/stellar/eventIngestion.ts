import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  rpc,
  scValToNative,
  StrKey,
  type Contract,
  xdr,
} from "@stellar/stellar-sdk";
import type { StellarNetworkId } from "@/lib/stellar/config";
import {
  StellarDataLayerError,
  type StellarProviderMetadata,
  type StellarRpcDataLayer,
} from "@/server/stellar/dataLayer";
import { recordIncident } from "@/server/stellar/incidentTimeline";

export type StoredCryptaraEvent = {
  id: string;
  network: StellarNetworkId;
  contractId: string;
  topic: unknown[];
  value: unknown;
  ledger: number;
  ledgerClosedAt: string;
  transactionHash: string;
  transactionIndex: number;
  operationIndex: number;
};

export type StellarEventCheckpoint = {
  cursor?: string;
  eventIds: string[];
  events: StoredCryptaraEvent[];
  updatedAt?: string;
  /** Highest ledger whose events have been fully committed for this stream. */
  lastProcessedLedger?: number;
  /** Per-contract durable cursors keyed by contract ID. */
  contracts?: Record<string, ContractCheckpoint>;
};

export type ContractCheckpoint = {
  network: StellarNetworkId;
  contractId: string;
  lastProcessedLedger: number;
  lastCursor?: string;
  updatedAt?: string;
};

export type EventStreamKey = {
  network: StellarNetworkId;
  streamId: string;
};

export type EventCommitResult = {
  cursor: string;
  inserted: number;
  duplicates: number;
  lastProcessedLedger?: number;
};

export interface StellarEventStore {
  load(key: EventStreamKey): Promise<StellarEventCheckpoint>;
  commit(
    key: EventStreamKey,
    expectedCursor: string | undefined,
    nextCursor: string,
    events: readonly StoredCryptaraEvent[],
    meta?: CommitCheckpointMeta,
  ): Promise<EventCommitResult>;
}

export type CommitCheckpointMeta = {
  lastProcessedLedger?: number;
  contracts?: readonly string[];
};

type StoreFile = {
  version: 1;
  streams: Record<string, StellarEventCheckpoint>;
};

const fileQueues = new Map<string, Promise<unknown>>();

function streamKey(key: EventStreamKey) {
  return `${key.network}:${key.streamId}`;
}

function emptyFile(): StoreFile {
  return { version: 1, streams: {} };
}

function cloneCheckpoint(
  checkpoint: StellarEventCheckpoint | undefined,
): StellarEventCheckpoint {
  if (!checkpoint) return { eventIds: [], events: [] };
  return {
    ...checkpoint,
    eventIds: [...checkpoint.eventIds],
    events: [...checkpoint.events],
    contracts: checkpoint.contracts
      ? Object.fromEntries(
          Object.entries(checkpoint.contracts).map(([id, value]) => [
            id,
            { ...value },
          ]),
        )
      : undefined,
  };
}

/**
 * Idempotency key for a Soroban event. Two events are the same record iff
 * they share network, ledger, transaction hash and event index.
 */
export function eventDedupKey(event: {
  network: StellarNetworkId;
  ledger: number;
  transactionHash: string;
  operationIndex: number;
  id?: string;
}): string {
  return `${event.network}:${event.ledger}:${event.transactionHash}:${event.operationIndex}`;
}

/**
 * Resolve the active Stellar network for a stream. Prefers the stream's own
 * network and falls back to the configured deployment network, failing fast
 * when the network cannot be determined unambiguously.
 */
function resolveActiveNetwork(
  key: EventStreamKey,
  configuredNetwork?: StellarNetworkId,
): StellarNetworkId {
  const network = key.network ?? configuredNetwork;
  if (network !== "testnet" && network !== "pubnet") {
    throw new StellarDataLayerError(
      "rpc_error",
      `Unable to resolve active Stellar network for stream ${key.streamId}; refusing to default to testnet.`,
      false,
    );
  }
  return network;
}

function applyCheckpointMeta(
  checkpoint: StellarEventCheckpoint,
  meta: CommitCheckpointMeta | undefined,
  nextCursor: string,
  network: StellarNetworkId,
): StellarEventCheckpoint {
  const updatedAt = new Date().toISOString();
  const contracts = checkpoint.contracts ? { ...checkpoint.contracts } : {};
  const lastProcessedLedger =
    meta?.lastProcessedLedger ?? checkpoint.lastProcessedLedger;
  for (const contractId of meta?.contracts ?? []) {
    contracts[contractId] = {
      network: checkpoint.contracts?.[contractId]?.network ?? network,
      contractId,
      lastProcessedLedger:
        lastProcessedLedger ??
        checkpoint.contracts?.[contractId]?.lastProcessedLedger ??
        0,
      lastCursor: nextCursor,
      updatedAt,
    };
  }
  return {
    ...checkpoint,
    cursor: nextCursor,
    contracts,
    lastProcessedLedger,
    updatedAt,
  };
}

/**
 * Small atomic JSON store used by the Node deployment and local workers.
 * Distributed deployments can replace it with a database implementation of
 * StellarEventStore without changing ingestion logic.
 */
export class JsonFileStellarEventStore implements StellarEventStore {
  private readonly path: string;

  constructor(
    path: string,
    private readonly retentionLimit = 50_000,
  ) {
    this.path = resolve(path);
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const previous = fileQueues.get(this.path) ?? Promise.resolve();
    const current = previous.then(operation, operation);
    fileQueues.set(
      this.path,
      current.then(
        () => undefined,
        () => undefined,
      ),
    );
    return current;
  }

  private async read(): Promise<StoreFile> {
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8")) as StoreFile;
      if (parsed.version !== 1 || !parsed.streams) {
        throw new Error("unsupported event checkpoint schema");
      }
      return parsed;
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return emptyFile();
      }
      throw error;
    }
  }

  async load(key: EventStreamKey) {
    return this.serialize(async () => {
      const state = await this.read();
      return cloneCheckpoint(state.streams[streamKey(key)]);
    });
  }

  async commit(
    key: EventStreamKey,
    expectedCursor: string | undefined,
    nextCursor: string,
    events: readonly StoredCryptaraEvent[],
    meta?: CommitCheckpointMeta,
  ) {
    return this.serialize(async () => {
      const state = await this.read();
      const id = streamKey(key);
      const current = cloneCheckpoint(state.streams[id]);
      if (current.cursor !== expectedCursor) {
        throw new StellarDataLayerError(
          "rpc_error",
          `Event cursor changed concurrently for ${id}; reload before committing.`,
          true,
        );
      }

      const knownIds = new Set(current.eventIds);
      const unique = events.filter((event) => {
        const dedupKey = eventDedupKey(event);
        if (knownIds.has(dedupKey) || knownIds.has(event.id)) return false;
        knownIds.add(dedupKey);
        knownIds.add(event.id);
        return true;
      });
      const retainedEvents = [...current.events, ...unique].slice(
        -this.retentionLimit,
      );
      const retainedIds = retainedEvents.flatMap((event) => [
        event.id,
        eventDedupKey(event),
      ]);
      state.streams[id] = applyCheckpointMeta(
        {
          ...current,
          eventIds: retainedIds,
          events: retainedEvents,
        },
        meta,
        nextCursor,
        resolveActiveNetwork(key),
      );

      await mkdir(dirname(this.path), { recursive: true });
      const temporaryPath = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(temporaryPath, `${JSON.stringify(state)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporaryPath, this.path);

      return {
        cursor: nextCursor,
        inserted: unique.length,
        duplicates: events.length - unique.length,
        lastProcessedLedger: state.streams[id].lastProcessedLedger,
      };
    });
  }
}

/**
 * Minimal structural interface for a Postgres client (e.g. `pg.Pool`).
 * Kept structural so this module does not hard-depend on a driver.
 */
export interface PostgresQueryable {
  query<T = unknown>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: T[] }>;
}

const POSTGRES_SCHEMA = `
CREATE TABLE IF NOT EXISTS stellar_event_checkpoints (
  network TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  cursor TEXT,
  last_processed_ledger BIGINT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (network, stream_id)
);
CREATE TABLE IF NOT EXISTS stellar_contract_checkpoints (
  network TEXT NOT NULL,
  contract_id TEXT NOT NULL,
  last_processed_ledger BIGINT NOT NULL DEFAULT 0,
  last_cursor TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (network, contract_id)
);
`;

type EventCheckpointRow = {
  cursor: string | null;
  last_processed_ledger: string | number | null;
  updated_at: string | Date | null;
};

type ContractCheckpointRow = {
  network: StellarNetworkId;
  contract_id: string;
  last_processed_ledger: string | number;
  last_cursor: string | null;
  updated_at: string | Date | null;
};

type StoredEventRow = {
  event_id: string;
  network: StellarNetworkId;
  contract_id: string;
  topic: unknown;
  value: unknown;
  ledger: string | number;
  ledger_closed_at: string | Date;
  transaction_hash: string;
  transaction_index: number;
  operation_index: number;
};

function toIsoString(value: string | Date | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toNumber(value: string | number | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined;
  return typeof value === "number" ? value : Number(value);
}

/**
 * Durable PostgreSQL-backed checkpoint store for Soroban event ingestion.
 * Uses the `soroban_indexer_checkpoints` table (plus per-contract and event
 * tables) so checkpoints survive container restarts and read-only serverless
 * filesystems.
 */
export class PostgresStellarEventStore implements StellarEventStore {
  constructor(
    private readonly db: PostgresQueryable,
    private readonly retentionLimit = 50_000,
  ) {}

  async ensureSchema(): Promise<void> {
    await this.db.query(POSTGRES_SCHEMA);
  }

  async load(key: EventStreamKey): Promise<StellarEventCheckpoint> {
    const checkpointResult = await this.db.query<EventCheckpointRow>(
      `SELECT cursor, last_processed_ledger, updated_at
         FROM soroban_indexer_checkpoints
        WHERE network = $1 AND stream_id = $2`,
      [key.network, key.streamId],
    );
    const checkpointRow = checkpointResult.rows[0];

    const contractResult = await this.db.query<ContractCheckpointRow>(
      `SELECT network, contract_id, last_processed_ledger, last_cursor, updated_at
         FROM soroban_contract_checkpoints
        WHERE network = $1`,
      [key.network],
    );
    const contracts: Record<string, ContractCheckpoint> = {};
    for (const row of contractResult.rows) {
      contracts[row.contract_id] = {
        network: row.network,
        contractId: row.contract_id,
        lastProcessedLedger: toNumber(row.last_processed_ledger) ?? 0,
        lastCursor: row.last_cursor ?? undefined,
        updatedAt: toIsoString(row.updated_at),
      };
    }

    const eventResult = await this.db.query<StoredEventRow>(
      `SELECT event_id, network, contract_id, topic, value, ledger,
              ledger_closed_at, transaction_hash, transaction_index, operation_index
         FROM soroban_indexer_events
        WHERE network = $1 AND stream_id = $2
        ORDER BY ledger ASC, transaction_index ASC, operation_index ASC
        LIMIT $3`,
      [key.network, key.streamId, this.retentionLimit],
    );
    const events: StoredCryptaraEvent[] = eventResult.rows.map((row) => ({
      id: row.event_id,
      network: row.network,
      contractId: row.contract_id,
      topic: row.topic as unknown[],
      value: row.value,
      ledger: toNumber(row.ledger) ?? 0,
      ledgerClosedAt: toIsoString(row.ledger_closed_at) ?? "",
      transactionHash: row.transaction_hash,
      transactionIndex: row.transaction_index,
      operationIndex: row.operation_index,
    }));
    const eventIds = events.flatMap((event) => [event.id, eventDedupKey(event)]);

    return {
      cursor: checkpointRow?.cursor ?? undefined,
      eventIds,
      events,
      updatedAt: toIsoString(checkpointRow?.updated_at),
      lastProcessedLedger: toNumber(checkpointRow?.last_processed_ledger),
      contracts: Object.keys(contracts).length > 0 ? contracts : undefined,
    };
  }

  async commit(
    key: EventStreamKey,
    expectedCursor: string | undefined,
    nextCursor: string,
    events: readonly StoredCryptaraEvent[],
    meta?: CommitCheckpointMeta,
  ): Promise<EventCommitResult> {
    const network = resolveActiveNetwork(key);
    const current = await this.load(key);
    if (current.cursor !== expectedCursor) {
      throw new StellarDataLayerError(
        "rpc_error",
        `Event cursor changed concurrently for ${streamKey(key)}; reload before committing.`,
        true,
      );
    }

    const knownIds = new Set(current.eventIds);
    const unique = events.filter((event) => {
      const dedupKey = eventDedupKey(event);
      if (knownIds.has(dedupKey) || knownIds.has(event.id)) return false;
      knownIds.add(dedupKey);
      knownIds.add(event.id);
      return true;
    });

    for (const event of unique) {
      await this.db.query(
        `INSERT INTO soroban_indexer_events (
           event_id, network, stream_id, contract_id, topic, value, ledger,
           ledger_closed_at, transaction_hash, transaction_index, operation_index
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (event_id) DO NOTHING`,
        [
          event.id,
          event.network,
          key.streamId,
          event.contractId,
          JSON.stringify(event.topic),
          JSON.stringify(event.value),
          event.ledger,
          event.ledgerClosedAt,
          event.transactionHash,
          event.transactionIndex,
          event.operationIndex,
        ],
      );
    }

    const updatedAt = new Date().toISOString();
    const lastProcessedLedger =
      meta?.lastProcessedLedger ?? current.lastProcessedLedger;

    await this.db.query(
      `INSERT INTO soroban_indexer_checkpoints (
         network, stream_id, cursor, last_processed_ledger, updated_at
       ) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (network, stream_id) DO UPDATE SET
         cursor = EXCLUDED.cursor,
         last_processed_ledger = EXCLUDED.last_processed_ledger,
         updated_at = EXCLUDED.updated_at`,
      [
        key.network,
        key.streamId,
        nextCursor,
        lastProcessedLedger ?? null,
        updatedAt,
      ],
    );

    for (const contractId of meta?.contracts ?? []) {
      await this.db.query(
        `INSERT INTO soroban_contract_checkpoints (
           network, contract_id, last_processed_ledger, last_cursor, updated_at
         ) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (network, contract_id) DO UPDATE SET
           last_processed_ledger = EXCLUDED.last_processed_ledger,
           last_cursor = EXCLUDED.last_cursor,
           updated_at = EXCLUDED.updated_at`,
        [
          network,
          contractId,
          lastProcessedLedger ??
            current.contracts?.[contractId]?.lastProcessedLedger ??
            0,
          nextCursor,
          updatedAt,
        ],
      );
    }

    return {
      cursor: nextCursor,
      inserted: unique.length,
      duplicates: events.length - unique.length,
      lastProcessedLedger,
    };
  }
}

/**
 * Selects the durable Postgres store in production and falls back to the
 * local JSON file store only for local dev/test environments.
 */
export function createStellarEventStore(options: {
  db?: PostgresQueryable;
  filePath?: string;
  isProduction?: boolean;
}): StellarEventStore {
  const isProduction =
    options.isProduction ?? process.env.NODE_ENV === "production";
  if (isProduction) {
    if (!options.db) {
      throw new StellarDataLayerError(
        "rpc_error",
        "Postgres storage adapter is required for Soroban event checkpoints in production.",
        false,
      );
    }
    return new PostgresStellarEventStore(options.db);
  }
  if (options.db) {
    return new PostgresStellarEventStore(options.db);
  }
  return new JsonFileStellarEventStore(
    options.filePath ?? "./data/stellar-event-checkpoints.json",
  );
}
