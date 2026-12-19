import { array, boolean, number, optional, shape, text } from "./validation.js";
import type { Transport } from "./transport.js";
import type { ReadOptions } from "./types.js";

/** A single discovery candidate surfaced by the /api/discovery/candidates endpoint. */
export const candidateSchema = shape({
  id: text,
  chainFamily: text,
  network: text,
  symbol: text,
  name: text,
  contractAddress: optional(text),
  assetCode: optional(text),
  issuer: optional(text),
  assetKey: text,
  score: number,
  verdict: text,
  confidence: number,
  discoveredAt: text,
  source: text,
  tags: optional(array(text)),
  verified: optional(boolean),
});

export const candidatesSchema = shape({
  candidates: array(candidateSchema),
  total: optional(number),
  nextCursor: optional(text),
});

export type Candidate = ReturnType<typeof candidateSchema>;
export type CandidateList = ReturnType<typeof candidatesSchema>;

export interface ListCandidatesParams {
  chainFamily?: string;
  network?: string;
  verdict?: string;
  minScore?: number;
  maxScore?: number;
  limit?: number;
  cursor?: string;
  signal?: AbortSignal;
}

/**
 * Creates the discovery resource client.
 *
 * Wraps /api/discovery/candidates with strict TypeScript response types
 * and runtime validation.
 *
 * @param get Transport function.
 * @returns Object exposing discovery candidate query methods.
 */
export const discoveryClient = (get: Transport) => ({
  listCandidates: (params: ListCandidatesParams = {}, options?: ReadOptions) => {
    const { signal: _signal, ...query } = params;
    return get("/api/discovery/candidates", query as Record<string, string | number | undefined>, candidatesSchema, options);
  },
  getCandidate: (id: string, options?: ReadOptions) => {
    return get(`/api/discovery/candidates/${encodeURIComponent(id)}`, {}, shape({ candidate: candidateSchema }), options);
  },
});
