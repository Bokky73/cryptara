# Local Multi-Wallet Testing Guide (Anvil/Hardhat + MetaMask + Freighter + Stellar Quickstart)

This cookbook walks you through wiring **two local chains** (an EVM chain and a Stellar/Soroban chain) to **two browser wallets** (MetaMask and Freighter) so you can test real end-to-end wallet signing:

- **EIP-712** typed-data signing against `CryptaraPolicyV2`
- **SEP-10** authentication and **Soroban** contract invocation against `RiskRegistry`
- **x402** local test payments

> **Prerequisites**
> - Node.js 20+ and `pnpm` (or `npm`)
> - Docker + Docker Compose
> - MetaMask browser extension
> - Freighter browser extension
> - A terminal with `curl` and `jq`

---

## 0. Ports, Chain IDs, and Passphrases at a Glance

Keep this table handy — every command below uses these values.

| Service | URL / Port | Notes |
| --- | --- | --- |
| Next.js app | `http://localhost:3000` | `docker-compose.yml` → `app` |
| PostgreSQL | `localhost:5432` | `docker-compose.yml` → `postgres` |
| Jaeger UI | `http://localhost:16686` | `docker-compose.yml` → `jaeger` |
| OTLP gRPC | `localhost:4317` | `docker-compose.yml` → `jaeger` |
| OTLP HTTP | `localhost:4318` | `docker-compose.yml` → `jaeger` |
| Hardhat JSON-RPC | `http://127.0.0.1:8545` | `backend/contracts/hardhat.config.ts` |
| Hardhat chain ID | `31337` | `backend/contracts/hardhat.config.ts` |
| Anvil JSON-RPC | `http://127.0.0.1:8545` | Anvil default |
| Anvil chain ID | `31337` | Anvil default |
| Stellar Quickstart Horizon | `http://localhost:8000` | `docker run stellar/quickstart` |
| Stellar Quickstart Soroban RPC | `http://localhost:8000/soroban/rpc` | Quickstart exposes Soroban RPC on the same port |
| Stellar network passphrase (Standalone) | `Standalone Network ; February 2017` | Used by Quickstart `--standalone` |
| Stellar network passphrase (Testnet) | `Test SDF Network ; September 2015` | Used by `soroban/scripts/deploy-testnet.sh` |

> **Important:** The passphrase must match **exactly**, including spaces and the semicolon. A mismatch causes every signature to fail verification.

---

## 1. Start the Supporting Stack

Bring up Postgres, the app, and Jaeger first so the backend is ready when you start signing.

```bash
docker compose up -d postgres jaeger app
```

Verify:

```bash
curl -s http://localhost:3000/api/health | jq .
# Jaeger UI should be reachable:
open http://localhost:16686
```

---

## 2. EVM Chain: Hardhat or Anvil

You can use **either** Hardhat's built-in node or Anvil. Both listen on `127.0.0.1:8545` with chain ID `31337`, so pick one and stick with it for the session.

### 2.1 Option A — Hardhat node

```bash
cd backend/contracts
pnpm install
pnpm hardhat node
```

Hardhat prints 20 funded test accounts (each with 10,000 ETH) and their private keys. **Copy these** — you will import them into MetaMask.

### 2.2 Option B — Anvil

```bash
anvil --chain-id 31337 --port 8545
```

Anvil prints 10 funded accounts with private keys. The default mnemonic is:

```
test test test test test test test test test test test junk
```

### 2.3 Deploy the EVM contracts

In a **second terminal**, deploy the core contracts:

```bash
cd backend/contracts
pnpm hardhat run scripts/deploy.ts --network localhost
```

Then deploy the governance stack (`CryptaraTimelock` and `CryptaraPolicyV2`):

```bash
pnpm hardhat run scripts/deploy-governance.ts --network localhost
```

Both scripts print the deployed addresses. Record them:

```bash
# Example output (your addresses will differ)
# CryptaraPolicyV2:        0x5FbDB2315678afecb367f032d93F642f64180aa3
# CryptaraTimelock:        0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512
# RiskRegistry (EVM mirror): 0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0
```

Export them for later steps:

```bash
export POLICY_V2=0x5FbDB2315678afecb367f032d93F642f64180aa3
export TIMELOCK=0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512
```

### 2.4 Import test accounts into MetaMask

1. Open MetaMask → **Networks** → **Add network** → **Add a network manually**.
2. Fill in:

   | Field | Value |
   | --- | --- |
   | Network name | `Cryptara Local (Hardhat)` |
   | New RPC URL | `http://127.0.0.1:8545` |
   | Chain ID | `31337` |
   | Currency symbol | `ETH` |
   | Block explorer URL | *(leave blank)* |

3. Switch to the new network.
4. **Import accounts**: MetaMask → account menu → **Import account** → paste the private key of the first Hardhat/Anvil account.
5. Repeat for a second account (you need at least two to test multi-wallet flows).

> **CORS note:** Hardhat and Anvil both allow browser requests from `localhost` by default. If MetaMask shows a CORS error, confirm you are using `http://127.0.0.1:8545` (not `localhost`) and that the node is still running.

### 2.5 Verify EIP-712 signing against `CryptaraPolicyV2`

`CryptaraPolicyV2` uses EIP-712 typed data for policy approvals. To verify signing end-to-end:

1. In the app (`http://localhost:3000`), connect MetaMask on the `Cryptara Local (Hardhat)` network.
2. Trigger a policy action that requires a signature (e.g. create or approve a policy).
3. MetaMask should pop up a **Signature request** showing the typed data domain:
   - `name`: `CryptaraPolicyV2`
   - `version`: `2`
   - `chainId`: `31337`
   - `verifyingContract`: the `POLICY_V2` address you exported above
4. Click **Sign**. The app should accept the signature and record the approval.

If the popup shows a different `chainId` or `verifyingContract`, re-check that MetaMask is on chain `31337` and that the app is pointed at the freshly deployed `CryptaraPolicyV2` address.

You can also verify the signature off-chain with a quick script:

```bash
cd backend/contracts
pnpm hardhat console --network localhost
```

```js
const policy = await ethers.getContractAt("CryptaraPolicyV2", process.env.POLICY_V2);
console.log(await policy.name(), await policy.version());
// → CryptaraPolicyV2 2
```

---

## 3. Stellar Chain: Quickstart / Standalone

### 3.1 Start Stellar Quickstart

```bash
docker run --rm -it \
  -p 8000:8000 \
  --name stellar \
  stellar/quickstart:latest \
  --standalone \
  --enable-soroban-rpc
```

This starts:

- **Horizon** at `http://localhost:8000`
- **Soroban RPC** at `http://localhost:8000/soroban/rpc`
- Network passphrase: `Standalone Network ; February 2017`

Wait until the container logs show the network is ready, then verify:

```bash
curl -s http://localhost:8000/ | jq .
curl -s -X POST http://localhost:8000/soroban/rpc \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' | jq .
```

### 3.2 Fund accounts with Friendbot

Quickstart's standalone network exposes a Friendbot endpoint. Fund two accounts (you need at least two for multi-wallet testing):

```bash
# Generate two keypairs (or reuse keys from your .env)
stellar keys generate alice --network standalone
stellar keys generate bob   --network standalone

# Fund them
curl -s "http://localhost:8000/friendbot?addr=$(stellar keys address alice)" | jq .
curl -s "http://localhost:8000/friendbot?addr=$(stellar keys address bob)"   | jq .
```

> If you are using **Testnet** instead of Standalone, Friendbot lives at `https://friendbot.stellar.org/?addr=<ADDRESS>` and the passphrase is `Test SDF Network ; September 2015`.

### 3.3 Deploy all 5 Soroban contracts

The `soroban/scripts/deploy-testnet.sh` script deploys the five contracts in order:

1. `risk-registry`
2. `audit-registry`
3. `policy`
4. `governance`
5. `vault`

Point it at your local Quickstart network by overriding the RPC URL and network passphrase:

```bash
cd soroban
export SOROBAN_RPC_URL=http://localhost:8000/soroban/rpc
export NETWORK_PASSPHRASE="Standalone Network ; February 2017"
export STELLAR_NETWORK=standalone

bash scripts/deploy-testnet.sh
```

The script prints the contract IDs for all five contracts. Record them:

```bash
export RISK_REGISTRY=<printed risk-registry id>
export AUDIT_REGISTRY=<printed audit-registry id>
export POLICY=<printed policy id>
export GOVERNANCE=<printed governance id>
export VAULT=<printed vault id>
```

> **Tip:** If `deploy-testnet.sh` defaults to Testnet RPC, confirm the `SOROBAN_RPC_URL` and `NETWORK_PASSPHRASE` exports above take precedence. Check the top of the script for the variable names it reads.

### 3.4 Configure a custom network in Freighter

1. Open Freighter → **Settings** → **Network** → **Add custom network**.
2. Fill in:

   | Field | Value |
   | --- | --- |
   | Network name | `Stellar Standalone (Local)` |
   | Horizon URL | `http://localhost:8000` |
   | Soroban RPC URL | `http://localhost:8000/soroban/rpc` |
   | Network passphrase | `Standalone Network ; February 2017` |

3. Save and switch to the new network.
4. Import the `alice` and `bob` secret keys (from `stellar keys show alice` / `stellar keys show bob`) into Freighter as two separate accounts.

> **Passphrase gotcha:** Freighter validates the passphrase against the network. If it rejects `Standalone Network ; February 2017`, copy it directly from the Quickstart container logs — do not retype it.

### 3.5 Verify SEP-10 authentication

SEP-10 is the Stellar Web Authentication flow. To verify it locally:

1. In the app (`http://localhost:3000`), click **Connect Freighter**.
2. The app requests a SEP-10 challenge from the backend, which returns a transaction XDR.
3. Freighter prompts you to sign the challenge transaction.
4. After signing, the app submits the signed challenge and receives a JWT.

Confirm the JWT is issued:

```bash
curl -s http://localhost:3000/api/auth/stellar/challenge | jq .
```

If the challenge fails to verify, check that:
- Freighter is on the `Stellar Standalone (Local)` network.
- The backend's `STELLAR_NETWORK_PASSPHRASE` matches `Standalone Network ; February 2017`.
- The account is funded (Friendbot step above).

### 3.6 Verify Soroban `RiskRegistry` publishing

1. In the app, navigate to the **Risk Registry** page.
2. Connect Freighter and publish a test risk entry.
3. Freighter prompts you to sign the Soroban transaction.
4. After signing, the app submits the transaction to `http://localhost:8000/soroban/rpc`.

Verify the entry landed on-chain:

```bash
stellar contract invoke \
  --id "$RISK_REGISTRY" \
  --rpc-url http://localhost:8000/soroban/rpc \
  --network-passphrase "Standalone Network ; February 2017" \
  -- get_entry --id 1
```

You should see the entry you published from the UI.

---

## 4. End-to-End x402 Local Test Payments

x402 is the HTTP 402-based payment flow. To test it locally:

1. Ensure both chains are running (Sections 2 and 3) and both wallets are connected.
2. In the app, navigate to a paid endpoint (e.g. `/api/premium/risk-report`).
3. The app returns `402 Payment Required` with payment instructions.
4. MetaMask prompts you to sign/authorize the payment (EVM) — or Freighter for Stellar-denominated payments.
5. After signing, the app retries the request with the payment proof and returns `200 OK`.

Verify the payment flow with `curl`:

```bash
# 1. Request the paid resource — expect 402
curl -i http://localhost:3000/api/premium/risk-report

# 2. The 402 response includes payment details in the body/headers.
#    Complete the payment via the UI (MetaMask/Freighter), then retry with the proof:
curl -i http://localhost:3000/api/premium/risk-report \
  -H "X-PAYMENT: <payment-proof-from-wallet>"
```

Check Jaeger (`http://localhost:16686`) to trace the full request → payment → retry flow across services.

---

## 5. Teardown

```bash
# Stop the Stellar Quickstart container
docker stop stellar

# Stop the Hardhat/Anvil node (Ctrl+C in its terminal)

# Stop the supporting stack
docker compose down
```

---

## 6. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| MetaMask "CORS" error | Using `localhost` instead of `127.0.0.1` | Switch RPC URL to `http://127.0.0.1:8545` |
| EIP-712 popup shows wrong `chainId` | MetaMask on wrong network | Switch to `Cryptara Local (Hardhat)` (chain `31337`) |
| EIP-712 `verifyingContract` mismatch | App pointed at stale address | Re-run `deploy-governance.ts` and update app env |
| Freighter rejects passphrase | Typo in passphrase | Copy `Standalone Network ; February 2017` from Quickstart logs |
| SEP-10 challenge fails | Backend passphrase mismatch | Set `STELLAR_NETWORK_PASSPHRASE` to match Freighter |
| Soroban tx fails | Account not funded | Re-run Friendbot for the account |
| `deploy-testnet.sh` hits Testnet | Env vars not exported | Export `SOROBAN_RPC_URL` and `NETWORK_PASSPHRASE` before running |
| x402 never returns 200 | Payment proof not attached | Confirm the `X-PAYMENT` header is sent on retry |

---

## 7. Related Docs

- [`docs/LOCAL_DEVELOPMENT.md`](../LOCAL_DEVELOPMENT.md) — running the Next.js server and supporting stack
- [`docs/README.md`](../README.md) — documentation index
- `backend/contracts/hardhat.config.ts` — EVM network configuration
- `backend/contracts/scripts/deploy.ts` — core EVM deployment
- `backend/contracts/scripts/deploy-governance.ts` — `CryptaraTimelock` / `CryptaraPolicyV2` deployment
- `soroban/scripts/deploy-testnet.sh` — Soroban contract deployment
- `docker-compose.yml` — Postgres, app, and Jaeger ports