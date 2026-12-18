# Smart Contract Upgrade Checklist

This guide is the operational checklist for executing a governance-gated smart contract upgrade on **both** Cryptara chains:

- **EVM** — `CryptaraTimelock` (`backend/contracts/contracts/CryptaraTimelock.sol`)
- **Soroban** — `GovernanceContract` + `upgrade` (`soroban/contracts/governance/src/timelock.rs`)

Every upgrade is a **two-phase ceremony**: (1) propose/queue, (2) execute after the timelock delay. Never skip the dry-run, never skip the post-upgrade smoke checks, and never execute an upgrade whose artifact hash does not match the hash that was reviewed and approved.

> **Golden rule:** the bytes you reviewed are the bytes you deploy. Record the SHA-256 of every artifact (WASM / bytecode) in the upgrade ticket *before* proposing, and re-verify it immediately before executing.

---

## 0. Roles & Responsibilities

| Role | Responsibility |
| --- | --- |
| **Proposer** | Encodes the upgrade calldata, submits the proposal/queue transaction, and attaches the artifact hashes to the ticket. |
| **Signers / Approvers** | Independently decode and verify the calldata (target, selector, payload, delay) before signing. |
| **Executor** | Executes the queued operation after the delay elapses and within the grace period. |
| **Verifier** | Runs the post-upgrade smoke checks and signs off on the ticket. |

A single person must **not** fill more than one of Proposer / Signer / Executor for the same upgrade.

---

## 1. Pre-Upgrade Checklist (Both Chains)

Complete every item before any on-chain transaction is submitted.

### 1.1 Scope & Review

- [ ] Upgrade ticket exists and links to the audited diff / PR.
- [ ] Security review / audit sign-off is attached (or an explicit waiver is recorded for non-security changes).
- [ ] Storage layout compatibility verified (no slot reordering/removal for upgradeable EVM proxies; Soroban `DataKey`/instance-storage keys unchanged or migrated).
- [ ] New/changed external entrypoints are documented in `docs/SMART_CONTRACT_INTEGRATION_GUIDE.md`.
- [ ] Rollback plan documented (previous artifact hash + the exact proposal that would restore it).

### 1.2 Build & Artifact Integrity

- [ ] Contracts built from a clean checkout of the tagged commit (`git status` clean, tag recorded in ticket).
- [ ] Reproducible build verified; compiler version and optimizer settings recorded.
- [ ] **SHA-256 of every artifact recorded in the ticket:**
  ```bash
  # EVM bytecode
  sha256sum backend/contracts/artifacts/contracts/**/*.json
  # Soroban WASM
  sha256sum soroban/target/wasm32-unknown-unknown/release/*.wasm
  ```
- [ ] Artifact hashes match the hashes produced by the deploy scripts (see §2.1 and §3.1).

### 1.3 Environment Readiness

- [ ] Target network confirmed (testnet vs. mainnet) and written in the ticket.
- [ ] RPC endpoint, chain ID, and explorer URL confirmed for the target network.
- [ ] Deployer / proposer / executor addresses confirmed and funded for gas.
- [ ] Governance signer set confirmed current (no pending signer rotation).
- [ ] Timelock parameters read from chain and recorded:
  - EVM: `minDelay()`, `maxDelay()`, `GRACE_PERIOD()`, `threshold()`
  - Soroban: governance threshold and timelock delay from `GovernanceContract` config

---

## 2. EVM Upgrade Ceremony — `CryptaraTimelock`

`CryptaraTimelock` gates upgrades behind a **propose → sign → execute** flow with a bounded delay window and a grace period.

### 2.1 Deploying / Wiring Governance

Governance contracts (timelock, multisig/governance wiring, ownership transfer) are deployed with:

```bash
cd backend/contracts
npx hardhat run scripts/deploy-governance.ts --network <network>
```

- [ ] `deploy-governance.ts` run against the target network; deployed addresses recorded in the ticket.
- [ ] Ownership of upgradeable contracts transferred to `CryptaraTimelock` (verify `owner()` on-chain).
- [ ] `minDelay`, `maxDelay`, `GRACE_PERIOD`, and `threshold` verified on-chain against the intended values.

### 2.2 Encoding the Upgrade Calldata

A timelock operation is identified by:

```
operationId = keccak256(abi.encode(target, selector, payload, delaySecs))
```

(Confirm the exact hashing helper in `CryptaraTimelock.sol` — use the contract's own `hashOperation`/`getOperationId` view rather than re-implementing it off-chain.)

Checklist for the encoded operation:

- [ ] **`target`** — the contract being upgraded (proxy admin / implementation / governance target). Verified against the deployed address in the ticket.
- [ ] **`selector`** — the 4-byte function selector of the upgrade entrypoint (e.g. `upgradeToAndCall(address,bytes)`). Confirm with:
  ```bash
  cast sig "upgradeToAndCall(address,bytes)"
  ```
- [ ] **`payload`** — ABI-encoded arguments (e.g. new implementation address + init calldata). Decoded independently by at least one Signer.
- [ ] **`delaySecs`** — must satisfy `minDelay() <= delaySecs <= maxDelay()`. Read both bounds on-chain and record them in the ticket.
- [ ] Operation ID computed and recorded in the ticket.

> **Delay window:** `delaySecs` below `minDelay` will revert on propose; above `maxDelay` will revert as well. Pick a delay that gives signers and the community enough time to review, but leaves margin before `GRACE_PERIOD` expires after execution becomes possible.

### 2.3 Propose

- [ ] Proposer submits the `propose(...)` transaction with `(target, selector, payload, delaySecs)`.
- [ ] Transaction confirmed; `OperationProposed` / equivalent event observed.
- [ ] Operation ID recorded; `isOperationPending(operationId)` (or equivalent view) returns `true`.

### 2.4 Collect Threshold Signatures

- [ ] At least `threshold()` distinct authorized signers have independently decoded and verified the operation.
- [ ] Each signer confirms: target address, selector, decoded payload, `delaySecs`, and artifact SHA-256.
- [ ] Signatures collected and submitted via the contract's `sign(...)` entrypoint (or off-chain aggregation, per `CryptaraTimelock.sol`).
- [ ] On-chain signature count reaches `threshold()`; verify via the contract's view function.

### 2.5 Execute (After Delay)

Execution is only valid **after** `delaySecs` has elapsed and **before** `GRACE_PERIOD` expires.

- [ ] Current block timestamp ≥ `proposedAt + delaySecs`.
- [ ] Current block timestamp ≤ `proposedAt + delaySecs + GRACE_PERIOD`.
- [ ] Executor submits `execute(...)` with the same `(target, selector, payload, delaySecs)`.
- [ ] Transaction confirmed; `OperationExecuted` / equivalent event observed.
- [ ] `isOperationExecuted(operationId)` (or equivalent) returns `true`.

> If the grace period lapses, the operation **cannot** be executed and must be re-proposed from scratch. Do not attempt to "extend" an expired operation.

### 2.6 EVM Post-Upgrade Smoke Checks

- [ ] New implementation address is live: read the proxy's implementation slot / `implementation()` and confirm it matches the approved artifact.
- [ ] `owner()` / admin roles unchanged and still point at `CryptaraTimelock`.
- [ ] Core read paths return expected values (e.g. `paused()`, config getters, version string).
- [ ] A representative write path succeeds on a fork or testnet dry-run (or a low-value mainnet call if applicable).
- [ ] Events emitted during execution match expectations.
- [ ] Explorer shows verified source for the new implementation (if verification is part of the release process).
- [ ] Monitoring/alerting dashboards show no error-rate spike in the 15 minutes after execution.

---

## 3. Soroban Upgrade Ceremony — `GovernanceContract` + `upgrade`

Soroban upgrades are queued through `GovernanceContract` (see `soroban/contracts/governance/src/timelock.rs`) and applied via the contract's `upgrade` entrypoint with the new WASM hash.

### 3.1 Build & Deploy the New WASM

```bash
cd soroban
./scripts/deploy-testnet.sh
```

`deploy-testnet.sh` builds the WASM, uploads it, and **prints the WASM SHA-256 hash**. That printed hash is the canonical artifact hash for the upgrade.

- [ ] `deploy-testnet.sh` run from a clean checkout of the tagged commit.
- [ ] **WASM SHA-256 hash printed by the script recorded in the ticket.**
- [ ] Hash independently re-computed and matched:
  ```bash
  sha256sum soroban/target/wasm32-unknown-unknown/release/<contract>.wasm
  ```
- [ ] Uploaded WASM hash on-chain matches the recorded hash (via `stellar contract upload` output or the returned wasm hash).

### 3.2 Queue the Proposal

- [ ] Proposal submitted to `GovernanceContract` with:
  - target contract ID,
  - `upgrade` entrypoint,
  - new WASM hash,
  - proposal metadata / description.
- [ ] Proposal ID recorded in the ticket.
- [ ] Proposal state is `Queued` / `Pending` (per `timelock.rs` state machine).
- [ ] Timelock delay read from `GovernanceContract` config and recorded.

### 3.3 Approvals

- [ ] Required governance threshold of approvals collected.
- [ ] Each approver independently verified the WASM SHA-256 hash against the ticket.
- [ ] Proposal state transitions to `Approved` / `Ready` (per `timelock.rs`).

### 3.4 Dry-Run Simulation

**Always simulate before executing.** Soroban's `--dry-run` flag lets you simulate the invocation without submitting it.

- [ ] Simulate the `upgrade` invocation against the target contract:
  ```bash
  stellar contract invoke \
    --id <governance-contract-id> \
    --network <network> \
    --source <executor-key> \
    --dry-run \
    -- upgrade \
    --wasm-hash <recorded-sha256>
  ```
- [ ] Simulation succeeds with no auth or budget errors.
- [ ] Simulation output confirms the expected WASM hash is being applied.
- [ ] Any ledger-entry footprint / resource warnings reviewed and accepted.

> If the dry-run fails, **stop**. Do not submit the real transaction. Diagnose auth, threshold, delay, or hash mismatch first.

### 3.5 Execute

- [ ] Timelock delay has elapsed (verify ledger timestamp ≥ proposal ready time).
- [ ] Executor submits the `upgrade` invocation (without `--dry-run`).
- [ ] Transaction confirmed; proposal state transitions to `Executed`.
- [ ] New WASM hash is live on the target contract (verify via `stellar contract info` or the contract's version/hash getter).

### 3.6 Soroban Post-Upgrade Smoke Checks

- [ ] Target contract's live WASM hash matches the recorded SHA-256.
- [ ] Core read entrypoints return expected values (config getters, version, admin).
- [ ] A representative write entrypoint succeeds (on testnet or via simulation on mainnet).
- [ ] Governance contract state is consistent (no stuck proposals, threshold intact).
- [ ] Events emitted during execution match expectations.
- [ ] Monitoring/alerting dashboards show no error-rate spike in the 15 minutes after execution.

---

## 4. Cross-Chain Coordination

When an upgrade touches **both** chains (e.g. a shared protocol change):

- [ ] Both chains' artifacts built from the **same tagged commit**.
- [ ] Both chains' artifact hashes recorded in the same ticket.
- [ ] Execution order documented (which chain goes first, and why).
- [ ] Rollback plan covers **both** chains independently.
- [ ] Post-upgrade smoke checks run on **both** chains before the ticket is closed.

---

## 5. Rollback Procedure

If a post-upgrade smoke check fails:

1. **Freeze** — pause the affected contract if a pause entrypoint exists; otherwise halt dependent services.
2. **Assess** — determine whether the issue is in the new implementation or in the upgrade wiring.
3. **Revert** — propose a new timelock operation (EVM) or governance proposal (Soroban) that restores the previous artifact hash recorded in §1.2.
4. **Re-run** the full ceremony (propose → sign → execute) for the rollback. Rollbacks are **not** exempt from the timelock.
5. **Post-mortem** — document root cause and update this checklist if a gap was found.

---

## 6. Ticket Template

Copy this into the upgrade ticket and fill every field:

```
Upgrade: <name>
Commit / tag: <sha>
Chains: [ ] EVM  [ ] Soroban

Artifacts:
  EVM bytecode SHA-256:   <hash>
  Soroban WASM SHA-256:   <hash>

EVM:
  target:        <address>
  selector:      <0x........>
  payload:       <0x........>
  delaySecs:     <n>   (minDelay=<n>, maxDelay=<n>, GRACE_PERIOD=<n>)
  operationId:   <0x........>
  propose tx:    <hash>
  execute tx:    <hash>

Soroban:
  governance id: <contract-id>
  proposal id:   <id>
  wasm hash:     <sha256>
  dry-run:       [ ] passed
  execute tx:    <hash>

Signers:   <list>
Executor:  <address>
Verifier:  <address>

Post-upgrade smoke checks:
  EVM:     [ ] passed
  Soroban: [ ] passed

Rollback artifact hashes:
  EVM:     <hash>
  Soroban: <hash>
```

---

## 7. Reference Files

| File | Purpose |
| --- | --- |
| `backend/contracts/contracts/CryptaraTimelock.sol` | EVM timelock: `propose`, `sign`, `execute`, `minDelay`, `maxDelay`, `GRACE_PERIOD`, `threshold`, operation-id hashing. |
| `backend/contracts/scripts/deploy-governance.ts` | Deploys and wires EVM governance/timelock contracts. |
| `soroban/contracts/governance/src/timelock.rs` | Soroban governance proposal queue, approvals, and timelock state machine. |
| `soroban/scripts/deploy-testnet.sh` | Builds, uploads, and prints the WASM SHA-256 hash for Soroban contracts. |
| `docs/SMART_CONTRACT_INTEGRATION_GUIDE.md` | Integration reference for contract entrypoints. |
| `docs/guides/PERFORMANCE_PROFILING_GUIDE.md` | Companion guide for diagnosing frontend regressions after an upgrade. |

---

## 8. Quick Reference

**EVM operation ID:**
```
operationId = keccak256(abi.encode(target, selector, payload, delaySecs))
```

**EVM delay bounds:** `minDelay() <= delaySecs <= maxDelay()`

**EVM execution window:** `proposedAt + delaySecs <= now <= proposedAt + delaySecs + GRACE_PERIOD`

**Soroban dry-run:**
```bash
stellar contract invoke --id <gov-id> --network <net> --source <key> --dry-run -- upgrade --wasm-hash <sha256>
```

**Artifact hashing:**
```bash
sha256sum soroban/target/wasm32-unknown-unknown/release/*.wasm
sha256sum backend/contracts/artifacts/contracts/**/*.json