> Historical standalone design. Superseded for the active product by [Blend specification](docs/blend-product-spec.md). The standalone files it names are on the `clean-product` branch.

# Final implementation plan: PermissionedRWA Credit

Version: final-2. Date: 2026-10-25. Network: Stellar testnet only.
Changes from final-1: liquidation payout rounds down (section 6.1).
Scripts stamp valid NAV publications with the latest closed ledger's timestamp (section 10).

## 1. Authority and execution order

This file is the authoritative functional specification for the HackMeridian MVP.
It replaces both independently generated plans.
[IMPLEMENTATION_BRIEF.md](IMPLEMENTATION_BRIEF.md) supplies assignment routes and completion gates.
If the brief conflicts with this file, this file controls.
The documents in `docs/reference/` are superseded references.
The gap map supplies research context; it supplies no implementation requirements.

This plan specifies future work.
It does not grant permission for repository creation, pushes, pull requests, merges, or deployments.
Follow the implementer's current user authorization and applicable repository instructions for external actions.
No dependency version, repository access, or testnet behavior is verified by publication of this plan.

Execute the work in this order:

1. Complete WP0 and record the blocking testnet findings.
2. Freeze compiled contract interfaces, types, errors, events, and generated bindings.
3. Implement both custom contracts under one owner.
4. Complete the independent contract review and the automated tests.
5. Run all scripted scenarios twice from fresh deployments.
6. Complete the minimum borrower interface and the delivery evidence.

WP3 can develop against frozen bindings after step 2.
One authoritative specification and one assigned work package accompany each agent handoff.

## 2. Product, scope, and claims

Demonstrate credit backed by collateral that an issuer can authorize, freeze, and claw back.
The borrower deposits mock collateral into a contract.
The contract pays borrowed mock cash directly to an approved supplier.
Liquidation requires independent protocol approval and issuer authorization.
Explicit admin transactions record impairment and reconcile collateral loss.

### 2.1 Fixed scope

| Decision | Required implementation |
|---|---|
| Borrowers | One fixed borrower per credit contract |
| Assets | One permissioned collateral SAC and one unrestricted debt SAC |
| Custom contracts | One mock NAV oracle and one credit-line contract |
| Liquidity | Demonstrator-funded debt tokens transferred directly into the vault |
| Debt | Principal only; no interest or maturity term |
| Supplier payment | Approved supplier; unique opaque invoice reference within each credit contract |
| Liquidation | Partial or full debt repayment with a bounded collateral payout |
| Loss | Single-borrower reconciliation; debt remains payable |
| Recovery | No impairment-clear function; independent scenarios use fresh deployments |
| Interface | One borrower workflow and live liquidation/impairment results |
| Administration | Signed local scripts are required; dedicated admin screens are optional |

The single-borrower restriction removes pooled loss allocation from this MVP.
A clawback against an omnibus balance does not identify an individual depositor's loss.
Each deployment attributes its recorded collateral and recorded loss to its fixed borrower.

Exclude pooled borrowers, lender deposits, LP shares, liquidity withdrawals, interest, maturity terms, and claimable remainder accounting.
Also exclude custom tokens, AMMs, auctions, bridges, databases, indexers, invoice verification, upgrades, and live oracle/issuer integrations.
Keep these features outside this implementation, including when the core demonstration finishes early.

### 2.2 Claims and limitations

Use `MOCKRWA`, displayed as **Mock RWA**.
Use `MOCKUSD`, displayed as **Mock USD - testnet debt asset**.
Describe the oracle as a custom mock oracle.
Its interface does not implement SEP-40.

Use this exact disclaimer in the product README, interface, and pitch:

> **PermissionedRWA Credit is a testnet demonstration. It uses mock assets and a mock NAV oracle. It does not integrate BENJI, USTBL, Franklin Templeton, Spiko, or any real issuer. It does not claim issuer approval, real liquidity, production-grade liquidation, or regulatory compliance.**

Supplier approval and reference uniqueness do not prove invoice authenticity or prevent collusion.
The uniqueness rule applies within one deployment, including after repayment.
It provides no guarantee across deployments.

Borrower revocation and vault revocation are separate conditions.
Successful liquidation after borrower revocation proves a property of this implementation.
It does not prove that competing protocols fail under the same condition.
Use dated primary evidence for any competitor comparison.
Keep issuer approval, redemption, liquidity, compliance, and production recovery as unresolved dependencies.

## 3. Repository, tools, and fixture architecture

### 3.1 Repository checks

The attached source names the intended repository as follows.
These details remain unverified until WP0 checks access.

| Field | Intended value |
|---|---|
| Owner | `ynyesto` |
| Repository | `hackmeridian-idea-2` |
| Visibility | Private |
| Feature branch | `feat/permissioned-rwa-credit` |

1. Verify GitHub authentication and access to the exact repository.
2. Verify its visibility, default branch, existing files, and applicable instructions.
3. Reuse an existing suitable checkout.
4. Inspect an existing feature branch before continuing its work.
5. If the branch is absent, follow current authorization before creating it.

An unresolved lookup does not establish that a repository is missing.
Distinguish a missing repository from inaccessible content.
Report an access blocker without substituting another repository.
Request permission before creating a missing repository.
Preserve existing work and repository visibility.

Use Conventional Commits: `<type>[optional scope][!]: <description>`.
Use branches named `<type>/<short-kebab-case-description>`.
Never use the `codex/` branch prefix.
Apply current authorization to commits, pushes, pull requests, and other external actions.

### 3.2 Stack and layout

- Rust and a pinned Soroban SDK.
- Stellar CLI and the official JavaScript/TypeScript SDK.
- Vite, React, TypeScript, and Freighter.
- An existing Next.js setup can remain if the repository already uses it.
- Lockfiles for Rust and frontend dependencies.

WP0 verifies tool compatibility against the live testnet protocol.
The newest SDK is not automatically the correct deployment target.
Record exact versions and working commands before the interface freeze.

```text
contracts/credit-line/          # custom Rust credit contract
contracts/mock-nav-oracle/      # custom Rust mock oracle
scripts/                       # setup, probes, issuer actions, scenarios
web/                           # borrower interface and generated clients
docs/findings/wp0.md            # verified facts and transcripts
docs/adr/                      # short implementation decisions
docs/evidence/                 # public deployment and transaction evidence
docs/pitch.md                  # claims supported by evidence
.env.testnet.example            # public configuration template
```

These paths describe implementation deliverables; they do not imply that code already exists.
Keep private keys in local ignored secret storage or supported key management.
Store only public addresses and network configuration in deployment manifests.

### 3.3 Contract instances and funding

One fixture requires four instances:

1. The built-in collateral SAC.
2. The built-in debt SAC.
3. The custom mock oracle.
4. The custom credit contract, also called the vault.

Write two custom Rust crates.
The built-in SACs require no custom token implementation.
For the full four-scenario run, reuse the two SACs and deploy four fresh oracle/credit pairs.
That run uses ten instances, excluding temporary WP0 probes.

Configure distinct collateral and debt issuer accounts.
Before collateral trustlines or contract balance entries exist, set the collateral issuer's flags:

- `AUTH_REQUIRED`
- `AUTH_REVOCABLE`
- `AUTH_CLAWBACK_ENABLED`

Set only `AUTH_IMMUTABLE` on the debt issuer.
Keep required, revocable, and clawback disabled on that issuer.
Verify immutability through a real rejected `SetOptions` transaction.
Testutils flag setters do not prove classic-operation enforcement.
See the [asset-control documentation](https://developers.stellar.org/docs/tokens/control-asset-access).

Create adequate classic trustlines for every account that receives either asset.
Explicitly authorize the borrower, vault, and eligible liquidators for collateral.
The issuer-unauthorized liquidator must have an existing collateral trustline.
Use a separate missing-trustline account for the WP0 error probe.

Fund borrower and liquidator repayment balances independently of supplier payments.
Transfer demonstrator-funded debt liquidity directly into each vault.
The MVP creates no lender claim or liquidity withdrawal right.
Record this funding limitation in the product README.

Issuer scripts must sign mint, authorization, revocation, and clawback actions.
For this demonstration, freeze means authorization revocation.
Use SAC operations for contract-held balances.
Classic trustlines and contract balances have different storage and clawback rules.
See the [SAC documentation](https://developers.stellar.org/docs/tokens/stellar-asset-contract).

## 4. WP0: blocking verification

The WP0 owner maintains setup scripts and `docs/findings/wp0.md`.
Record a verdict, source, tool version, command transcript, and public transaction evidence for every finding.
Use `Confirmed`, `Refuted`, or `Blocked`; a source citation alone does not confirm a required testnet result.

| ID | Required evidence | Gate |
|---|---|---|
| F1 | Authorize a contract through SAC `set_authorized`; prove receipt and transfer | Before credit implementation |
| F2 | Raw SAC transfer failures for unauthorized existing trustline and missing trustline; expected codes #11 and #13 | Before error mappings freeze |
| F3 | Partial and full contract-balance clawback; read balance and authorization after each | Before custody logic freezes |
| F4 | Reproduce generated `try_` result shapes and recoverable error handling against the selected SDK | Before clients/errors freeze |
| F5 | Built-in SAC unit tests with issuer flags, authorization, revocation, and clawback | Before contract tests depend on the harness |
| F6 | Compatible CLI/SDK/protocol, Wasm build/deploy/invoke, bindings, network TTL limit, restoration flow | Before interface freeze |
| F7 | Distinct issuer identities, exact flags, rejected debt-issuer flag change, and subsequent debt-token transfer | Before funding fixtures |

For F3, test the documented expectation that full clawback leaves balance zero and the existing authorization unchanged.
For F4, extract successful values only from the generated client's documented success variant.
Map recoverable invocation/conversion failures explicitly.
Budget exhaustion, footprint errors, and internal host failures can remain fatal.
Do not claim that `try_` handles every host failure.

The harness must verify asset identity from the configured classic assets and their SAC derivation.
Record asset codes, issuer accounts, SAC addresses, and the network passphrase.
The current SAC admin is not reliable proof of the original issuer.
The SAC provides no generic `issuer()` accessor.
Store verified issuer addresses explicitly in `CreditConfig`.

Produce idempotent setup stages: `00-accounts`, `10-assets`, `20-deploy`, and `30-authorize`.
Separate safe setup from destructive freeze/clawback scenario commands.
Existing correct setup can be reused; changed configuration must cause a clear mismatch report.
Never overwrite an existing manifest with unrelated deployment addresses.

If a finding changes this specification, record the decision before dependent implementation.
An interface change requires an updated specification, brief hash, bindings, and affected handoffs.
WP0 is complete when F1-F7 have passing evidence and the setup stages work on fresh fixtures.

## 5. Frozen contract interface

Use Soroban contract types and explicit `Result` errors.
The following signatures define the required public interface.
WP1 must make these definitions compile before consumers depend on them.
Use deployment-time `__constructor` initialization for both custom contracts.
Expose no public reinitializer.

### 5.1 Data types

```rust
struct RiskConfig {
    max_ltv_bps: u32,                 // 8000
    liquidation_threshold_bps: u32,   // 9000
    liquidation_bonus_bps: u32,       // 200: value bonus, not price discount
    nav_max_age_seconds: u64,         // 3600
    nav_max_deviation_bps: u32,        // 2000
    initial_nav_anchor: i128,         // 10_000_000
}
struct CreditConfig {
    admin: Address,
    borrower: Address,
    collateral_asset: Address,
    collateral_issuer: Address,
    debt_asset: Address,
    debt_issuer: Address,
    oracle: Address,
    risk: RiskConfig,
}
struct OracleObservation {
    price: i128,
    decimals: u32,                    // always 7
    timestamp: u64,                   // ledger timestamp, seconds
    sequence: u64,                    // first publication is 1
    paused: bool,
}
enum ImpairmentReason {
    VaultAuthorizationRevoked,
    CollateralShortfall,
    AdminDecision,
}
struct Position {
    collateral_amount: i128,
    debt_amount: i128,
    collateral_loss_amount: i128,
    impaired: bool,
    impairment_reason: Option<ImpairmentReason>,
    impaired_at: Option<u64>,
}
struct NavStatus {
    latest: Option<OracleObservation>,
    accepted: Option<OracleObservation>,
    issue: Option<CreditError>,
}
struct CustodyStatus {
    recorded_collateral: i128,
    actual_collateral: Option<i128>,
    vault_authorized: Option<bool>,
    issue: Option<CreditError>,
}
struct LiquidatorStatus {
    protocol_approved: bool,
    issuer_authorized: Option<bool>,
    issue: Option<CreditError>,
}
```

Apply `#[contracttype]` and SDK collection types where required.
These blocks specify types; they are not complete Rust modules.
Initialize the persistent position with zero amounts and no impairment in the constructor.
Supplier and liquidator approvals initially default to false.

The deployment uses the exact risk values above.
Risk settings remain immutable after construction.
Validate these constructor conditions with checked arithmetic:

```text
0 < max_ltv_bps < liquidation_threshold_bps < 10000
0 <= liquidation_bonus_bps < 10000
liquidation_threshold_bps * (10000 + liquidation_bonus_bps) < 10000^2
nav_max_age_seconds > 0
0 < nav_max_deviation_bps < 10000
initial_nav_anchor > 0
collateral_asset != debt_asset
collateral_decimals == debt_decimals == 7
```

Require admin, borrower, collateral issuer, and debt issuer to be pairwise distinct.
Reject these role addresses when they equal the vault.
Require the oracle, both asset addresses, and vault address to be distinct.
Verify dependencies through WP0 and constructor token-decimal reads.
Stellar typed addresses require no Ethereum-style zero-address checks.

### 5.2 Oracle API

```text
__constructor(env, admin: Address)
publish(env, price: i128, timestamp: u64) -> Result<(), OracleError>
set_paused(env, paused: bool) -> Result<(), OracleError>
latest(env) -> Result<OracleObservation, OracleError>
```

Publishing and pause changes require the stored oracle admin's authorization.
Each publication increments sequence with checked arithmetic.
Pause changes do not create a publication or change its timestamp.
Before the first publication, `latest` returns `NoObservation`.
The oracle stores fixed decimals of seven.

The mock deliberately accepts stale, future, zero, negative, and abnormal price publications.
These inputs support credit-contract rejection tests.
Label this behavior as mock functionality.
Scripts publishing a NAV intended to be valid must use the latest closed ledger's timestamp; see section 10.
The credit contract independently validates every observation it uses.
Keep accepted NAV in the credit contract, separate from the oracle's latest publication.

### 5.3 Credit API

```text
__constructor(env, config: CreditConfig)
set_paused(env, paused: bool) -> Result<(), CreditError>
set_supplier(env, supplier: Address, approved: bool) -> Result<(), CreditError>
set_authorized_liquidator(env, liquidator: Address, approved: bool) -> Result<(), CreditError>
accept_nav(env) -> Result<(), CreditError>
mark_impaired(env, reason: ImpairmentReason) -> Result<(), CreditError>
reconcile_collateral(env) -> Result<i128, CreditError> // incremental loss
deposit_collateral(env, borrower: Address, amount: i128) -> Result<(), CreditError>
withdraw_collateral(env, borrower: Address, amount: i128) -> Result<(), CreditError>
draw_to_supplier(env, borrower: Address, supplier: Address,
                 invoice_ref: BytesN<32>, amount: i128) -> Result<(), CreditError>
repay(env, borrower: Address, amount: i128) -> Result<(), CreditError>
liquidate(env, liquidator: Address, borrower: Address, debt_amount: i128,
          min_collateral_out: i128) -> Result<i128, CreditError> // collateral paid
config(env) -> CreditConfig
is_paused(env) -> bool
position(env, borrower: Address) -> Result<Position, CreditError>
nav_status(env) -> NavStatus
custody_status(env) -> Result<CustodyStatus, CreditError>
supplier_approved(env, supplier: Address) -> bool
liquidator_status(env, liquidator: Address) -> LiquidatorStatus
collateral_value(env, borrower: Address) -> Result<i128, CreditError>
max_borrowable(env, borrower: Address) -> Result<i128, CreditError> // available additional credit
health_factor_bps(env, borrower: Address) -> Result<Option<i128>, CreditError>
```

Every borrower argument must equal the constructor's fixed borrower.
Every admin mutation requires the stored protocol admin's authorization.
Borrower mutations require the fixed borrower's authorization.
Liquidation requires only the liquidator's authorization.
It requires no borrower authorization or transfer to the borrower.

Approval setters validate role exclusions before adding a supplier or liquidator.
Removing approval remains possible without a successful issuer-authorization query.
Protocol approval never caches or replaces current issuer authorization.

Views do not accept NAV or change business state.
Diagnostic views represent missing/unreadable values with `None` and a typed issue.
They bypass protocol pause and stored impairment.
`custody_status` reports live authorization and balance coverage even when the position is already impaired.
Valuation views return an error when NAV is unusable.
Available credit reports arithmetic capacity; pause, impairment, and custody gates still control whether a draw can execute.
For zero debt, `health_factor_bps` returns `Ok(None)` without requiring NAV.
For positive debt, it requires valid accepted NAV.

### 5.4 Errors and events

Use `#[contracterror]`, `#[repr(u32)]`, and explicit discriminants.
Keep these codes stable after the interface freeze.
Native authorization failures can retain their host diagnostics.
Do not fabricate a contract error when the host rejected authorization first.

| CreditError | Code | CreditError | Code |
|---|---:|---|---:|
| InvalidConfig | 100 | BorrowerMismatch | 101 |
| InvalidRole | 102 | InvalidAmount | 103 |
| Overflow | 104 | StateUnavailable | 105 |
| Paused | 110 | PositionImpaired | 111 |
| VaultUnauthorized | 112 | CollateralShortfall | 113 |
| TokenInvocationFailed | 114 | NoCollateralShortfall | 115 |
| SupplierNotApproved | 120 | InvoiceAlreadyUsed | 121 |
| InsufficientLiquidity | 122 | InsufficientCollateral | 123 |
| InsufficientDebt | 124 | LtvExceeded | 130 |
| NotLiquidatable | 140 | UnauthorizedLiquidator | 141 |
| IssuerUnauthorized | 142 | Slippage | 143 |
| NoNav | 160 | OracleUnavailable | 161 |
| OraclePaused | 162 | InvalidNav | 163 |
| NavDecimalsMismatch | 164 | NavFuture | 165 |
| NavStale | 166 | NavRegressed | 167 |
| NavDeviation | 168 | NavUnaccepted | 169 |

Oracle errors use `NoObservation = 200` and `Overflow = 201`.
Map the oracle's `NoObservation` to credit `NoNav`.
Map other recoverable oracle invocation failures to `OracleUnavailable`.
Map recoverable custody/token invocation failures to `TokenInvocationFailed`.
Treat an unreadable liquidator authorization as a failed issuer gate.
Preserve the underlying SAC diagnostics, including a missing-trustline cause, in transaction/simulation reporting.
SAC errors #11 and #13 remain distinct from credit errors.

Emit the following successful application events.
Freeze their Soroban-compatible schemas with the interface.

| Event | Required data |
|---|---|
| PausedChanged | New pause value |
| SupplierApprovalChanged | Supplier and approval |
| LiquidatorApprovalChanged | Liquidator and approval |
| NavAccepted | Accepted observation |
| CollateralDeposited / CollateralWithdrawn | Borrower and amount |
| SupplierPaid | Borrower, supplier, invoice reference, amount |
| Repaid | Borrower, amount, remaining debt |
| LiquidationExecuted | Borrower, liquidator, debt repaid, collateral paid, NAV sequence |
| ImpairmentRecorded | Borrower, reason, ledger timestamp |
| CollateralReconciled | Borrower, old recorded amount, new recorded amount, incremental loss, cumulative loss |
| OraclePublished / OraclePauseChanged | Publication / pause value |

Rejected transactions preserve no successful business events or state writes.
Use typed errors and transaction diagnostics for rejections.
Do not require a durable rejection event from a reverted call.

## 6. Arithmetic and NAV policy

### 6.1 Units and rounding

Both assets and NAV use seven decimals.
NAV quotes Mock USD per whole Mock RWA.
Use integer amounts in raw token units.
Use `BigInt` or exact decimal parsing in TypeScript.
Keep token amounts outside JavaScript `Number` arithmetic.

```text
SCALE = 10^7
collateral_value = floor(collateral_amount * nav_price / SCALE)
max_debt = floor(collateral_value * max_ltv_bps / 10000)
available_credit = max(0, max_debt - debt_amount)
health_factor_bps = floor(collateral_value * liquidation_threshold_bps / debt_amount)
liquidatable = debt_amount > 0
               AND collateral_value * liquidation_threshold_bps <= debt_amount * 10000
collateral_out = floor(debt_repayment * SCALE * (10000 + liquidation_bonus_bps)
                       / (nav_price * 10000))
```

Use the exact liquidation comparison, independent of the displayed rounded health factor.
Round collateral value, borrowing capacity, and collateral payout down.
The liquidator chooses the repayment size, so a rounded-up payout would gain up to one raw unit on every call.
At NAV 0.85, a 1-raw-unit repayment would otherwise receive 2 raw collateral units worth 1.7 raw debt units.
Floor rounding keeps every payout within the configured bonus.
The required `min_collateral_out > 0` check rejects a repayment whose floored payout is zero.
The bonus adds 2% collateral value; it is not a 2% price discount.

Use shared checked integer ratio helpers for products and rounding.
Checked `i128` arithmetic is sufficient for the specified fixture amounts.
Return `Overflow` for any intermediate overflow, failed conversion, or zero denominator.
An overflowing intermediate can reject even when the mathematical final result would fit.
Every specified ratio rounds down, so no ceiling helper is required.
Use checked additions and subtractions for every stored amount and cumulative loss.
Expected failures must not use `unwrap()`, `expect()`, or generic panics in contract code.

### 6.2 Raw observation validation

Validate observations in this order:

1. Read the latest observation or return `NoNav`/`OracleUnavailable`.
2. Reject an oracle pause with `OraclePaused`.
3. Reject decimals other than seven with `NavDecimalsMismatch`.
4. Reject nonpositive prices or zero sequence with `InvalidNav`.
5. Reject `timestamp > ledger_timestamp` with `NavFuture`.
6. Reject age greater than `nav_max_age_seconds` with `NavStale`.
7. Reject sequence or timestamp regression against an accepted observation with `NavRegressed`.
8. Reject changed contents under an already accepted sequence with `InvalidNav`.
9. Enforce the deviation comparisons below, or return `NavDeviation`.

Use checked comparisons for both reference prices:

```text
abs(price - reference_price) * 10000 <= reference_price * nav_max_deviation_bps
```

The immutable anchor is always a reference.
The previous accepted price is also a reference when it exists.
Check freshness before subtracting timestamps.
Equal timestamps are valid for a newer publication.
The timestamp regression rule applies even while both observations remain fresh.

### 6.3 Acceptance and use

Only the protocol admin can call `accept_nav`.
The call validates the latest observation and stores it as accepted.
It emits `NavAccepted` only on success.
Reaccepting an identical observation preserves its original timestamp.

Every valuation-dependent operation repeats raw observation validation.
It then requires an accepted observation with matching sequence and contents.
A valid new publication returns `NavUnaccepted` until the admin accepts it.
An invalid new publication blocks valuation even when an older accepted price exists.
Never substitute a stale accepted observation for the latest publication.

The anchor limits the demo band to NAV 0.80-1.20.
It prevents repeated small acceptances from moving beyond that band.
It also blocks valuation-dependent liquidation outside that band.
This policy is a demo circuit breaker; it does not establish oracle truth or production liquidation availability.
The one-hour window uses ledger seconds and has no business-day or weekend logic.

## 7. Custody, payments, and liquidation

### 7.1 Shared custody guard

Deposits, withdrawals, draws, and liquidation require these checks:

1. Reject protocol pause with `Paused`.
2. Reject stored impairment with `PositionImpaired`.
3. Read current vault collateral authorization and actual collateral balance.
4. Reject unreadable results with `TokenInvocationFailed`.
5. Reject revoked vault authorization with `VaultUnauthorized`.
6. Reject actual collateral below recorded collateral with `CollateralShortfall`.

Run the checks even when recorded collateral is zero.
An unsolicited collateral transfer does not increase recorded collateral.
Provide no surplus sweep or implicit surplus credit.
A failed guard records no impairment.
Use the separate successful admin calls in section 8 to record impairment or loss.

### 7.2 Deposits and withdrawals

Deposit requires the fixed borrower's authorization, a positive amount, and the custody guard.
Transfer collateral from borrower to vault through SAC `transfer`.
Increase recorded collateral atomically with the transfer.
Authorize the token subinvocation through the borrower's authorization tree.
This flow requires no separate ERC-20-style approval.
See the [Stellar token interface](https://developers.stellar.org/docs/tokens/token-interface).

Withdrawal requires the fixed borrower's authorization and the custody guard.
Require `0 < amount <= recorded_collateral`.
Use `InvalidAmount` for nonpositive amounts and `InsufficientCollateral` for amounts above recorded collateral.
If debt remains, validate accepted NAV and enforce the post-withdrawal absolute maximum debt.
If debt is zero, require no NAV.
Reduce recorded collateral and transfer it to the borrower atomically.
Borrower authorization revocation can make that token transfer fail.

### 7.3 Supplier payments

Validate a draw in this order:

1. Verify the fixed borrower and its authorization.
2. Run the custody guard.
3. Require a positive amount.
4. Reject supplier equal to borrower, vault, or either configured issuer with `InvalidRole`.
5. Require protocol supplier approval.
6. Require a reference unused within this deployment, or return `InvoiceAlreadyUsed`.
7. Validate accepted NAV.
8. Require post-draw debt at most the absolute `max_debt`, or return `LtvExceeded`.
9. Require sufficient actual vault debt balance, or return `InsufficientLiquidity`.

Transfer debt tokens directly from vault to supplier.
Increase debt and mark the reference used in the same atomic transaction.
On failure, preserve debt, reference state, and token balances.
Successful repayment never clears an invoice reference.
Use random references or salted hashes in `BytesN<32>`.
Predictable invoice hashes do not protect confidential invoice data.

### 7.4 Repayment

Require the fixed borrower's authorization and `amount > 0`.
Reject nonpositive amounts with `InvalidAmount`.
Reject an amount above outstanding debt with `InsufficientDebt`.
Transfer exactly the requested debt tokens from borrower to vault.
Reduce debt atomically with that transfer.
Return no collateral automatically.

Repayment bypasses protocol pause, impairment, collateral authorization, collateral balance checks, and NAV checks.
It remains possible when the borrower or vault has revoked collateral authorization.
The debt-token transfer and normal transaction prerequisites must still succeed.
The borrower pays from its separately funded debt-token balance.

### 7.5 Liquidation

Validate liquidation in this order:

1. Require liquidator authorization.
2. Require protocol liquidator approval, or return `UnauthorizedLiquidator`.
3. Require current issuer authorization for the liquidator, or return `IssuerUnauthorized`.
4. Reject liquidator equal to borrower, vault, or either issuer with `InvalidRole`.
5. Verify the fixed borrower and run the custody guard.
6. Validate accepted NAV.
7. Require positive debt and the exact liquidation condition, or return `NotLiquidatable`.
8. Require positive repayment no greater than debt; use `InvalidAmount` or `InsufficientDebt` as applicable.
9. Require `min_collateral_out > 0`, or return `InvalidAmount`.
10. Calculate the rounded-down collateral payout through the formula in section 6.
11. Reject payout above recorded or actual collateral with `InsufficientCollateral`.
12. Reject payout below `min_collateral_out` with `Slippage`.

Then perform these changes atomically:

1. Receive the specified debt tokens from the liquidator.
2. Transfer the calculated collateral from vault to liquidator.
3. Reduce debt and recorded collateral by their exact transferred amounts.
4. Emit `LiquidationExecuted`.
5. Return the collateral amount.

The SAC transfer remains the final enforcement of issuer authorization.
If either transfer fails, all balances, records, and successful application events revert.
Never cap collateral while charging the full requested repayment.
The caller fixes its cash input through `debt_amount` and protects its collateral output through `min_collateral_out`.

Liquidation never checks the borrower's current collateral authorization.
It never transfers collateral to the borrower.
Remaining collateral stays recorded in the same position, including after full debt repayment.
The borrower can withdraw later when the ordinary withdrawal conditions hold.
A partial liquidation can leave the position liquidatable.
This MVP has no backstop or guarantee of a willing eligible liquidator.

## 8. Impairment and collateral-loss reconciliation

`mark_impaired(reason)` requires protocol admin authorization.
It records the supplied reason and current ledger timestamp.
It sets impairment without changing collateral, cumulative loss, or debt.
The reason is an admin record; live custody diagnostics remain separate.
The call can run while paused or while NAV is unusable.

`reconcile_collateral()` requires protocol admin authorization.
It reads actual collateral without a NAV or authorization prerequisite.
If the balance is unreadable, return `TokenInvocationFailed`.
If actual collateral is at least recorded collateral, return `NoCollateralShortfall` without writes.

For a positive deficit, apply these changes atomically:

1. Compute `loss = recorded_collateral - actual_collateral` with checked arithmetic.
2. Set recorded collateral to actual collateral.
3. Add the incremental loss to cumulative collateral loss.
4. Set impairment with reason `CollateralShortfall` and the current timestamp.
5. Preserve debt.
6. Emit `CollateralReconciled`.
7. Return the incremental loss.

Repeated reconciliation must not count the same deficit twice.
Additional clawback can create an additional loss for a later reconciliation.
Unsolicited surplus receives no borrower credit.
Transaction evidence can establish a clawback cause; a balance deficit alone proves only a shortfall.

Both impairment paths block deposits, draws, withdrawals, and liquidation.
Repayment remains available.
Reauthorization, returned collateral, repayment, or a pause change never clears recorded impairment.
There is no recovery, admin reset, loss allocation, or debt-forgiveness function.
Use fresh deployments for independent scenarios.

Include this statement in the product README:

> Impairment recording and collateral-loss reconciliation require explicit admin transactions. This MVP does not subscribe to issuer events or automatically persist impairment when another transaction fails. Synchronous authorization and balance checks block unsafe operations. Production recovery, loss allocation, and issuer coordination remain unresolved dependencies.

## 9. Storage, durability, and invariants

Use instance storage for configuration, protocol pause, and accepted NAV.
Use persistent storage for the initialized position, approvals, and used invoice references.
The mock oracle uses bounded storage for its latest publication and pause state.
Store no historical oracle ring buffer.

Extend instance/code TTL and relevant persistent TTLs on successful accesses or mutations supported by the pinned SDK.
Use threshold 518,400 ledgers and target 1,555,200 when the network permits them.
If that target exceeds the network limit, choose a supported target before interface freeze.
Set its threshold to one-third of that target and record both values in the WP0 findings.
Provide maintenance and restoration commands.
RPC simulations do not persist TTL extensions.
Maintenance must submit real transactions.

Archived state requires the pinned SDK's simulation/restoration workflow.
Never replace an unavailable position with a new empty position.
Never treat archived invoice state as unused state after a restoration failure.
Propagate restoration requirements through scripts and the interface.
TTL maintenance does not change business state or refresh a NAV timestamp.
See the [state archival guide](https://developers.stellar.org/docs/build/guides/dapps/state-archival).

Assert these invariants in tests:

1. Recorded collateral, debt, and cumulative loss remain nonnegative.
2. Only the configured borrower owns the position in that deployment.
3. Deposits add exactly the collateral transferred into the vault.
4. Draws add exactly the debt tokens paid to the approved supplier.
5. Repayments and liquidation reduce debt only by debt tokens received.
6. Withdrawals and liquidation reduce recorded collateral only by collateral tokens transferred out.
7. Reconciliation reduces recorded collateral only by the current actual deficit.
8. Reconciliation leaves debt unchanged and increases cumulative loss by the same deficit.
9. Unsolicited collateral never increases the recorded position.
10. Failed calls preserve business state and collateral/debt token balances.
11. A used invoice reference remains used for the deployment's lifetime.
12. No failed guard or failed NAV acceptance persists a business-state transition.

## 10. Reproducible acceptance scenarios

Implement `scripts/demo.sh --scenario payments|freeze|clawback|oracle|all`.
These are required future script interfaces.
Each scenario deploys a fresh oracle and credit contract.
Use independent fixture identities or isolated allocations when the two SACs are reused.
Record public manifests under `docs/evidence/<run-id>/`.
Each manifest identifies the network, tool versions, issuers, contract addresses, actor addresses, and transaction results.

Scripts assert raw amounts, exact expected rejection classes, and unchanged state after failures.
Rollback assertions cover collateral/debt balances and business records.
Submitted transaction fees can change XLM balances.
Exit nonzero on an unexpected result.
Separate simulation rejection, submitted failure, and confirmed success.
Only submitted transactions have transaction hashes.
Refresh chain state after confirmed transactions.

Stamp every NAV publication intended to be valid with the latest closed ledger's timestamp.
Read it from RPC immediately before building the transaction; never use local wall-clock time.
The credit contract rejects a timestamp after the executing ledger's timestamp with no tolerance.
Wall-clock time can run several seconds ahead of the last closed ledger.
That difference would make `accept_nav` fail intermittently with `NavFuture` and break the twice-passing requirement.
Only the deliberately invalid publications in scenario D use other timestamps.

### 10.1 A: supplier payment, authorization gates, and liquidation

Fund the vault with at least 2,000 Mock USD.
Fund the borrower and each liquidator with separate repayment balances.
Prepare three liquidators with these independent permissions:

| Liquidator | Protocol approval | Issuer authorization |
|---|---|---|
| L-good | Yes | Yes |
| L-protocol-denied | No | Yes |
| L-issuer-denied | Yes | No; collateral trustline exists |

1. Authorize borrower and vault for collateral.
2. Publish and accept NAV 1.00.
3. Deposit 1,000 Mock RWA.
4. Pay 800 Mock USD directly to an approved supplier with a fresh reference.
5. Assert supplier credit, unchanged borrower cash, recorded collateral 1,000, and debt 800.
6. Attempt full collateral withdrawal; assert `LtvExceeded` and unchanged state.
7. Reuse the reference; assert `InvoiceAlreadyUsed` and unchanged state.
8. Attempt liquidation through L-good; assert `NotLiquidatable` at NAV 1.00.
9. Publish and accept NAV 0.85.
10. Attempt liquidation through L-protocol-denied; assert `UnauthorizedLiquidator`.
11. Attempt liquidation through L-issuer-denied; assert `IssuerUnauthorized`.
12. Revoke the borrower's collateral authorization; verify the vault remains authorized and unimpaired.
13. Through L-good, request repayment 50 with minimum collateral 60.0000001; assert `Slippage` and unchanged state.
14. Through L-good, repay 50 with minimum collateral 60; assert success while the borrower remains revoked.
15. Assert payout 60 Mock RWA, remaining debt 750, and remaining recorded/actual collateral 940.

Raw payout is exactly `600_000_000` units.
Remaining debt is `7_500_000_000`; remaining collateral is `9_400_000_000`.
The remaining position is still liquidatable; the script must not report recovery to health.
Borrower reauthorization and later withdrawal are separate operations.

### 10.2 B: vault freeze and explicit impairment

Start with a fresh deposit of 1,000 collateral and a supplier payment of 400 at accepted NAV 1.00.

1. Revoke vault collateral authorization.
2. Attempt a draw with a fresh reference; assert `VaultUnauthorized` and no stored impairment change.
3. Record `VaultAuthorizationRevoked` through the admin impairment call.
4. Attempt another draw; assert `PositionImpaired`.
5. Pause the credit contract and oracle.
6. Repay 50; assert debt 350 and unchanged recorded collateral.
7. Verify that reauthorization or unpausing alone cannot clear recorded impairment.

### 10.3 C: clawback, loss reconciliation, and repayment

Start with a fresh deposit of 1,000 collateral and a supplier payment of 400 at accepted NAV 1.00.

1. Claw back 100 collateral from the vault through issuer authority.
2. Assert actual collateral 900 and recorded collateral 1,000.
3. Attempt a draw; assert `CollateralShortfall` and unchanged records.
4. Reconcile; assert returned loss 100, recorded collateral 900, cumulative loss 100, and debt 400.
5. Assert recorded impairment and a successful reconciliation event.
6. Reconcile again; assert `NoCollateralShortfall` and no second loss.
7. Repay 50; assert debt 350, collateral 900, and cumulative loss 100.

### 10.4 D: oracle rejection and explicit acceptance

Use a fresh unimpaired position with collateral 1,000 and debt 400.
Keep borrowing headroom and use a fresh reference for each attempted draw.
Before each case, restore an unpaused, fresh publication at NAV 1.00 and accept it.

| Published condition | Expected credit rejection |
|---|---|
| Timestamp older than 3,600 seconds | NavStale |
| Price 1.30 | NavDeviation |
| Timestamp sufficiently in the future to remain future-dated at execution | NavFuture |
| Zero or negative price | InvalidNav |
| Oracle pause | OraclePaused |
| Fresh NAV 1.01 without acceptance | NavUnaccepted |

Assert the same failure during `accept_nav` when that operation validates the invalid input.
For the valid 1.01 publication, accept it and verify that its valuation becomes usable.
Confirm that failed attempts never consume invoice references.
Use unit tests for exact clock boundaries, decimal mismatch, missing/unavailable oracle, equivocation, and regression.

## 11. Required verification and contract review

Use the built-in SAC for authorization and transfer tests.
Use restrictive authorization tests in addition to any convenience mocks.
A permissive token substitute cannot prove issuer behavior.
Use a deliberately failing mock only for otherwise unavailable oracle/token failure paths.

| Area | Required tests |
|---|---|
| Construction | Invalid risk bounds, token decimals, equal assets, invalid roles, fixed borrower, no public reinitializer |
| Authorization | Missing/wrong borrower, protocol admin, oracle admin, and liquidator authorization; nested token authorization |
| Approvals | Supplier denial; role exclusions; protocol approval and issuer authorization as independent liquidation gates |
| Draw | Exact supplier payment; borrower cash unchanged; absolute LTV boundary; liquidity failure; reference reuse after repayment |
| Rollback | Failed supplier transfer preserves debt/reference; failed liquidation collateral transfer preserves both token balances and records |
| Withdraw | Safe partial withdrawal; post-withdrawal ceiling; excessive amount; zero-debt withdrawal with unavailable NAV |
| Repay | Exact transfer; zero/negative amount; over-repayment rejection; success during pause, impairment, vault freeze, borrower revocation, and invalid NAV |
| Liquidation | Healthy rejection; equality boundary; floored payout, including a 1-raw-unit repayment at a NAV above 1.02 (for example, borrow at 1.20, then accept 1.05), whose zero payout fails `Slippage`; partial/full repayment; excessive payout rejection; minimum-output rejection |
| Revocation | Successful liquidation while borrower is revoked; issuer revocation after protocol approval; frozen vault blocks liquidation |
| NAV | Missing/unavailable; age exactly 3,600 versus 3,601; future timestamp; pause; decimals; nonpositive price; sequence/timestamp regression |
| Acceptance | New publication needs acceptance; invalid latest blocks old accepted NAV; same publication preserves timestamp; sequence equivocation rejects |
| Deviation | Exact 20% boundary; anchor and previous-price checks; repeated small moves cannot bypass the immutable anchor |
| Custody | Unreadable balance/authorization; deficit before reconciliation; unsolicited surplus; checks at zero recorded collateral |
| Impairment | Failed guards persist no impairment; explicit marking; no clear path; continued repayment |
| Loss | Partial/full clawback; unchanged debt; repeated reconciliation; additional loss; no surplus credit |
| Arithmetic | Raw units; floor rounding; tiny amounts; checked products, sums, conversions; overflow returns explicit error |
| Durability | TTL policy; restoration; initialized position never resets; archived invoice reference never becomes reusable |
| Events | Exact successful event data; no successful business events after failed invocation |

At collateral value 252,000 raw debt units, the 80% ceiling permits debt 201,600 and rejects 201,601.
Both debts floor to 8,000 LTV basis points; this test prevents a rounded borrowing check.
Test liquidation output protection after a valid new NAV is accepted between preview and execution.
For example, NAV 0.85 to 0.86 reduces the payout for the same repayment.

Assert the relevant section 9 invariants after every successful and rejected mutation test.
Run Rust formatting, tests, clippy, Wasm builds, frontend type checks, and frontend build checks.
Use the pinned toolchain and record exact commands.
Complete an independent human or agent review before acceptance.
Review arithmetic, authorization, NAV validation, error mapping, custody, liquidation, reconciliation, and restoration.
Resolve findings against this specification before the demo is accepted.

## 12. Minimum interface

The required interface has one borrower page.
It shows borrower identity, collateral, actual custody, debt, cumulative loss, NAV status, available credit, health, and recorded impairment.
It distinguishes live custody failures from stored impairment.
Show protocol pause and disable draw controls when known pause, impairment, custody, or NAV gates fail.
Display a no-debt health factor as `N/A`.
Display unavailable valuations as unavailable, with their reason.

Provide these required controls:

- Connect the fixed borrower through Freighter.
- Select an approved supplier.
- Enter an exact amount and create an opaque invoice reference.
- Submit the supplier payment with the actual borrower signature.
- Display simulation rejection, submitted failure, or confirmed success accurately.
- Refresh the resulting chain state and show public transaction evidence.

Liquidation and impairment results can use read-only panels on that page.
Required issuer, admin, liquidation, deposit, withdrawal, and repayment actions remain available through signed scripts.
Dedicated admin/liquidator pages and browser deposit/withdraw/repay controls are optional.
The minimum payment workflow remains required.

Generate clients from the compiled contract specifications.
A role selector cannot impersonate a signer.
Keep issuer/admin keys outside the browser and public environment variables.
Events supplement current RPC state; no historical indexer is required.

## 13. Work packages, ownership, and cut order

Use an existing project board or GitHub issues when authorized and available.
Otherwise, use a local work-package checklist in the implementation checkout.
Record one owner, state, blocker, and next command per work package.
Use states `unclaimed`, `in-progress`, `blocked`, `review`, and `done`.
Choose one coordination location for interface changes and handoffs.

| WP | Ownership | Dependencies | Completion gate |
|---|---|---|---|
| WP0: harness | `scripts/` except demo; `docs/findings/`; public manifest format | Repository access and authorized testnet probes | Section 4 passes |
| WP1: contracts | Both Rust crates, generated binding artifacts, domain notes, short ADRs | WP0 | Frozen interface; section 11 checks; independent review resolved |
| WP2: demo | `scripts/demo.sh`; scenario helpers; `docs/evidence/` | WP0 and reviewed WP1 | All four scenarios pass twice from fresh pairs |
| WP3: interface | `web/` application; generated clients consumed from WP1 | Interface freeze and WP0 configuration | Signed supplier payment and live result panels work |
| WP4: delivery | Product README, `docs/pitch.md`, rehearsal video | Frozen scope; final evidence from WP2/WP3 | Section 14 passes |

One owner implements both custom contracts end to end.
WP0 and WP2 can share an owner; agree on script boundaries before edits.
WP1 owns binding generation; WP3 consumes that exact output.
An interface change updates the specification, errors/events if affected, bindings, tests, and affected work-package handoffs together.
Record the reason in a short ADR or the agreed coordination location.
Do not require installation of additional skills or a particular agent product.

```text
WP0 -> WP1 interface freeze -> WP1 implementation/review -> WP2 -> final delivery
                       \-> WP3 -------------------------------/
WP4 drafts after freeze and finishes with WP2/WP3 evidence
```

Use this relative budget if the team adopts the earlier 20-hour planning assumption:

| Phase | Share | Exit |
|---|---:|---|
| Harness and findings | 15% | F1-F7 verified |
| Interface freeze | 5% | Compiled API and bindings |
| Contracts and review | 40% | Required checks pass |
| Integration | 20% | All scenarios pass twice |
| Minimum interface and delivery | 15% | Required borrower flow and evidence |
| Buffer | 5% | Rehearsal and backup recording |

The actual submission deadline remains a human-supplied constraint.
Record it when the team confirms it.
The relative budget is not a promise that unresolved testnet findings fit that duration.

Cut optional work in this order:

1. Dedicated issuer/admin and liquidator screens.
2. Historical charts, event-history browsing, and visual polish.
3. Browser deposit, withdrawal, and repayment controls; retain their scripts.

Protect the minimum supplier-payment interface, all four core scenarios, and the financial/authorization checks.
If a required gate cannot pass, report the incomplete gate explicitly.
Do not silently remove it or mark the product complete.

## 14. Delivery and definition of done

The product README must contain setup, exact tool versions, funding, tests, deployment, and independent scenario commands.
Document the architecture, role permissions, units, NAV policy, liquidation math, impairment, TTL maintenance, and testnet reset procedures.
Include all public addresses, issuer identities, network identity, and evidence paths.
Include the exact disclaimer and impairment statement from this specification.

The pitch demonstrates the implemented supplier payment, independent liquidation gates, borrower-revocation behavior, vault freeze, and reconciled loss.
Keep implemented, mocked, and production-dependent behavior separate.
The research gap map can suggest questions; verify dated claims before publication.
Claim no real issuer integration, automatic invoice verification, guaranteed recovery, or universal advantage over competitors.
Record a backup video after the integrated scenarios pass.

The work is technically complete only when all these conditions hold:

1. Both custom contracts build and the section 11 checks pass.
2. The independent contract review has no unresolved required findings.
3. WP0 has verified the deployed tools, assets, permissions, and error mappings.
4. All four scenarios pass twice from fresh oracle/credit pairs.
5. The borrower signs a real supplier payment through the required interface.
6. The interface displays actual liquidation and impairment results.
7. Public manifests and transaction evidence support the reported outcomes.
8. The product README explains setup, limitations, storage maintenance, and reproduction.
9. No private keys or other secret material enter git or browser bundles.
10. All unresolved requirements and delivery blockers are explicitly reported.

Commit, push, pull-request, and deployment actions follow current session authorization.
Report any pending repository delivery separately from completed local work.
Executed contract behavior must support every claimed demonstration result.

## 15. Sources and decision record

The attached source supplies the architecture and risk settings.
The former v7 plan supplies the verification gates, ownership model, and selected safeguards.
Historical documents remain under [docs/reference/](docs/reference/README.md).
They do not add requirements to this file.

| Decision | Reason |
|---|---|
| Single borrower | Explicit loss attribution without pooled writedowns |
| Principal-only debt | Fewer state transitions and deterministic demonstration amounts |
| Partial liquidation plus minimum output | Bounded payment and protection against an unfavorable NAV change |
| Floored liquidation payout | The liquidator chooses the repayment size, so rounding up would be harvestable on every call |
| Immutable unrestricted debt issuer | The debt issuer cannot later enable authorization or clawback controls |
| Explicit NAV acceptance | New or invalid publications cannot silently reuse an old accepted valuation |
| No impairment recovery | Clear demonstration boundary without pooled allocation or reset procedures |
| Script-first administration | Reproducible issuer actions with no browser issuer secrets |

Consult current primary sources during WP0:

- [Stellar Asset Contract](https://developers.stellar.org/docs/tokens/stellar-asset-contract)
- [Token interface](https://developers.stellar.org/docs/tokens/token-interface)
- [Asset authorization flags](https://developers.stellar.org/docs/tokens/control-asset-access)
- [Clawback guide](https://developers.stellar.org/docs/build/guides/transactions/clawbacks)
- [CAP-46-6](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0046-06.md)
- [State archival](https://developers.stellar.org/docs/build/guides/dapps/state-archival)
- [SEP-40](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0040.md), for the boundary of the unimplemented standard

WP0 records observed facts against the selected network and SDK.
Implementation decisions must follow verified behavior rather than historical review labels.

## 16. Implementation amendment: pinned SDK wire compatibility

SDK 29.0.1 compilation with testutils fails for `Option<CreditError>` fields because contract errors do not implement `SorobanArbitrary`. Nested optional custom observations/impairment values retain the repository's explicit wrapper representation, avoiding its documented host conversion limitation. Public diagnostic `issue` fields use `Option<u32>` carrying exactly the §5.4 codes. `NavStatus.latest/accepted` use `ObservationState::{None,Some(OracleObservation)}`; absent impairment uses `ImpairmentReason::None`, which `mark_impaired` rejects. Primitive optional balances, authorization, timestamps, and zero-debt health remain native `Option`. These wire substitutions preserve all required behavior; generated bindings are authoritative. See docs/adr/001-final2-wire.md.


## 17. Clean-product network and delivery extension

Added at the user's request after final-2 acceptance. The standalone contracts, risk values, permissions, permanent impairment and ABI remain unchanged. The separate Blend/Xero experiment is removed from this branch and preserved in Git history. Historical pre-final-2 deployments are archived outside active configuration.

The frontend and operator transport support explicit testnet and mainnet network profiles, with matching passphrases, RPC network checks, wallet network checks and network-derived SAC identities. Testnet retains the full scenario/faucet harness. Mainnet is limited to explicitly labelled mock-asset demonstrations with separately funded accounts, existing SACs and independently provisioned operator keys. Mainnet verification/execution remains an acceptance gate; configuration support is not proof of a mainnet deployment or production readiness.

A static submission page links the architecture, walkthrough, testnet evidence and backup recording. Publication verifies code/configuration before copying public fields into browser manifests. The generated frontend bundle contains no backend or signing keys. See docs/clean-product.md and docs/deployment.md for the operational boundary.
