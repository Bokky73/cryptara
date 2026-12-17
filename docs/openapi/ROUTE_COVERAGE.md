# Route coverage

Maps every HTTP route under `frontend/src/app/api/**/route.ts` to its
OpenAPI `operationId` in `docs/openapi/v1/openapi.json` and its conformance
test coverage. Regenerate/verify this table's accuracy by running
`node scripts/check-openapi-coverage.mjs` (repo root), which fails if any
route/method pair is undocumented or if the spec documents a route/method
that no longer exists.

## Versioning

The canonical base path is `/api`. Lightweight `/api/v1/*` rewrite aliases
are configured in `frontend/next.config.ts` (`/api/v1/:path*` → `/api/:path*`)
so versioned clients resolve to the same handlers. OpenAPI documents the
canonical `/api` paths.

## Coverage

`scripts/check-openapi-coverage.mjs` reports **146/146** live routes covered
and validates the OpenAPI 3.1 schema structure.

Error shape legend:

- **Legacy** — route returns `LegacyErrorEnvelope` (`{ error, detail? }`) on error.
- **Migrated** — route returns `MigratedErrorEnvelope` (stable `code`/`message`/`retryable`/`requestId` fields alongside the legacy fields), via `frontend/src/server/api/errors.ts`.

Canonical error responses: every documented operation references the shared
`Error` response component and declares the applicable subset of
`400`, `401`, `402`, `403`, `404`, `429`, `500`, `503`.

| Route file | Method | Path | operationId | Error shape | Test coverage |
|---|---|---|---|---|---|
| `agent/analyze/route.ts` | POST | `/agent/analyze` | `postAgentAnalyze` | Legacy | `openapi-check.ts` (coverage) |
| `agent/decision/route.ts` | POST | `/agent/decision` | `postAgentDecisionLegacy` | Legacy | `openapi-check.ts` (coverage) |
| `agents/decision/route.ts` | POST | `/agents/decision` | `postAgentsDecision` | Legacy | `agent-fixture-check.ts` (`runDecisionChecks`), `openapi-check.ts` |
| `agents/execution/route.ts` | POST | `/agents/execution` | `postAgentsExecution` | Legacy | `agent-fixture-check.ts` (`runExecutionChecks`), `openapi-check.ts` |
| `agents/news/route.ts` | POST | `/agents/news` | `postAgentsNews` | Legacy | `agent-fixture-check.ts` (`runNewsChecks`), `openapi-check.ts` |
| `agents/onchain/route.ts` | POST | `/agents/onchain` | `postAgentsOnchain` | **Migrated** | `agent-fixture-check.ts` (`runOnchainChecks`), `openapi-conformance-check.ts` (`AgentResult`, `Error`) |
| `agents/portfolio/route.ts` | POST | `/agents/portfolio` | `postAgentsPortfolio` | Legacy | `openapi-check.ts` (coverage) |
| `agents/social/route.ts` | POST | `/agents/social` | `postAgentsSocial` | Legacy | `agent-fixture-check.ts` (`runSocialChecks`), `openapi-check.ts` |
| `alerts/alerts/route.ts` | GET | `/alerts/alerts` | `getAlerts` | Legacy | `openapi-check.ts` (coverage) |
| `alerts/alerts/[id]/acknowledge/route.ts` | POST | `/alerts/alerts/{id}/acknowledge` | `postAlertAcknowledge` | Legacy | `openapi-check.ts` (coverage) |
| `alerts/deliveries/route.ts` | GET | `/alerts/deliveries` | `getAlertDeliveries` | Legacy | `openapi-check.ts` (coverage) |
| `alerts/observations/route.ts` | GET | `/alerts/observations` | `getAlertObservations` | Legacy | `openapi-check.ts` (coverage) |
| `alerts/observations/[id]/route.ts` | GET | `/alerts/observations/{id}` | `getAlertObservation` | Legacy | `openapi-check.ts` (coverage) |
| `alerts/route.ts` | GET | `/alerts` | `getDiscoveryAlerts` | Legacy | `openapi-check.ts` (coverage) |
| `alerts/route.ts` | POST | `/alerts` | `postDiscoveryAlertAcknowledge` | Legacy | `openapi-check.ts` (coverage) |
| `alerts/rules/route.ts` | GET | `/alerts/rules` | `getAlertRules` | Legacy | `openapi-check.ts` (coverage) |
| `alerts/rules/route.ts` | POST | `/alerts/rules` | `postAlertRule` | Legacy | `openapi-check.ts` (coverage) |
| `alerts/rules/route.ts` | DELETE | `/alerts/rules` | `deleteAlertRule` | Legacy | `openapi-check.ts` (coverage) |
| `auto-mode/route.ts` | GET | `/auto-mode` | `getAutoMode` | Legacy | `openapi-check.ts` (coverage) |
| `auto-mode/route.ts` | PUT | `/auto-mode` | `putAutoMode` | Legacy | `openapi-check.ts` (coverage) |
| `auto-mode/authorization/route.ts` | POST | `/auto-mode/authorization` | `postAutoModeAuthorization` | Legacy | `openapi-check.ts` (coverage) |
| `discovery/candidates/route.ts` | POST | `/discovery/candidates` | `postDiscoveryCandidates` | Legacy | `openapi-check.ts` (coverage) |
| `discovery/classify/route.ts` | POST | `/discovery/classify` | `postDiscoveryClassify` | Legacy | `openapi-check.ts` (coverage) |
| `discovery/scan/route.ts` | POST | `/discovery/scan` | `postDiscoveryScan` | Legacy | `openapi-check.ts` (coverage) |
| `execute/confirm/route.ts` | POST | `/execute/confirm` | `postExecuteConfirm` | Legacy | `agent-fixture-check.ts` (`runTransactionLifecycleChecks`) |
| `execute/prepare/route.ts` | POST | `/execute/prepare` | `postExecutePrepare` | Legacy | `agent-fixture-check.ts` (`runTransactionLifecycleChecks`) |
| `execute/reject/route.ts` | POST | `/execute/reject` | `postExecuteReject` | Legacy | `agent-fixture-check.ts` (`runTransactionLifecycleChecks`) |
| `execute/submit/route.ts` | POST | `/execute/submit` | `postExecuteSubmit` | Legacy | `agent-fixture-check.ts` (`runTransactionLifecycleChecks`) |
| `execute/transactions/[hash]/route.ts` | GET | `/execute/transactions/{hash}` | `getExecuteTransaction` | Legacy | `agent-fixture-check.ts` (`runTransactionLifecycleChecks`) |
| `health/route.ts` | GET | `/health` | `getHealth` | n/a (no error path) | `openapi-check.ts` (coverage) |
| `history/agent-runs/route.ts` | GET | `/history/agent-runs` | `getAgentRuns` | n/a | `openapi-check.ts` (coverage) |
| `history/agent-runs/route.ts` | POST | `/history/agent-runs` | `postAgentRun` | Legacy | `openapi-check.ts` (coverage) |
| `history/agent-runs/[id]/route.ts` | GET | `/history/agent-runs/{id}` | `getAgentRun` | Legacy | `openapi-check.ts` (coverage) |
| `history/approvals/route.ts` | GET | `/history/approvals` | `getApprovals` | n/a | `openapi-check.ts` (coverage) |
| `history/approvals/[id]/route.ts` | PATCH | `/history/approvals/{id}` | `patchApproval` | Legacy | `openapi-check.ts` (coverage) |
| `history/recommendations/route.ts` | GET | `/history/recommendations` | `getRecommendations` | n/a | `openapi-check.ts` (coverage) |
| `history/transactions/route.ts` | GET | `/history/transactions` | `getHistoryTransactions` | n/a | `agent-fixture-check.ts` (`runTransactionLifecycleChecks`) |
| `insights/route.ts` | GET | `/insights` | `getInsights` | Legacy | `openapi-check.ts` (coverage) |
| `insights/route.ts` | POST | `/insights` | `postInsights` | Legacy | `openapi-check.ts` (coverage) |
| `insights/[id]/route.ts` | GET | `/insights/{id}` | `getInsight` | Legacy | `openapi-check.ts` (coverage) |
| `insights/[id]/route.ts` | DELETE | `/insights/{id}` | `deleteInsight` | Legacy | `openapi-check.ts` (coverage) |
| `insights/generate/route.ts` | POST | `/insights/generate` | `postInsightsGenerate` | Legacy | `openapi-check.ts` (coverage) |
| `insights/summary/route.ts` | GET | `/insights/summary` | `getInsightsSummary` | Legacy | `openapi-check.ts` (coverage) |
| `portfolio/route.ts` | GET | `/portfolio` | `getPortfolio` | Legacy | `openapi-check.ts` (coverage) |
| `portfolio/health/route.ts` | GET | `/portfolio/health` | `getPortfolioHealth` | n/a | `openapi-check.ts` (coverage) |
| `recovery/route.ts` | GET | `/recovery` | `getRecovery` | Legacy | `openapi-check.ts` (coverage) |
| `recovery/route.ts` | POST | `/recovery` | `postRecovery` | Legacy | `openapi-check.ts` (coverage) |
| `recovery/[id]/route.ts` | GET | `/recovery/{id}` | `getRecoveryPlan` | Legacy | `openapi-check.ts` (coverage) |
| `recovery/[id]/route.ts` | PATCH | `/recovery/{id}` | `patchRecoveryPlan` | Legacy | `openapi-check.ts` (coverage) |
| `rules/route.ts` | GET | `/rules` | `getRules` | n/a | `openapi-check.ts` (coverage) |
| `rules/route.ts` | POST | `/rules` | `postRules` | Legacy | `openapi-check.ts` (coverage) |
| `scan/token/route.ts` | POST | `/scan/token` | `postScanToken` | **Migrated** | `openapi-conformance-check.ts` (`Error`), `openapi-check.ts` |
| `snapshots/route.ts` | GET | `/snapshots` | `getSnapshots` | Legacy | `openapi-check.ts` (coverage) |
| `snapshots/route.ts` | POST | `/snapshots` | `postSnapshot` | Legacy | `openapi-check.ts` (coverage) |
| `snapshots/[id]/route.ts` | GET | `/snapshots/{id}` | `getSnapshot` | Legacy | `openapi-check.ts` (coverage) |
| `snapshots/[id]/route.ts` | DELETE | `/snapshots/{id}` | `deleteSnapshot` | Legacy | `openapi-check.ts` (coverage) |
