# Pitch and submission draft

## One sentence

Blend Treasury Credit lets a business borrow from a Blend V2 pool against issuer-controlled collateral and pay a supplier directly in the same transaction. A separate approver signs the exact payment, and the issuer's freeze and clawback controls still apply.

## Problem and proposed user

Our customer hypothesis is a business that holds a permissioned treasury asset and needs working capital to pay suppliers without selling it. Its finance team would want three things before borrowing against that asset:
- two-person control over each payment;
- borrowed funds that reach only the intended supplier;
- a clear record when the asset's issuer freezes or claws back collateral.

Customer interviews and issuer or lender demand remain unvalidated.

## Demonstrated contribution

Blend V2 already provides pooled lending, interest, health checks and auctions. Stellar asset contracts already provide issuer authorization, freeze and clawback. This application adds a payment controller between the business and an official Blend pool:

- **Exact, approver-signed payments.** A separate approver signs one payment's recipient, asset, amount, invoice hash, version, expiry and nonce. The business then executes the matching borrow and supplier transfer atomically.
  - Contract tests reject a changed amount or recipient, a reused invoice or nonce, an expired approval, or an approval for another network or controller.
  - An executed payment that fails rolls back the Blend debt and leaves the approval unused.
- **Expiring route admission.** Supply, payment approval and payment execution require an active, unexpired route that the approver signed.
  - They also require unchanged pool code, oracle and token pins, and the controller's own custody authorization.
- **Suspend-only guardian.** The guardian can stop new borrowing but cannot reactivate a route or move funds.
  - Repayment and withdrawal stay available, subject to Blend and native token rules.
- **Issuer incident records.** A delegated token agent can freeze or claw back collateral held by the pool. Confirmed events produce records with the transaction and before/after balances, reserves and positions.
  - Resolving an incident records a note but does not reactivate the route; only a new approver signature does.
  - Loss attribution across the pool is recorded as undetermined, not assigned to a borrower.
- **Private workflow API.** Supplier and payment records sit behind wallet-challenge login and role checks, in a Workers/D1 service that runs locally for this submission.

This doesn't claim that Blend or Stellar lacks these primitives, or that the market is empty. The contribution is how they're combined for a supplier-payment workflow.

## Suggested deck narrative

1. Customer hypothesis: paying suppliers on credit against a permissioned treasury asset.
2. Architecture: business and approver → payment controller ↔ official Blend V2 pool, with the issuer's token agent and a suspend-only guardian.
3. Live flow: supply collateral, approve an exact payment, borrow and pay the supplier atomically, then repay.
4. Incident: the token agent freezes pool custody, the guardian suspends, repayment still works, and the clawback leaves Blend liabilities unchanged. Resolution doesn't reactivate the route.
5. What Blend still governs: external auctions, interest and health checks. Show the auction and rollback evidence.
6. Mock-versus-real table, remaining gates, customer validation plan and next milestone.

## Honest implementation boundary

SIMRWA, SIMUSDC and SIMUSDT0 are synthetic testnet tokens. They aren't real securities, Circle USDC or USDT0. The pool runs the official Blend V2 release binary, unpatched (`v2.0.0`, SHA-256 `a41fc53d…1350e`). Its oracle prices, backstop responses and lending capital are fixtures. The token agent holds the collateral's full native admin powers, not a narrow regulatory mandate. Contract execution and the testnet receipts are real.

Limits we state openly:
- Native token permissions apply when the underlying asset moves. They don't create an auction-entry allowlist: a liquidator whose authorization was revoked can still acquire pool positions, but can't withdraw the underlying asset.
- Pausing the app or suspending a route doesn't stop Blend auctions or interest.
- A clawback doesn't repay debt or allocate losses.
- If the pinned pool code changes, exits can be blocked. There's no upgrade-recovery mechanism.
- Wallet signatures prove control of an address, not institutional identity.
- Supplier attestation and invoice-hash uniqueness don't validate commercial invoices.

No BENJI, USTBL, Franklin Templeton, Spiko, issuer approval, real yield, real liquidity, regulatory compliance or mainnet route is claimed.

## Differentiation and next milestone

What to evaluate is the coordination of approved supplier payments, Blend lending and issuer-controlled custody, not new token allowlists. Next steps:
- Validate the workflow with an actual business finance team and a lender.
- Establish an issuer's requirements for freezes, clawbacks and recovery.
- Decide how pooled losses are attributed before considering real assets.

Don't invent interview results or partnerships.

## Submission completion fields

- **Demo video:** `evidence/blend-product-demo.webm`, served at `/evidence/demo.webm`. It was recorded with the automated wallet adapter, not native Freighter, and must be labelled that way.
- **Pitch deck:** this narrative is ready; the slides are still pending.
- **Source:** the `main` branch of the public repository, https://github.com/HiCarC/dlt-intraday-credit-.
- **Live hosted URL:** https://dlt-intraday-credit.vercel.app, a hosted sandbox on Stellar testnet that needs no wallet (see [live-demo.md](live-demo.md)). The classic Freighter console described in this draft runs locally.
- **Evidence:** start with `evidence/blend-product-release.json`. It links each evidence file with its SHA-256 and lists the incomplete gates.
- **Still to do before submitting:** check that reviewers can open the repository and play the demo video.
- **Future work:** the two-account native Freighter run, and public hosting and unattended upkeep of the classic console. These remain unverified and are not completion gates for the current demonstration.
- **Team, track registration, customer feedback and milestones:** supply verified facts before submitting.

> **Blend Treasury Credit is a Stellar testnet prototype. It uses synthetic tokens, fixture prices and fixture lending capital on an unmodified official Blend V2 pool. It does not integrate any real issuer, stablecoin or pool, and it does not claim issuer approval, real liquidity, production readiness or regulatory compliance.**
