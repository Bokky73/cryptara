import { array, boolean, number, optional, shape, text } from "./validation.js";
import type { Transport } from "./transport.js";
import type { ReadOptions, WalletQuery } from "./types.js";

/** A single pending or completed recovery action. */
export const recoveryActionSchema = shape({
  id: text,
  kind: text,
  status: text,
  detail: optional(text),
  initiatedAt: text,
  completedAt: optional(text),
  txHash: optional(text),
});

/** Full recovery status for a wallet, including pending action queue. */
export const recoveryStatusSchema = shape({
  walletAddress: text,
  inRecovery: boolean,
  reason: optional(text),
  startedAt: optional(text),
  estimatedCompletionAt: optional(text),
  pendingActions: array(recoveryActionSchema),
  completedActions: array(recoveryActionSchema),
  progressPercent: number,
  updatedAt: optional(text),
});

export type RecoveryActionItem = ReturnType<typeof recoveryActionSchema>;
export type RecoveryStatus = ReturnType<typeof recoveryStatusSchema>;

/**
 * Creates the recovery resource client.
 *
 * Wraps /api/recovery/status with strict TypeScript response types and
 * runtime validation.
 *
 * @param get Transport function.
 * @returns Object exposing recovery status query methods.
 */
export const recoveryClient = (get: Transport) => ({
  getStatus: (query: Partial<WalletQuery> = {}, options?: ReadOptions) =>
    get("/api/recovery/status", query, recoveryStatusSchema, options),
});
