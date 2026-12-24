import { createTransport } from "./transport.js";
import type { ClientOptions } from "./types.js";
import { healthClient } from "./health.js";
import { portfolioClient } from "./portfolio.js";
import { historyClient } from "./history.js";
import { watchlistClient } from "./watchlist.js";
import { alertsClient } from "./alerts.js";
import { registryClient } from "./registry.js";
import { snapshotsClient } from "./snapshots.js";
import { discoveryClient } from "./discovery.js";
import { governanceClient } from "./governance.js";
import { rulesClient } from "./rules.js";
import { autoModeClient } from "./autoMode.js";
import { recoveryClient } from "./recovery.js";
import { x402Client } from "./x402.js";
import { insightsClient } from "./insights.js";

/**
 * Instantiates the typed read-only API client with explicit base URL configuration.
 *
 * @param options Configuration options including baseUrl, fetcher, headers, and bounded retry policy.
 * @returns An initialized client instance with typed resource methods.
 */
export function createReadClient(options: ClientOptions) {
  const get = createTransport(options);
  return {
    health: healthClient(get),
    portfolio: portfolioClient(get),
    history: historyClient(get),
    watchlist: watchlistClient(get),
    alerts: alertsClient(get),
    registry: registryClient(get),
    snapshots: snapshotsClient(get),
    discovery: discoveryClient(get),
    governance: governanceClient(get),
    rules: rulesClient(get),
    autoMode: autoModeClient(get),
    recovery: recoveryClient(get),
    x402: x402Client(get),
    insights: insightsClient(get),
  };
}
export type ReadClient = ReturnType<typeof createReadClient>;
export type { ClientOptions, ReadOptions, IterateOptions, StellarNetwork, RequestMeta, ResponseMeta, RetryMeta, ErrorMeta, TransportHooks, CachedResponse, EtagStore } from "./types.js";
export { iterateTransactions } from "./history.js";
export { iterateAlerts } from "./alerts.js";
export { iterateWatchlist } from "./watchlist.js";
export { ReadClientError, CompatibilityError, httpError, parseErrorEnvelope } from "./errors.js";
export type { RecoveryAction, ErrorEnvelope } from "./errors.js";
export type { Health } from "./health.js";
export type { Portfolio } from "./portfolio.js";
export type { TransactionPage } from "./history.js";
export type { SourceSnapshot, AgentRunDetail } from "./history.js";
export type { Watchlist, WatchlistEntry, WatchlistScanRun } from "./watchlist.js";
export type { Alerts, AlertHistory, AlertRecord, AlertSeverity, AlertStatus, AlertTriggerType, AlertDeliveryChannel, AlertDeliveryStatus, DeliveryAuditRow } from "./alerts.js";
export type { RegistryHistory, RegistryRecord, RegistryStatus } from "./registry.js";
export type { Snapshot } from "./snapshots.js";
export type { Candidate, CandidateList } from "./discovery.js";
export type { GovernanceProposal, PendingProposalList, GovernanceStatus } from "./governance.js";
export type { Rules } from "./rules.js";
export type { AutoModeStatus } from "./autoMode.js";
export type { RecoveryActionItem, RecoveryStatus } from "./recovery.js";
export type { X402Terms } from "./x402.js";
export type { InsightSlug, InsightEnvelope, EvidenceMeta, StorageLifetime, AllowanceInventory, LiquidityDepth, IssuerControl, ProxyInspector, HolderDynamics, SorobanAuthFootprint, FeeAnalysis } from "./insights.js";
