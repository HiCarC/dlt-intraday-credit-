# Clean product scope

This branch makes the standalone final-2 PermissionedRWA Credit demonstration the only product. Its contract behavior is unchanged. It contains one fixed borrower, two native SACs, a mock NAV oracle and a principal-only credit vault. The public entry point is the borrower app; `/submission.html` connects architecture, walkthrough, testnet proof and the recording.

```mermaid
flowchart LR
  W[Borrower + Freighter] -->|Deposit, draw, repay, withdraw| C[Credit vault]
  C -->|Atomic mock cash payment| S[Approved supplier]
  O[Mock NAV oracle] -->|Validated and explicitly accepted NAV| C
  A[Admin scripts] -->|Approvals, pause, impairment, reconciliation| C
  I[Collateral issuer] -->|Authorization, freeze, clawback| T[Collateral SAC]
  C <--> T
  C <--> D[Debt SAC]
  L[Protocol-approved and issuer-authorized liquidator] -->|Repay debt| C
  C -->|Bounded collateral payout| L
```

## Removed from this branch

The Blend controller, pool fixture, vendored pool WASM, treasury dashboard, SQLite backend, Xero connector and their tests/deployments/docs are removed. They remain recoverable from `main` at commit `5d2cabf599219750cc6deaf1095aa9b6e988f3bb` and the earlier Blend history. No existing checkout was reset.

Retired recovery commands are removed. Pre-final-2 deployment records are archived under `docs/archive/deployments/`; they are not active configuration or current acceptance evidence. Recorded final-2 screenshots/video may show the previous navigation, but refer to the same contract behavior. Current branch validation is recorded separately.

## Preserved protocol rules

- Maximum LTV 80%; liquidation threshold 90%; liquidation bonus 2%; seven-decimal integer accounting.
- NAV age at most 3,600 seconds; deviation at most 20% from both the accepted observation and immutable 1.00 anchor. Invalid latest data does not silently reuse an old valuation.
- Liquidation rounds down and enforces positive minimum output. Borrower permission and vault/liquidator permission are separate.
- Explicit loss reconciliation reduces recorded collateral, accumulates incremental loss and preserves debt.
- Impairment is permanent. Repayment remains available; collateral release, forgiveness and reopening are outside this release.
- No interest, maturity, pooled borrower ledger, LP product, backend database or invoice authenticity claim.

## Network boundary

Testnet retains the full faucet-funded scenario harness. Configured deployment, verification, operator calls, maintenance and browser signing support testnet and an explicitly labelled mainnet mock-asset demonstration. Network identity is checked against RPC, wallet passphrase and asset-derived SAC IDs. Mainnet manifests must identify their mock-demonstration purpose; there is no default mainnet RPC, deployment, liquidity or secret-key fallback.

These transport changes extend the original testnet-only implementation scope at the user's request. They do not establish real asset rights, production oracle suitability, liquidation liquidity or production recovery. Mainnet execution has not been verified. See [deployment instructions](deployment.md).

## Replacing demo participants with real wallets

Real people can participate on testnet without representing real assets. The installed Freighter evidence already demonstrates that distinction.

| Change | Required action |
|---|---|
| Different borrower or admin | Deploy a new vault with those public addresses; constructor roles are fixed |
| Different supplier | Admin approves the supplier; give it a debt-asset trustline and select its address for payment |
| Different liquidator | Admin protocol approval plus issuer authorization and required token holdings/trustlines |
| Different issuer or asset | Derive/deploy the correct SAC and deploy a new vault referencing it; token identity includes issuer and network |
| Testnet to mainnet | Provision and fund accounts/assets on that network, deploy and verify new contracts; testnet addresses/configuration are not transferable evidence |

A UI address edit alone does not alter immutable onchain roles. Keep the testnet mock-asset labels even when a real person signs with their own wallet.
