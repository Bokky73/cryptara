# Incident Runbook: Key Compromise (Agent Key and Governance/Timelock Signer)

> **Severity**: SEV-1. Start containment first and write it up later.
> **Owner**: on-call maintainer, plus a second maintainer as witness.
> **Applies to**: EVM (`CryptaraPolicy`/`CryptaraPolicyV2`, `CryptaraVault`,
> `CryptaraAudit`, `CryptaraTimelock`) and Soroban (`policy`, `vault`,
> `audit-registry`, `governance`).

This runbook covers the two highest-severity key compromises:

- **Scenario A**: the automated **agent key** has leaked.
- **Scenario B**: a **multisig/timelock signer key** (EVM `CryptaraTimelock` or
  Soroban `governance`) has leaked.

The [emergency pause procedure](emergency-pause-procedure.md) covers general
pauses. This runbook takes priority for key compromise.

Every contract call below was checked against
`backend/contracts/contracts/*.sol` and `soroban/contracts/*/src/lib.rs`. If
a call reverts with "not authorized", you are using the wrong key. Do not
retry with other keys at random; check the role table first.

---

## 0. Variables

Set these in your shell before you start. Never paste private keys into chat,
tickets or this document.

```bash
# EVM
export RPC_URL=...                 # chain RPC
export POLICY=0x...                # CryptaraPolicy / CryptaraPolicyV2
export VAULT=0x...                 # CryptaraVault
export AUDIT=0x...                 # CryptaraAudit
export TIMELOCK=0x...              # CryptaraTimelock
export EMERGENCY_ACCOUNT=...       # cast wallet name (cast wallet import) for the emergency admin
export OWNER_ACCOUNT=...           # cast wallet name for the policy owner
export REASON=$(cast keccak "INC-<id>: key compromise")   # bytes32 reason hash

# Soroban
export NETWORK=mainnet             # or testnet
export POLICY_ID=C...
export VAULT_ID=C...
export AUDIT_ID=C...
export GOVERNANCE_ID=C...
export EMERGENCY_KEY=emergency     # `stellar keys` identity of the emergency admin
export OWNER_KEY=owner             # `stellar keys` identity of the policy owner
export EMERGENCY_ADDR=$(stellar keys address $EMERGENCY_KEY)
export OWNER_ADDR=$(stellar keys address $OWNER_KEY)
```

### Who can do what

| Action | EVM | Soroban |
| --- | --- | --- |
| Pause policy | `pause(bytes32)`: owner or emergency admin (V2 also timelock) | `pause(caller)`: owner or emergency admin |
| Unpause policy | `unpause(bytes32)`: owner (V2 also timelock) | `unpause(caller)`: owner or emergency admin |
| Revoke a policy decision | `revokePolicy(bytes32)`: owner or emergency admin | `revoke_policy(caller, decision_hash)` |
| Revoke an intent | `revokeIntent(bytes32)`: owner or emergency admin | `revoke_intent(intent_hash)`: owner |
| Rotate policy agent | `setAgent(address)`: owner | `set_agent(new_agent)`: owner |
| Revoke agent in audit log | `revokeAgent(address)`: **each user** | `revoke_agent(user, agent)`: **each user** |
| Pause timelock/governance | `pause()`: emergency admin | `pause(caller)`: emergency admin |
| Cancel queued proposal | `cancel(bytes32)`: proposer, signer or emergency admin, **only while not paused** | `cancel(canceller, proposal_id)`: same, **only while not paused** |
| Replace signer set | `setSigners(address[],uint256)`: only through a timelock proposal (`onlySelf`) | `update_signers(caller, signers, threshold)`: emergency admin |
| Unpause timelock/governance | `unpause()`: only through a timelock proposal (`onlySelf`) | `unpause(caller)`: emergency admin |

> The **vault agent cannot be rotated**. EVM `CryptaraVault.agent` is
> `immutable`, and the Soroban `vault` sets the agent once in `initialize`
> with no setter. Rotating the vault agent means deploying a new vault (see A4).

---

## Scenario A: Compromised agent key

### A1. Contain (target: under 5 minutes)

1. **Engage the Auto-Mode kill switch** so the backend stops proposing or
   executing anything:

   ```bash
   # Signed-in operator session (wallet-session cookie) required
   curl -sS -X POST "$BASE_URL/api/auto-mode/kill-switch" \
     -H 'content-type: application/json' --cookie "gr_wallet_session=$SESSION" \
     -d '{"action":"engage","chainFamily":"evm","network":"<network>","actor":"<you>","reason":"INC-<id> agent key compromise"}'
   # repeat with "chainFamily":"stellar"
   ```

2. **Pause the policy contracts:**

   ```bash
   cast send $POLICY "pause(bytes32)" $REASON --rpc-url $RPC_URL --account $EMERGENCY_ACCOUNT

   stellar contract invoke --id $POLICY_ID --source $EMERGENCY_KEY --network $NETWORK \
     -- pause --caller $EMERGENCY_ADDR
   ```

3. **Revoke outstanding intents.** Pausing blocks new decisions and
   `executeIntent`, but the vault's withdrawal path (`consumeIntent` on EVM,
   `get_intent_validity` on Soroban) does not check the pause flag. Any
   intent created before the pause can still be consumed until it is revoked
   or expires. List unexecuted, unexpired intents from the indexer or events
   (`IntentCreated`), then revoke each one:

   ```bash
   cast send $POLICY "revokeIntent(bytes32)" <INTENT_HASH> --rpc-url $RPC_URL --account $EMERGENCY_ACCOUNT

   stellar contract invoke --id $POLICY_ID --source $OWNER_KEY --network $NETWORK \
     -- revoke_intent --intent_hash <INTENT_HASH_HEX>
   ```

   Also revoke any live policy decisions the agent created:

   ```bash
   cast send $POLICY "revokePolicy(bytes32)" <DECISION_HASH> --rpc-url $RPC_URL --account $EMERGENCY_ACCOUNT

   stellar contract invoke --id $POLICY_ID --source $EMERGENCY_KEY --network $NETWORK \
     -- revoke_policy --caller $EMERGENCY_ADDR --decision_hash <DECISION_HASH_HEX>
   ```

4. **Remove the key from the server.** Delete the agent key from the
   deployment's secret store and redeploy, so nothing can sign with it again.

### A2. Rotate the policy agent

```bash
cast send $POLICY "setAgent(address)" <NEW_AGENT> --rpc-url $RPC_URL --account $OWNER_ACCOUNT
cast call $POLICY "agent()(address)" --rpc-url $RPC_URL           # verify

stellar contract invoke --id $POLICY_ID --source $OWNER_KEY --network $NETWORK \
  -- set_agent --new_agent <NEW_AGENT_G_ADDRESS>
stellar contract invoke --id $POLICY_ID --network $NETWORK -- agent   # verify
```

Generate the new agent key on an offline or HSM-backed machine. Never reuse
or derive it from the old one.

### A3. Audit-log authorizations (user action)

`CryptaraAudit.authorizeAgent` / `audit-registry.authorize_agent` are
per-user grants that only the user can change. Tell affected users, and the
in-app banner, to revoke the old agent:

```bash
# by each user, from their own wallet
cast send $AUDIT "revokeAgent(address)" <OLD_AGENT> --rpc-url $RPC_URL --account <user>

stellar contract invoke --id $AUDIT_ID --source <user> --network $NETWORK \
  -- revoke_agent --user <USER_G_ADDRESS> --agent <OLD_AGENT_ADDRESS>
```

To check a user's state: `authorizationOf(user, agent)` (EVM) or
`authorization_of` / `is_agent_live` (Soroban).

### A4. Vault

Users can always pull their own funds: `userWithdraw(token, amount)` (EVM)
and `user_withdraw(user, token, amount)` (Soroban) do not depend on the
agent or on the policy pause. Tell users this in the incident notice.

Because the vault agent is immutable, a vault that trusts the compromised
agent must be retired:

1. Keep the policy paused and every outstanding intent revoked (A1.3), so the
   old agent has nothing it can consume.
2. Deploy a new vault with the new agent (`npm --prefix backend/contracts run`
   deploy scripts / `soroban/scripts/deploy-testnet.sh`, following
   [pubnet-deploy-procedure.md](pubnet-deploy-procedure.md)).
3. Point the policy at it: `setVault(address)` (EVM owner). On Soroban the
   vault is initialised with the policy address, so deploy the new vault
   against the existing policy.
4. Ask users to withdraw from the old vault and deposit into the new one.

---

## Scenario B: Compromised timelock/governance signer

### B1. Cancel malicious proposals FIRST

`cancel` reverts while the timelock/governance contract is paused
(`whenNotPaused` / `require_not_paused`). **Cancel before you pause.**

1. List pending proposals:

   ```bash
   cast call $TIMELOCK "getPendingCount()(uint256)" --rpc-url $RPC_URL
   cast call $TIMELOCK "getPendingQueue(uint256,uint256)" 0 50 --rpc-url $RPC_URL
   cast call $TIMELOCK "getProposal(bytes32)" <PROPOSAL_ID> --rpc-url $RPC_URL
   ```

   On Soroban, read `ProposalCreated` events for `$GOVERNANCE_ID` from the
   indexer or `stellar events --id $GOVERNANCE_ID --network $NETWORK`.

2. Cancel every proposal created or signed by the compromised signer, and any
   you cannot account for:

   ```bash
   cast send $TIMELOCK "cancel(bytes32)" <PROPOSAL_ID> --rpc-url $RPC_URL --account $EMERGENCY_ACCOUNT

   stellar contract invoke --id $GOVERNANCE_ID --source $EMERGENCY_KEY --network $NETWORK \
     -- cancel --canceller $EMERGENCY_ADDR --proposal_id <PROPOSAL_ID_HEX>
   ```

### B2. Pause

```bash
cast send $TIMELOCK "pause()" --rpc-url $RPC_URL --account $EMERGENCY_ACCOUNT

stellar contract invoke --id $GOVERNANCE_ID --source $EMERGENCY_KEY --network $NETWORK \
  -- pause --caller $EMERGENCY_ADDR
```

While paused, EVM `propose` only accepts an unpause proposal, and nothing
else can be queued.

### B3. Rotate the signer set

**Soroban:** the emergency admin replaces the set directly (signer count and
threshold must be within `MIN_SIGNERS`..`MAX_SIGNERS`):

```bash
stellar contract invoke --id $GOVERNANCE_ID --source $EMERGENCY_KEY --network $NETWORK \
  -- update_signers --caller $EMERGENCY_ADDR \
     --new_signers '["<G1>","<G2>","<G3>"]' --new_threshold 2
stellar contract invoke --id $GOVERNANCE_ID --network $NETWORK -- signers     # verify
stellar contract invoke --id $GOVERNANCE_ID --network $NETWORK -- threshold   # verify
```

**EVM:** `setSigners` is `onlySelf`, so it must go through the timelock. The
remaining honest signers propose it, sign it up to the threshold, wait out
the delay and execute it. The timelock cannot do this while paused, so:

1. If the remaining honest signers still meet the threshold and the
   compromised signer alone cannot, unpause through a proposal
   (`propose` accepts an unpause proposal while paused), then:

   ```bash
   DATA=$(cast abi-encode "f(address[],uint256)" "[<S1>,<S2>,<S3>]" 2)
   cast send $TIMELOCK "propose(address,bytes4,bytes,uint256)" \
     $TIMELOCK $(cast sig "setSigners(address[],uint256)") $DATA <DELAY_SECS> \
     --rpc-url $RPC_URL --account <honest-signer>
   cast send $TIMELOCK "sign(bytes32)" <PROPOSAL_ID> --rpc-url $RPC_URL --account <honest-signer-n>
   # after effectiveAt:
   cast send $TIMELOCK "execute(bytes32)" <PROPOSAL_ID> --rpc-url $RPC_URL --account <honest-signer>
   ```

   Keep watching the queue during the delay and cancel anything the attacker
   queues (B1).

2. If the attacker can reach the threshold on their own, keep the timelock
   paused, move control away from it (for example
   `cancelPendingAdmin`/`proposeAdmin` flows on contracts it administers,
   where they are not themselves timelock-gated), and redeploy governance.
   Escalate to all maintainers before doing this.

Also rotate the emergency admin if it may be exposed:
`setEmergencyAdmin(address)` (EVM timelock, `onlySelf`; EVM policy, owner:
`proposeEmergencyAdmin` → `acceptEmergencyAdmin`) and
`set_emergency_admin(admin)` (Soroban policy, owner).

---

## Post-incident (both scenarios)

1. **Revoke web sessions** of affected operator wallets (see
   [ADR 0007](../adr/0007-httponly-wallet-session-and-revocation-model.md)).
   `POST /api/wallet-session/revoke` revokes the caller's own session;
   `revokeWalletSessionsForAddress()` in
   `frontend/src/server/security/walletSession.ts` revokes every session for
   an address.
2. **Export the audit trail** before anything is pruned:
   `POST /api/wallet-privacy/audit-export` (signed-in session of the affected wallet), plus contract
   events (`Paused`, `AgentRevoked`, `IntentRevoked`, `ProposalCancelled`,
   `SignersUpdated`) for the incident window.
3. **Verify before unpausing.** Every box must be ticked:
   - [ ] `agent()` returns the new agent on EVM and Soroban.
   - [ ] No unexecuted, unexpired intent or live decision was created by the old agent.
   - [ ] Timelock/governance pending queue contains only proposals you can account for.
   - [ ] `signers()` / `threshold()` show the new set; the compromised address is gone.
   - [ ] The old keys are deleted from every secret store and CI.
   - [ ] Kill switch is still engaged, and a dry run on testnet passed with the new keys.
4. **Unpause** in reverse order: governance/timelock, then policy, then
   re-enable Auto Mode (`"action":"reenable"`).
5. **Write the post-mortem** within 5 working days and link it from the
   incident ticket.

> **Note:** [emergency-pause-procedure.md](emergency-pause-procedure.md) lists
> `emergencyPause()` on the policy and `pause()` on the vault. Those functions
> do not exist in the current contracts. Use the calls in this runbook:
> `pause(bytes32)` on the policy; the vault has no pause.

## Related

- [emergency-pause-procedure.md](emergency-pause-procedure.md)
- [rollback-procedure.md](rollback-procedure.md)
- [authorization-model.md](authorization-model.md)
- [../RUNBOOKS.md](../RUNBOOKS.md)
