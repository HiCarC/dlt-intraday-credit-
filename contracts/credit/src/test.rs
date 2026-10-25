extern crate std;
use super::*;
use mock_nav_oracle::{MockNavOracle, MockNavOracleClient};
use soroban_sdk::{
    testutils::{Address as _, Events, IssuerFlags, Ledger, MockAuth, MockAuthInvoke},
    IntoVal,
};

const U: i128 = SCALE;
struct Fixture {
    e: Env,
    admin: Address,
    borrower: Address,
    supplier: Address,
    liquidator: Address,
    outsider: Address,
    collateral: Address,
    debt: Address,
    oracle: Address,
    vault: Address,
}
impl Fixture {
    fn new() -> Self {
        let e = Env::default();
        e.mock_all_auths();
        e.ledger().with_mut(|l| l.timestamp = 10_000);
        let admin = Address::generate(&e);
        let borrower = Address::generate(&e);
        let supplier = Address::generate(&e);
        let liquidator = Address::generate(&e);
        let outsider = Address::generate(&e);
        let collateral_admin = Address::generate(&e);
        let debt_admin = Address::generate(&e);
        let cs = e.register_stellar_asset_contract_v2(collateral_admin.clone());
        cs.issuer().set_flag(IssuerFlags::RequiredFlag);
        cs.issuer().set_flag(IssuerFlags::RevocableFlag);
        cs.issuer().set_flag(IssuerFlags::ClawbackEnabledFlag);
        let collateral = cs.address();
        let debt = e
            .register_stellar_asset_contract_v2(debt_admin.clone())
            .address();
        let oracle = e.register(MockNavOracle, (admin.clone(),));
        let vault = e.register(
            RwaCreditLine,
            (
                admin.clone(),
                borrower.clone(),
                collateral.clone(),
                debt.clone(),
                oracle.clone(),
                RiskConfig::default(),
            ),
        );
        let ca = token::StellarAssetClient::new(&e, &collateral);
        for a in [&borrower, &vault, &liquidator] {
            ca.set_authorized(a, &true);
        }
        ca.mint(&borrower, &(2000 * U));
        let da = token::StellarAssetClient::new(&e, &debt);
        for a in [&vault, &borrower, &liquidator, &outsider] {
            da.mint(a, &(3000 * U));
        }
        let f = Self {
            e,
            admin,
            borrower,
            supplier,
            liquidator,
            outsider,
            collateral,
            debt,
            oracle,
            vault,
        };
        f.credit().set_supplier(&f.supplier, &true);
        f.credit().set_authorized_liquidator(&f.liquidator, &true);
        f.publish(U, 10_000);
        f.credit().accept_nav();
        f
    }
    fn credit(&self) -> RwaCreditLineClient<'_> {
        RwaCreditLineClient::new(&self.e, &self.vault)
    }
    fn feed(&self) -> MockNavOracleClient<'_> {
        MockNavOracleClient::new(&self.e, &self.oracle)
    }
    fn ca(&self) -> token::StellarAssetClient<'_> {
        token::StellarAssetClient::new(&self.e, &self.collateral)
    }
    fn cb(&self, a: &Address) -> i128 {
        token::Client::new(&self.e, &self.collateral).balance(a)
    }
    fn db(&self, a: &Address) -> i128 {
        token::Client::new(&self.e, &self.debt).balance(a)
    }
    fn publish(&self, price: i128, timestamp: u64) {
        self.feed().publish(&price, &timestamp);
    }
    fn invoice(&self, n: u8) -> BytesN<32> {
        BytesN::from_array(&self.e, &[n; 32])
    }
    fn deposit(&self) {
        self.credit()
            .deposit_collateral(&self.borrower, &(1000 * U));
    }
    fn draw(&self, amount: i128) {
        self.credit()
            .draw_to_supplier(&self.borrower, &self.supplier, &self.invoice(1), &amount);
    }
    fn borrowed(&self) {
        self.deposit();
        self.draw(800 * U);
    }
    fn p(&self) -> Position {
        self.credit().position(&self.borrower)
    }
    fn unhealthy(&self) {
        self.publish(8_500_000, 10_000);
        self.credit().accept_nav();
    }
}
#[test]
fn exact_payment_custody_and_replay() {
    let f = Fixture::new();
    f.deposit();
    assert_eq!(f.cb(&f.vault), 1000 * U);
    let before = f.db(&f.borrower);
    f.draw(800 * U);
    assert_eq!(f.db(&f.supplier), 800 * U);
    assert_eq!(f.db(&f.borrower), before);
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(1), &1),
        Err(Ok(Error::InvoiceAlreadyUsed))
    );
    assert_eq!(f.p().debt_amount, 800 * U);
}
#[test]
fn issuer_and_protocol_permissions_are_distinct() {
    let f = Fixture::new();
    assert!(!f.ca().authorized(&f.outsider));
    assert!(token::Client::new(&f.e, &f.collateral)
        .try_transfer(&f.borrower, &f.outsider, &U)
        .is_err());
    f.borrowed();
    f.unhealthy();
    assert_eq!(
        f.credit().try_liquidate(&f.outsider, &f.borrower, &U),
        Err(Ok(Error::UnauthorizedLiquidator))
    );
    f.credit().set_authorized_liquidator(&f.outsider, &true);
    assert_eq!(
        f.credit().try_liquidate(&f.outsider, &f.borrower, &U),
        Err(Ok(Error::IssuerUnauthorized))
    );
    assert_eq!(f.db(&f.outsider), 3000 * U);
    f.ca().set_authorized(&f.outsider, &true);
    assert!(f
        .credit()
        .try_liquidate(&f.outsider, &f.borrower, &U)
        .is_ok());
}
#[test]
fn healthy_then_exact_liquidation() {
    let f = Fixture::new();
    f.borrowed();
    assert_eq!(
        f.credit()
            .try_liquidate(&f.liquidator, &f.borrower, &(50 * U)),
        Err(Ok(Error::PositionHealthy))
    );
    f.unhealthy();
    assert_eq!(
        f.credit().liquidate(&f.liquidator, &f.borrower, &(50 * U)),
        60 * U
    );
    assert_eq!(f.p().debt_amount, 750 * U);
    assert_eq!(f.p().collateral_amount, 940 * U);
    assert_eq!(f.cb(&f.liquidator), 60 * U);
    assert!(f
        .credit()
        .try_liquidate(&f.liquidator, &f.borrower, &(751 * U))
        .is_err());
}
#[test]
fn ltv_withdrawal_and_repayment() {
    let f = Fixture::new();
    f.deposit();
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(1), &(800 * U + 1)),
        Err(Ok(Error::ExceedsMaxLtv))
    );
    f.draw(400 * U);
    f.credit().withdraw_collateral(&f.borrower, &(500 * U));
    assert_eq!(
        f.credit().try_withdraw_collateral(&f.borrower, &1),
        Err(Ok(Error::ExceedsMaxLtv))
    );
    assert_eq!(
        f.credit().try_repay(&f.borrower, &(400 * U + 1)),
        Err(Ok(Error::InsufficientDebt))
    );
    f.credit().repay(&f.borrower, &(400 * U));
    f.feed().set_paused(&true);
    f.credit().withdraw_collateral(&f.borrower, &(500 * U));
    assert_eq!(f.p().collateral_amount, 0);
    assert_eq!(f.credit().health_factor_bps(&f.borrower), None);
}
#[test]
fn nav_failures_do_not_persist_acceptance_or_debt() {
    let f = Fixture::new();
    f.deposit();
    for (price, time, error) in [
        (U, 6399, Error::NavStale),
        (13_000_000, 10_000, Error::NavDeviationTooLarge),
        (U, 10_001, Error::NavFuture),
        (0, 10_000, Error::NavInvalid),
        (-1, 10_000, Error::NavInvalid),
    ] {
        f.publish(price, time);
        assert_eq!(f.credit().try_accept_nav(), Err(Ok(error)));
        assert_eq!(
            f.credit()
                .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(1), &U),
            Err(Ok(error))
        );
        assert_eq!(f.p().debt_amount, 0);
    }
    f.publish(U, 10_000);
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(1), &U),
        Err(Ok(Error::NavNotAccepted))
    );
    f.credit().accept_nav();
    f.draw(U);
    f.feed().set_paused(&true);
    assert_eq!(f.credit().nav_status().error, Some(Error::NavPaused as u32));
}
#[test]
fn freshness_boundary_regression_and_anchor() {
    let f = Fixture::new();
    f.deposit();
    f.e.ledger().with_mut(|l| l.timestamp = 13_600);
    assert!(f.credit().try_collateral_value(&f.borrower).is_ok());
    f.e.ledger().with_mut(|l| l.timestamp = 13_601);
    assert_eq!(
        f.credit().try_collateral_value(&f.borrower),
        Err(Ok(Error::NavStale))
    );
    f.publish(U, 13_601);
    f.credit().accept_nav();
    f.publish(U, 13_600);
    assert_eq!(
        f.credit().try_accept_nav(),
        Err(Ok(Error::NavTimestampRegression))
    );
    f.publish(11_000_000, 13_601);
    f.credit().accept_nav();
    f.publish(12_100_000, 13_601);
    assert_eq!(
        f.credit().try_accept_nav(),
        Err(Ok(Error::NavDeviationTooLarge))
    );
}
#[test]
fn vault_freeze_and_explicit_impairment() {
    let f = Fixture::new();
    f.borrowed();
    f.ca().set_authorized(&f.borrower, &false);
    assert!(f.credit().custody_status().authorized); // borrower freeze does not freeze vault
    f.ca().set_authorized(&f.vault, &false);
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(2), &1),
        Err(Ok(Error::IssuerUnauthorized))
    );
    assert!(!f.p().impaired); // rejecting transaction cannot record impairment
    f.credit()
        .mark_impaired(&ImpairmentReason::VaultAuthorizationRevoked);
    assert_eq!(f.p().impaired_at, Some(10_000));
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(2), &1),
        Err(Ok(Error::PositionImpaired))
    );
    f.credit().repay(&f.borrower, &U);
    assert_eq!(f.p().debt_amount, 799 * U);
}
#[test]
fn real_sac_clawback_reconciliation_and_surplus() {
    let f = Fixture::new();
    f.borrowed();
    f.ca().clawback(&f.vault, &(100 * U));
    assert_eq!(f.credit().custody_status().shortfall, 100 * U);
    assert_eq!(
        f.credit().try_deposit_collateral(&f.borrower, &U),
        Err(Ok(Error::CollateralShortfall))
    );
    f.credit().reconcile_collateral();
    assert_eq!(f.p().collateral_amount, 900 * U);
    assert_eq!(f.p().collateral_loss_amount, 100 * U);
    assert_eq!(f.p().debt_amount, 800 * U);
    assert!(f.p().impaired);
    f.credit().reconcile_collateral();
    assert_eq!(f.p().collateral_loss_amount, 100 * U);
    f.credit().repay(&f.borrower, &U);
    let g = Fixture::new();
    g.deposit();
    g.ca().mint(&g.vault, &U);
    g.credit().reconcile_collateral();
    assert_eq!(g.p().collateral_amount, 1000 * U);
}
#[test]
fn pause_repay_and_impairment_blocks_liquidation() {
    let f = Fixture::new();
    f.borrowed();
    f.credit().set_paused(&true);
    assert_eq!(
        f.credit().try_deposit_collateral(&f.borrower, &1),
        Err(Ok(Error::ContractPaused))
    );
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(2), &1),
        Err(Ok(Error::ContractPaused))
    );
    f.credit().repay(&f.borrower, &U);
    f.credit().set_paused(&false);
    f.unhealthy();
    f.credit().mark_impaired(&ImpairmentReason::AdminDecision);
    assert_eq!(
        f.credit().try_liquidate(&f.liquidator, &f.borrower, &U),
        Err(Ok(Error::PositionImpaired))
    );
}
#[test]
fn supplier_failure_rolls_back_invoice_and_debt() {
    let f = Fixture::new();
    f.deposit();
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.outsider, &f.invoice(1), &U),
        Err(Ok(Error::SupplierNotApproved))
    );
    assert_eq!(
        f.credit().try_set_supplier(&f.borrower, &true),
        Err(Ok(Error::InvalidAddress))
    );
    // Burn funding so failure occurs without consuming the invoice.
    token::Client::new(&f.e, &f.debt).burn(&f.vault, &(3000 * U));
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(1), &U),
        Err(Ok(Error::InsufficientLiquidity))
    );
    assert_eq!(f.p().debt_amount, 0);
}
#[test]
fn tiny_amounts_and_overflow() {
    let f = Fixture::new();
    for amount in [0, -1] {
        assert_eq!(
            f.credit().try_deposit_collateral(&f.borrower, &amount),
            Err(Ok(Error::InvalidAmount))
        );
    }
    assert_eq!(mul(i128::MAX, 2), Err(Error::ArithmeticOverflow));
    assert_eq!(ceil_div(1, 3), Ok(1));
    assert_eq!(ceil_div(3, 3), Ok(1));
    f.borrowed();
    f.unhealthy();
    assert_eq!(f.credit().liquidate(&f.liquidator, &f.borrower, &1), 2);
    assert_eq!(
        f.credit().try_position(&f.outsider),
        Err(Ok(Error::BorrowerNotApproved))
    );
}
#[test]
fn explicit_nested_authorization_and_missing_auth() {
    let f = Fixture::new();
    f.e.mock_auths(&[]);
    assert!(f.credit().try_set_paused(&true).is_err());
    assert!(f.feed().try_publish(&U, &10_000).is_err());
    assert!(f.credit().try_deposit_collateral(&f.borrower, &U).is_err());
    let deposit_args = (f.borrower.clone(), U).into_val(&f.e);
    let transfer_args = (f.borrower.clone(), f.vault.clone(), U).into_val(&f.e);
    f.e.mock_auths(&[MockAuth {
        address: &f.borrower,
        invoke: &MockAuthInvoke {
            contract: &f.vault,
            fn_name: "deposit_collateral",
            args: deposit_args,
            sub_invokes: &[MockAuthInvoke {
                contract: &f.collateral,
                fn_name: "transfer",
                args: transfer_args,
                sub_invokes: &[],
            }],
        },
    }]);
    f.credit().deposit_collateral(&f.borrower, &U);
    assert_eq!(f.p().collateral_amount, U);
}
#[test]
fn events_and_ttl_are_present() {
    let f = Fixture::new();
    f.borrowed();
    let events = f.e.events().all();
    assert!(events.filter_by_contract(&f.vault).events().iter().any(|event| {
        let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
        matches!(body.topics.first(), Some(soroban_sdk::xdr::ScVal::Symbol(s)) if s.0.as_slice() == b"paid")
    }));
    f.e.as_contract(&f.vault, || {
        use soroban_sdk::testutils::storage::Persistent;
        assert!(f.e.storage().persistent().get_ttl(&Key::Position) > TTL_THRESHOLD);
        assert!(
            f.e.storage()
                .persistent()
                .get_ttl(&Key::Invoice(f.invoice(1)))
                > TTL_THRESHOLD
        );
    });
}

#[test]
fn no_public_reinitialization_and_invalid_constructor() {
    let f = Fixture::new();
    use soroban_sdk::{Symbol, Val};
    assert!(f
        .e
        .try_invoke_contract::<Val, Error>(
            &f.vault,
            &Symbol::new(&f.e, "__constructor"),
            (
                f.admin.clone(),
                f.borrower.clone(),
                f.collateral.clone(),
                f.debt.clone(),
                f.oracle.clone(),
                RiskConfig::default()
            )
                .into_val(&f.e)
        )
        .is_err());
    // Directly exercise constructor validation in a fresh contract context.
    f.e.as_contract(&f.vault, || {
        let mut risk = RiskConfig::default();
        risk.max_ltv_bps = 9000;
        assert_eq!(
            RwaCreditLine::__constructor(
                f.e.clone(),
                f.admin.clone(),
                f.borrower.clone(),
                f.collateral.clone(),
                f.debt.clone(),
                f.oracle.clone(),
                risk
            ),
            Err(Error::InvalidConfig)
        );
    });
}

#[test]
fn failed_supplier_token_transfer_does_not_consume_invoice() {
    let f = Fixture::new();
    f.deposit();
    let missing_trustline = Address::from_str(
        &f.e,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    );
    f.credit().set_supplier(&missing_trustline, &true);
    let before = f.p();
    let vault_before = f.db(&f.vault);
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &missing_trustline, &f.invoice(1), &U),
        Err(Ok(Error::TokenInvocationFailed))
    );
    assert_eq!(f.p(), before);
    assert_eq!(f.db(&f.vault), vault_before);
    // The same invoice succeeds after a failed token transfer.

    f.draw(U);
    token::Client::new(&f.e, &f.debt).burn(&f.borrower, &(3000 * U));
    let before = f.p();
    let vault_before = f.db(&f.vault);
    assert_eq!(
        f.credit().try_repay(&f.borrower, &U),
        Err(Ok(Error::TokenInvocationFailed))
    );
    assert_eq!(f.p(), before);
    assert_eq!(f.db(&f.vault), vault_before);
}

#[test]
fn liquidator_loses_issuer_permission_and_cannot_pay() {
    let f = Fixture::new();
    f.borrowed();
    f.unhealthy();
    f.ca().set_authorized(&f.liquidator, &false);
    let debt_before = f.db(&f.liquidator);
    let before = f.p();
    assert_eq!(
        f.credit().try_liquidate(&f.liquidator, &f.borrower, &U),
        Err(Ok(Error::IssuerUnauthorized))
    );
    assert_eq!(f.db(&f.liquidator), debt_before);
    assert_eq!(f.p(), before);
}

#[test]
fn liquidation_uses_exact_boundary_not_rounded_health() {
    let f = Fixture::new();
    f.deposit();
    f.draw(720 * U);
    f.publish(8_000_001, 10_000);
    f.credit().accept_nav();
    assert_eq!(f.credit().health_factor_bps(&f.borrower), Some(10000));
    assert_eq!(
        f.credit().try_liquidate(&f.liquidator, &f.borrower, &U),
        Err(Ok(Error::PositionHealthy))
    );
    f.publish(8_000_000, 10_000);
    f.credit().accept_nav();
    assert!(f
        .credit()
        .try_liquidate(&f.liquidator, &f.borrower, &U)
        .is_ok());
}
#[test]
fn liquidation_never_caps_payout_and_charges_full_debt() {
    let f = Fixture::new();
    f.borrowed();
    f.publish(8_000_000, 10_000);
    f.credit().accept_nav();
    let before = f.p();
    let liquidator_before = f.db(&f.liquidator);
    assert_eq!(
        f.credit()
            .try_liquidate(&f.liquidator, &f.borrower, &(800 * U)),
        Err(Ok(Error::InsufficientCollateral))
    );
    assert_eq!(f.p(), before);
    assert_eq!(f.db(&f.liquidator), liquidator_before);
}

#[contract]
struct FaultyFeed;
#[contractimpl]
impl FaultyFeed {
    pub fn latest(e: Env) -> Result<OracleObservation, Error> {
        if e.storage()
            .instance()
            .get::<_, bool>(&symbol_short!("fail"))
            .unwrap_or(false)
        {
            return Err(Error::NavUnavailable);
        }
        Ok(OracleObservation {
            price: U,
            decimals: 6,
            timestamp: 10_000,
            sequence: 100,
            paused: false,
        })
    }
}
#[test]
fn oracle_missing_response_and_decimal_mismatch_fail_closed() {
    let f = Fixture::new();
    f.deposit();
    f.e.register_at(&f.oracle, FaultyFeed, ());
    assert_eq!(
        f.credit().try_collateral_value(&f.borrower),
        Err(Ok(Error::NavInvalid))
    );
    f.e.as_contract(&f.oracle, || {
        f.e.storage().instance().set(&symbol_short!("fail"), &true)
    });
    assert_eq!(
        f.credit().try_collateral_value(&f.borrower),
        Err(Ok(Error::NavUnavailable))
    );
    assert_eq!(
        f.credit().nav_status().error,
        Some(Error::NavUnavailable as u32)
    );
}

#[test]
fn collateral_transfer_failure_rolls_back_liquidator_payment() {
    let f = Fixture::new();
    f.borrowed();
    f.unhealthy();
    // A real SAC contract balance can hold i128 amounts. Saturate the recipient
    // so permission checks pass but crediting the collateral leg fails.
    f.ca().mint(&f.liquidator, &i128::MAX);
    let before = f.p();
    let liquidator_debt = f.db(&f.liquidator);
    let vault_debt = f.db(&f.vault);
    assert_eq!(
        f.credit().try_liquidate(&f.liquidator, &f.borrower, &U),
        Err(Ok(Error::TokenInvocationFailed))
    );
    assert_eq!(f.p(), before);
    assert_eq!(f.db(&f.liquidator), liquidator_debt);
    assert_eq!(f.db(&f.vault), vault_debt);
    assert_eq!(f.cb(&f.liquidator), i128::MAX);
}

#[test]
fn recovery_release_guards_and_history() {
    let f = Fixture::new();
    f.borrowed();
    assert_eq!(
        f.credit().try_approve_collateral_release(),
        Err(Ok(Error::PositionNotImpaired))
    );
    f.ca().clawback(&f.vault, &(100 * U));
    f.credit().reconcile_collateral();
    let at = f.p().impaired_at;
    f.e.ledger().with_mut(|l| l.timestamp += 10);
    f.credit().reconcile_collateral();
    assert_eq!(f.p().impaired_at, at);
    assert_eq!(f.p().collateral_loss_amount, 100 * U);
    assert_eq!(
        f.credit().try_approve_collateral_release(),
        Err(Ok(Error::OutstandingDebt))
    );
    f.credit().repay(&f.borrower, &(800 * U));
    assert_eq!(
        f.credit().try_withdraw_recovered_collateral(&f.borrower),
        Err(Ok(Error::ReleaseNotApproved))
    );
    f.ca().set_authorized(&f.borrower, &false);
    assert_eq!(
        f.credit().try_approve_collateral_release(),
        Err(Ok(Error::IssuerUnauthorized))
    );
    f.ca().set_authorized(&f.borrower, &true);
    f.credit().approve_collateral_release();
    f.credit().set_paused(&true);
    assert_eq!(
        f.credit().try_withdraw_recovered_collateral(&f.borrower),
        Err(Ok(Error::ContractPaused))
    );
    f.credit().set_paused(&false);
    f.ca().set_authorized(&f.vault, &false);
    assert_eq!(
        f.credit().try_withdraw_recovered_collateral(&f.borrower),
        Err(Ok(Error::IssuerUnauthorized))
    );
    f.credit().reconcile_collateral();
    assert!(!f.credit().release_approved());
    let freeze_at = f.p().impaired_at;
    f.e.ledger().with_mut(|l| l.timestamp += 10);
    f.credit().reconcile_collateral();
    assert_eq!(f.p().impaired_at, freeze_at);
    f.ca().set_authorized(&f.vault, &true);
    f.credit().approve_collateral_release();
    f.ca().clawback(&f.vault, &U);
    assert_eq!(
        f.credit().try_withdraw_recovered_collateral(&f.borrower),
        Err(Ok(Error::CollateralShortfall))
    );
    f.credit().reconcile_collateral();
    assert!(!f.credit().release_approved());
    assert_eq!(f.p().collateral_loss_amount, 101 * U);
    f.credit().approve_collateral_release();
    f.ca().set_authorized(&f.borrower, &false);
    assert_eq!(
        f.credit().try_withdraw_recovered_collateral(&f.borrower),
        Err(Ok(Error::IssuerUnauthorized))
    );
    f.ca().set_authorized(&f.borrower, &true);
    // Debt-free recovery must not depend on an available or fresh NAV.
    f.feed().set_paused(&true);
    let before = f.cb(&f.borrower);
    f.credit().withdraw_recovered_collateral(&f.borrower);
    assert_eq!(f.cb(&f.borrower) - before, 899 * U);
    assert_eq!(f.p().collateral_amount, 0);
    assert_eq!(f.p().collateral_loss_amount, 101 * U);
    assert!(f.p().impaired);
    assert!(!f.credit().release_approved());
    assert_eq!(
        f.credit().try_withdraw_recovered_collateral(&f.borrower),
        Err(Ok(Error::ReleaseNotApproved))
    );
    assert_eq!(
        f.credit().try_deposit_collateral(&f.borrower, &U),
        Err(Ok(Error::PositionImpaired))
    );
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(9), &U),
        Err(Ok(Error::PositionImpaired))
    );
    assert_eq!(
        f.credit().try_liquidate(&f.liquidator, &f.borrower, &U),
        Err(Ok(Error::PositionImpaired))
    );
}

#[test]
fn recovery_requires_real_actor_authorization() {
    let f = Fixture::new();
    f.deposit();
    f.credit().mark_impaired(&ImpairmentReason::AdminDecision);
    f.e.set_auths(&[]);
    assert!(f.credit().try_approve_collateral_release().is_err());
    f.e.mock_all_auths();
    f.credit().approve_collateral_release();
    f.e.set_auths(&[]);
    assert!(f
        .credit()
        .try_withdraw_recovered_collateral(&f.borrower)
        .is_err());
}

#[test]
fn liquidation_restores_health() {
    let f = Fixture::new();
    f.borrowed();
    f.unhealthy();
    assert_eq!(
        f.credit().liquidate(&f.liquidator, &f.borrower, &(500 * U)),
        600 * U
    );
    assert_eq!(f.p().collateral_amount, 400 * U);
    assert_eq!(f.p().debt_amount, 300 * U);
    assert_eq!(f.credit().health_factor_bps(&f.borrower), Some(10_200));
}

#[test]
fn release_approval_pause_and_repeated_impairment_events() {
    let f = Fixture::new();
    f.deposit();
    f.credit().mark_impaired(&ImpairmentReason::AdminDecision);
    let at = f.p().impaired_at;
    f.credit().set_paused(&true);
    assert_eq!(
        f.credit().try_approve_collateral_release(),
        Err(Ok(Error::ContractPaused))
    );
    f.credit().set_paused(&false);
    f.credit().approve_collateral_release();
    f.e.ledger().with_mut(|l| l.timestamp += 30);
    f.credit().mark_impaired(&ImpairmentReason::AdminDecision);
    assert_eq!(f.p().impaired_at, at);
    assert!(!f.credit().release_approved());
    f.ca().set_authorized(&f.vault, &false);
    assert_eq!(
        f.credit().try_approve_collateral_release(),
        Err(Ok(Error::IssuerUnauthorized))
    );
    f.ca().set_authorized(&f.vault, &true);
    f.credit().approve_collateral_release();
    f.credit().withdraw_recovered_collateral(&f.borrower);
    assert!(f.e.events().all().filter_by_contract(&f.vault).events().iter().any(|event| {
        let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
        matches!(body.topics.first(), Some(soroban_sdk::xdr::ScVal::Symbol(s)) if s.0.as_slice() == b"recovered")
    }));
}
