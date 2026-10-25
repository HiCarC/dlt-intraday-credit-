# Treasury Credit on Blend: engineering release

This integration lives alongside the standalone credit/impairment demo (final-2 has no recovery API). The controller uses the **unmodified official Blend V2 pool WASM** for positions, interest, health checks and external auctions. It does not implement a parallel lending ledger or pricing policy. This release is intentionally testnet-only; its constructor rejects other network IDs. Both production debt routes remain blocked.

## What is implemented

- One immutable business/controller/pool binding, one collateral SAC, exactly two pinned debt SACs, a separate payment approver, and a pinned pool WASM hash. There is no arbitrary request forwarding or pooled borrowing capacity across businesses or pools.
- Real Blend `SupplyCollateral`, `Borrow`, `Repay` and `WithdrawCollateral` requests. Underlying funds pass through the controller, but collateral positions belong to the controller **inside Blend**. Committed collateral is encumbered and cannot be pledged elsewhere simultaneously.
- An approver signs an exact onchain payment containing business, controller, pool, network ID, supplier wallet, debt asset, base-unit amount, invoice ID/version, expiry and nonce. The business separately authorizes execution. Approval is revocable, versions increase monotonically, and consumed invoices/nonces cannot be reused.
- Borrowing and supplier transfer are one atomic Soroban invocation. A failed final transfer rolls back Blend debt, balances and payment consumption. Successful transfers never pay the business first.
- Current issuer authorization of the collateral pool and controller gates new app borrowing. Business receipt authorization is separately required by native SAC withdrawal transfers. These checks do **not** make Blend's pool-wide auction participants permissioned.
- Repayment reads live Blend dTokens and the accrued reserve index, debits the explicitly signed maximum, lets Blend refund excess, then returns this call's surplus. Pre-existing controller funds are not swept. An insufficient close limit fails atomically; the business must temporarily hold the full debit limit.
- An application pause blocks approvals, new borrowing **and new supplies**. Repayment and health-constrained withdrawals remain available. It does not stop Blend interest accrual, external liquidations, pool restrictions or issuer actions.
- Treasury UI at `/treasury.html`: separate debt routes, wallet holdings, controller positions, pool cash, indicative interest rates/headroom, oracle observations, pool/app status, issuer custody authorization, active auction reads, explicit read failures, periodic refresh and pending transaction rechecks. Quotes are advisory; live simulation/execution remains authoritative.
- Loopback backend with a private SQLite database, fixed business/approver roles, short-lived wallet-signed login challenges, HttpOnly sessions, origin checks, supplier verification attestations, private payment/audit history and exact-envelope receipt reconciliation. Different deployments cannot reuse the same database binding.
- Xero OAuth connector code, encrypted rotating tokens, authorized USD accounts-payable bill reads, amount and supplier contact matching, HMAC-verified webhook intake and a retrying revocation-review queue. No authorized Xero account is connected. The connector requests current read-only `accounting.invoices.read` plus `offline_access` scopes; it does not request accounting write access. An accounting record never establishes delivery or absence of fraud.
- Read-only mainnet discovery records reserve identities, factors, caps, cash, status, price observations, oracle address and backstop address. A listing or positive balance never grants production admission.

## Architecture

```mermaid
flowchart LR
  B[Business wallet] -->|Supply, repay, withdraw| C[Business + pool controller]
  A[Separate approver] -->|Exact payment approval| C
  C <-->|Controller-owned position| P[Actual Blend V2 pool]
  P -->|Borrowed debt token| C
  C -->|Same atomic invocation| S[Approved supplier]
  O[Pool-selected oracle] --> P
  K[Pool backstop] --> P
  L[External liquidator] -->|Blend auction, outside app control| P
  X[Authorized Xero connection, pending] --> D[Private workflow API + SQLite]
  D -->|Prepared payment, wallet signs onchain| A
```

The controller holds tokens transiently for transfers; committed collateral is held by the pool against the controller's Blend position. The test pool's oracle/backstop data and assets are fixtures, as explained below. No aggregate borrowing capacity is created across controllers or pools.

## What is synthetic

`SIMRWA`, `SIMUSDC` and `SIMUSDT0` are native Stellar test assets. They have **no security backing** and are neither Circle USDC nor real USDT0. Issuer authorization is enforced by the native SAC, not by a JavaScript allowlist.

`contracts/blend-fixture` supplies test prices and an artificial healthy `pool_data` response so the real pool can leave setup status. This is **not a real capitalized Blend backstop**. It is a testnet fixture service, not a proposed production oracle. The pool's liquidity is supplied using team-minted test tokens; it does not prove lender appetite or live exit liquidity. Demonstration suppliers, manual payables and liquidators are synthetic participants.

## Mainnet route findings

See [route matrix](treasury-route-matrix.md) and the timestamped [raw discovery](../evidence/treasury-mainnet-discovery.json). This discovery is bounded to the named pools and is not a comprehensive market inventory.

No route is admitted. The inspected Etherfuse pool has USTRY collateral support but was admin-frozen at the recorded observation. YieldBlox's USTRY collateral factor was zero, and the pool was on ice. FixedV2 did not list USTRY and was on ice. USDT0 was absent from all three reserve lists. USDC cash in these pools does not overcome reserve, status or legal restrictions.

The USTRY token identity is a research candidate, **not a formally eligible Federal Reserve security**. Legal rights, exact ownership instrument, custody structure, transfer permissions, redemption terms and Reserve Bank acceptance remain unverified. Treasury backing does not establish eligibility of a fund share, token or claim on an issuer. A business also does not obtain discount-window access merely by owning an otherwise eligible asset. Eligibility and encumbrance are separate: collateral posted to Blend is not available for another pledge.

Required counterparties: an issuer/custodian to establish legal and transfer/redemption rights; a pool operator to admit appropriate reserves and resolve status/risk/oracle/backstop configuration; lenders to supply actual debt liquidity; permitted liquidators with an enforceable exit; and qualified review of applicable Reserve Bank collateral/pledging requirements. Creating a pool supplies none of those funds or rights.

## Run locally

Use Node 24+ for built-in SQLite. Install the pinned dependencies and toolchain described in the main README.

```sh
pnpm test
pnpm contracts:build
pnpm bindings
pnpm test:treasury
pnpm build
# Existing ignored demo keys are reused. Initial key provisioning is documented in README.
pnpm treasury:demo all
pnpm treasury:api
# In a second terminal:
pnpm dev
```

Open `http://127.0.0.1:5174/treasury.html`. The default fixture business and approver are CLI test identities; the role indicator requires the actual matching wallet. A selector cannot change Freighter's signer. Never import or export the user's extension keys for testing.

`pnpm treasury:rollback` exercises an actual ledger-executed supplier transfer failure after a valid quote and proves rollback; `pnpm treasury:auction` exercises an externally initiated Blend auction. Both use synthetic fixture participants and restore their temporary state. `pnpm treasury:evidence` verifies the recorded receipts and code identities.

`pnpm treasury:demo run` repeats the two-asset flow against the current fixture. `pnpm treasury:refresh` refreshes only fixture prices. `pnpm treasury:routes` refreshes **read-only** mainnet discovery. Testnet resets and archival may require redeployment or entry restoration. Refresh does not silently restore production authorization or enable borrowing.

For a separate native extension fixture:

```sh
node scripts/treasury-wallet.mjs setup
# Open /treasury.html?fixture=wallet and sign the synthetic trustlines in Freighter.
node scripts/treasury-wallet.mjs fund
TREASURY_MANIFEST=deployments/treasury-wallet-testnet.json pnpm treasury:api
```

Only one backend should occupy port 8788. Use one private database per deployment (the default filename contains the controller ID). Wallet fixture preparation is a CLI action; it is not itself evidence of extension signing. Native signature evidence is recorded separately after confirmed transactions.

Backend secrets stay in process environment; see `backend/.env.example`. OAuth credentials and the webhook key are external dependencies. `.treasury-data/` contains the private database and token-encryption key and is denied by Vite and ignored by Git. Back up both securely for an actual pilot. Never serve the repository root publicly or place keys in `VITE_*` variables.

## Security and operational limits

- This is unaudited engineering code, hard-gated to testnet. Production enablement needs a separately reviewed release, asset/custody admission, secure deployment, operational key management, durable backup and independent security review.
- The pinned Blend pool uses positive `lastprice` observations with a 24-hour age limit. That is the selected release's policy, **not a new app oracle**. It does not establish RedStone, TWAP, a fair liquidation price, future-timestamp protection or business-day handling. Feed suitability remains an admission requirement.
- A pinned pool upgrade causes a deliberate fail-closed controller error, including on repayment/withdrawal. There is no migration/upgrade recovery interface in this testnet controller; design and review a recovery path before production.
- Native freeze/clawback can leave Blend positions economically impaired. Checking custody authorization cannot repair pool accounting, guarantee redemption, establish claim priority or make every auction participant an authorized RWA holder. Blend controls its own auctions; the app cannot override them or impose a pool-wide allowlist.
- No lender market/withdrawal product, independent interest ledger, bad-debt workout, redemption route, EUR/FX flow, bridge or custom production oracle was added.
- Frontend amounts are estimates from successive RPC reads, not an atomic quote. Minimum collateral, rate/price changes, rounding, caps, utilization, current pool status and active auctions can alter the executable amount. Withdrawable amounts are conservative estimates using the pool’s health margin, minimum effective collateral, share rounding and cash. A separate exact-amount simulation is available; neither is a settlement guarantee.
- Invoice/nonce replay protection is controller-local. This one-pool release does not claim business-wide deduplication across independently operated controllers; multi-pool deployment needs shared business-level invoice reconciliation before production.
- Backend role assignments are fixed for this one-business release. It is not a multi-tenant hosted accounting service. Login supports ordinary Ed25519 account keys, not arbitrary multisig/contract-wallet authentication. Sessions are short-lived and changes still require onchain authorization.
- Xero authorization, refresh-token rotation and webhooks need live account/provider testing. The local backend is not publicly hosted; webhook delivery requires an authorized, secured public deployment. Invoice edits/voids flag revocation review; they do **not** automatically invalidate an onchain approval. An approver must revoke, or wait for its short expiry. Revised onchain approval versions are supported by the contract; an accounting revision/reapproval UI and accounting write-back are not complete. An already settled payment cannot be undone by changing an accounting record.
- No accounting write-back/reconciliation posting is claimed. Local payment history is reconciled to exact Stellar transaction envelopes; it does not mark a Xero bill as paid in Xero.
- Persistent state and invoice/nonces must be retained/restored after archival; absence of an archived entry is not permission to reuse it. TTL is extended on writes. Production needs archival/TTL operations and idempotency retention policy.

## External completion gates

Both real USDC and USDT0 production routes are explicitly blocked. Required external items remain issuer/custodian agreements, formal eligibility evidence, active compatible funded pools, permission-compatible liquidation exits, authorized Xero access, live connector testing and production security/operations. Reviewer repository access, pilot/customer feedback and a published recording must be arranged; none is invented.

Provider references: [Xero OAuth scopes](https://developer.xero.com/documentation/guides/oauth2/scopes), [official Xero granular scope guidance](https://github.com/XeroAPI/xero-prompt-library/tree/main/javascript), and [Xero webhook validation requirements](https://developer.xero.com/documentation/guides/webhooks/overview). Invalid webhook signatures receive HTTP 401; valid payloads are queued without setting cookies. Live authorization and HTTPS delivery remain unverified.
