# Recorded demo runbook

A 3-minute recording of the treasury flow with three real Freighter accounts on Stellar testnet. The business, approver and supplier are your Freighter accounts. The team's CLI keys play the issuer agent, oracle publisher and liquidator. All tokens are synthetic: SIMRWA stands in for a tokenized T-bill and is priced from RedStone's mainnet USTRY feed. SIMUSDC is not Circle USDC.

## One-time preparation (off camera)

The UI displays SIMTBILL for the existing SIMRWA asset.
Freighter continues to show SIMRWA.
Use SIMRWA when you add wallet trustlines.

1. In Freighter, switch the network to **Testnet** and create three accounts: `Business`, `Approver`, `Supplier`. Use Freighter's account switcher; they live in one extension.
2. Base deployment (skip it if `deployments/blend-product-testnet.json` is fresh and `.demo-secrets/` exists):
   ```sh
   pnpm contracts:build && pnpm treasury:demo all
   ```
3. Deploy the demo controller pinned to your three accounts (unfunded accounts are funded by friendbot):
   ```sh
   DEMO_BUSINESS=G... DEMO_APPROVER=G... DEMO_SUPPLIER=G... pnpm demo:setup
   ```
4. Start the app in two terminals: `pnpm demo:api` and `pnpm dev`, then open http://127.0.0.1:5174.
5. In the UI, switch the Freighter account and press **Connect Freighter** after each switch:
   - **Business:** *Add synthetic test asset trustlines*.
   - **Supplier:** *Add synthetic test asset trustlines*. The supplier must trust SIMUSDC to be paid.
   - **Approver:** sign in to the private workflow, write a route evidence note, then *Approve or renew* the route. Attest the supplier address under *Supplier verification*.
6. Mint the business's T-bill tokens (1000 SIMRWA) and refresh oracle prices:
   ```sh
   pnpm demo:fund
   pnpm demo:status   # checklist: route approved, balances, trustlines, health
   ```
7. In Freighter, add SIMRWA and SIMUSDC under *Manage assets* if needed, so balances show in the wallet popup.

`demo:api` runs with price upkeep off so that a scheduled refresh cannot undo the liquidation markdown mid-recording. Run `pnpm demo:refresh` before recording if more than a few hours have passed. Blend refuses prices older than 24 h.

## Recording (≈3 min)

| Time | Wallet | Action | What to point at |
|---|---|---|---|
| 0:00–0:20 | — | Problem statement | Tokenized T-bills sit idle while businesses need working capital |
| 0:20–0:40 | Business | Open Freighter | 1000 SIMRWA (T-bill stand-in, priced at live USTRY) |
| 0:40–1:05 | Business | Supply 1000 SIMTBILL | Collateral lands in the official Blend V2 pool; health factor appears |
| 1:05–1:25 | Business | Prepare a 700 SIMUSDC payment to the supplier | Exact amount, recipient and expiry |
| 1:25–1:45 | Approver | Approve the payment | Separate signer; nothing moves yet |
| 1:45–2:05 | Business | Borrow and pay supplier | One transaction: Blend borrow and supplier transfer |
| 2:05–2:15 | Supplier | Open Freighter | +700 SIMUSDC received |
| 2:15–2:45 | Terminal + UI | `pnpm demo:liquidate` | Price markdown, health below 1.00, Blend auction, liquidator fill, debt and collateral both drop |
| 2:45–3:00 | — | Close | Issuer and guardian controls, atomic rollback (deck) |

`demo:liquidate` marks SIMRWA down until the health factor is about 0.95 (`DEMO_TARGET_HEALTH`). It opens a standard Blend liquidation auction, then waits until the auction pays a fair price (usually 10–16 minutes; cut this in editing) and fills it with the team liquidator. `DEMO_FILL=now` fills immediately, but the liquidator then overpays heavily, which looks odd on camera. Until prices are restored, the Monitoring panel still labels the marked-down price as a RedStone reference price, so narrate it as a simulated stress markdown. The script writes `evidence/demo-liquidation.json`; afterwards, `pnpm demo:refresh` restores market prices.

Before the markdown, the script saves the original quotes and timestamp under `.treasury-data/demo-price-recovery-<oracle>.json`.
If liquidation fails, the script restores these quotes without a RedStone source request.
If restoration also fails, the script reports both errors and keeps the recovery file.

When testnet RPC is available, run `pnpm demo:restore` to retry restoration.
This command retains the original observation timestamp; old quotes can remain stale.
A confirmed `pnpm demo:refresh` publishes current market quotes and removes pending recovery data.
After an interrupted run, restore prices before another liquidation.

Optional, if time allows: as Business, repay the remaining debt and withdraw the remaining collateral.

## Shown in the deck, not the video

| Claim | Evidence |
|---|---|
| Issuer agent can freeze or claw back collateral; the guardian can only suspend | `evidence/blend-product-incidents.json` |
| A failed supplier transfer rolls back the borrow; the approval can be reused | `evidence/treasury-rollback.json` |
| Liquidation still works while the app is paused; an issuer-revoked liquidator cannot withdraw the underlying | `evidence/treasury-auction.json` |
| CLI end-to-end for both debt assets, repay and withdraw | `evidence/treasury-testnet-latest.json` |

## Resetting

Running `pnpm demo:setup` again deploys a new controller, which needs steps 5–6 again. Running `pnpm treasury:demo` points `frontend/public/deployment.json` back at the CLI deployment. To restore the demo without redeploying, run `cp deployments/demo-testnet.json frontend/public/deployment.json`.
