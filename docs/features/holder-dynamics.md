# Holder dynamics

## Overview

Read-only EVM holder concentration and snapshot movement workbench. It compares holder balances at two block heights of one ERC-20 token and reports concentration, coverage and transfer movements. Addresses are chain-scoped (`<network>:<address>`). Truncated holder lists never claim total supply coverage. Zero-address events are mint/burn. Reorged block windows are `non_comparable`, not a trend. The analysis never changes the risk score (`scoreUnchanged: true`).

Source: `frontend/src/server/research/holder-dynamics/` (`schema.ts`, `service.ts`, `labels.ts`).

## API Contract

`POST /api/insights/holder-dynamics`

Rate limit: 20 requests/minute (`holder-dynamics:read`). Requires a wallet session with `portfolio:read` for the supplied wallet.

Request body:

| Field | Type | Rule |
| --- | --- | --- |
| `walletAddress` | string | valid EVM address |
| `network` | string | supported EVM network id (see `frontend/src/lib/evm/config.ts`) |
| `walletNetwork` | string | must equal `network` |
| `tokenAddress` | string | valid EVM address |
| `fromBlock` | integer | positive |
| `toBlock` | integer | positive, `>= fromBlock` |

Responses: `200` with a `HolderDynamicsResult`; `400 invalid_request` for a bad body; `403 auth_error` when the capability check fails; `503` when `state` is `unavailable`. Without a configured indexer the route serves a fixture reader.

## Deterministic Scoring Thresholds

Shares are integer basis points: `shareBps = floor(part * 10000 / whole)`, `null` when `whole <= 0`. The base is observed supply, or total supply when nothing is observed.

| Field | Definition |
| --- | --- |
| `topHolderShareBps` | largest holder balance / base |
| `top10ShareBps` | ten largest balances / base |
| `coverageRatio` | observed supply / reported total supply, `null` when total supply is unknown or 0 |

Holders sort by balance descending, ties by address ascending. `state` resolves in this order:

| State | Condition |
| --- | --- |
| `non_comparable` | a block hash is `reorg` |
| `unavailable` | block hash missing, no holders at `toBlock`, or a provider error |
| `truncated` | any holder row is flagged `truncated` |
| `partial` | observed supply is below total supply, or the from-snapshot and transfers are both empty (`indexing_gap`) |
| `complete` | otherwise |

Labels (`labels.ts`): `zero`, `treasury`/`exchange`/`pool` (fixture allowlist only), `contract` (bytecode at the snapshot block), `unknown`. No concentration threshold changes the score; callers decide what share is concerning.

## Evidence Schema

```json
{
  "network": "ethereum",
  "tokenAddress": "0x00000000000000000000000000000000000000ff",
  "decimals": 18,
  "fromBlock": 100,
  "toBlock": 110,
  "state": "complete",
  "totalSupplyRaw": "1000",
  "observedSupplyRaw": "1000",
  "coverageRatio": 1,
  "topHolderShareBps": 9000,
  "top10ShareBps": 10000,
  "holders": [
    { "key": "ethereum:0x0000000000000000000000000000000000000001", "network": "ethereum", "address": "0x0000000000000000000000000000000000000001", "balanceRaw": "900", "label": "treasury", "labelEvidence": "fixture treasury allowlist" }
  ],
  "buckets": [{ "label": "top1", "holderCount": 1, "balanceRaw": "900" }],
  "movements": [
    { "kind": "mint", "fromKey": null, "toKey": "ethereum:0x0000000000000000000000000000000000000001", "amountRaw": "50", "txHash": "0x1", "blockNumber": 105, "note": "mint between snapshots 100→110" }
  ],
  "warnings": [],
  "scoreUnchanged": true
}
```

`movements[].kind` is `mint`, `burn`, `transfer` or `indexing_gap`. Balances are raw decimal strings.

## Verification

```bash
cd frontend
npx vitest run tests/features/holder-dynamics
npx eslint src/server/research/holder-dynamics src/components/research/holder-dynamics tests/features/holder-dynamics
```

The suite covers concentration, truncated/missing lists, reorged windows and chain-scoped keys. CI runs it through `.github/workflows/feature-checks.yml`.
