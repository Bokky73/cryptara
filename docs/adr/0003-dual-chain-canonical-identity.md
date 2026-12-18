# ADR 0003: Dual-Chain Canonical Token Identity

## Status
Accepted

## Context
Cryptara scans, watches and compares tokens on EVM chains and on Stellar
(classic assets and Soroban contracts). Symbols and names are not identities:
many unrelated tokens share `PEPE`, `AI` or `DOGE`, and look-alike Unicode can
make two labels render the same. An EVM address means nothing without its
chain, and a Stellar asset code means nothing without its issuer.

If two records use different keys for the same asset, watchlist entries
duplicate, report comparisons silently compare different tokens, and a scan
can be attached to the wrong asset.

## Decision
Every token is identified by a **chain family**, a **network** and an
**on-chain anchor**, in that order. Labels (symbol, name, logo, links) are
evidence attached to an identity, never part of the key.

1. **Chain family** is `evm` or `stellar`, decided by `getChainFamily()` in
   `frontend/src/lib/chainIdentity.ts`. Any chain string that is `stellar` or
   starts with `stellar-`/`stellar:` is Stellar; everything else is EVM.
2. **Network** is normalised by `normalizeNetwork()`: lower case, length-
   bounded, and for Stellar mapped through the known network aliases. A
   Stellar network can never be stored as an EVM network
   (`cross_family_identifier`).
3. **Anchor** depends on the asset kind:

   | Kind | Anchor | Normalisation |
   | --- | --- | --- |
   | EVM token | contract address | lower-cased `0x` address (`canonicalizeAddress`) |
   | Stellar classic asset | `CODE` + issuer `G...` | upper-cased code, validated issuer (`canonicalClassicAssetKey` → `classic:CODE:G...`) |
   | Soroban contract / SAC | contract `C...` | validated strkey, kept as-is |
   | Stellar native | `native` | — |

4. **Key formats.** The resolver produces CAIP-style keys:
   - `eip155:<network>/erc20:<lowercase address>`
   - `stellar:<network>/asset:classic:<CODE>:<ISSUER>`
   - `stellar:<network>/asset:<C... contract>`
   - `stellar:<network>/asset:native`

   Signed risk snapshots use the flat form
   `<chainFamily>:<network>:<identity.kind>:<canonicalId>`
   (`canonicalAssetIdentity()` in `frontend/src/server/snapshots/canonical.ts`).
5. **No anchor, no identity.** `resolveCanonicalTokenIdentity()` returns
   `unresolved` or `rejected` when there is no valid contract, issuer asset or
   native anchor. A symbol alone never resolves. Several different candidates
   resolve to `ambiguous`. A label with zero-width characters, homoglyphs or
   mixed scripts is `rejected` until the user explicitly acknowledges the
   warning.
6. **Cross-asset comparisons are refused.**
   `frontend/src/server/research/report-comparison/identityGuard.ts` compares
   `canonicalId`s and refuses to diff snapshots of different assets.

## Implementing files
- `frontend/src/lib/chainIdentity.ts`: `getChainFamily`, `normalizeNetwork`, `canonicalizeAddress`, `canonicalClassicAssetKey`, `createAssetIdentity`
- `frontend/src/server/identity/canonicalResolver.ts`: `resolveCanonicalTokenIdentity`, `CanonicalTokenRegistry`
- `frontend/src/server/identity/identityGraph.ts`: `buildCanonicalTokenId`, `collisionProneSymbols`, `getSymbolCollisionRisk`
- `frontend/src/server/identity/tokenIdentity.ts`: `resolveTokenIdentity`, `buildCanonicalAssetId`, `getWatchlistIdentityKey`
- `frontend/src/server/snapshots/canonical.ts`: `canonicalAssetIdentity`
- `frontend/src/server/storage/migrations/20260728_chain_aware_identity.sql`: chain-aware identity columns
- Tests: `frontend/src/server/identity/canonicalResolver.test.ts`

## Invariants
- A key MUST include the chain family and the network. Two keys that differ only by network are different assets.
- EVM addresses MUST be compared lower-cased. Stellar strkeys MUST NOT be lower-cased.
- A symbol or name MUST NOT be used as an identity key or a join key.
- A Stellar classic asset MUST carry its issuer.

## Consequences
- **Positive**: watchlists, snapshots and comparisons agree on what "the same token" means, and same-symbol spoofing cannot merge two assets.
- **Trade-off**: inputs without an anchor (a bare ticker) can be scanned for discovery but cannot be stored as a resolved identity.
- **Known debt**: there are several key builders. `buildCanonicalTokenId` (identity graph), `buildCanonicalAssetId` (watchlist) and `canonicalAssetIdentity` (snapshots) produce slightly different strings for the same asset; for example the watchlist uses `stellar:<network>/asset:CODE:ISSUER` without the `classic:` prefix. New code should call `resolveCanonicalTokenIdentity()`. Merging the builders into one is tracked as follow-up work, not part of this decision.

## Related
- [CHAIN_AWARE_IDENTITY_MIGRATION.md](../CHAIN_AWARE_IDENTITY_MIGRATION.md)
- [RISK_SNAPSHOT_SCHEMA.md](../RISK_SNAPSHOT_SCHEMA.md)
