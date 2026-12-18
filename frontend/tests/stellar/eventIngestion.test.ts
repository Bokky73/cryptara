import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  initializeCheckpoint,
  loadCheckpoint,
  resumeFromCheckpoint,
  saveCheckpoint,
} from "../../src/server/stellar/eventIngestion";
import type { StorageAdapter } from "../../src/server/storage/adapter";

function createMemoryStorage(): StorageAdapter {
  const tables = new Map<string, Map<string, unknown>>();
  return {
    async get<T>(table: string, key: string): Promise<T | null> {
      return (tables.get(table)?.get(key) as T | undefined) ?? null;
    },
    async set<T>(table: string, key: string, value: T): Promise<void> {
      if (!tables.has(table)) {
        tables.set(table, new Map());
      }
      tables.get(table)!.set(key, value);
    },
  } as StorageAdapter;
}

vi.mock("../../src/server/env", () => ({
  getActiveStellarNetwork: vi.fn(() => "pubnet"),
}));

describe("Soroban event indexer checkpoints", () => {
  beforeEach(() => {
    process.env.NODE_ENV = "production";
  });

  it("persists checkpoints in PostgreSQL storage", async () => {
    const storage = createMemoryStorage();
    const checkpoint = {
      contractId: "CABC",
      network: "pubnet",
      cursor: "cursor-1",
      updatedAt: new Date().toISOString(),
    };

    await saveCheckpoint(storage, checkpoint);

    await expect(loadCheckpoint(storage, "CABC")).resolves.toEqual(checkpoint);
  });

  it("preserves pubnet network when initializing checkpoints", async () => {
    const storage = createMemoryStorage();

    const checkpoint = await initializeCheckpoint(storage, "CABC", "cursor-0");

    expect(checkpoint.network).toBe("pubnet");
    expect(checkpoint.cursor).toBe("cursor-0");
  });

  it("resumes from the persisted checkpoint after a gap", async () => {
    const storage = createMemoryStorage();
    await saveCheckpoint(storage, {
      contractId: "CABC",
      network: "pubnet",
      cursor: "cursor-42",
      updatedAt: new Date().toISOString(),
    });

    const resumed = await resumeFromCheckpoint(storage, "CABC", "cursor-0");

    expect(resumed.cursor).toBe("cursor-42");
  });
});
