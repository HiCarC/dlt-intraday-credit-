extern crate std;
use super::*;
use blend_fixture::{FixtureServices, FixtureServicesClient};
use soroban_sdk::{
    map,
    testutils::{Address as _, Ledger},
    token, vec, String,
};
const U: i128 = 10_000_000;
struct F {
    e: Env,
    business: Address,
    approver: Address,
    supplier: Address,
    pool: Address,
    controller: Address,
    coll: Address,
    usd: Address,
    usdt: Address,
    services: Address,
    guardian: Address,
}
impl F {
    fn new() -> Self {
        let e = Env::default();
        e.mock_all_auths_allowing_non_root_auth();
        e.cost_estimate().budget().reset_unlimited();
        e.ledger().with_mut(|l| {
            l.timestamp = 100_000;
            l.network_id = [
                206, 224, 48, 45, 89, 132, 77, 50, 189, 202, 145, 92, 130, 3, 221, 68, 179, 63,
                187, 126, 220, 25, 5, 30, 163, 122, 190, 223, 40, 236, 212, 114,
            ];
        });
        let business = Address::generate(&e);
        let approver = Address::generate(&e);
        let supplier = Address::generate(&e);
        let guardian = Address::generate(&e);
        let issuer = Address::generate(&e);
        let coll_sac = e.register_stellar_asset_contract_v2(issuer.clone());
        coll_sac
            .issuer()
            .set_flag(soroban_sdk::testutils::IssuerFlags::RevocableFlag);
        coll_sac
            .issuer()
            .set_flag(soroban_sdk::testutils::IssuerFlags::RequiredFlag);
        coll_sac
            .issuer()
            .set_flag(soroban_sdk::testutils::IssuerFlags::ClawbackEnabledFlag);
        let coll = coll_sac.address();
        let usd_sac = e.register_stellar_asset_contract_v2(issuer.clone());
        usd_sac
            .issuer()
            .set_flag(soroban_sdk::testutils::IssuerFlags::RevocableFlag);
        usd_sac
            .issuer()
            .set_flag(soroban_sdk::testutils::IssuerFlags::ClawbackEnabledFlag);
        let usd = usd_sac.address();
        let usdt = e.register_stellar_asset_contract_v2(issuer).address();
        let services = e.register(FixtureServices, (approver.clone(),));
        FixtureServicesClient::new(&e, &services).set_prices(
            &map![&e, (coll.clone(), U), (usd.clone(), U), (usdt.clone(), U)],
            &100_000,
        );
        let pool = e.register(
            blend::WASM,
            (
                approver.clone(),
                String::from_str(&e, "SYNTHETIC test pool"),
                services.clone(),
                0u32,
                5u32,
                U,
                services.clone(),
                usd.clone(),
            ),
        );
        let client = blend::Client::new(&e, &pool);
        for asset in [&coll, &usd, &usdt] {
            client.queue_set_reserve(
                asset,
                &blend::ReserveConfig {
                    index: 0,
                    decimals: 7,
                    c_factor: 8_000_000,
                    l_factor: 9_000_000,
                    util: 7_500_000,
                    max_util: 9_500_000,
                    r_base: 100_000,
                    r_one: 400_000,
                    r_two: 2_000_000,
                    r_three: 10_000_000,
                    reactivity: 10,
                    supply_cap: if asset == &coll {
                        1500 * U
                    } else {
                        1_000_000 * U
                    },
                    enabled: true,
                },
            );
            client.set_reserve(asset);
        }
        client.set_status(&0);
        let hash = e.deployer().upload_contract_wasm(blend::WASM);
        let controller = e.register(
            Treasury,
            (
                business.clone(),
                approver.clone(),
                pool.clone(),
                hash,
                coll.clone(),
                vec![&e, usd.clone(), usdt.clone()],
                services.clone(),
                guardian.clone(),
            ),
        );
        TreasuryClient::new(&e, &controller)
            .approve_route(&1_000_000, &BytesN::from_array(&e, &[1; 32]));
        for holder in [&business, &pool, &controller] {
            token::StellarAssetClient::new(&e, &coll).set_authorized(holder, &true);
        }
        for asset in [&coll, &usd, &usdt] {
            token::StellarAssetClient::new(&e, asset).mint(&business, &(20_000 * U));
        }
        for asset in [&usd, &usdt] {
            client.submit(
                &business,
                &business,
                &business,
                &vec![
                    &e,
                    blend::Request {
                        address: asset.clone(),
                        amount: 10_000 * U,
                        request_type: 0,
                    },
                ],
            );
        }
        e.mock_all_auths();
        Self {
            e,
            business,
            approver,
            supplier,
            pool,
            controller,
            coll,
            usd,
            usdt,
            services,
            guardian,
        }
    }
    fn c(&self) -> TreasuryClient<'_> {
        TreasuryClient::new(&self.e, &self.controller)
    }
    fn payment(&self, asset: &Address, n: u8) -> Payment {
        Payment {
            business: self.business.clone(),
            controller: self.controller.clone(),
            pool: self.pool.clone(),
            network: self.e.ledger().network_id(),
            recipient: self.supplier.clone(),
            asset: asset.clone(),
            amount: 100 * U,
            invoice: BytesN::from_array(&self.e, &[n; 32]),
            version: 1,
            expires: self.e.ledger().timestamp() + 600,
            nonce: BytesN::from_array(&self.e, &[n; 32]),
        }
    }
}
#[test]
fn real_blend_both_assets_and_accrual() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    for (a, n) in [(&f.usd, 1), (&f.usdt, 2)] {
        let p = f.payment(a, n);
        f.c().approve_payment(&p);
        let before = token::Client::new(&f.e, a).balance(&f.business);
        f.c().pay(&p);
        assert_eq!(token::Client::new(&f.e, a).balance(&f.supplier), 100 * U);
        assert_eq!(token::Client::new(&f.e, a).balance(&f.business), before);
        assert!(f.c().invoice_used(&p.invoice));
    }
    f.e.ledger().with_mut(|l| l.timestamp += 1000);
    assert!(f.c().debt(&f.usd) > 100 * U);
    // Refresh only the fixture service consumed by Blend, not the controller.
    FixtureServicesClient::new(&f.e, &f.services).set_prices(
        &map![
            &f.e,
            (f.coll.clone(), U),
            (f.usd.clone(), U),
            (f.usdt.clone(), U)
        ],
        &f.e.ledger().timestamp(),
    );
    for a in [&f.usd, &f.usdt] {
        f.c().repay(a, &(200 * U), &true);
        assert_eq!(f.c().debt(a), 0);
    }
    assert!(f.c().withdraw(&(1000 * U)) > 0);
}
#[test]
fn rollback_and_approval_binding() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let p = f.payment(&f.usd, 1);
    assert!(f.c().try_pay(&p).is_err());
    f.c().approve_payment(&p);
    let mut altered = p.clone();
    altered.amount += U;
    assert!(f.c().try_pay(&altered).is_err());
    altered = p.clone();
    altered.recipient = f.approver.clone();
    assert!(f.c().try_pay(&altered).is_err());
    f.e.ledger().with_mut(|l| l.timestamp += 601);
    assert!(f.c().try_pay(&p).is_err());
    assert!(!f.c().invoice_used(&p.invoice));
}
#[test]
fn failures_are_atomic_and_pause_does_not_prevent_repayment() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let p = f.payment(&f.usd, 1);
    f.c().approve_payment(&p);
    f.c().pay(&p);
    assert!(f.c().try_pay(&p).is_err());
    f.c().set_paused(&true);
    assert!(f.c().try_supply(&U).is_err());
    f.c().repay(&f.usd, &(200 * U), &true);
    assert_eq!(f.c().debt(&f.usd), 0);
}
#[test]
fn real_authorization_is_required() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let borrowed = f.payment(&f.usd, 22);
    f.c().approve_payment(&borrowed);
    f.c().pay(&borrowed);
    let pending = f.payment(&f.usdt, 23);
    f.c().approve_payment(&pending);
    f.e.set_auths(&[]);
    assert!(f.c().try_supply(&U).is_err());
    assert!(f.c().try_approve_payment(&f.payment(&f.usd, 3)).is_err());
    assert!(f.c().try_pay(&pending).is_err());
    assert!(f.c().try_repay(&f.usd, &(200 * U), &true).is_err());
    assert!(f.c().try_withdraw(&U).is_err());
    assert!(f.c().try_set_paused(&true).is_err());
    assert!(f.c().try_revoke_payment(&pending.invoice).is_err());
}

#[test]
fn failed_supplier_transfer_rolls_back_borrowing_and_approval_consumption() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let p = f.payment(&f.usd, 7);
    f.c().approve_payment(&p);
    // A contract recipient with revoked SAC authorization: the pool can lend,
    // but the final supplier transfer must fail in that same transaction.
    let blocked = Address::generate(&f.e);
    token::StellarAssetClient::new(&f.e, &f.usd).set_authorized(&blocked, &false);
    let mut p2 = p.clone();
    p2.version = 2;
    p2.recipient = blocked;
    f.c().approve_payment(&p2);
    let cash = token::Client::new(&f.e, &f.usd).balance(&f.pool);
    assert!(f.c().try_pay(&p2).is_err());
    assert_eq!(f.c().debt(&f.usd), 0);
    assert_eq!(token::Client::new(&f.e, &f.usd).balance(&f.pool), cash);
    assert!(!f.c().invoice_used(&p2.invoice));
    token::StellarAssetClient::new(&f.e, &f.usd).set_authorized(&p2.recipient, &true);
    f.c().pay(&p2); // approval also survived rollback
    assert!(f.c().invoice_used(&p2.invoice));
}
#[test]
fn repayment_limit_and_pool_safety_checks() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let p = f.payment(&f.usd, 4);
    f.c().approve_payment(&p);
    f.c().pay(&p);
    assert!(f.c().try_withdraw(&(1000 * U)).is_err());
    assert!(f.c().try_repay(&f.usd, &U, &true).is_err());
    assert_eq!(f.c().debt(&f.usd), 100 * U);
    f.c().repay(&f.usd, &U, &false);
    assert!(f.c().debt(&f.usd) <= 99 * U);
    let foreign = Address::generate(&f.e);
    assert!(f.c().try_repay(&foreign, &U, &false).is_err());
    let mut huge = f.payment(&f.usdt, 5);
    huge.amount = 20_000 * U;
    f.c().approve_payment(&huge);
    assert!(f.c().try_pay(&huge).is_err());
    assert!(!f.c().invoice_used(&huge.invoice));
    blend::Client::new(&f.e, &f.pool).set_status(&4);
    let p = f.payment(&f.usdt, 6);
    f.c().approve_payment(&p);
    assert!(f.c().try_pay(&p).is_err());
}
#[test]
fn approval_versions_nonce_domain_and_revocation() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let mut p = f.payment(&f.usd, 8);
    f.c().approve_payment(&p);
    assert!(f.c().try_approve_payment(&p).is_err());
    f.c().revoke_payment(&p.invoice);
    assert!(f.c().try_pay(&p).is_err());
    p.version = 2;
    f.c().approve_payment(&p);
    f.c().pay(&p);
    let mut next = f.payment(&f.usdt, 9);
    next.nonce = p.nonce.clone();
    assert!(f.c().try_approve_payment(&next).is_err());
    next = f.payment(&f.usdt, 10);
    next.network = BytesN::from_array(&f.e, &[0; 32]);
    assert!(f.c().try_approve_payment(&next).is_err());
    next = f.payment(&f.usdt, 11);
    next.controller = f.pool.clone();
    assert!(f.c().try_approve_payment(&next).is_err());
}
#[test]
fn oracle_failure_is_enforced_by_actual_pool() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let p = f.payment(&f.usd, 12);
    f.c().approve_payment(&p);
    FixtureServicesClient::new(&f.e, &f.services).set_prices(
        &map![
            &f.e,
            (f.coll.clone(), U),
            (f.usd.clone(), U),
            (f.usdt.clone(), U)
        ],
        &1,
    ); // This pinned Blend release permits up to 24h, not 300 seconds.
    assert!(f.c().try_pay(&p).is_err());
    assert_eq!(f.c().debt(&f.usd), 0);
}
#[test]
fn external_blend_auction_updates_controller_positions() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let mut p = f.payment(&f.usd, 13);
    p.amount = 600 * U;
    f.c().approve_payment(&p);
    f.c().pay(&p);
    let pool = blend::Client::new(&f.e, &f.pool);
    assert!(pool
        .try_new_auction(
            &0,
            &f.controller,
            &vec![&f.e, f.usd.clone()],
            &vec![&f.e, f.coll.clone()],
            &50
        )
        .is_err());
    FixtureServicesClient::new(&f.e, &f.services).set_prices(
        &map![
            &f.e,
            (f.coll.clone(), 8_000_000),
            (f.usd.clone(), U),
            (f.usdt.clone(), U)
        ],
        &f.e.ledger().timestamp(),
    );
    let a = pool.new_auction(
        &0,
        &f.controller,
        &vec![&f.e, f.usd.clone()],
        &vec![&f.e, f.coll.clone()],
        &50,
    );
    assert!(a.bid.len() > 0);
    assert_eq!(pool.get_auction(&0, &f.controller), a);
    let before = f.c().positions();
    f.e.ledger().with_mut(|l| l.sequence_number = a.block + 200);
    // A separate liquidator acquires Blend positions, then repays its new debt.
    // The controller has no permission hook in this externally initiated auction.
    pool.submit(
        &f.business,
        &f.business,
        &f.business,
        &vec![
            &f.e,
            blend::Request {
                address: f.controller.clone(),
                amount: 100,
                request_type: 6,
            },
            blend::Request {
                address: f.usd.clone(),
                amount: 1000 * U,
                request_type: 5,
            },
        ],
    );
    let after = f.c().positions();
    assert_ne!(before, after);
    assert!(f.c().debt(&f.usd) < 600 * U);
}

#[test]
fn cap_and_native_issuer_permissions_block_supply_without_losing_business_tokens() {
    let f = F::new();
    let before = token::Client::new(&f.e, &f.coll).balance(&f.business);
    assert!(f.c().try_supply(&(2000 * U)).is_err());
    assert_eq!(
        token::Client::new(&f.e, &f.coll).balance(&f.business),
        before
    );
    token::StellarAssetClient::new(&f.e, &f.coll).set_authorized(&f.pool, &false);
    assert!(f.c().try_supply(&U).is_err());
    assert_eq!(
        token::Client::new(&f.e, &f.coll).balance(&f.business),
        before
    );
    token::StellarAssetClient::new(&f.e, &f.coll).set_authorized(&f.pool, &true);
    token::StellarAssetClient::new(&f.e, &f.coll).set_authorized(&f.controller, &false);
    assert!(f.c().try_supply(&U).is_err());
}
#[test]
fn insufficient_underlying_cash_rolls_back_blend_debt() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let p = f.payment(&f.usd, 18);
    f.c().approve_payment(&p);
    let cash = token::Client::new(&f.e, &f.usd).balance(&f.pool);
    token::StellarAssetClient::new(&f.e, &f.usd).clawback(&f.pool, &(cash - U));
    assert!(f.c().try_pay(&p).is_err());
    assert_eq!(f.c().debt(&f.usd), 0);
    assert!(!f.c().invoice_used(&p.invoice));
}
#[test]
fn controller_positions_are_separate_even_within_same_pool() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let other_business = Address::generate(&f.e);
    let hash = f.e.deployer().upload_contract_wasm(blend::WASM);
    let other = f.e.register(
        Treasury,
        (
            other_business.clone(),
            f.approver.clone(),
            f.pool.clone(),
            hash,
            f.coll.clone(),
            vec![&f.e, f.usd.clone(), f.usdt.clone()],
            f.services.clone(),
            f.guardian.clone(),
        ),
    );
    token::StellarAssetClient::new(&f.e, &f.coll).set_authorized(&other, &true);
    let c = TreasuryClient::new(&f.e, &other);
    c.approve_route(&1_000_000, &BytesN::from_array(&f.e, &[1; 32]));
    let mut p = f.payment(&f.usd, 19);
    p.business = other_business;
    p.controller = other;
    c.approve_payment(&p);
    assert!(c.try_pay(&p).is_err());
    assert_eq!(f.c().debt(&f.usd), 0);
}
#[test]
fn excess_repayment_is_refunded_without_sweeping_preexisting_controller_funds() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let p = f.payment(&f.usd, 20);
    f.c().approve_payment(&p);
    f.c().pay(&p);
    token::StellarAssetClient::new(&f.e, &f.usd).mint(&f.controller, &(7 * U));
    let before = token::Client::new(&f.e, &f.usd).balance(&f.business);
    let spent = f.c().repay(&f.usd, &(150 * U), &true);
    assert_eq!(spent, 100 * U);
    assert_eq!(
        before - token::Client::new(&f.e, &f.usd).balance(&f.business),
        100 * U
    );
    assert_eq!(
        token::Client::new(&f.e, &f.usd).balance(&f.controller),
        7 * U
    );
    assert_eq!(f.c().debt(&f.usd), 0);
}
#[test]
fn issuer_revocation_of_custody_blocks_new_app_borrowing() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let p = f.payment(&f.usd, 21);
    f.c().approve_payment(&p);
    token::StellarAssetClient::new(&f.e, &f.coll).set_authorized(&f.pool, &false);
    assert!(f.c().try_pay(&p).is_err());
    assert_eq!(f.c().debt(&f.usd), 0);
    token::StellarAssetClient::new(&f.e, &f.coll).set_authorized(&f.pool, &true);
    f.c().pay(&p);
}

#[test]
#[should_panic(expected = "Error(Contract, #14)")]
fn engineering_constructor_cannot_admit_another_network() {
    let e = Env::default();
    e.cost_estimate().budget().reset_unlimited();
    // The default non-testnet network must fail before any pool/asset admission.
    e.register(
        Treasury,
        (
            Address::generate(&e),
            Address::generate(&e),
            Address::generate(&e),
            BytesN::from_array(&e, &[0; 32]),
            Address::generate(&e),
            vec![&e, Address::generate(&e), Address::generate(&e)],
            Address::generate(&e),
            Address::generate(&e),
        ),
    );
}

#[test]
fn route_admission_suspension_and_expiry_gate_direct_calls() {
    let f = F::new();
    f.c()
        .suspend_route(&f.guardian, &BytesN::from_array(&f.e, &[2; 32]));
    assert!(!f.c().admission_status().active);
    assert_eq!(f.c().try_supply(&U), Err(Ok(Error::RouteNotAdmitted)));
    assert_eq!(
        f.c().try_approve_payment(&f.payment(&f.usd, 80)),
        Err(Ok(Error::RouteNotAdmitted))
    );
    let outsider = Address::generate(&f.e);
    assert_eq!(
        f.c()
            .try_suspend_route(&outsider, &BytesN::from_array(&f.e, &[3; 32])),
        Err(Ok(Error::UnauthorizedGuardian))
    );
    f.c()
        .approve_route(&100_010, &BytesN::from_array(&f.e, &[4; 32]));
    f.e.ledger().with_mut(|l| l.timestamp = 100_010);
    assert_eq!(f.c().try_supply(&U), Err(Ok(Error::RouteExpired)));
}

#[test]
fn admission_is_diagnostic_after_pool_code_change() {
    let f = F::new();
    f.e.as_contract(&f.controller, || {
        let mut c: Config = f.e.storage().instance().get(&Key::Config).unwrap();
        c.pool_hash = BytesN::from_array(&f.e, &[9; 32]);
        f.e.storage().instance().set(&Key::Config, &c);
    });
    assert_eq!(f.c().try_config(), Err(Ok(Error::PoolCodeChanged)));
    f.c()
        .suspend_route(&f.guardian, &BytesN::from_array(&f.e, &[5; 32]));
    assert!(!f.c().admission_status().active);
}

#[test]
fn suspension_preserves_exit_and_pool_accounting() {
    let f = F::new();
    f.c().supply(&(1000 * U));
    let p = f.payment(&f.usd, 81);
    f.c().approve_payment(&p);
    f.c().pay(&p);
    let before = f.c().positions();
    f.c()
        .suspend_route(&f.guardian, &BytesN::from_array(&f.e, &[6; 32]));
    assert_eq!(f.c().try_pay(&p), Err(Ok(Error::RouteNotAdmitted)));
    assert_eq!(f.c().positions(), before);
    f.c().repay(&f.usd, &(200 * U), &true);
    f.c().withdraw(&(100 * U));
}
