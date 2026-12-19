import { array, boolean, number, optional, shape, text } from "./validation.js";
import type { Transport } from "./transport.js";
import type { ReadOptions, StellarNetwork } from "./types.js";

/** A single pending Soroban governance proposal. */
export const proposalSchema = shape({
  id: text,
  contractId: text,
  network: text,
  title: text,
  description: optional(text),
  proposer: text,
  status: text,
  votesFor: number,
  votesAgainst: number,
  quorum: number,
  createdAt: text,
  expiresAt: optional(text),
  executedAt: optional(text),
  cancelledAt: optional(text),
  meta: optional(shape({ ledger: optional(number), txHash: optional(text) })),
});

export const pendingProposalsSchema = shape({
  proposals: array(proposalSchema),
  total: optional(number),
  nextCursor: optional(text),
});

export const governanceStatusSchema = shape({
  network: text,
  contractId: optional(text),
  pendingCount: number,
  lastCheckedAt: text,
  healthy: boolean,
  detail: optional(text),
});

export type GovernanceProposal = ReturnType<typeof proposalSchema>;
export type PendingProposalList = ReturnType<typeof pendingProposalsSchema>;
export type GovernanceStatus = ReturnType<typeof governanceStatusSchema>;

export interface ListPendingProposalsParams {
  network?: StellarNetwork;
  contractId?: string;
  limit?: number;
  cursor?: string;
}

/**
 * Creates the Soroban governance resource client.
 *
 * Wraps /api/stellar/governance/pending and /api/stellar/governance/status
 * with strict TypeScript response types and runtime validation.
 *
 * @param get Transport function.
 * @returns Object exposing governance query methods.
 */
export const governanceClient = (get: Transport) => ({
  listPendingProposals: (params: ListPendingProposalsParams = {}, options?: ReadOptions) =>
    get("/api/stellar/governance/pending", params as Record<string, string | number | undefined>, pendingProposalsSchema, options),
  getGovernanceStatus: (params: { network?: StellarNetwork; contractId?: string } = {}, options?: ReadOptions) =>
    get("/api/stellar/governance/status", params as Record<string, string | number | undefined>, governanceStatusSchema, options),
});
