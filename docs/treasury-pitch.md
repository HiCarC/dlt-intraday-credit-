# Treasury Credit on Blend — submission draft

**Customer:** businesses holding treasury assets that need controlled working-capital payments to suppliers.

**Problem:** posting collateral and borrowing is only part of a treasury workflow. Businesses also need exact payment approvals, separation of approver and spending wallet, visibility into encumbered collateral, accrued debt and liquidation exposure, and trustworthy reconciliation. Permissioned collateral additionally requires custody and exit rights that a lending interface cannot create.

**Product mechanism:** one controller per business per approved Blend pool. Blend provides the lending position, interest, selected oracle, health checks and liquidation auctions. Our controller makes the approved supplier payment atomic with borrowing, binds the payment to its business/network/pool/invoice version, and prevents replay or arbitrary request forwarding. The private workflow stores supplier attestations and accounting evidence outside the blockchain.

**Demonstrated:** actual Blend V2 pool WASM, native SAC enforcement, two synthetic debt routes, direct supplier settlement, live accrued-debt repayment with a bounded debit and refunds, and health-constrained withdrawal. Failure and external-auction tests are listed in the evidence index; quote only those whose receipts/tests are marked successful.

**Differentiation:** spending controls and operational treasury monitoring around an existing lending protocol, with explicit permissioned-asset admission gates. This is not another custom oracle, debt ledger, generic lending market or invoice-tokenization scheme.

**Honest boundary:** assets, backing, fixture prices/backstop data, suppliers and lending capital are synthetic. No real USDC/USDT0 production route is admitted. Formal Fed eligibility, issuer/custody agreements, liquidation exit, actual lender capital, live Xero authorization and security review are external requirements. There is no issuer partnership, customer traction or redemption integration to claim.

**Pilot ask:** validate one exact USD treasury instrument and its legal custody/pledge/exit rights with an issuer/custodian and pool operator; obtain committed liquidity and a permitted liquidation buyer; then connect an authorized business accounting account and perform a reviewed pilot. EUR/FX, cross-chain flows, lender markets and independent liquidation infrastructure remain outside this release.
