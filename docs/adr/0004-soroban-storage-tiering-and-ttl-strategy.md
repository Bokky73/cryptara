# ADR 0004: Soroban Storage Tiering and TTL Strategy

## Status
Accepted

## Context
Soroban has three storage tiers with different cost, size and archival rules:

| Tier | Lifetime | After expiry | Cost profile |
| --- | --- | --- | --- |
| `instance` | Shares the contract instance's TTL | Archived, restorable | Loaded on **every** call; all keys share one entry and its size limit |
| `persistent` | Own TTL per key | Archived, restorable | Paid per key, only when touched |
| `temporary` | Own TTL per key | **Deleted**, not restorable | Cheapest; for data that may safely disappear |

Putting a per-user or ever-growing key in `instance` storage makes every call
to the contract slower and more expensive, and eventually hits the instance
entry size limit. Putting replay-protection data in `temporary` storage with a
TTL shorter than the thing it protects re-opens the replay window.

## Decision
All five Soroban contracts (`audit-registry`, `governance`, `policy`,
`risk-registry`, `vault`) follow these rules.

1. **`instance` is only for small, bounded, contract-wide configuration**:
   owner/admin, agent, governance address, pause flag, thresholds, delays,
   counters. Never a key parameterised by a user, intent or record.
2. **`persistent` is for records that must survive**: policy decisions,
   vault entries, audit records, risk records, publishers, proposals.
3. **`temporary` is only for data whose loss is safe**, and its TTL MUST
   cover the data's full validity window. The audit registry's intent replay
   guard is the reference: it stores `DataKey::Intent(user, intent_id)` in
   temporary storage with a TTL of `ceil((expires_at - now) / 5) + 12` ledgers,
   so the marker cannot expire before the intent itself does.
4. **TTL constants** (assuming 5-second ledgers, written as
   `days * 24 * 60 * 60 / 5`):

   | Constant | Threshold | Extend to | Used for |
   | --- | --- | --- | --- |
   | `INSTANCE_TTL_*` | 30 days | 120 days | all contracts |
   | `ENTRY_TTL_*` / `LEDGER_TTL_*` / `RECORD_TTL_*` / `PUBLISHER_TTL_*` | 60 days | 365 days | persistent records |
   | `UPGRADE_TTL_*` (governance) | 7 days | 60 days | pending upgrade entries |

5. **Bump on touch.** Each contract has a `bump_instance`/`bump_instance_ttl`
   helper called from state-changing entry points, and an
   `extend_entry`-style helper called whenever a persistent record is written
   or read on a hot path.
6. **Archived entries are restored, not re-created.** Operators follow
   [STORAGE_LIFETIME_DIAGNOSTICS.md](../STORAGE_LIFETIME_DIAGNOSTICS.md).

## Implementing files
- `soroban/contracts/audit-registry/src/lib.rs`: TTL constants (lines ~34–37), intent replay guard in temporary storage, `is_intent_used`
- `soroban/contracts/governance/src/lib.rs`: TTL constants including `UPGRADE_TTL_*`; signers, threshold and delays in instance storage
- `soroban/contracts/policy/src/lib.rs`: `bump_instance`, `extend_entry`
- `soroban/contracts/risk-registry/src/lib.rs`: `RECORD_TTL_*`, `PUBLISHER_TTL_*`
- `soroban/contracts/vault/src/lib.rs`: `INSTANCE_TTL_*`, `LEDGER_TTL_*`

## Invariants
- A `DataKey` variant that takes an `Address`, id or hash MUST NOT be stored in `instance` storage.
- A temporary key used for replay protection MUST have a TTL at least as long as the window it protects.
- Every write to persistent storage MUST be followed by a TTL extension of that key.

## Consequences
- **Positive**: per-call cost stays flat as users grow; replay guards cannot silently expire; archived state is recoverable.
- **Trade-off**: persistent keys must be restored after long inactivity, which costs an extra transaction.
- **Known exception (to fix)**: `policy` still stores `DataKey::Nonce(Address)` in **instance** storage (`env.storage().instance().get/set(&nonce_key)` in the decision-creation path). It is per-user and unbounded, so it breaks invariant 1. Moving it to `persistent` storage, with a migration for existing nonces, should be done in a separate contract change.

## Related
- [STORAGE_LIFETIME_DIAGNOSTICS.md](../STORAGE_LIFETIME_DIAGNOSTICS.md)
- [V3_CONTRACT_SPEC.md](../V3_CONTRACT_SPEC.md)
