# Pitch and submission draft

## One sentence

PermissionedRWA Credit demonstrates a Stellar credit vault whose collateral operations respect issuer permissions and whose incident accounting preserves debt when collateral disappears.

## Problem and proposed user

A lender or fintech extending working-capital credit to eligible treasury holders needs to know whether its collateral vault can actually transfer the asset. Our customer hypothesis is that issuer permissions, custody shortfalls, and recovery procedures must be reflected alongside LTV. Customer interviews and issuer/lender demand remain unvalidated.

## Demonstrated contribution

Stellar SACs already implement issuer authorization and clawback. This application adds credit custody checks, direct approved-supplier disbursement, protocol and issuer liquidation gates, explicit impairment and loss reconciliation, and an admin-approved debt-free exit. It is not a claim that existing lending protocols cannot support permissioned assets or that the market is empty.

## Suggested deck narrative

1. Customer hypothesis and permissioned-collateral problem.
2. One-borrower vault architecture and native Stellar controls.
3. Confirmed supplier payment and independent liquidation gates.
4. Freeze/clawback incident, preserved debt, full repayment, and controlled exit.
5. Verification receipts and a clear mock-versus-real table.
6. Production dependencies, customer validation plan, and next milestone.

## Honest implementation boundary

MOCKRWA has no real backing. MOCKUSD is not Circle USDC. NAV and business invoices are synthetic. Liquidators are team-funded. SAC enforcement and testnet transactions are real. No BENJI, USTBL, Franklin Templeton, Spiko, issuer approval, real yield, real liquidity, regulatory compliance, or redemption is claimed.

This is one borrower per deployment, fixed risk limits, no interest or maturity, no lender shares/withdrawals, and no bad-debt allocation. A severe oracle deviation can block liquidation. Incident reconciliation and release approval require admin action. Borrower token revocation alone does not revoke vault custody authorization or automatically disable draws. Supplier approval and invoice-ID uniqueness do not validate commercial invoices.

## Differentiation and next milestone

The value to evaluate is auditable coordination of credit and issuer-controlled custody, not invention of token allowlists. Next validate this workflow with an actual lender/treasury operator, establish issuer transfer and recovery requirements, and define capital-provider economics before building a production market. Do not invent interview results or partnerships.

## Submission completion fields

- Demo video: pending actual recording and accessible upload.
- Pitch deck: Markdown narrative prepared; presentation/export remains pending.
- Source: private repository feature branch; reviewer access must be arranged.
- Live hosted URL: not deployed or claimed.
- Current evidence: `deployments/verification.json`; use only completed current-build runs.
- Team, track registration, customer feedback, and milestones: supply verified facts before submission.
