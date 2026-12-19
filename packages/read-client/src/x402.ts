import { array, boolean, optional, shape, text } from "./validation.js";
import type { Transport } from "./transport.js";
import type { ReadOptions } from "./types.js";

/** x402 payment terms exposed by /api/x402/terms. */
export const x402TermsSchema = shape({
  priceUsd: text,
  network: text,
  asset: text,
  payTo: text,
  available: boolean,
  description: optional(text),
  validUntil: optional(text),
  supportedAssets: optional(array(text)),
  supportedNetworks: optional(array(text)),
});

export type X402Terms = ReturnType<typeof x402TermsSchema>;

/**
 * Creates the x402 payment terms resource client.
 *
 * Wraps /api/x402/terms with strict TypeScript response types and runtime
 * validation.
 *
 * @param get Transport function.
 * @returns Object exposing x402 terms query methods.
 */
export const x402Client = (get: Transport) => ({
  getTerms: (options?: ReadOptions) =>
    get("/api/x402/terms", {}, x402TermsSchema, options),
});
