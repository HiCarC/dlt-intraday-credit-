# Treasury Credit via Blend — revised product architecture

Status: researched design, not an implemented integration. The existing PermissionedRWA Credit testnet fixtures remain a standalone mock-backed mechanism. Nothing in this document establishes central-bank eligibility for a particular token.

## Product decisions

- Treasury-backed business credit comes first; invoices describe approved uses of funds, not receivables offered as collateral.
- Blend supplies lending liquidity and owns the authoritative debt, interest, collateral positions, health checks and liquidation auctions.
- Maintain separate collateral eligibility tracks: USD treasury product / Federal Reserve criteria; EUR treasury product / Eurosystem criteria. An asset need not qualify under both frameworks.
- Initial engineering target: one business controller, one explicitly approved Blend pool and one verified debt asset. Start with USDC. Add USDT0 only after confirming its exact contract and actual borrow support/liquidity in a compatible pool. USDT0 is the documented Stellar USDT representation; do not relabel an arbitrary token USDT.
- EUR collateral against USDC or USDT0 creates EUR/USD exposure. Enable that combination only after an explicit FX valuation, limits and stress policy. EUR collateral eligibility does not make a USD loan currency-matched.

## Gate 0: identify an eligible asset AND a usable pool

For every candidate, record the exact legal instrument and token representation: ISIN or applicable identifier, issuer, legal rights, denomination, Stellar asset code/issuer/SAC, custodian, settlement system, transfer permissions, redemption terms and evidence dates.

Federal Reserve review must address the precise instrument, the applicable eligibility criteria, enforceable first-priority security interest and accepted custody/pledging arrangement. Federal banking-capital treatment of tokenized securities is a different question from discount-window acceptance.

Eurosystem review must establish the exact instrument's eligibility through the published list or applicable national-central-bank assessment, plus collateral-management and settlement requirements. The ECB's March 2026 DLT acceptance framework concerns eligible CSD-issued instruments available through eligible settlement systems reachable via T2S. A generic Stellar token backed by eligible bonds does not establish that its holder owns the same eligible instrument.

Statuses default to UNVERIFIED. A backend/admin label is not central-bank acceptance. Record the scope of any institutional confirmation; do not turn an underlying portfolio's eligibility into a claim about a fund share or wrapper. Eligibility as collateral and a firm's access to central-bank credit are separate. No FedNow/TIPS integration or central-bank funding is implied.

Then inspect the exact Blend pool on-chain: contract/version, reserves, collateral and liability factors, caps, status, available USDC/USDT0, utilization, rates, oracle, backstop and liquidation behavior. Verify custody/issuer permissions for the pool itself, not just our controller. Confirm executable exit eligibility and liquidity.

No asset currently has a verified eligibility-and-pool match in this project. BENJI, USTRY and other treasury-labelled assets are research candidates only. If no matching funded pool exists, engage a pool operator to list the asset or establish a new pool with actual lenders/backstop support. Blend pools are isolated; a new pool does not inherit other pools' capital.

## Controller and movement of funds

Use a dedicated controller per business/pool. Pin the pool and approved assets. The controller is the owner of its Blend position; the pool holds deposited underlying collateral.

1. Business authorizes collateral deposit. Controller submits a collateral-supply request to the approved pool with narrowly scoped nested Soroban authorization. Prove the exact custody movement and position owner against the deployed contract version.
2. Backend imports a payable, verifies its business approval and supplier destination, and produces a bounded payment authorization binding business, supplier, debt asset, amount, canonical invoice identity/version, vault, network, expiry and nonce.
3. Controller verifies approval and replay protection, borrows from Blend into the controller, then transfers exactly the authorized amount to the supplier in the same atomic invocation. A supplier-transfer failure must roll back the borrowing and invoice consumption. No arbitrary pool/request forwarding or borrower-directed recipient override.
4. Repayment routes real debt tokens into Blend and uses accrued positions/indexes, not the old flat local debt counter. Define full-repayment rounding, maximum debit and excess-funds refund.
5. Withdrawal uses Blend's live health checks and position balances, with an additional configurable business risk buffer if needed. Observe externally created auctions and position changes.

The controller does not become an independent lender. Do not retain the standalone vault's local debt or liquidation bonus as an alternative source of truth. Existing mock-vault tests remain regression fixtures, not evidence that the new Blend integration works.

## Oracle, permission and incident boundaries

Existing Blend pools enforce their own oracle and liquidation rules. A controller-side RedStone/TWAP check can refuse a new draw but cannot change Blend's liquidation valuation or prevent outside auction participation. The pool oracle address is fixed at creation; choose the pool accordingly. A custom oracle adapter requires an appropriately configured pool and actual liquidity.

Verify feed IDs, legal/economic asset mapping, base currency, decimals, NAV dates, heartbeat, history coverage and manipulation/liveness assumptions. No invented high-frequency observations. Do not average away a real price drop or assume fundamental NAV is a liquidation bid.

A permissioned RWA deposited into Blend is held at the pool address. Pool revocation or clawback can affect pooled custody. Our original one-vault reconciliation and authorized-liquidator registry cannot be represented as controlling Blend's pooled loss accounting or external liquidation. Require demonstrated compatibility and operator/issuer acceptance before admitting the asset.

Track encumbrance: units committed to Blend must not also be represented as freely available for a central-bank pledge. An eligibility-quality label does not remove an existing encumbrance.

## Implementation sequence and acceptance

1. Produce an evidence-backed asset/pool eligibility matrix. Keep production asset admission blocked while any mandatory eligibility/custody requirement is unresolved.
2. Build a read-only Blend connector displaying real pool reserves, liquidity, accrued debt, oracle, caps and status. Label testnet assets and fixtures explicitly.
3. Prove contract-owned supply, borrow, supplier transfer, repay and withdrawal on Blend testnet, including nested authorization and rollback. Testnet plumbing is not proof of mainnet asset eligibility or available mainnet capital.
4. Add the invoice backend, private database, accounting connector, role approval, supplier verification and settlement reconciliation. API records are evidence of business records, not automatic proof of delivery or absence of fraud.
5. Add monitoring, alerts, controller access controls, TTL/restoration procedures, operator incident response, security review and an approved pilot limit.
6. Enable a live pilot only after exact mainnet asset/pool matching, institutional eligibility/custody confirmation, adequate liquidity and a credible exit are established.

Required integration tests: unsupported reserve; insufficient cash; pool frozen/on-ice; collateral cap; interest accruing between quote and execution; expired/altered/replayed payment authorization; wrong supplier; token-transfer rollback; denied issuer permission; external auction; oracle outage/deviation; FX stress where applicable; full repayment and excess refund; unauthorized controller calls; and disabled production admission for unverified assets.

## Primary references checked 25 October 2026

- Blend integration and position data: https://docs.blend.capital/tech-docs/integrations/integrate-pool
- Blend fund-management interface: https://docs.blend.capital/tech-docs/core-contracts/lending-pool/fund-management
- Blend contract authorization implementation: https://github.com/blend-capital/blend-contracts-v2/blob/main/pool/src/contract.rs
- Blend pool oracle selection: https://docs.blend.capital/pool-creators/selecting-an-oracle
- Federal Reserve collateral criteria: https://www.frbdiscountwindow.org/pages/collateral/collateral_eligibility
- Federal Reserve tokenized-security capital treatment (separate scope): https://www.federalreserve.gov/supervisionreg/capital-treatment-of-tokenized-securities-faqs.htm
- ECB DLT collateral announcement: https://www.ecb.europa.eu/press/pr/date/2026/html/ecb.pr260127_1~a946167ce1.en.html
- ECB eligible marketable assets: https://www.ecb.europa.eu/mopo/coll/assets/html/index.en.html
- Stellar USDT0 deployment documentation: https://developers.stellar.org/launch/usdt0

External issuer, custodian, bank and pool-operator confirmations are not yet obtained. This architecture is a preparation document, not a legal eligibility opinion or a completed integration.
