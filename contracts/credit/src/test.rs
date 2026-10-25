extern crate std;
use super::*;
use mock_nav_oracle::{MockNavOracle, MockNavOracleClient};
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Events, IssuerFlags, Ledger, MockAuth, MockAuthInvoke},
    IntoVal,
};

use rwa_common::RiskConfig;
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
            (Config {
                admin: admin.clone(),
                borrower: borrower.clone(),
                collateral_asset: collateral.clone(),
                debt_asset: debt.clone(),
                collateral_issuer: collateral_admin,
                debt_issuer: debt_admin,
                oracle: oracle.clone(),
                risk: RiskConfig::default(),
            },),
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
        f.credit().try_liquidate(&f.outsider, &f.borrower, &U, &1),
        Err(Ok(Error::UnauthorizedLiquidator))
    );
    f.credit().set_authorized_liquidator(&f.outsider, &true);
    assert_eq!(
        f.credit().try_liquidate(&f.outsider, &f.borrower, &U, &1),
        Err(Ok(Error::IssuerUnauthorized))
    );
    assert_eq!(f.db(&f.outsider), 3000 * U);
    f.ca().set_authorized(&f.outsider, &true);
    assert!(f
        .credit()
        .try_liquidate(&f.outsider, &f.borrower, &U, &1)
        .is_ok());
}
#[test]
fn healthy_then_exact_liquidation() {
    let f = Fixture::new();
    f.borrowed();
    assert_eq!(
        f.credit()
            .try_liquidate(&f.liquidator, &f.borrower, &(50 * U), &1),
        Err(Ok(Error::NotLiquidatable))
    );
    f.unhealthy();
    assert_eq!(
        f.credit()
            .liquidate(&f.liquidator, &f.borrower, &(50 * U), &1),
        60 * U
    );
    assert_eq!(f.p().debt_amount, 750 * U);
    assert_eq!(f.p().collateral_amount, 940 * U);
    assert_eq!(f.cb(&f.liquidator), 60 * U);
    assert!(f
        .credit()
        .try_liquidate(&f.liquidator, &f.borrower, &(751 * U), &1)
        .is_err());
}
#[test]
fn ltv_withdrawal_and_repayment() {
    let f = Fixture::new();
    f.deposit();
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(1), &(800 * U + 1)),
        Err(Ok(Error::LtvExceeded))
    );
    f.draw(400 * U);
    f.credit().withdraw_collateral(&f.borrower, &(500 * U));
    assert_eq!(
        f.credit().try_withdraw_collateral(&f.borrower, &1),
        Err(Ok(Error::LtvExceeded))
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
        (13_000_000, 10_000, Error::NavDeviation),
        (U, 10_001, Error::NavFuture),
        (0, 10_000, Error::InvalidNav),
        (-1, 10_000, Error::InvalidNav),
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
        Err(Ok(Error::NavUnaccepted))
    );
    f.credit().accept_nav();
    f.draw(U);
    f.feed().set_paused(&true);
    assert_eq!(
        f.credit().nav_status().issue,
        Some(Error::OraclePaused as u32)
    );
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
    assert_eq!(f.credit().try_accept_nav(), Err(Ok(Error::NavRegressed)));
    f.publish(11_000_000, 13_601);
    f.credit().accept_nav();
    f.publish(12_100_000, 13_601);
    assert_eq!(f.credit().try_accept_nav(), Err(Ok(Error::NavDeviation)));
}
#[test]
fn vault_freeze_and_explicit_impairment() {
    let f = Fixture::new();
    f.borrowed();
    f.ca().set_authorized(&f.borrower, &false);
    assert!(f.credit().custody_status().vault_authorized == Some(true)); // borrower freeze does not freeze vault
    f.ca().set_authorized(&f.vault, &false);
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(2), &1),
        Err(Ok(Error::VaultUnauthorized))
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
    assert_eq!(
        f.credit().custody_status().recorded_collateral
            - f.credit().custody_status().actual_collateral.unwrap(),
        100 * U
    );
    assert_eq!(
        f.credit().try_deposit_collateral(&f.borrower, &U),
        Err(Ok(Error::CollateralShortfall))
    );
    f.credit().reconcile_collateral();
    assert_eq!(f.p().collateral_amount, 900 * U);
    assert_eq!(f.p().collateral_loss_amount, 100 * U);
    assert_eq!(f.p().debt_amount, 800 * U);
    assert!(f.p().impaired);
    assert_eq!(
        f.credit().try_reconcile_collateral(),
        Err(Ok(Error::NoCollateralShortfall))
    );
    assert_eq!(f.p().collateral_loss_amount, 100 * U);
    f.credit().repay(&f.borrower, &U);
    let g = Fixture::new();
    g.deposit();
    g.ca().mint(&g.vault, &U);
    assert_eq!(
        g.credit().try_reconcile_collateral(),
        Err(Ok(Error::NoCollateralShortfall))
    );
    assert_eq!(g.p().collateral_amount, 1000 * U);
}
#[test]
fn pause_repay_and_impairment_blocks_liquidation() {
    let f = Fixture::new();
    f.borrowed();
    f.credit().set_paused(&true);
    assert_eq!(
        f.credit().try_deposit_collateral(&f.borrower, &1),
        Err(Ok(Error::Paused))
    );
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(2), &1),
        Err(Ok(Error::Paused))
    );
    f.credit().repay(&f.borrower, &U);
    f.credit().set_paused(&false);
    f.unhealthy();
    f.credit().mark_impaired(&ImpairmentReason::AdminDecision);
    assert_eq!(
        f.credit().try_liquidate(&f.liquidator, &f.borrower, &U, &1),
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
        Err(Ok(Error::InvalidRole))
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
    assert_eq!(mul(i128::MAX, 2), Err(Error::Overflow));
    assert_eq!(div(1, 3), Ok(0));
    assert_eq!(div(3, 3), Ok(1));
    f.borrowed();
    f.unhealthy();
    assert_eq!(f.credit().liquidate(&f.liquidator, &f.borrower, &1, &1), 1);
    assert_eq!(
        f.credit().try_position(&f.outsider),
        Err(Ok(Error::BorrowerMismatch))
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
        matches!(body.topics.first(), Some(soroban_sdk::xdr::ScVal::Symbol(s)) if s.0.as_slice() == b"SupplierPaid")
    }));
    f.e.as_contract(&f.vault, || {
        use soroban_sdk::testutils::storage::Persistent;
        assert!(f.e.storage().persistent().get_ttl(&Key::Position) > rwa_common::TTL_THRESHOLD);
        assert!(
            f.e.storage()
                .persistent()
                .get_ttl(&Key::Invoice(f.invoice(1)))
                > rwa_common::TTL_THRESHOLD
        );
    });
}

#[test]
fn no_public_reinitialization_and_invalid_constructor() {
    let f = Fixture::new();
    use soroban_sdk::{Symbol, Val};
    let c = f.credit().config();
    assert!(f
        .e
        .try_invoke_contract::<Val, Error>(
            &f.vault,
            &Symbol::new(&f.e, "__constructor"),
            (c.clone(),).into_val(&f.e)
        )
        .is_err());
    f.e.as_contract(&f.vault, || {
        let mut invalid = c.clone();
        invalid.risk.max_ltv_bps = 9000;
        assert_eq!(
            RwaCreditLine::__constructor(f.e.clone(), invalid),
            Err(Error::InvalidConfig)
        );
        let mut invalid = c.clone();
        invalid.admin = invalid.collateral_issuer.clone();
        assert_eq!(
            RwaCreditLine::__constructor(f.e.clone(), invalid),
            Err(Error::InvalidRole)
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
        f.credit().try_liquidate(&f.liquidator, &f.borrower, &U, &1),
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
        f.credit().try_liquidate(&f.liquidator, &f.borrower, &U, &1),
        Err(Ok(Error::NotLiquidatable))
    );
    f.publish(8_000_000, 10_000);
    f.credit().accept_nav();
    assert!(f
        .credit()
        .try_liquidate(&f.liquidator, &f.borrower, &U, &1)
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
            .try_liquidate(&f.liquidator, &f.borrower, &(800 * U), &1),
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
            return Err(Error::OracleUnavailable);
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
        Err(Ok(Error::NavDecimalsMismatch))
    );
    f.e.as_contract(&f.oracle, || {
        f.e.storage().instance().set(&symbol_short!("fail"), &true)
    });
    assert_eq!(
        f.credit().try_collateral_value(&f.borrower),
        Err(Ok(Error::OracleUnavailable))
    );
    assert_eq!(
        f.credit().nav_status().issue,
        Some(Error::OracleUnavailable as u32)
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
        f.credit().try_liquidate(&f.liquidator, &f.borrower, &U, &1),
        Err(Ok(Error::TokenInvocationFailed))
    );
    assert_eq!(f.p(), before);
    assert_eq!(f.db(&f.liquidator), liquidator_debt);
    assert_eq!(f.db(&f.vault), vault_debt);
    assert_eq!(f.cb(&f.liquidator), i128::MAX);
}

#[test]
fn liquidation_restores_health() {
    let f = Fixture::new();
    f.borrowed();
    f.unhealthy();
    assert_eq!(
        f.credit()
            .liquidate(&f.liquidator, &f.borrower, &(500 * U), &1),
        600 * U
    );
    assert_eq!(f.p().collateral_amount, 400 * U);
    assert_eq!(f.p().debt_amount, 300 * U);
    assert_eq!(f.credit().health_factor_bps(&f.borrower), Some(10_200));
}

#[test]
fn borrower_revocation_and_minimum_output_are_independent() {
    let f = Fixture::new();
    f.borrowed();
    f.unhealthy();
    f.ca().set_authorized(&f.borrower, &false);
    let before = f.p();
    let cash = f.db(&f.liquidator);
    assert_eq!(
        f.credit()
            .try_liquidate(&f.liquidator, &f.borrower, &(50 * U), &(60 * U + 1)),
        Err(Ok(Error::Slippage))
    );
    assert_eq!(f.p(), before);
    assert_eq!(f.db(&f.liquidator), cash);
    assert_eq!(
        f.credit()
            .liquidate(&f.liquidator, &f.borrower, &(50 * U), &(60 * U)),
        60 * U
    );
    assert_eq!(f.p().debt_amount, 750 * U);
    assert_eq!(f.p().collateral_amount, 940 * U);
    assert!(!f.ca().authorized(&f.borrower));
}
#[test]
fn newly_accepted_nav_protects_minimum_and_zero_payout() {
    let f = Fixture::new();
    f.borrowed();
    f.unhealthy();
    f.publish(8_600_000, 10_000);
    f.credit().accept_nav();
    let before = f.p();
    assert_eq!(
        f.credit()
            .try_liquidate(&f.liquidator, &f.borrower, &(50 * U), &(60 * U)),
        Err(Ok(Error::Slippage))
    );
    assert_eq!(f.p(), before);
    let g = Fixture::new();
    g.publish(12_000_000, 10_000);
    g.credit().accept_nav();
    g.deposit();
    g.draw(960 * U);
    g.publish(10_500_000, 10_000);
    g.credit().accept_nav();
    assert_eq!(
        g.credit().try_liquidate(&g.liquidator, &g.borrower, &1, &1),
        Err(Ok(Error::Slippage))
    );
    assert_eq!(
        g.credit().try_liquidate(&g.liquidator, &g.borrower, &1, &0),
        Err(Ok(Error::InvalidAmount))
    );
}
#[test]
fn missing_position_fails_closed() {
    let f = Fixture::new();
    f.e.as_contract(&f.vault, || {
        f.e.storage().persistent().remove(&Key::Position)
    });
    assert_eq!(
        f.credit().try_position(&f.borrower),
        Err(Ok(Error::StateUnavailable))
    );
    assert_eq!(
        f.credit().try_deposit_collateral(&f.borrower, &U),
        Err(Ok(Error::StateUnavailable))
    );
}
#[test]
fn capacity_is_arithmetic_diagnostics_survive_pause_and_impairment() {
    let f = Fixture::new();
    f.deposit();
    f.draw(400 * U);
    f.credit().set_paused(&true);
    f.credit().mark_impaired(&ImpairmentReason::AdminDecision);
    assert_eq!(f.credit().max_borrowable(&f.borrower), 400 * U);
    assert_eq!(f.credit().custody_status().issue, None);
    assert_eq!(f.credit().nav_status().issue, None);
    f.ca().set_authorized(&f.vault, &false);
    f.feed().set_paused(&true);
    f.credit().repay(&f.borrower, &(50 * U));
    assert_eq!(f.p().debt_amount, 350 * U);
    assert!(f.p().impaired);
    assert_eq!(
        f.credit().custody_status().issue,
        Some(Error::VaultUnauthorized as u32)
    );
}
#[test]
fn absolute_ltv_boundary_and_invoice_survives_repayment() {
    let f = Fixture::new();
    f.credit().deposit_collateral(&f.borrower, &252_000);
    f.draw(201_600);
    f.credit().repay(&f.borrower, &201_600);
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(1), &1),
        Err(Ok(Error::InvoiceAlreadyUsed))
    );
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(2), &201_601),
        Err(Ok(Error::LtvExceeded))
    );
}
#[test]
fn additional_and_full_loss_are_incremental() {
    let f = Fixture::new();
    f.borrowed();
    f.ca().clawback(&f.vault, &(100 * U));
    assert_eq!(f.credit().reconcile_collateral(), 100 * U);
    assert_eq!(
        f.credit().try_reconcile_collateral(),
        Err(Ok(Error::NoCollateralShortfall))
    );
    f.ca().clawback(&f.vault, &(900 * U));
    assert_eq!(f.credit().reconcile_collateral(), 900 * U);
    assert_eq!(f.p().collateral_loss_amount, 1000 * U);
    assert_eq!(f.p().collateral_amount, 0);
    assert_eq!(f.p().debt_amount, 800 * U);
    assert!(f.ca().authorized(&f.vault));
}
#[test]
fn oracle_pause_does_not_publish_and_no_observation_maps_correctly() {
    let f = Fixture::new();
    let initial = f.feed().latest();
    f.feed().set_paused(&true);
    let paused = f.feed().latest();
    assert_eq!(initial.sequence, paused.sequence);
    assert_eq!(initial.timestamp, paused.timestamp);
    f.feed().set_paused(&false);
    assert_eq!(f.feed().latest(), initial);
    let oracle = f.e.register(MockNavOracle, (f.admin.clone(),));
    let mut c = f.credit().config();
    c.oracle = oracle.clone();
    f.e.as_contract(&f.vault, || f.e.storage().instance().set(&Key::Config, &c));
    assert_eq!(
        MockNavOracleClient::new(&f.e, &oracle).try_latest(),
        Err(Ok(OracleError::NoObservation))
    );
    assert_eq!(f.credit().try_accept_nav(), Err(Ok(Error::NoNav)));
    assert_eq!(f.credit().health_factor_bps(&f.borrower), None);
}
#[test]
fn raw_nav_validation_order_and_equivocation() {
    let f = Fixture::new();
    let c = f.credit().config();
    let mut n = f.feed().latest();
    f.e.as_contract(&f.vault, || {
        n.sequence = 0;
        assert_eq!(validate_nav(&f.e, &c, &n), Err(Error::InvalidNav));
        n.decimals = 6;
        assert_eq!(validate_nav(&f.e, &c, &n), Err(Error::NavDecimalsMismatch));
        n.decimals = 7;
        n.sequence = 1;
        n.price += 1;
        assert_eq!(validate_nav(&f.e, &c, &n), Err(Error::InvalidNav));
        n.timestamp = 1;
        assert_eq!(validate_nav(&f.e, &c, &n), Err(Error::NavStale));
    });
}
#[test]
fn zero_recorded_custody_still_checks_permissions_and_role_order() {
    let f = Fixture::new();
    f.ca().set_authorized(&f.vault, &false);
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.borrower, &f.invoice(2), &0),
        Err(Ok(Error::VaultUnauthorized))
    );
    assert_eq!(f.credit().custody_status().actual_collateral, Some(0));
    assert!(!f.p().impaired);
}

#[test]
fn full_liquidation_leaves_remainder_and_invoice_consumed() {
    let f = Fixture::new();
    f.borrowed();
    f.unhealthy();
    let out = f
        .credit()
        .liquidate(&f.liquidator, &f.borrower, &(800 * U), &(960 * U));
    assert_eq!(out, 960 * U);
    assert_eq!(f.p().debt_amount, 0);
    assert_eq!(f.p().collateral_amount, 40 * U);
    assert_eq!(f.credit().health_factor_bps(&f.borrower), None);
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(1), &1),
        Err(Ok(Error::InvoiceAlreadyUsed))
    );
}

#[contract]
struct UnreadableCollateral;
#[contractimpl]
impl UnreadableCollateral {
    pub fn balance(e: Env, _id: Address) -> Result<i128, Error> {
        if e.storage()
            .instance()
            .get(&symbol_short!("badbal"))
            .unwrap_or(false)
        {
            Err(Error::TokenInvocationFailed)
        } else {
            Ok(0)
        }
    }
    pub fn authorized(e: Env, _id: Address) -> Result<bool, Error> {
        if e.storage()
            .instance()
            .get(&symbol_short!("badauth"))
            .unwrap_or(false)
        {
            Err(Error::TokenInvocationFailed)
        } else {
            Ok(true)
        }
    }
}
#[test]
fn diagnostics_preserve_independently_unreadable_fields() {
    let f = Fixture::new();
    f.e.register_at(&f.collateral, UnreadableCollateral, ());
    f.e.as_contract(&f.collateral, || {
        f.e.storage()
            .instance()
            .set(&symbol_short!("badbal"), &true)
    });
    let s = f.credit().custody_status();
    assert_eq!(s.actual_collateral, None);
    assert_eq!(s.vault_authorized, Some(true));
    assert_eq!(s.issue, Some(Error::TokenInvocationFailed as u32));
    f.e.as_contract(&f.collateral, || {
        f.e.storage()
            .instance()
            .set(&symbol_short!("badbal"), &false);
        f.e.storage()
            .instance()
            .set(&symbol_short!("badauth"), &true);
    });
    let s = f.credit().custody_status();
    assert_eq!(s.actual_collateral, Some(0));
    assert_eq!(s.vault_authorized, None);
    f.credit().set_authorized_liquidator(&f.liquidator, &false);
    assert_eq!(
        f.credit()
            .liquidator_status(&f.liquidator)
            .issuer_authorized,
        None
    );
    f.credit().set_authorized_liquidator(&f.liquidator, &true);
    assert_eq!(
        f.credit().try_liquidate(&f.liquidator, &f.borrower, &1, &1),
        Err(Ok(Error::IssuerUnauthorized))
    );
}
#[test]
fn combined_guard_failure_precedence() {
    let f = Fixture::new();
    f.credit().set_paused(&true);
    assert_eq!(
        f.credit().try_deposit_collateral(&f.borrower, &0),
        Err(Ok(Error::Paused))
    );
    assert_eq!(
        f.credit().try_withdraw_collateral(&f.borrower, &0),
        Err(Ok(Error::Paused))
    );
    f.credit().set_paused(&false);
    f.ca().set_authorized(&f.vault, &false);
    assert_eq!(
        f.credit().try_deposit_collateral(&f.borrower, &0),
        Err(Ok(Error::VaultUnauthorized))
    );
    assert_eq!(
        f.credit().try_withdraw_collateral(&f.borrower, &0),
        Err(Ok(Error::VaultUnauthorized))
    );
}
#[test]
fn nav_sequence_regression_and_exact_deviation() {
    let f = Fixture::new();
    f.publish(12_000_000, 10_000);
    f.credit().accept_nav();
    let c = f.credit().config();
    let mut n = f.feed().latest();
    n.sequence -= 1;
    f.e.as_contract(&f.vault, || {
        assert_eq!(validate_nav(&f.e, &c, &n), Err(Error::NavRegressed))
    });
    f.publish(12_000_001, 10_000);
    assert_eq!(f.credit().try_accept_nav(), Err(Ok(Error::NavDeviation)));
}

#[test]
fn generated_try_variants_and_exact_liquidation_event() {
    use soroban_sdk::xdr::{ReadXdr, ToXdr};
    let f = Fixture::new();
    assert!(matches!(f.feed().try_latest(), Ok(Ok(_))));
    f.borrowed();
    f.unhealthy();
    let sequence = f.feed().latest().sequence;
    assert_eq!(
        f.credit()
            .try_liquidate(&f.liquidator, &f.borrower, &(50 * U), &(60 * U + 1)),
        Err(Ok(Error::Slippage))
    );
    assert_eq!(
        f.e.events()
            .all()
            .filter_by_contract(&f.vault)
            .events()
            .len(),
        0
    );
    assert_eq!(
        f.credit()
            .try_liquidate(&f.liquidator, &f.borrower, &(50 * U), &(60 * U)),
        Ok(Ok(60 * U))
    );
    let events = f.e.events().all().filter_by_contract(&f.vault);
    let event = events.events().last().unwrap();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
    let expected = soroban_sdk::xdr::ScVal::from_xdr(
        (50 * U, 60 * U, sequence)
            .to_xdr(&f.e)
            .iter()
            .collect::<std::vec::Vec<u8>>(),
        soroban_sdk::xdr::Limits::none(),
    )
    .unwrap();
    assert_eq!(body.data, expected);
    assert_eq!(body.topics.len(), 3);
}

#[test]
#[ignore = "requires pnpm contracts:build first; tests real Wasm archival snapshot restoration"]
fn wasm_archival_restoration_preserves_position_and_invoice() {
    // A snapshot retains archived data; restoration changes lifetime, never its value.
    // Real-network restoration submission is separately exercised by maintenance.mjs.
    use soroban_sdk::xdr::{LedgerEntryData, ScVal};
    use std::string::ToString;
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().with_mut(|l| {
        l.timestamp = 10000;
        l.sequence_number = 1000;
    });
    let admin = Address::generate(&e);
    let borrower = Address::generate(&e);
    let supplier = Address::generate(&e);
    let issuer = Address::generate(&e);
    let debt_issuer = Address::generate(&e);
    let collateral = e
        .register_stellar_asset_contract_v2(issuer.clone())
        .address();
    let debt = e
        .register_stellar_asset_contract_v2(debt_issuer.clone())
        .address();
    let oracle_wasm =
        std::fs::read("../../target/wasm32v1-none/release/mock_nav_oracle.wasm").unwrap();
    let credit_wasm =
        std::fs::read("../../target/wasm32v1-none/release/rwa_credit_line.wasm").unwrap();
    let oracle = e.register(oracle_wasm.as_slice(), (admin.clone(),));
    let config = Config {
        admin: admin.clone(),
        borrower: borrower.clone(),
        collateral_asset: collateral.clone(),
        collateral_issuer: issuer,
        debt_asset: debt.clone(),
        debt_issuer,
        oracle: oracle.clone(),
        risk: RiskConfig::default(),
    };
    let vault = e.register(credit_wasm.as_slice(), (config,));
    token::StellarAssetClient::new(&e, &collateral).mint(&borrower, &(1000 * U));
    token::StellarAssetClient::new(&e, &debt).mint(&vault, &(1000 * U));
    let credit = RwaCreditLineClient::new(&e, &vault);
    credit.set_supplier(&supplier, &true);
    MockNavOracleClient::new(&e, &oracle).publish(&U, &10000);
    credit.accept_nav();
    credit.deposit_collateral(&borrower, &(1000 * U));
    let invoice = BytesN::from_array(&e, &[7; 32]);
    credit.draw_to_supplier(&borrower, &supplier, &invoice, &(400 * U));
    let before = credit.position(&borrower);
    let mut snapshot = e.to_ledger_snapshot();
    let now = snapshot.sequence_number;
    assert!(now > 0);
    let mut changed = 0;
    for (_, (entry, live_until)) in snapshot.ledger_entries.iter_mut() {
        if let LedgerEntryData::ContractData(data) = &entry.data {
            if data.contract == soroban_sdk::xdr::ScAddress::from(&vault) {
                if let ScVal::Vec(Some(values)) = &data.key {
                    if let Some(ScVal::Symbol(tag)) = values.first() {
                        if tag.0.as_slice() == b"Position" || tag.0.as_slice() == b"Invoice" {
                            *live_until = Some(now.saturating_sub(1));
                            changed += 1;
                        }
                    }
                }
            }
        }
    }
    assert_eq!(changed, 2);
    // The test host records restoration accesses automatically. It must retain data,
    // or reject access; it must never grant a new empty position/unused invoice.
    let archived = Env::from_ledger_snapshot(snapshot.clone());
    archived.mock_all_auths();
    let archived_vault = Address::from_string(&soroban_sdk::String::from_str(
        &archived,
        &vault.to_string().to_string(),
    ));
    let archived_borrower = Address::from_string(&soroban_sdk::String::from_str(
        &archived,
        &borrower.to_string().to_string(),
    ));
    let client = RwaCreditLineClient::new(&archived, &archived_vault);
    if let Ok(Ok(p)) = client.try_position(&archived_borrower) {
        assert_eq!(p.debt_amount, 400 * U);
    }
    let archived_supplier = Address::from_string(&soroban_sdk::String::from_str(
        &archived,
        &supplier.to_string().to_string(),
    ));
    let archived_invoice = BytesN::from_array(&archived, &[7; 32]);
    assert_ne!(
        client.try_draw_to_supplier(
            &archived_borrower,
            &archived_supplier,
            &archived_invoice,
            &1
        ),
        Ok(Ok(()))
    );
    for (_, (_, live_until)) in snapshot.ledger_entries.iter_mut() {
        if live_until.is_some_and(|ttl| ttl < now) {
            *live_until = Some(now + 1_555_200);
        }
    }
    let restored = Env::from_ledger_snapshot(snapshot);
    restored.mock_all_auths();
    let address = |a: &Address| {
        Address::from_string(&soroban_sdk::String::from_str(
            &restored,
            &a.to_string().to_string(),
        ))
    };
    let c = RwaCreditLineClient::new(&restored, &address(&vault));
    let b = address(&borrower);
    let s = address(&supplier);
    let id = BytesN::from_array(&restored, &[7; 32]);
    assert_eq!(c.position(&b), before);
    assert_eq!(
        c.try_draw_to_supplier(&b, &s, &id, &1),
        Err(Ok(Error::InvoiceAlreadyUsed))
    );
}

#[test]
fn constructor_risk_bounds_role_exclusions_and_dependency_distinctness() {
    let f = Fixture::new();
    let config = f.credit().config();
    let before = f.p();
    let mut risks = std::vec::Vec::new();
    for field in 0..8 {
        let mut r = RiskConfig::default();
        match field {
            0 => r.max_ltv_bps = 0,
            1 => r.max_ltv_bps = 9000,
            2 => r.liquidation_threshold_bps = 10000,
            3 => r.liquidation_bonus_bps = 10000,
            4 => r.liquidation_bonus_bps = 2000,
            5 => r.nav_max_age_seconds = 0,
            6 => r.nav_max_deviation_bps = 10000,
            _ => r.initial_nav_anchor = 0,
        };
        risks.push(r);
    }
    f.e.as_contract(&f.vault, || {
        for risk in risks {
            let mut c = config.clone();
            c.risk = risk;
            assert_eq!(
                RwaCreditLine::__constructor(f.e.clone(), c),
                Err(Error::InvalidConfig)
            );
        }
        for address in [
            &config.borrower,
            &config.collateral_issuer,
            &config.debt_issuer,
            &f.vault,
        ] {
            let mut c = config.clone();
            c.admin = address.clone();
            assert_eq!(
                RwaCreditLine::__constructor(f.e.clone(), c),
                Err(Error::InvalidRole)
            );
        }
        let mut c = config.clone();
        c.debt_asset = c.collateral_asset.clone();
        assert_eq!(
            RwaCreditLine::__constructor(f.e.clone(), c),
            Err(Error::InvalidConfig)
        );
        let mut c = config.clone();
        c.oracle = f.vault.clone();
        assert_eq!(
            RwaCreditLine::__constructor(f.e.clone(), c),
            Err(Error::InvalidConfig)
        );
    });
    for actor in [
        &f.borrower,
        &f.vault,
        &config.collateral_issuer,
        &config.debt_issuer,
    ] {
        assert_eq!(
            f.credit().try_set_supplier(actor, &true),
            Err(Ok(Error::InvalidRole))
        );
        assert_eq!(
            f.credit().try_set_authorized_liquidator(actor, &true),
            Err(Ok(Error::InvalidRole))
        );
    }
    assert_eq!(f.p(), before);
}
#[test]
fn overflowing_valuation_fails_without_consuming_reference_or_balances() {
    let f = Fixture::new();
    f.ca().mint(&f.borrower, &(i128::MAX - 2000 * U));
    f.credit().deposit_collateral(&f.borrower, &i128::MAX);
    let before = f.p();
    let cash = f.db(&f.vault);
    assert_eq!(
        f.credit().try_collateral_value(&f.borrower),
        Err(Ok(Error::Overflow))
    );
    assert_eq!(
        f.credit()
            .try_draw_to_supplier(&f.borrower, &f.supplier, &f.invoice(9), &1),
        Err(Ok(Error::Overflow))
    );
    assert_eq!(f.p(), before);
    assert_eq!(f.db(&f.vault), cash);
    f.e.as_contract(&f.vault, || {
        assert!(!approved(&f.e, &Key::Invoice(f.invoice(9))))
    });
}
#[test]
fn repayment_invalid_amounts_and_missing_liquidator_auth_do_not_mutate() {
    let f = Fixture::new();
    f.borrowed();
    f.credit().set_paused(&true);
    f.feed().set_paused(&true);
    let before = f.p();
    let cash = f.db(&f.borrower);
    for amount in [0, -1] {
        assert_eq!(
            f.credit().try_repay(&f.borrower, &amount),
            Err(Ok(Error::InvalidAmount))
        );
    }
    assert_eq!(f.p(), before);
    assert_eq!(f.db(&f.borrower), cash);
    f.e.mock_auths(&[]);
    assert!(f
        .credit()
        .try_liquidate(&f.liquidator, &f.borrower, &1, &1)
        .is_err());
}
