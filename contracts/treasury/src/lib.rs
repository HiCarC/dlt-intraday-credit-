#![no_std]
use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token, Address, BytesN, Env, Executable,
    IntoVal, Symbol, Vec,
};
pub mod blend {
    soroban_sdk::contractimport!(file = "../../vendor/blend/pool.wasm");
}
const SCALE: i128 = 1_000_000_000_000;
const TTL: u32 = 100_000;
#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    Unauthorized = 1,
    InvalidConfig = 2,
    InvalidAmount = 3,
    UnsupportedAsset = 4,
    Paused = 5,
    ApprovalMissing = 6,
    PaymentUsed = 7,
    Expired = 8,
    InvalidPayment = 9,
    PoolRejected = 10,
    TokenRejected = 11,
    Overflow = 12,
    DebitLimit = 13,
    EligibilityUnverified = 14,
    PoolCodeChanged = 15,
    IssuerUnauthorized = 16,
    RouteNotAdmitted = 17,
    RouteExpired = 18,
    OracleChanged = 19,
    UnauthorizedGuardian = 20,
}
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub business: Address,
    pub approver: Address,
    pub pool: Address,
    pub pool_hash: BytesN<32>,
    pub collateral: Address,
    pub debts: Vec<Address>,
    pub paused: bool,
    pub oracle: Address,
    pub guardian: Address,
}
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Admission {
    pub active: bool,
    pub expires_at: u64,
    pub evidence_hash: BytesN<32>,
    pub reason_ref: BytesN<32>,
}
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payment {
    pub business: Address,
    pub controller: Address,
    pub pool: Address,
    pub network: BytesN<32>,
    pub recipient: Address,
    pub asset: Address,
    pub amount: i128,
    pub invoice: BytesN<32>,
    pub version: u32,
    pub expires: u64,
    pub nonce: BytesN<32>,
}
#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    Admission,
    Approved(BytesN<32>),
    Used(BytesN<32>),
    Nonce(BytesN<32>),
    Version(BytesN<32>),
}
#[contract]
pub struct Treasury;
fn raw_config(e: &Env) -> Result<Config, Error> {
    e.storage()
        .instance()
        .get(&Key::Config)
        .ok_or(Error::InvalidConfig)
}
fn new_risk(e: &Env, c: &Config) -> Result<(), Error> {
    if c.paused {
        return Err(Error::Paused);
    }
    let a: Admission = e
        .storage()
        .instance()
        .get(&Key::Admission)
        .ok_or(Error::RouteNotAdmitted)?;
    if !a.active {
        return Err(Error::RouteNotAdmitted);
    }
    if e.ledger().timestamp() >= a.expires_at {
        return Err(Error::RouteExpired);
    }
    if blend::Client::new(e, &c.pool).get_config().oracle != c.oracle {
        return Err(Error::OracleChanged);
    }
    for holder in [c.pool.clone(), e.current_contract_address()] {
        if token::StellarAssetClient::new(e, &c.collateral).try_authorized(&holder) != Ok(Ok(true))
        {
            return Err(Error::IssuerUnauthorized);
        }
    }
    Ok(())
}
fn config(e: &Env) -> Result<Config, Error> {
    let c: Config = e
        .storage()
        .instance()
        .get(&Key::Config)
        .ok_or(Error::InvalidConfig)?;
    if c.pool.executable() != Some(Executable::Wasm(c.pool_hash.clone())) {
        return Err(Error::PoolCodeChanged);
    }
    Ok(c)
}
fn touch(e: &Env) {
    e.storage().instance().extend_ttl(10_000, TTL);
}
fn positive(n: i128) -> Result<(), Error> {
    if n <= 0 {
        Err(Error::InvalidAmount)
    } else {
        Ok(())
    }
}
fn transfer(e: &Env, asset: &Address, from: &Address, to: &Address, n: i128) -> Result<(), Error> {
    match token::Client::new(e, asset).try_transfer(from, to, &n) {
        Ok(Ok(())) => Ok(()),
        _ => Err(Error::TokenRejected),
    }
}
fn balance(e: &Env, asset: &Address, who: &Address) -> Result<i128, Error> {
    match token::Client::new(e, asset).try_balance(who) {
        Ok(Ok(n)) => Ok(n),
        _ => Err(Error::TokenRejected),
    }
}
fn submit(e: &Env, c: &Config, asset: &Address, n: i128, kind: u32) -> Result<(), Error> {
    let me = e.current_contract_address();
    // Only the precise nested pool -> token debit is authorized. Never arbitrary requests.
    if kind == 2 || kind == 5 {
        e.authorize_as_current_contract(soroban_sdk::vec![
            e,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: asset.clone(),
                    fn_name: Symbol::new(e, "transfer"),
                    args: (me.clone(), c.pool.clone(), n).into_val(e)
                },
                sub_invocations: Vec::new(e)
            })
        ]);
    }
    let requests = soroban_sdk::vec![
        e,
        blend::Request {
            address: asset.clone(),
            amount: n,
            request_type: kind
        }
    ];
    match blend::Client::new(e, &c.pool).try_submit(&me, &me, &me, &requests) {
        Ok(Ok(_)) => Ok(()),
        _ => Err(Error::PoolRejected),
    }
}
fn validate(e: &Env, c: &Config, p: &Payment) -> Result<(), Error> {
    positive(p.amount)?;
    if p.business != c.business
        || p.controller != e.current_contract_address()
        || p.pool != c.pool
        || p.network != e.ledger().network_id()
        || p.recipient == c.business
        || p.recipient == p.controller
        || p.recipient == p.pool
        || p.version == 0
    {
        return Err(Error::InvalidPayment);
    }
    if !c.debts.contains(&p.asset) {
        return Err(Error::UnsupportedAsset);
    }
    if e.ledger().timestamp() >= p.expires
        || p.expires
            > e.ledger()
                .timestamp()
                .checked_add(86400)
                .ok_or(Error::Overflow)?
    {
        return Err(Error::Expired);
    }
    if e.storage().persistent().has(&Key::Used(p.invoice.clone()))
        || e.storage().persistent().has(&Key::Nonce(p.nonce.clone()))
    {
        return Err(Error::PaymentUsed);
    }
    Ok(())
}
#[contractimpl]
impl Treasury {
    pub fn __constructor(
        e: Env,
        business: Address,
        approver: Address,
        pool: Address,
        pool_hash: BytesN<32>,
        collateral: Address,
        debts: Vec<Address>,
        oracle: Address,
        guardian: Address,
    ) -> Result<(), Error> {
        // This engineering release cannot admit mainnet collateral based on an admin's assertion.
        let testnet: [u8; 32] = [
            206, 224, 48, 45, 89, 132, 77, 50, 189, 202, 145, 92, 130, 3, 221, 68, 179, 63, 187,
            126, 220, 25, 5, 30, 163, 122, 190, 223, 40, 236, 212, 114,
        ];
        if e.ledger().network_id() != BytesN::from_array(&e, &testnet) {
            return Err(Error::EligibilityUnverified);
        }
        if guardian == business
            || guardian == approver
            || blend::Client::new(&e, &pool).get_config().oracle != oracle
            || business == approver
            || debts.len() != 2
            || debts.get(0) == debts.get(1)
            || debts.contains(&collateral)
            || pool.executable() != Some(Executable::Wasm(pool_hash.clone()))
        {
            return Err(Error::InvalidConfig);
        }
        for a in debts.iter().chain(core::iter::once(collateral.clone())) {
            if a.executable() != Some(Executable::StellarAsset) {
                return Err(Error::InvalidConfig);
            }
        }
        let reserves = blend::Client::new(&e, &pool).get_reserve_list();
        if !reserves.contains(&collateral)
            || !reserves.contains(&debts.get(0).ok_or(Error::InvalidConfig)?)
            || !reserves.contains(&debts.get(1).ok_or(Error::InvalidConfig)?)
        {
            return Err(Error::UnsupportedAsset);
        }
        e.storage().instance().set(
            &Key::Config,
            &Config {
                business,
                approver,
                pool,
                pool_hash,
                collateral,
                debts,
                paused: false,
                oracle,
                guardian,
            },
        );
        touch(&e);
        Ok(())
    }
    pub fn admission_status(e: Env) -> Result<Admission, Error> {
        raw_config(&e)?;
        Ok(e.storage()
            .instance()
            .get(&Key::Admission)
            .unwrap_or(Admission {
                active: false,
                expires_at: 0,
                evidence_hash: BytesN::from_array(&e, &[0; 32]),
                reason_ref: BytesN::from_array(&e, &[0; 32]),
            }))
    }
    pub fn approve_route(e: Env, expires_at: u64, evidence_hash: BytesN<32>) -> Result<(), Error> {
        let c = config(&e)?;
        c.approver.require_auth();
        if expires_at <= e.ledger().timestamp() {
            return Err(Error::RouteExpired);
        }
        if blend::Client::new(&e, &c.pool).get_config().oracle != c.oracle {
            return Err(Error::OracleChanged);
        }
        let a = Admission {
            active: true,
            expires_at,
            evidence_hash,
            reason_ref: BytesN::from_array(&e, &[0; 32]),
        };
        e.storage().instance().set(&Key::Admission, &a);
        touch(&e);
        e.events().publish((Symbol::new(&e, "route_approved"),), a);
        Ok(())
    }
    pub fn suspend_route(e: Env, actor: Address, reason_ref: BytesN<32>) -> Result<(), Error> {
        let c = raw_config(&e)?;
        if actor != c.approver && actor != c.guardian {
            return Err(Error::UnauthorizedGuardian);
        }
        actor.require_auth();
        let mut a = Self::admission_status(e.clone())?;
        a.active = false;
        a.reason_ref = reason_ref;
        e.storage().instance().set(&Key::Admission, &a);
        touch(&e);
        e.events().publish((Symbol::new(&e, "route_suspended"),), a);
        Ok(())
    }
    pub fn config(e: Env) -> Result<Config, Error> {
        config(&e)
    }
    pub fn set_paused(e: Env, paused: bool) -> Result<(), Error> {
        let mut c = config(&e)?;
        c.approver.require_auth();
        c.paused = paused;
        e.events().publish((Symbol::new(&e, "paused"),), paused);
        e.storage().instance().set(&Key::Config, &c);
        touch(&e);
        Ok(())
    }
    pub fn supply(e: Env, amount: i128) -> Result<(), Error> {
        let c = config(&e)?;
        c.business.require_auth();
        positive(amount)?;
        new_risk(&e, &c)?;
        transfer(
            &e,
            &c.collateral,
            &c.business,
            &e.current_contract_address(),
            amount,
        )?;
        submit(&e, &c, &c.collateral, amount, 2)?;
        touch(&e);
        e.events().publish((Symbol::new(&e, "supplied"),), amount);
        Ok(())
    }
    pub fn approve_payment(e: Env, payment: Payment) -> Result<(), Error> {
        let c = config(&e)?;
        c.approver.require_auth();
        new_risk(&e, &c)?;
        validate(&e, &c, &payment)?;
        let k = Key::Approved(payment.invoice.clone());
        let vk = Key::Version(payment.invoice.clone());
        let previous: u32 = e.storage().persistent().get(&vk).unwrap_or(0);
        if payment.version <= previous {
            return Err(Error::InvalidPayment);
        }
        e.storage().persistent().set(&vk, &payment.version);
        e.storage().persistent().extend_ttl(&vk, 10_000, TTL);
        e.storage().persistent().set(&k, &payment);
        e.storage().persistent().extend_ttl(&k, 10_000, TTL);
        touch(&e);
        e.events().publish((Symbol::new(&e, "approved"),), payment);
        Ok(())
    }
    pub fn revoke_payment(e: Env, invoice: BytesN<32>) -> Result<(), Error> {
        let c = config(&e)?;
        c.approver.require_auth();
        e.storage()
            .persistent()
            .remove(&Key::Approved(invoice.clone()));
        touch(&e);
        e.events().publish((Symbol::new(&e, "revoked"),), invoice);
        Ok(())
    }
    pub fn pay(e: Env, payment: Payment) -> Result<(), Error> {
        let c = config(&e)?;
        c.business.require_auth();
        new_risk(&e, &c)?;
        validate(&e, &c, &payment)?;
        let k = Key::Approved(payment.invoice.clone());
        let approved: Payment = e
            .storage()
            .persistent()
            .get(&k)
            .ok_or(Error::ApprovalMissing)?;
        if approved != payment {
            return Err(Error::InvalidPayment);
        }
        // Blend health alone cannot guarantee permissioned collateral can exit.
        // Current issuer custody authorization gates new app borrowing.
        for holder in [c.pool.clone(), e.current_contract_address()] {
            if token::StellarAssetClient::new(&e, &c.collateral).try_authorized(&holder)
                != Ok(Ok(true))
            {
                return Err(Error::IssuerUnauthorized);
            }
        }
        submit(&e, &c, &payment.asset, payment.amount, 4)?;
        transfer(
            &e,
            &payment.asset,
            &e.current_contract_address(),
            &payment.recipient,
            payment.amount,
        )?;
        for key in [
            Key::Used(payment.invoice.clone()),
            Key::Nonce(payment.nonce.clone()),
        ] {
            e.storage().persistent().set(&key, &true);
            e.storage().persistent().extend_ttl(&key, 10_000, TTL);
        }
        e.storage().persistent().remove(&k);
        touch(&e);
        e.events().publish((Symbol::new(&e, "paid"),), payment);
        Ok(())
    }
    pub fn debt(e: Env, asset: Address) -> Result<i128, Error> {
        let c = config(&e)?;
        if !c.debts.contains(&asset) {
            return Err(Error::UnsupportedAsset);
        }
        let p = blend::Client::new(&e, &c.pool).get_positions(&e.current_contract_address());
        let r = blend::Client::new(&e, &c.pool).get_reserve(&asset);
        let tokens = p.liabilities.get(r.config.index).unwrap_or(0);
        let product = tokens.checked_mul(r.data.d_rate).ok_or(Error::Overflow)?;
        let q = product.checked_div(SCALE).ok_or(Error::Overflow)?;
        if product.checked_rem(SCALE).ok_or(Error::Overflow)? != 0 {
            q.checked_add(1).ok_or(Error::Overflow)
        } else {
            Ok(q)
        }
    }
    pub fn repay(e: Env, asset: Address, max_amount: i128, close: bool) -> Result<i128, Error> {
        let c = config(&e)?;
        c.business.require_auth();
        positive(max_amount)?;
        let due = Self::debt(e.clone(), asset.clone())?;
        if due == 0 {
            return Err(Error::InvalidAmount);
        }
        if close && max_amount < due {
            return Err(Error::DebitLimit);
        }
        // Fixed debit keeps the signed nested authorization valid as interest accrues.
        // Blend refunds any excess; return only this call's surplus to the business.
        let amount = max_amount;
        let me = e.current_contract_address();
        let before = balance(&e, &asset, &me)?;
        transfer(&e, &asset, &c.business, &me, amount)?;
        submit(&e, &c, &asset, amount, 5)?;
        let refund = balance(&e, &asset, &me)?
            .checked_sub(before)
            .ok_or(Error::Overflow)?;
        if refund > 0 {
            transfer(&e, &asset, &me, &c.business, refund)?;
        }
        if close && Self::debt(e.clone(), asset.clone())? != 0 {
            return Err(Error::DebitLimit);
        }
        touch(&e);
        e.events()
            .publish((Symbol::new(&e, "repaid"),), (asset, amount, refund));
        amount.checked_sub(refund).ok_or(Error::Overflow)
    }
    pub fn withdraw(e: Env, amount: i128) -> Result<i128, Error> {
        let c = config(&e)?;
        c.business.require_auth();
        positive(amount)?;
        let me = e.current_contract_address();
        let before = balance(&e, &c.collateral, &me)?;
        submit(&e, &c, &c.collateral, amount, 3)?;
        let received = balance(&e, &c.collateral, &me)?
            .checked_sub(before)
            .ok_or(Error::Overflow)?;
        if received > 0 {
            transfer(&e, &c.collateral, &me, &c.business, received)?;
        }
        touch(&e);
        e.events()
            .publish((Symbol::new(&e, "withdrawn"),), received);
        Ok(received)
    }
    pub fn positions(e: Env) -> Result<blend::Positions, Error> {
        let c = config(&e)?;
        Ok(blend::Client::new(&e, &c.pool).get_positions(&e.current_contract_address()))
    }
    pub fn invoice_used(e: Env, invoice: BytesN<32>) -> bool {
        e.storage().persistent().has(&Key::Used(invoice))
    }
}
#[cfg(test)]
mod test;
