# Runbook: x402 Payment Dispute Investigation

> **Severity**: SEV-3 per individual dispute; SEV-2 if several users report
> the same failure (treat as RB-006 in [RUNBOOKS.md](../RUNBOOKS.md)).
> **Owner**: support engineer, with on-call for database access.

Use this when a user says they paid for a premium deep scan
(`GET /api/x402/deep-scan`) and did not get it, were charged twice, or were
asked to pay again.

How payment works is described in
[x402-payment-walkthrough.md](../x402-payment-walkthrough.md) and
[x402-payment-hardening.md](../x402-payment-hardening.md).
In short: the `withX402` wrapper has the facilitator verify the payment, the
route's guard checks amount, recipient, network and asset and rejects reuse,
a receipt row is written, the scan runs, and settlement happens after a
successful response.

---

## 1. Collect from the user

- The time of the attempt (with time zone) and their wallet address.
- The chain (EVM network or Stellar) and the **transaction hash** from their
  wallet, if any.
- The HTTP status and error code they saw (`payment_required`,
  `duplicate_x402_payment`, `payment_amount_mismatch`,
  `payment_recipient_mismatch`, `payment_network_mismatch`,
  `payment_asset_mismatch`, `payer_chain_family_mismatch`), and the
  `receiptId` if the error body had one.

Never ask for a private key, seed phrase or a signed payment header.

## 2. Find the receipt

Receipts live in `x402_payment_receipts`
(`frontend/src/server/storage/schema.sql`). `payment_header_hash` is unique,
so one payment header can unlock at most one request.

```sql
-- by transaction hash (EVM: 0x + 64 hex; Stellar: 64 hex, no 0x)
select id, request_id, verification_status, chain_family, network, asset,
       amount, price_usd, pay_to, transaction_hash, created_at, updated_at
from x402_payment_receipts
where lower(transaction_hash) = lower(:tx_hash);

-- by wallet and time window
select id, request_id, verification_status, transaction_hash, amount, created_at
from x402_payment_receipts
where (lower(wallet_address) = lower(:wallet) or lower(payer) = lower(:wallet))
  and created_at between :from and :to
order by created_at;

-- by receipt id from an error body
select * from x402_payment_receipts where id = :receipt_id;
```

`verification_status` is one of `payment_required`, `verified`, `settled`,
`failed`, `duplicate`, `expired`.

> `x402_settlement_ledger` exists in the schema, but the app does not write
> to it yet (the `SettlementLedger` class is in-memory and only used in
> tests). An empty result there is expected; use `x402_payment_receipts`.

## 3. Verify on chain

| Chain | Explorer | Check |
| --- | --- | --- |
| Base (`eip155:8453`) | `https://basescan.org/tx/<hash>` | USDC `Transfer` to `X402_PAY_TO` for at least `X402_PRICE_USD` |
| GOAT Network | `NEXT_PUBLIC_GOAT_EXPLORER_URL` + `/tx/<hash>` | same |
| Stellar testnet | `https://stellar.expert/explorer/testnet/tx/<hash>` | USDC (`X402_STELLAR_USDC_CONTRACT`) to `X402_STELLAR_PAY_TO` |
| Stellar pubnet | `https://stellar.expert/explorer/public/tx/<hash>` | USDC (`X402_STELLAR_PUBNET_USDC_CONTRACT`) to `X402_STELLAR_PUBNET_PAY_TO` |

Use the network the deployment is configured for (`X402_NETWORK`,
`X402_STELLAR_ENABLED`, `X402_STELLAR_PUBNET_ENABLED`). From a shell:

```bash
# EVM
cast receipt <TX_HASH> --rpc-url $RPC_URL
# Stellar
curl -s "$HORIZON_URL/transactions/<TX_HASH>" | jq '{successful, ledger, created_at, source_account}'
curl -s "$HORIZON_URL/transactions/<TX_HASH>/operations" | jq '.._embedded.records[] | {type, from, to, amount, asset_code}'
```

## 4. Decide

| Receipt | On chain | Meaning | Action |
| --- | --- | --- | --- |
| none | no transfer | The payment never settled (wallet rejected, facilitator refused, or the guard failed first) | No charge; ask the user to retry |
| none | transfer to `pay_to` | Settled without a receipt: the handler failed after settlement, or the request was not bound to this resource | Refund or grant one manual deep scan; open a bug with the time and tx hash |
| `verified`/`settled` | transfer | Paid and served | Check the scan ran (agent run records for that time); if it did not, re-run it for the user |
| `duplicate` | one transfer | The same signed payment was sent twice; only the first request was served | No double charge; explain |
| two receipts, different hashes | two transfers | Real double payment | Refund the second |
| `failed`/`expired` | transfer | Payment arrived but did not match (amount, recipient, network or asset) or came too late | Compare with the config; refund if the user paid the advertised price to the advertised address |
| any | transfer to a **different** address | Not paid to Cryptara (phishing or a misconfigured client) | No refund from Cryptara; treat as a security report if a Cryptara page showed that address |

### Replay checks

```sql
-- the same transaction hash on more than one receipt (must never happen)
select transaction_hash, count(*) from x402_payment_receipts
where transaction_hash is not null
group by transaction_hash having count(*) > 1;

-- a burst of duplicates from one wallet
select coalesce(payer, wallet_address) as who, count(*) filter (where verification_status = 'duplicate') as duplicates
from x402_payment_receipts
where created_at > now() - interval '24 hours'
group by 1 having count(*) filter (where verification_status = 'duplicate') > 3;
```

Any row from the first query is a SEV-1 security issue: one payment unlocked
two resources. Escalate immediately.

### Timed-out scans

If the receipt is `verified` but the user saw a timeout, the scan probably
ran after payment while the client disconnected. Find the agent run for that
wallet and time and send the result, or re-run the scan. Do not ask the user
to pay again.

## 5. Remediation

- **Refunds** are manual transfers from the `pay_to` wallet. Record the
  refund tx hash in the support ticket. Do not edit receipt rows.
- **Manual grant**: run the deep scan for the user from an operator session
  and share the result.
- **Several users with the same error**: check the facilitator
  (`X402_FACILITATOR_URL`) and the provider circuits (`/api/health` →
  `providerCircuits`), and follow
  [provider-outage-failover.md](provider-outage-failover.md).

> `DISABLE_X402_SETTLEMENT` is reported in `/api/health` → `disableFlags`,
> but `/api/x402/deep-scan` does not read it today. To stop taking payments,
> remove the premium entry points from the UI and announce it; do not rely
> on the flag.

## 6. Escalation

| Condition | Action |
| --- | --- |
| One tx hash on two receipts, or a premium response without a receipt | SEV-1 security; on-call plus maintainers |
| Payments to an address other than the configured `pay_to` reported from a Cryptara page | SEV-1 security (possible config or supply-chain compromise) |
| More than 3 disputes in an hour with the same error code | SEV-2; follow RB-006 |
| Single dispute, receipt and chain agree | Support resolves; no escalation |

## Related

- [x402-payment-hardening.md](../x402-payment-hardening.md)
- [x402-payment-walkthrough.md](../x402-payment-walkthrough.md)
- [RUNBOOKS.md](../RUNBOOKS.md) RB-006
