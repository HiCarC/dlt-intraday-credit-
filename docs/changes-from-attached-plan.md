> Historical delta supplied with the original attachment. Local IMPLEMENTATION_PLAN.md section 16 documents the subsequent SDK wire amendment; the brief hash tracks that current plan.

# Changes from the attached plan to the final plan

Historical delta supplied with the final-2 planning package. Its source hash identifies that original attachment. The current clean-product extension is separately recorded in IMPLEMENTATION_PLAN.md section 17 and docs/clean-product.md.

This note lists what [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) (final-2) changes relative to the original build prompt in `ATTACHED_PLAN.original.md`.
The earlier build prompt was not included in the supplied attachment set; the differences below are the supplied summary.
It is a delta, not a specification. The final plan is authoritative; each `§` below points into it.

Derived from `IMPLEMENTATION_PLAN.md` final-2, SHA-256 `1c3018c55cdb4c46ad7dbba2de0dcdbca47bb6ed5394a03899c5ec121729ded1`.
If the plan changes, this note may be stale.

## What did not change

The architecture is intact.
One fixed borrower per deployment; two SACs plus a custom mock oracle and a custom credit contract; principal-only debt.
The risk values are unchanged: 8000 / 9000 / 200 bps, 3600 s, 2000 bps, anchor 1.00.
So are admin NAV acceptance with anchor and previous-price deviation checks, the custody checks, and `mark_impaired` / `reconcile_collateral` with no recovery path.
Asset codes, the disclaimer and the scenario A amounts (60 Mock RWA out; 750 debt and 940 collateral left) are the same.
Code already written for these can stay.

## 1. Interface changes: make these before generating bindings

1. **`liquidate` gains `min_collateral_out` and returns the payout.**
   `liquidate(liquidator, borrower, debt_amount, min_collateral_out) -> Result<i128, CreditError>`.
   Require `min_collateral_out > 0` (`InvalidAmount`); reject a payout below it with `Slippage`.
   This protects the liquidator if a new NAV is accepted between preview and execution. §5.3, §7.5.
2. **The constructor takes one `CreditConfig` that includes both issuer addresses.**
   Fields: `admin, borrower, collateral_asset, collateral_issuer, debt_asset, debt_issuer, oracle, risk`.
   The attached plan already requires suppliers and liquidators to differ from both issuers.
   A SAC exposes no `issuer()` accessor, so the contract cannot check that unless the issuers are passed in. §5.1, §4.
3. **Error codes are fixed.** `CreditError` uses 100–169 and `OracleError` uses 200–201, exactly as tabulated in §5.4.
   Renumber any existing errors to match. Codes at 100 and above cannot collide with SAC errors #11 and #13.
4. **View return types are fixed** (§5.1, §5.3):
   - `position -> Result<Position, CreditError>`
   - `nav_status -> NavStatus { latest, accepted, issue }`
   - `custody_status -> Result<CustodyStatus, CreditError>`, with `Option` actual balance and vault authorization
   - `liquidator_status -> LiquidatorStatus`
   - `health_factor_bps -> Result<Option<i128>, CreditError>`: `Ok(None)` at zero debt, with no NAV required
   - new view `is_paused -> bool`

   Diagnostic views report unreadable values as `None` plus a typed issue, and ignore pause and stored impairment.
5. **`reconcile_collateral` returns the incremental loss** as `Result<i128, CreditError>`.
   When actual collateral is at least the recorded amount, it returns `NoCollateralShortfall` and writes nothing. The attached plan left this case undefined. §8.
6. **Event payloads.** `LiquidationExecuted` adds the NAV sequence.
   `CollateralReconciled` adds cumulative loss alongside old recorded, new recorded and incremental loss. Full list in §5.4.
7. **The oracle returns typed results.** `publish -> Result<(), OracleError>` and `latest -> Result<OracleObservation, OracleError>`.
   Before the first publication `latest` returns `NoObservation = 200`, which the credit contract maps to `NoNav`. §5.2.

## 2. Behaviour changes inside the contracts

1. **Liquidation payout rounds down, not up.** `collateral_out = floor(...)`, same formula otherwise. §6.1.
   The liquidator chooses the repayment size, so rounding up is harvestable on every call.
   At NAV 0.85, repaying 1 raw unit would return 2 raw collateral units worth 1.7.
   The scenario A payout is exactly `600_000_000` either way.
2. **NAV validation adds checks and fixes their order** (§6.2):
   - zero sequence → `InvalidNav`
   - sequence regression, not only timestamp regression → `NavRegressed`
   - changed contents under an already accepted sequence (equivocation) → `InvalidNav`

   Validate in the §6.2 order. Tests assert which error fires first; an observation that is both stale and regressed must fail with `NavStale`.
3. **Constructor validation is stricter** (§5.1):
   - admin, borrower and both issuers are pairwise distinct, and none equals the vault
   - oracle, both assets and the vault are distinct
   - both tokens read as 7 decimals
   - `initial_nav_anchor > 0`
4. **The custody guard runs even at zero recorded collateral**, in the §7.1 order: pause, impairment, read authorization and balance, unreadable → `TokenInvocationFailed`, revoked → `VaultUnauthorized`, deficit → `CollateralShortfall`.
   A failed guard records nothing.
5. **Approval setters** check role exclusions before approving. Removing an approval must work even if the issuer-authorization read fails. §5.3.
6. **Draw and liquidation check orders are fixed** (§7.3, §7.5), so each failure maps to exactly one error.
   Liquidation treats an unreadable liquidator authorization as `IssuerUnauthorized`.
7. **TTL values:** when TTL falls below 518,400 ledgers, extend it to 1,555,200.
   If the network limit is lower, use a supported target and record it in the WP0 findings. §9.

## 3. Setup and scripts

1. **Lock the debt issuer with `AUTH_IMMUTABLE`.** §3.3, F7.
   The attached plan sets no flags on the debt issuer, but unset flags can be switched on later, which would let that issuer freeze repayments.
   Set only `AUTH_IMMUTABLE`. Prove it with a real `SetOptions` transaction that the network rejects; testutils flag setters cannot establish this.
2. **Stamp valid NAV publications with the latest closed ledger's timestamp.** §10.
   Read it from RPC immediately before building the transaction.
   The contract rejects any timestamp after the ledger time with no tolerance.
   Wall-clock time often runs a few seconds ahead, which makes `accept_nav` fail intermittently with `NavFuture`.
3. **Demo entry point and evidence.** §10.
   `scripts/demo.sh --scenario payments|freeze|clawback|oracle|all`, each scenario on a fresh oracle and credit pair.
   Public manifests go under `docs/evidence/<run-id>/`. All four scenarios must pass twice.
4. **Setup stages:** idempotent `00-accounts`, `10-assets`, `20-deploy`, `30-authorize`. Keep destructive freeze and clawback commands separate. §4.

## 4. Scenario additions (§10)

- **A:** three liquidators: approved and issuer-authorized; protocol-denied; issuer-denied with an existing trustline.
  **Revoke the borrower's collateral authorization before liquidating** (step 12).
  Then show a `Slippage` rejection at minimum 60.0000001 and a successful liquidation at minimum 60 while the borrower is still revoked.
  This is the property the pitch rests on.
- **B:** also pause the credit contract and the oracle, and show repayment still succeeds.
  Show that reauthorization or unpausing does not clear recorded impairment.
  Assert that the first failed draw leaves stored impairment unchanged.
- **C:** reconcile a second time and assert `NoCollateralShortfall` with no double-counted loss.
- **D:** add a fresh, valid NAV 1.01 that has not been accepted (`NavUnaccepted`).
  Assert the same failure from `accept_nav` for each invalid input. Confirm failed draws never consume invoice references.

## 5. Less work than the attached plan

- **Frontend: one borrower page instead of four screens.** §12.
  Required: a Freighter-signed supplier payment; live collateral, custody, debt, loss, NAV, credit, health and impairment state; read-only liquidation and impairment results.
  Issuer, admin, liquidator, deposit, withdrawal and repayment actions run through signed scripts. Their screens are optional.
- **Repository delivery** follows current authorization. Report local completion and pending pushes separately. §14.

## 6. Process

- **WP0 findings F1–F7 need testnet evidence** (§4).
  Since contract work has already started, run them alongside it rather than before it.
  The ones most likely to change existing code: F2 (exact SAC error codes), F3 (contract-balance clawback behaviour), F4 (`try_` result shapes, used by the custody guard), F6 (tool versions).
- **Interface freeze:** compile the §5 interface and generate bindings before the frontend consumes them.
  After the freeze, an interface change updates the plan, bindings, tests and brief hash together.
- **Independent contract review** before acceptance. §11.
- After editing `IMPLEMENTATION_PLAN.md`, refresh the hash in `IMPLEMENTATION_BRIEF.md` and run `bash scripts/check-brief-sync.sh`.
