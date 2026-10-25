# Pitch and submission draft

## One sentence

PermissionedRWA Credit demonstrates a Stellar credit vault whose collateral operations respect issuer permissions and whose incident accounting preserves debt when collateral disappears.

## Problem and proposed user

A lender or fintech extending working-capital credit to eligible treasury holders needs to know whether its collateral vault can actually transfer the asset. Our customer hypothesis is that issuer permissions, custody shortfalls, and recovery procedures must be reflected alongside LTV. Customer interviews and issuer/lender demand remain unvalidated.

## Demonstrated contribution

Stellar SACs already implement issuer authorization and clawback. This application adds credit custody checks, direct approved-supplier disbursement, protocol and issuer liquidation gates, explicit impairment and loss reconciliation, and permanent impairment with continued repayment. It is not a claim that existing lending protocols cannot support permissioned assets or that the market is empty.

## Suggested deck narrative

1. Customer hypothesis and permissioned-collateral problem.
2. One-borrower vault architecture and native Stellar controls.
3. Confirmed supplier payment and independent liquidation gates.
4. Freeze/clawback incident, preserved debt, repayment during impairment, and explicitly unresolved recovery.
5. Verification receipts and a clear mock-versus-real table.
6. Production dependencies, customer validation plan, and next milestone.

## Honest implementation boundary

MOCKRWA has no real backing. MOCKUSD is displayed as **Mock USD - testnet debt asset**; it is not Circle USDC. NAV and business invoices are synthetic. Liquidators are team-funded. SAC enforcement and testnet transactions are real. No BENJI, USTBL, Franklin Templeton, Spiko, issuer approval, real yield, real liquidity, regulatory compliance, or redemption is claimed.

This is one borrower per deployment, fixed risk limits, no interest or maturity, no lender shares/withdrawals, and no bad-debt allocation. A severe oracle deviation can block liquidation. Incident recording and loss reconciliation require admin action. There is no recovery or release API. Borrower token revocation alone does not revoke vault custody authorization or automatically disable draws. Supplier approval and invoice-ID uniqueness do not validate commercial invoices.

## Differentiation and next milestone

The value to evaluate is auditable coordination of credit and issuer-controlled custody, not invention of token allowlists. Next validate this workflow with an actual lender/treasury operator, establish issuer transfer and recovery requirements, and define capital-provider economics before building a production market. Do not invent interview results or partnerships.

## Submission completion fields

- Demo video: validated testnet recording bundled at `/submission/backup-demo.webm` after `pnpm build`; hosting remains separate.
- Pitch deck: Markdown narrative prepared; presentation/export remains pending.
- Source: `clean-product` branch; confirm reviewer access to the private repository.
- Live hosted URL: not deployed or claimed.
- Current evidence: `docs/evidence/final2-verification.json`; use only completed current-build runs.
- Team, track registration, customer feedback, and milestones: supply verified facts before submission.


> **PermissionedRWA Credit is a testnet demonstration. It uses mock assets and a mock NAV oracle. It does not integrate BENJI, USTBL, Franklin Templeton, Spiko, or any real issuer. It does not claim issuer approval, real liquidity, production-grade liquidation, or regulatory compliance.**

Final-2 demonstration: repay 50 for 60 collateral after borrower revocation, leaving debt 750 and collateral 940. Position remains liquidatable. Historical recovery receipts do not establish final-2 behavior. See `docs/work-packages.md` and `docs/deployment.md` for remaining delivery and mainnet gates.
