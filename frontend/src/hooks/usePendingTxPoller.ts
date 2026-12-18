"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { TransactionRecord } from "@/server/types";

/** Lifecycle statuses that will never change — polling stops once all visible
 *  transactions reach one of these. */
const TERMINAL_STATUSES = new Set<TransactionRecord["lifecycleStatus"]>([
  "confirmed",
  "failed",
  "replaced",
  "dropped",
  "expired",
  "user_rejected",
]);

export function isTerminalStatus(status: TransactionRecord["lifecycleStatus"]): boolean {
  return TERMINAL_STATUSES.has(status);
}

/** Exponential-backoff intervals (ms): 3 s → 6 s → 12 s, then cap at 12 s. */
function nextInterval(attempt: number): number {
  return Math.min(3_000 * 2 ** attempt, 12_000);
}

const transactionRecordSchema = z
  .object({
    hash: z.string(),
    lifecycleStatus: z.string(),
  })
  .passthrough();

const transactionListSchema = z.array(transactionRecordSchema);

const transactionEnvelopeSchema = z.union([
  transactionListSchema,
  z.object({ items: transactionListSchema }).passthrough(),
  z.object({ data: transactionListSchema }).passthrough(),
  z.object({ data: z.object({ items: transactionListSchema }).passthrough() }).passthrough(),
]);

export function parseTransactionsResponse(payload: unknown): TransactionRecord[] {
  const parsed = transactionEnvelopeSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error("Invalid transactions response payload.");
  }

  const value = parsed.data;
  if (Array.isArray(value)) {
    return value as unknown as TransactionRecord[];
  }
  if ("items" in value) {
    return value.items as unknown as TransactionRecord[];
  }
  if (Array.isArray(value.data)) {
    return value.data as unknown as TransactionRecord[];
  }
  return value.data.items as unknown as TransactionRecord[];
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

type Options = {
  /** Wallet address forwarded to the API as a filter. */
  walletAddress?: string;
  /** Network identifier; changing it resets terminal state and polls immediately. */
  network?: string;
  /** Called with fresh records whenever a poll succeeds. */
  onUpdate: (records: TransactionRecord[]) => void;
  /** Called when a transaction transitions from pending to confirmed or failed. */
  onTransition?: (record: TransactionRecord) => void;
  /** Maximum number of consecutive fetch failures before the hook gives up. */
  maxErrors?: number;
};

type PollerState = {
  /** Whether a fetch is in-flight. */
  fetching: boolean;
  /** Error message from the last failed fetch, or null. */
  error: string | null;
};

/**
 * Polls `/api/transactions` with exponential backoff (3 s → 6 s → 12 s).
 *
 * Polling pauses automatically when the browser tab is hidden and resumes on
 * visibility restore.  It stops entirely once every transaction in the latest
 * snapshot has reached a terminal status, or when the caller unmounts.
 *
 * Returns `{ fetching, error }` for UI feedback and an `invalidate()` helper
 * the parent can call to trigger an immediate re-fetch (e.g. after a new
 * transaction is submitted).
 */
export function usePendingTxPoller({ walletAddress, network, onUpdate, onTransition, maxErrors = 5 }: Options): PollerState & {
  invalidate: () => void;
} {
  const [state, setState] = useState<PollerState>({ fetching: false, error: null });

  // Mutable refs so the interval callback always sees fresh values without
  // needing to be torn down and re-created on each render.
  const attemptRef = useRef(0);
  const errorCountRef = useRef(0);
  const allTerminalRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const onUpdateRef = useRef(onUpdate);
  const onTransitionRef = useRef(onTransition);
  const walletRef = useRef(walletAddress);
  // Tracks the last observed lifecycle status per transaction id so we can
  // detect pending → confirmed/failed transitions across polls.
  const statusMapRef = useRef<Map<string, TransactionRecord["lifecycleStatus"]>>(new Map());
  const networkRef = useRef(network);

  // Keep refs in sync with props on each render.
  useEffect(() => {
    onUpdateRef.current = onUpdate;
  });
  useEffect(() => {
    onTransitionRef.current = onTransition;
  });
  useEffect(() => {
    walletRef.current = walletAddress;
  }, [walletAddress]);
  useEffect(() => {
    networkRef.current = network;
  }, [network]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchNow = useCallback(async (effectSignal?: AbortSignal) => {
    if (!mountedRef.current || effectSignal?.aborted) return;
    if (allTerminalRef.current) return;
    if (document.visibilityState === "hidden") return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const onEffectAbort = () => controller.abort();
    effectSignal?.addEventListener("abort", onEffectAbort, { once: true });

    setState((prev) => ({ ...prev, fetching: true }));

    const params = new URLSearchParams();
    if (walletRef.current) params.set("walletAddress", walletRef.current);
    if (networkRef.current) params.set("network", networkRef.current);

    try {
      const res = await fetch(`/api/transactions?${params.toString()}`, {
        credentials: "same-origin",
        headers: { "Cache-Control": "no-store" },
        signal: controller.signal,
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const json: unknown = await res.json();
      if (!mountedRef.current || controller.signal.aborted) return;

      const records = parseTransactionsResponse(json);

      // Detect pending → confirmed/failed transitions before notifying.
      const prevStatuses = statusMapRef.current;
      const nextStatuses = new Map<string, TransactionRecord["lifecycleStatus"]>();
      for (const record of records) {
        nextStatuses.set(record.id, record.lifecycleStatus);
        const prev = prevStatuses.get(record.id);
        if (
          prev === "pending" &&
          (record.lifecycleStatus === "confirmed" || record.lifecycleStatus === "failed")
        ) {
          onTransitionRef.current?.(record);
        }
      }
      statusMapRef.current = nextStatuses;
      onUpdateRef.current(records);

      errorCountRef.current = 0;

      // Stop polling once every record is in a terminal state.
      if (records.length > 0 && records.every((r) => isTerminalStatus(r.lifecycleStatus))) {
        allTerminalRef.current = true;
        setState({ fetching: false, error: null });
        return;
      }

      setState({ fetching: false, error: null });
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted || isAbortError(err)) {
        return;
      }
      errorCountRef.current += 1;
      const message = err instanceof Error ? err.message : "Polling failed.";
      setState({ fetching: false, error: message });

      if (errorCountRef.current >= (maxErrors ?? 5)) {
        // Too many consecutive errors — stop polling silently.
        allTerminalRef.current = true;
        return;
      }
    } finally {
      effectSignal?.removeEventListener("abort", onEffectAbort);
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }

    if (!mountedRef.current || controller.signal.aborted) return;

    // Schedule next tick with backoff.
    const delay = nextInterval(attemptRef.current);
    attemptRef.current = Math.min(attemptRef.current + 1, 2); // cap exponent at 2 (12 s)
    timerRef.current = setTimeout(() => void fetchNow(effectSignal), delay);
  }, [maxErrors]);

  // Resume polling when the tab becomes visible again.
  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible" && !allTerminalRef.current) {
        if (timerRef.current) clearTimeout(timerRef.current);
        attemptRef.current = 0; // reset backoff on resume
        void fetchNow();
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [fetchNow]);

  // Kick off polling on mount and reset/poll immediately when wallet or network changes.
  useEffect(() => {
    const controller = new AbortController();
    walletRef.current = walletAddress;
    networkRef.current = network;
    allTerminalRef.current = false;
    attemptRef.current = 0;
    errorCountRef.current = 0;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    void fetchNow(controller.signal);

    return () => {
      controller.abort();
      abortControllerRef.current?.abort();
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [fetchNow, walletAddress, network]);

  const invalidate = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    allTerminalRef.current = false;
    attemptRef.current = 0;
    errorCountRef.current = 0;
    void fetchNow();
  }, [fetchNow]);

  return { ...state, invalidate };
}
