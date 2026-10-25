# Blend product status

Active branch: `blend-product`, restored from `clean-product` with the Blend baseline. Mainnet is blocked. This is not a completed public submission.

Implemented: official Blend pool integration; controller admission, expiry, expected oracle and limited guardian suspension; native issuer-to-agent delegation; versioned fresh testnet manifests; root treasury UI; wallet-authenticated Workers/D1 API; exact supplier payments; pooled incident records and persisted keeper transactions/cursors/leases.

Verified:

- 18 contract tests against the official Blend pool and regenerated ABI checks.
- 12 backend/security tests, including persistent restart state, overlapping leases, one-use challenges and exact payment-envelope matching (also fee bumps), archived-state restoration refusal and unknown confirmations during outages.
- Fresh signed Stellar testnet flows for both synthetic debt assets: supply, separate approval, atomic supplier payment, repayment/refund and withdrawal.
- Authorized-agent pool freeze/clawback, limited guardian suspension, unchanged Blend liabilities, explicit incident resolution without automatic reactivation, and repayment during suspension.
- Supplemental native authorization rejection and borrower-receipt freeze distinct from pool custody freeze.
- Standard external Blend auction fill while app-paused and issuer-revoked liquidator position acquisition. Underlying withdrawal failed until native authorization was restored.
- Actual ledger-executed supplier-transfer failure after a valid quote: pool debt/cash and approval consumption rolled back; the same approval succeeded after restoring the test recipient's trustline.
- Compiled Workers runtime with persistent local D1: public status, authenticated private records, both roles, replay rejection, logout and origin checks.
- Browser adapter regression and recording; adapter evidence is not native Freighter proof. The production-build rerun passed both debt routes and all eight browser checks with zero page errors and zero receipt-reconciliation errors.

Remaining release gates:

- **Public HTTPS hosting:** Sites search finds the existing project, but the connected identity has no editor role; project reads and source-write credentials return “project not found.” Permission inspection confirms Sites is connected. The available management tools cannot switch the connected account/workspace. No public version, paid capacity or duplicate Site was created.
- **Unattended upkeep:** no cloud schedule or unattended hosted run is verified. The fixed maintenance endpoint and persistence are implemented and exercised locally/on testnet. Hosting access is required to provision the two dedicated testnet service secrets and schedule it.
- **Actual distinct Freighter accounts:** the new native borrower fixture is prepared; full business-plus-approver acceptance has not completed. Native wallet proof is not inferred from CLI or adapter signers. Additional account setup requires owner access to the wallet. Keys were not imported into Freighter or read from the extension.
- **Reviewer access:** public evidence assets and adapter video are bundled. The canonical GitHub repository is private; reviewer source access and the public deployed URL remain unverified.

Existing code-pin failure behavior remains: changed pool code can block exits. No upgrade-recovery mechanism is claimed. Offchain incident resolution gates the application's activation workflow; the approver remains trusted to sign contract activation. Synthetic fixtures do not prove regulatory acceptance, security backing or real-capital route eligibility.
