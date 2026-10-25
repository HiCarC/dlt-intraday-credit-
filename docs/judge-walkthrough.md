# Judge walkthrough and three-minute narration

All assets and NAV observations are mocks on Stellar testnet. The issuer restrictions, contract authorization, custody, settlement, and accounting run on-chain.

## 0:00–0:30 — Customer and problem

“Our customer hypothesis is a lender or fintech serving eligible businesses that hold permissioned treasury assets. A credit vault may hold collateral today and lose permission to transfer it tomorrow. A conventional LTV display does not explain that custody risk. We demonstrate credit checks and incident accounting around issuer-controlled assets.”

This is an unvalidated customer hypothesis. Do not imply customer traction or issuer approval.

## 0:30–1:10 — Fund the supplier

Show the testnet notice and fixed borrower. Deposit 1,000 MOCKRWA. Draw 800 MOCKUSD to the approved supplier. Show the confirmed receipt and balance changes: supplier receives the tokens; borrower does not receive the draw. Attempt full collateral withdrawal and invoice-reference replay; explain both rejections. The reference is replay protection, not proof of a real invoice.

## 1:10–1:50 — Permission-aware liquidation

Publish and accept synthetic NAV 0.85. Try the outsider: protocol approval fails. Approve it at protocol level and repeat: issuer authorization fails. Use the issuer-authorized liquidator to repay 500 MOCKUSD for 600 MOCKRWA. Show remaining debt 300, collateral 400, and health factor 1.02. These are funded demonstration accounts, not a real liquidation market. The NAV drop is a stress fixture, not an MMF forecast.

## 1:50–2:40 — Incident and controlled exit

Use a separate fixture. Revoke the vault's authorization or claw back 100 collateral. Show real custody state and blocked borrowing. Admin reconciles: impairment is explicitly recorded; any missing collateral becomes recorded loss without forgiving debt. Repay the full debt, restore issuer permissions, obtain admin release approval, and withdraw the remainder as the borrower. Impairment and loss history remain. Borrowing does not resume.

A rejected transaction rolls back. This demo has no background incident monitor. Debt-free release uses custody and permission checks, not NAV.

## 2:40–3:00 — Contribution and limits

“Stellar provides native issuer controls. Our contribution coordinates them with collateral custody checks, two independent liquidator gates, and explicit loss accounting plus a constrained debt-free exit. Production needs issuer and lender agreements, reliable pricing, liquidity, monitoring, audits, and a lender capital lifecycle.”

## Reproduce and inspect

Run `pnpm test`, `pnpm contracts:build`, `pnpm bindings`, `pnpm build`, and `pnpm demo all`. The combined demo intentionally uses independent fixtures so impairment does not mask oracle tests. Run `pnpm demo setup browser`, then the browser test with `pnpm dev` running. This uses a wallet-protocol adapter; it is not real extension evidence.

Read `deployments/verification.json` first for the evidence manifest. Historical receipts are not automatically proof of the current deployed build. Fresh deployments replace fixtures; do not redeploy while recording or while a wallet transaction is pending.

## Private repository access

Repository: https://github.com/Ynyesto/hack-meridian-2026 — branch `feat/permissioned-rwa-credit`.

Keep the repository private. The owner must arrange authorized reviewer access through the submission process and test it from the reviewer's account. Do not put access tokens, local signing keys, or credentials in submission text. No hosted application is claimed; local setup is the executable review path until hosting is separately authorized.

## Recording checklist

- Use the current build and capture testnet/network labels, selected fixture, role wallet, and transaction links.
- Refresh NAV before recording; an hour-old observation blocks valued operations. Use separate fixtures for payment, freeze, clawback, and oracle failures.
- Never display seeds, browser import screens, local secret files, or account credentials.
- Show both independent liquidation failures and a confirmed healthy outcome.
- Show full repayment and guarded collateral release; disclose manual incident recording.
- Record a short video and verify its playback and reviewer access. A script is not a completed video.
- Test repository access; replace draft submission fields only with real information.
