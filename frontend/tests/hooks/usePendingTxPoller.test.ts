import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseTransactionsResponse, usePendingTxPoller } from "@/hooks/usePendingTxPoller";
import type { TransactionRecord } from "@/server/types";

function makeTx(overrides: Partial<TransactionRecord> = {}): TransactionRecord {
  return {
    hash: "0xabc",
    type: "swap",
    asset: "USDC",
    valueUsd: 100,
    status: "pending",
    lifecycleStatus: "pending",
    chainFamily: "evm",
    createdAt: "2026-01-01T00:00:00.000Z",
    network: "base",
    ...overrides,
  };
}

describe("parseTransactionsResponse", () => {
  it("accepts raw arrays as well as { data } and { items } envelopes", () => {
    const record = makeTx();
    expect(parseTransactionsResponse([record])).toHaveLength(1);
    expect(parseTransactionsResponse({ data: [record] })).toHaveLength(1);
    expect(parseTransactionsResponse({ items: [record] })).toHaveLength(1);
    expect(parseTransactionsResponse({ data: { items: [record] } })).toHaveLength(1);
  });

  it("rejects malformed payloads", () => {
    expect(() => parseTransactionsResponse({ invalid: true })).toThrow(/Invalid transactions response/);
    expect(() => parseTransactionsResponse([{ hash: 123 }])).toThrow(/Invalid transactions response/);
  });
});

describe("usePendingTxPoller", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("aborts in-flight fetch requests cleanly on unmount", async () => {
    let capturedSignal: AbortSignal | undefined;
    const onUpdate = vi.fn();

    vi.stubGlobal(
      "fetch",
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise<Response>(() => {
          // Intentionally unresolved to simulate in-flight request on unmount.
        });
      }),
    );

    const { unmount } = renderHook(() =>
      usePendingTxPoller({ walletAddress: "0x1111", onUpdate }),
    );

    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    unmount();

    expect(capturedSignal?.aborted).toBe(true);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("resets allTerminalRef and immediately polls when walletAddress switches", async () => {
    const onUpdate = vi.fn();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("walletAddress=0x1111")) {
        return new Response(
          JSON.stringify({ items: [makeTx({ hash: "0x1", lifecycleStatus: "confirmed" })] }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ data: [makeTx({ hash: "0x2", lifecycleStatus: "pending" })] }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = renderHook(
      ({ walletAddress, network }: { walletAddress?: string; network?: string }) =>
        usePendingTxPoller({ walletAddress, network, onUpdate }),
      { initialProps: { walletAddress: "0x1111", network: "base" } },
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith([expect.objectContaining({ hash: "0x1", lifecycleStatus: "confirmed" })]);

    // Advance timers — polling should stay stopped because all transactions for 0x1111 are terminal.
    await act(async () => {
      vi.advanceTimersByTime(15_000);
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Switch wallet — must reset terminal state and poll immediately for 0x2222.
    rerender({ walletAddress: "0x2222", network: "base" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain("walletAddress=0x2222");
    expect(onUpdate).toHaveBeenLastCalledWith([expect.objectContaining({ hash: "0x2", lifecycleStatus: "pending" })]);
  });

  it("applies exponential backoff (3s -> 6s -> 12s)", async () => {
    const onUpdate = vi.fn();
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify([makeTx({ lifecycleStatus: "pending" })]), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderHook(() => usePendingTxPoller({ walletAddress: "0x1111", onUpdate }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // First retry after 3s
    await act(async () => {
      vi.advanceTimersByTime(2_999);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Second retry after 6s
    await act(async () => {
      vi.advanceTimersByTime(5_999);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Third retry capped at 12s
    await act(async () => {
      vi.advanceTimersByTime(11_999);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
