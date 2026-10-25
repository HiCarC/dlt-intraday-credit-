# Active Blend product specification

This specification supersedes the standalone NAV/lending recommendation. The selected release is a Stellar testnet prototype with synthetic assets. No regulatory acceptance, real-security eligibility, mainnet readiness or institutional identity verification is claimed.

Blend V2 owns pooled custody, lending, interest, health checks and standard auctions. The controller pins a business, separate approver, pool/code hash, collateral SAC, two debt SACs, pool-configured oracle and suspend-only guardian. Exact payment authorizations retain recipient, asset, amount, invoice hash, version, expiry and nonce; borrowing and supplier transfer execute atomically.

Route records contain network, original issuers, SACs, pool/code hash, oracle, controller, debt assets, evidence, approver and expiry. DRAFT and EVIDENCE_PENDING are offchain preparation states; APPROVED_TESTNET, SUSPENDED and EXPIRED reflect controller admission. Approver-signed activation is required. Supply, payment approval and payment execution reject inactive or expired admission, application pause, changed dependency pins or revoked custody authorization. Repayment and withdrawal retain existing dependency and native-token restrictions; no upgrade-recovery mechanism is added.

A separate agent receives collateral SAC native administration. The issuer address remains the asset identity. This delegates full native administration, including authorization and clawback; it is not a purpose-restricted regulatory role. Agent and issuer keys never belong on the application host.

Confirmed pool-holder freeze/clawback events produce incident records with transaction identity and before/after balances, reserves and positions. Borrower receipt freezes are distinct from pool custody freezes. Pool loss attribution is undetermined: the application never assigns a pooled deficit to one borrower, alters Blend debt or interest, or claims automatic repair. Native withdrawal authorization is distinct from standard auction position acquisition. Controller suspension does not stop external Blend auctions.

The limited guardian can suspend only. Incident resolution records an explicit note but cannot reactivate the route. Reactivation requires a new approver signature. A maintenance lease, durable event cursor and persisted pending transaction hashes prevent overlapping signing and blind resubmission. Missing reads mean unavailable monitoring, not healthy custody.

React is served with a Sites Workers/D1 wrapper. Wallet challenges, one-use login, secure same-origin sessions and mapped roles protect private records, scoped by network/business/controller. Public visitors can inspect testnet status and evidence without a wallet. Xero, accounting write-back and identity certification are deferred. Only dedicated testnet guardian and synthetic oracle publisher secrets may be hosted. The upkeep operation accepts no user-supplied targets, prices or envelopes; fixtures always use labelled synthetic prices.

Completion requires actual public HTTPS hosting, D1 and role-isolation checks, an unattended scheduled upkeep run, a public recording, and distinct actual Freighter business/approver flows. CLI and adapter evidence do not pass native-wallet gates. See blend-product-status.md for measured status.
