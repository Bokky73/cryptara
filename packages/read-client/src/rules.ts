import { array, boolean, number, optional, shape, text } from "./validation.js";
import type { Transport } from "./transport.js";
import type { ReadOptions, WalletQuery } from "./types.js";

/** Typed representation of a user's risk rules profile. */
export const rulesSchema = shape({
  walletAddress: text,
  profileId: text,
  presetVersion: number,
  maxBuyRisk: number,
  maxTradePercent: number,
  maxTradeValueUsd: number,
  maxDailyValueUsd: number,
  minLiquidityUsd: number,
  maxSingleTokenExposurePercent: number,
  minStableReservePercent: number,
  maxMemeExposurePercent: number,
  maxSlippageBps: number,
  allowedChains: array(text),
  blockedAssets: array(text),
  blockedCategories: array(text),
  autoExecute: boolean,
  version: number,
  updatedAt: optional(text),
});

export type Rules = ReturnType<typeof rulesSchema>;

/**
 * Creates the rules resource client.
 *
 * Wraps /api/rules with strict TypeScript response types and runtime validation.
 *
 * @param get Transport function.
 * @returns Object exposing user risk rules query methods.
 */
export const rulesClient = (get: Transport) => ({
  get: (query: Partial<WalletQuery> = {}, options?: ReadOptions) =>
    get("/api/rules", query, rulesSchema, options),
});
