import { boolean, number, optional, shape, text } from "./validation.js";
import type { Transport } from "./transport.js";
import type { ReadOptions, WalletQuery } from "./types.js";

/** Current auto-mode status, including the kill-switch state. */
export const autoModeStatusSchema = shape({
  walletAddress: text,
  enabled: boolean,
  killSwitchActive: boolean,
  killSwitchReason: optional(text),
  killSwitchTriggeredAt: optional(text),
  pausedUntil: optional(text),
  lastRunAt: optional(text),
  pendingApprovalCount: number,
  dailySpendUsd: number,
  dailyLimitUsd: number,
  updatedAt: optional(text),
});

export type AutoModeStatus = ReturnType<typeof autoModeStatusSchema>;

/**
 * Creates the auto-mode resource client.
 *
 * Wraps /api/auto-mode with strict TypeScript response types and runtime
 * validation. Exposes the kill-switch state alongside the standard toggle.
 *
 * @param get Transport function.
 * @returns Object exposing auto-mode status query methods.
 */
export const autoModeClient = (get: Transport) => ({
  getStatus: (query: Partial<WalletQuery> = {}, options?: ReadOptions) =>
    get("/api/auto-mode", query, autoModeStatusSchema, options),
});
