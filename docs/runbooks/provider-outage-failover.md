# Runbook: Multi-Chain Provider Outage and Failover

> **Severity**: SEV-2 when scans or portfolio views degrade for most users;
> SEV-3 for a single provider. Escalate to SEV-1 if execution or payment
> paths are affected (see [RUNBOOKS.md](../RUNBOOKS.md) RB-001 to RB-003 and
> RB-006).
> **Owner**: on-call engineer.

Cryptara reads live data from EVM JSON-RPC and indexers (GOAT RPC,
GoldRush/Covalent, Alchemy), Stellar RPC and Horizon, DexScreener
(discovery) and the x402 facilitator. This runbook covers an upstream that is
down, slow or rate-limiting: how to confirm it, fail over, and check that the
app reports degraded data honestly while it is out.

---

## 1. Health signals

| Signal | Where | Healthy | Degraded |
| --- | --- | --- | --- |
| Provider circuits | `GET /api/health` → `providerCircuits[]` (`provider`, `state`, `errorRate`, `averageLatencyMs`, `score`) | `state: "closed"` | `"open"` (calls short-circuit with `circuit_open`) or `"half_open"` (one probe request allowed) |
| Alert thresholds | `GET /api/health` → `alerts.status` (includes `providerFailureRate`, `quoteStaleRate`) | no breach | breach |
| Disable switches | `GET /api/health` → `disableFlags` | all `false` | a switch is on |
| Stellar RPC | `npm run test:stellar-rpc` (`scripts/check-stellar-rpc.mjs`) | passes | fails or lags |
| Production probe | `npm run monitor:production` (`scripts/monitor-production.mjs`) | passes | fails |

```bash
curl -s "$BASE_URL/api/health" | jq '{ok, providerCircuits, disableFlags, alerts: .alerts.status}'
```

`/api/health` returns `503` only when required storage is unavailable. A
provider outage shows up in the fields above while the endpoint still
returns `200`.

## 2. How the circuit breaker behaves

Implemented in `frontend/src/server/providers/adapter.ts`
(`ProviderCircuitRegistry`), configured by:

| Variable | Default | Range | Meaning |
| --- | --- | --- | --- |
| `PROVIDER_CIRCUIT_FAILURE_THRESHOLD` | 3 | 1–10 | consecutive failures that open the circuit |
| `PROVIDER_CIRCUIT_OPEN_MS` | 30000 | 1000–300000 | how long it stays open before one half-open probe |
| `PROVIDER_CIRCUIT_WINDOW_MS` | 60000 | 1000–600000 | window for error-rate and latency samples |
| `PROVIDER_MAX_RETRIES` | 2 | 0–3 | retries for idempotent, retryable errors |
| `PROVIDER_RETRY_BUDGET_MS` | timeout × (retries + 1), max 120000 (`.env.example` sets 20000) | 1000–120000 | total time allowed for one call including retries |

- `closed` → `open` after the threshold is reached, or on any failure while `half_open`.
- `open` → `half_open` after `PROVIDER_CIRCUIT_OPEN_MS`; exactly one request is let through.
- A successful probe closes the circuit and resets the failure count.
- `circuit_open`, `cancelled`, `invalid_request` and `network_mismatch` are never retried.

**Resetting.** Circuit state lives in memory per server instance; there is no
reset endpoint. It recovers on its own after `PROVIDER_CIRCUIT_OPEN_MS` once
the upstream answers, and a redeploy starts every instance closed. Do not
lower `PROVIDER_CIRCUIT_OPEN_MS` during an outage; that only sends more
traffic to a failing provider.

## 3. Failover by provider

Change variables in the hosting dashboard (Vercel → Project → Settings →
Environment Variables), then redeploy. Server-side and `NEXT_PUBLIC_*`
variables are separate: public ones are baked into the client bundle at
build time and need a rebuild.

### Stellar RPC (Soroban)

| Variable | Purpose |
| --- | --- |
| `STELLAR_RPC_URL`, `STELLAR_RPC_FALLBACK_URLS` | default network, server |
| `STELLAR_TESTNET_RPC_URL`, `STELLAR_TESTNET_RPC_FALLBACK_URLS` | testnet, server |
| `STELLAR_PUBNET_RPC_URL`, `STELLAR_PUBNET_RPC_FALLBACK_URLS` | pubnet, server |
| `NEXT_PUBLIC_STELLAR_TESTNET_RPC_URL`, `NEXT_PUBLIC_STELLAR_TESTNET_RPC_FALLBACK_URLS` | testnet, browser |
| `NEXT_PUBLIC_STELLAR_PUBNET_RPC_URL`, `NEXT_PUBLIC_STELLAR_PUBNET_RPC_FALLBACK_URLS` | pubnet, browser |
| `STELLAR_PUBNET_RPC_LEDGER_TOLERANCE` | ledgers of drift tolerated between providers (default 5) |

`*_FALLBACK_URLS` are comma-separated. To fail over, move a healthy fallback
into `*_RPC_URL` and keep the failing one out of the list until it recovers.
Check the candidate first:

```bash
curl -s -X POST "$CANDIDATE_RPC" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' | jq .result.sequence
```

Compare the ledger with the current primary; reject a candidate that is more
than `STELLAR_PUBNET_RPC_LEDGER_TOLERANCE` ledgers behind.

### Stellar Horizon (data API)

`STELLAR_DATA_API_URL`, `STELLAR_DATA_API_FALLBACK_URLS`,
`STELLAR_TESTNET_DATA_API_URL`, `STELLAR_TESTNET_DATA_API_FALLBACK_URLS`,
`STELLAR_PUBNET_DATA_API_URL`, `STELLAR_PUBNET_DATA_API_FALLBACK_URLS`, plus
the `NEXT_PUBLIC_STELLAR_*_DATA_API_*` equivalents.

```bash
curl -s "$CANDIDATE_HORIZON/" | jq '{core_latest_ledger, history_latest_ledger}'
```

### EVM

| Variable | Used for |
| --- | --- |
| `GOAT_RPC_URL`, `NEXT_PUBLIC_GOAT_RPC_URL` | GOAT Network RPC |
| `GOLDRUSH_API_KEY` / `COVALENT_API_KEY`, `GOLDRUSH_CHAINS` | multi-chain portfolio balances |
| `ALCHEMY_API_KEY`, `ALCHEMY_SIMULATION_RPC_URL` | balances and transaction simulation |

```bash
curl -s -X POST "$CANDIDATE_EVM_RPC" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber"}' | jq -r .result
```

For an indexer key that is rate-limited or exhausted (HTTP 429, or circuits
open on `goldrush`/`covalent`), rotate to a key with quota or temporarily
remove chains from `GOLDRUSH_CHAINS` to cut request volume.

### DexScreener (discovery)

DexScreener (`https://api.dexscreener.com`, in
`frontend/src/server/discovery/providers/dexscreener.ts`) has no fallback URL
and no key. During an outage, discovery polling
(`/api/cron/poll-discovery`) records failures and the discovery feed goes
stale; nothing else depends on it. No action is needed beyond watching for
recovery. Do not raise polling frequency to catch up.

### Execution providers (kill switches)

If a provider failure threatens execution, turn the capability off. The
app then runs recommendation-only:

`DISABLE_EXECUTION_PROVIDERS`, `DISABLE_QUOTE_PROVIDER`,
`DISABLE_SIMULATION_PROVIDER`, `DISABLE_EVM_SUBMISSION`,
`DISABLE_STELLAR_SUBMISSION`, `DISABLE_CONFIRMATION_POLLING`,
`DISABLE_SUPABASE_WRITES`.

> These are read with `Boolean(process.env.X)`: **any non-empty value turns
> the switch on, including `0` and `false`.** To turn one off again, delete
> the variable; do not set it to `0`.

## 4. Verify honest degraded mode

While a provider is out, the app must say so rather than show stale or
invented data as fresh.

- [ ] Token scan (`/scan`): agent results for the affected source show a
      degraded or missing-data state with a confidence penalty, not a clean
      verdict (see `frontend/src/components/AgentResultPanel.tsx`,
      `TokenScanClient.tsx`).
- [ ] Portfolio: balances from the failed source are marked unavailable or
      stale with their capture time, not shown as zero.
- [ ] Execution: quote/simulation failures block the action; nothing is
      submitted on a stale quote.
- [ ] `/api/health` shows the provider's circuit `open`, or the matching
      disable flag `true`.

## 5. Recovery

1. Confirm the upstream is healthy with the probes in section 3 for at least
   10 minutes.
2. Restore the original primary URL or key if you swapped it, and redeploy.
3. Delete any `DISABLE_*` variables you set (do not set them to `0`).
4. Check `providerCircuits` is back to `closed` and `alerts.status` shows no
   breach.
5. Run `npm run smoke` and `npm run test:stellar-rpc` against production.

## 6. Escalation

| Condition | Action |
| --- | --- |
| Every configured Stellar RPC is unhealthy or more than the tolerance behind | SEV-1; disable Stellar submission; post status update |
| Primary and all fallbacks for any network down > 30 min | SEV-2; status page; contact provider support |
| Execution kill switch engaged | Notify maintainers; post-incident review required |
| Rate limits persist after key rotation | Contact provider about quota; reduce cron frequency |

## Related

- [RUNBOOKS.md](../RUNBOOKS.md): RB-001 quote/simulation, RB-002 Stellar RPC, RB-003 EVM RPC
- [PROVIDER_RESILIENCE.md](../PROVIDER_RESILIENCE.md)
- [ENVIRONMENT_VARIABLES.md](../ENVIRONMENT_VARIABLES.md)
- [x402-dispute-investigation.md](x402-dispute-investigation.md)
