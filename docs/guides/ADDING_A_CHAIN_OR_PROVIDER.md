# Adding a New EVM Chain or Stellar DEX/AMM Data Provider

Adding a chain or a data provider touches the frontend, the server, the
security headers and the contract tooling. Missing one touchpoint usually
shows up only after deploy: the browser blocks an RPC call because the CSP
lacks the origin, a scan resolves a token on the wrong chain, or a portfolio
silently omits balances. This guide lists every touchpoint in the order to
change it.

Read [CHAIN_CAPABILITY_MATRIX.md](../CHAIN_CAPABILITY_MATRIX.md) first: its
invariants apply to every change here (no cross-family fallback, no mock
data, no symbol-only identity, user-wallet signing only).

---

## Part A: a new EVM chain

Example: adding Scroll mainnet (chain id `534352`). Use one lowercase
network key everywhere (here `scroll`).

### A1. Chain registry and wallet config

| File | Change |
| --- | --- |
| `frontend/src/lib/chains.ts` | Add a `CHAIN_META` entry: `name`, `family: "evm"`, `explorerTxBaseUrl`, `explorerName`. If viem has no built-in definition, declare it with `defineChain` like `goatNetwork`. |
| `frontend/src/lib/wagmi.ts` | Add the chain to `chains` in `getDefaultConfig` **only** if users should connect and sign on it. Read-only support does not need a wallet chain. |
| `frontend/src/lib/scanNetworks.ts` | Add a `ScanNetwork` (`id`, `name`, `mark`, `color`, `chainFamily: "evm"`, `aliases`) and the provider IDs this chain uses: `dexScreenerChainId`, `goPlusChainId`, `covalentChainId`, optional `rpcUrl`. Leave an ID out when that provider does not support the chain; the scan then reports that source as unavailable. |
| `frontend/src/server/portfolio/realPortfolio.ts` | Add the GoldRush chain name to `goldRushChains` (and a logo), and document it in `GOLDRUSH_CHAINS` in `.env.example`, if portfolios should include it. |

### A2. Identity

| File | Change |
| --- | --- |
| `frontend/src/lib/chainIdentity.ts` | Nothing for a plain EVM chain: any network that is not Stellar is EVM, and `normalizeNetwork()` accepts lowercase keys. Make sure the key cannot be mistaken for a Stellar alias. |
| `frontend/src/server/identity/` | Nothing, unless the chain needs special address rules. Keys are `eip155:<network>/erc20:<lowercase address>`; see `canonicalResolver.ts`. |

### A3. Quotes and simulation

| File | Change |
| --- | --- |
| `frontend/src/server/providers/quote/evm.ts` | Check the DexScreener pair filter (`p.chainId === chain`) matches the new `dexScreenerChainId`. If a DEX aggregator (`ZeroXAggregatorAdapter`) supports the chain, add its numeric `chainId`. |
| `frontend/src/server/providers/quote/routing/index.ts` | `aggregateQuotes()` drops any quote whose `providerMeta.network` differs from its venue's `network` (`cross_network`). Venues for the new chain must carry the same network key as `scanNetworks.ts`. |
| `frontend/src/server/simulation/evm.ts` | Simulation goes through Alchemy (`ALCHEMY_API_KEY` / `ALCHEMY_SIMULATION_RPC_URL`). If Alchemy does not cover the chain, simulation must return unavailable for it, and execution stays blocked. |

### A4. Content Security Policy

`frontend/next.config.ts` builds `connect-src` from constants. Add every
origin the **browser** calls for the new chain (public RPC, explorer API used
client-side) to `evmRpcOrigins`. Server-only calls do not need CSP entries.
Use exact origins; avoid new wildcards.

### A5. Contracts (only if Cryptara contracts are deployed there)

| File | Change |
| --- | --- |
| `backend/contracts/hardhat.config.ts` | Add a `networks` entry (`url: process.env.<CHAIN>_RPC_URL ?? "<public rpc>"`, `accounts`), an `etherscan.apiKey` entry and a `customChains` entry (`chainId`, `apiURL`, `browserURL`). |
| `scripts/deploy-policy-evm.sh` | Add the network name to its accepted list if it validates one, and dry-run it: `bash scripts/deploy-policy-evm.sh --dry-run <network> release-manifests/latest.json`. |
| `.env.example` | Document `<CHAIN>_RPC_URL` and the explorer API key. |

### A6. Tests and docs

- Add the chain to `frontend/tests/providers/quote-evm.test.ts` and any
  scan-network tests (`frontend/src/lib/tokenQuery.test.ts`).
- Run `npm --prefix frontend run test:provider-resilience`: the new chain's
  providers must fail closed (unavailable, no mock data) when they time out.
- Update [CHAIN_CAPABILITY_MATRIX.md](../CHAIN_CAPABILITY_MATRIX.md) with
  what is supported on the chain (scan, portfolio, quotes, simulation,
  execution, contracts).

---

## Part B: a new Stellar DEX/AMM or Soroban data provider

Example: a Soroban AMM whose pools should appear in quotes, liquidity and
discovery.

### B1. Network config

| File | Change |
| --- | --- |
| `frontend/src/lib/stellar/config.ts` | Per-network endpoints. Add any provider base URL as a per-network setting (`stellar-testnet` / `stellar-pubnet`), never one URL for both. |
| `frontend/src/lib/stellar/failover.ts` | If the provider has fallbacks, follow the same pattern as `*_RPC_FALLBACK_URLS`. |
| `.env.example` | Document the new variables for both networks. |

### B2. Quote and swap adapters

| File | Change |
| --- | --- |
| `frontend/src/server/stellar/swap.ts` | `getStellarSwapQuote()` builds sell quotes; add the AMM as a source and keep `isStellarSwapQuoteFresh` / `isStellarSwapQuoteUsable` checks. |
| `frontend/src/server/providers/quote/stellar.ts` | Call the new source from `getStellarQuote()`. `quote/index.ts` dispatches every Stellar quote there by chain family, so nothing else needs registering. |
| `frontend/src/server/simulation/soroban.ts` | Any Soroban call the AMM needs (e.g. reading pool reserves) is simulated here; a failed simulation must block execution. |

All provider I/O should go through the provider adapter
(`frontend/src/server/providers/adapter.ts`) so it gets the timeout budget,
retries and circuit breaker (`PROVIDER_CIRCUIT_*`).

### B3. Identity

Pools and assets are keyed by network plus native identity: `native`,
`CODE:ISSUER` (`canonicalClassicAssetKey`) or a `C...` contract ID. A
Soroban token that wraps a classic asset (SAC) must resolve to the same
identity as the classic asset (`isSorobanSacContract` in
`frontend/src/server/identity/identityGraph.ts`). Never key a pool by symbol.

### B4. Discovery (optional)

To surface new pools in discovery, add a provider under
`frontend/src/server/discovery/providers/` (see `stellar.ts` and
`dexscreener.ts`) implementing `DiscoveryProvider`, and give it polling
limits in `defaultPollingConfigs` (`frontend/src/server/discovery/provider.ts`).
It runs from `/api/cron/poll-discovery`.

### B5. CSP

Add the provider's origin to `stellarOrigins` in `frontend/next.config.ts`
only if the browser calls it directly.

### B6. Contracts and deployment scripts

Only needed when Cryptara's own Soroban contracts must know about the
provider (for example an allowlisted pool). Deployment goes through
`soroban/scripts/deploy-testnet.sh` (dry run: `--dry-run`) and
[security/pubnet-deploy-procedure.md](../security/pubnet-deploy-procedure.md)
for pubnet.

### B7. Tests and docs

- Extend `frontend/tests/providers/quote-stellar.test.ts` with fixtures for
  the new provider, including a timeout and a malformed response.
- `npm --prefix frontend run test:provider-resilience` and
  `npm run test:stellar-rpc` must pass.
- Update [CHAIN_CAPABILITY_MATRIX.md](../CHAIN_CAPABILITY_MATRIX.md) and
  [STELLAR_DATA_LAYER.md](../STELLAR_DATA_LAYER.md).

---

## Checklist

**EVM chain**

- [ ] `lib/chains.ts` `CHAIN_META` entry (explorer links)
- [ ] `lib/wagmi.ts` chain, only if users sign on it
- [ ] `lib/scanNetworks.ts` entry with the provider IDs the chain supports
- [ ] GoldRush chain in `realPortfolio.ts` and `GOLDRUSH_CHAINS`, if portfolios cover it
- [ ] Quote routing and DexScreener chain id checked; simulation coverage confirmed or reported unavailable
- [ ] `next.config.ts` `evmRpcOrigins` for every browser-side origin
- [ ] `hardhat.config.ts` network, `etherscan.apiKey`, `customChains` (if contracts deploy there)
- [ ] `.env.example` variables
- [ ] Quote/scan tests, provider-resilience check
- [ ] `CHAIN_CAPABILITY_MATRIX.md` updated

**Stellar provider**

- [ ] Per-network config in `lib/stellar/config.ts` (+ failover)
- [ ] Adapter in `server/stellar/swap.ts` / `server/providers/quote/stellar.ts`, through the provider adapter
- [ ] Soroban simulation for any contract reads
- [ ] Identity by native / `CODE:ISSUER` / contract ID; SAC resolves to the classic asset
- [ ] Discovery provider and polling limits (optional)
- [ ] `next.config.ts` `stellarOrigins` if called from the browser
- [ ] `.env.example` variables for testnet and pubnet
- [ ] Stellar quote tests, provider-resilience check, `test:stellar-rpc`
- [ ] `CHAIN_CAPABILITY_MATRIX.md` and `STELLAR_DATA_LAYER.md` updated

## Verification

```bash
npm --prefix frontend run test:provider-resilience
npm --prefix frontend run test:stellar-config
npm run test:stellar-rpc
npx --prefix frontend vitest run tests/providers
node scripts/check-api-guards.mjs
```
