# Judge walkthrough and three-minute narration

The tokens, prices, backstop responses and lending capital are synthetic, on Stellar testnet. The Blend V2 pool runs the official release binary, unpatched. Contract authorization, custody, settlement and the issuer's token controls all execute on chain. This walkthrough uses the classic console, whose frontend and API run on localhost. A separate hosted sandbox is at https://dlt-intraday-credit.vercel.app (see [live-demo.md](live-demo.md)).

## 0:00–0:25 — Customer and problem

“Our customer hypothesis is a business that holds a permissioned treasury asset and needs to pay suppliers without selling it. Borrowing against that asset raises three questions:
- Who approves each payment?
- Does the money reach only the supplier?
- What happens when the asset's issuer freezes or claws back the collateral?

We built a payment controller on top of Blend V2 to answer them.”

This is an unvalidated customer hypothesis. Don't imply traction or issuer approval.

## 0:25–1:25 — Pay a supplier

1. Open the app without a wallet. Point out the testnet notice, the pool snapshot and the active route admission with its expiry.
2. As the business, supply 1,000 SIMRWA to Blend.
3. As the approver:
   - sign in to the private workflow;
   - attest the supplier;
   - prepare an exact payment of 100 SIMUSDC;
   - approve it on chain.

   Say what the signature covers: recipient, asset, amount, invoice hash, version, expiry and nonce.
4. As the business, select **Borrow and pay supplier atomically**. Show the confirmed receipt: the supplier's balance rises by 100 and the business wallet's doesn't change.
5. Repay the accrued debt. Mention that the second debt asset, SIMUSDT0, follows the same path.

Explain what the contract tests reject: a changed amount or recipient, a reused invoice or nonce, and an expired approval. Point to `evidence/treasury-rollback.json`: a payment that failed on the ledger after a valid simulation left Blend debt, pool cash and the approval untouched.

## 1:25–2:15 — Issuer incident

Run this on its own deployment (`pnpm treasury:incidents`) so the suspension doesn't block the payment segment. Show the terminal and open the receipts from `evidence/blend-product-incidents.json` on stellar.expert.

1. The delegated token agent freezes the collateral held by the pool. The keeper sees the confirmed freeze, and the guardian suspends the route. New supply, approvals and payments are now rejected.
2. Repay while the route is suspended: repayment still works.
3. The guardian tries to reactivate the route and is rejected. Recording an incident resolution doesn't reactivate it either; only a new approver signature can.
4. The agent claws back collateral from the pool. Blend liabilities are unchanged, and the incident record keeps the transaction and before/after snapshots. Loss attribution is left undetermined rather than assigned to a borrower.

“Stellar provides the freeze and clawback. Our controller records the incident, stops new borrowing until a person re-approves the route, and leaves repayment open.”

## 2:15–2:40 — What Blend still governs

Open `evidence/treasury-auction.json`.
- A team-funded liquidator filled a standard Blend auction while the app was paused and while that liquidator's authorization was revoked. It acquired the pool positions, but withdrawing the underlying collateral failed until its authorization was restored.
- Pausing the app doesn't stop Blend auctions or interest, and the controller can't choose who liquidates.

These are funded demonstration accounts, not a real liquidation market.

## 2:40–3:00 — Contribution and limits

“Blend provides lending and auctions; Stellar provides issuer controls. We contribute exact two-person supplier payments, expiring route admission, a guardian that can only suspend, and incident records that never invent a loss allocation. Production would need issuer and lender agreements, real assets and pricing, a pooled-loss policy, audits, and hosted monitoring.”

## Reproduce and inspect

```sh
pnpm install --frozen-lockfile
cargo test --workspace --locked
pnpm contracts:build
pnpm bindings
pnpm test:treasury
pnpm treasury:demo all   # fresh pool, controller and agent; both debt routes
pnpm treasury:api        # local Workers/D1 API
pnpm dev                 # UI at http://127.0.0.1:5174
```

`pnpm treasury:incidents`, `pnpm treasury:auction` and `pnpm treasury:rollback` rerun the other scenarios. These scripts read testnet keys from the ignored file `.demo-secrets/blend-product-keys.json`.

Read `evidence/blend-product-release.json` first. It links every evidence file with its SHA-256, records the official pool binary's provenance, and lists the gates that are still incomplete. Fresh deployments replace the manifests, so don't redeploy while recording or while a wallet transaction is pending.

## Repository access

Repository: https://github.com/HiCarC/dlt-intraday-credit- — branch `main`.

The repository is public. Don't put access tokens, signing keys or credentials in submission text. The classic console in this walkthrough isn't hosted; running it locally is the review path.

## Recording checklist

- Use the current build. Capture the testnet labels, the connected role and the transaction links.
- Label the wallet honestly:
  - The existing recording, `evidence/blend-product-demo.webm`, uses the automated wallet adapter, not native Freighter.
  - A native recording needs two distinct Freighter accounts, one for the business and one for the approver. That run is still to be done.
- Never show seeds, wallet import screens, `.demo-secrets/`, `.treasury-data/` or account credentials.
- Show the supplier receiving the payment directly, the business wallet unchanged, and repayment while suspended.
- State the limits aloud:
  - no auction allowlist;
  - suspension doesn't stop Blend auctions or interest;
  - loss attribution is undetermined;
  - the tokens are synthetic.
- Check that the video plays and that reviewers can access it. A script is not a completed video.
