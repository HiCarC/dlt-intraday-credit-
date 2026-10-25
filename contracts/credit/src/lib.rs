#![no_std]
use rwa_common::{
    Config, CustodyStatus, Error, ImpairmentReason, LiquidatorStatus, NavStatus, OracleClient,
    OracleObservation, Position, RiskConfig, BPS, SCALE, TTL_EXTEND, TTL_THRESHOLD,
};
use soroban_sdk::Executable;
use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, token, Address, BytesN, Env,
};

#[contract]
pub struct RwaCreditLine;
#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    Position,
    AcceptedNav,
    ReleaseApproved,
    Supplier(Address),
    Liquidator(Address),
    Invoice(BytesN<32>),
}

fn cfg(e: &Env) -> Result<Config, Error> {
    e.storage()
        .instance()
        .get(&Key::Config)
        .ok_or(Error::InvalidConfig)
}
fn pos(e: &Env) -> Position {
    e.storage()
        .persistent()
        .get(&Key::Position)
        .unwrap_or_default()
}
fn accepted(e: &Env) -> Option<OracleObservation> {
    e.storage().instance().get(&Key::AcceptedNav)
}
fn approved(e: &Env, key: &Key) -> bool {
    e.storage().persistent().get(key).unwrap_or(false)
}
fn touch(e: &Env) {
    e.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}
fn save_position(e: &Env, p: &Position) {
    e.storage().persistent().set(&Key::Position, p);
    e.storage()
        .persistent()
        .extend_ttl(&Key::Position, TTL_THRESHOLD, TTL_EXTEND);
    touch(e);
}
fn touch_key(e: &Env, key: &Key) {
    if e.storage().persistent().has(key) {
        e.storage()
            .persistent()
            .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND);
    }
}
fn actor(c: &Config, borrower: &Address) -> Result<(), Error> {
    if borrower != &c.borrower {
        return Err(Error::BorrowerNotApproved);
    }
    borrower.require_auth();
    Ok(())
}
fn active(c: &Config, p: &Position) -> Result<(), Error> {
    if c.paused {
        return Err(Error::ContractPaused);
    }
    if p.impaired {
        return Err(Error::PositionImpaired);
    }
    Ok(())
}
fn positive(amount: i128) -> Result<(), Error> {
    if amount <= 0 {
        Err(Error::InvalidAmount)
    } else {
        Ok(())
    }
}
fn add(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_add(b).ok_or(Error::ArithmeticOverflow)
}
fn sub(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_sub(b).ok_or(Error::ArithmeticOverflow)
}
fn mul(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_mul(b).ok_or(Error::ArithmeticOverflow)
}
fn div(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_div(b).ok_or(Error::ArithmeticOverflow)
}
fn ceil_div(a: i128, b: i128) -> Result<i128, Error> {
    let q = div(a, b)?;
    if a.checked_rem(b).ok_or(Error::ArithmeticOverflow)? != 0 {
        add(q, 1)
    } else {
        Ok(q)
    }
}
fn balance(e: &Env, asset: &Address, owner: &Address) -> Result<i128, Error> {
    match token::Client::new(e, asset).try_balance(owner) {
        Ok(Ok(v)) => Ok(v),
        _ => Err(Error::TokenInvocationFailed),
    }
}
fn authorized(e: &Env, asset: &Address, owner: &Address) -> Result<bool, Error> {
    match token::StellarAssetClient::new(e, asset).try_authorized(owner) {
        Ok(Ok(v)) => Ok(v),
        _ => Err(Error::TokenInvocationFailed),
    }
}
fn transfer(
    e: &Env,
    asset: &Address,
    from: &Address,
    to: &Address,
    amount: i128,
) -> Result<(), Error> {
    match token::Client::new(e, asset).try_transfer(from, to, &amount) {
        Ok(Ok(())) => Ok(()),
        _ => Err(Error::TokenInvocationFailed),
    }
}
fn custody(e: &Env, c: &Config, p: &Position) -> Result<CustodyStatus, Error> {
    let vault = e.current_contract_address();
    let actual = balance(e, &c.collateral_asset, &vault)?;
    Ok(CustodyStatus {
        recorded: p.collateral_amount,
        actual,
        authorized: authorized(e, &c.collateral_asset, &vault)?,
        shortfall: if actual < p.collateral_amount {
            sub(p.collateral_amount, actual)?
        } else {
            0
        },
    })
}
fn check_custody(e: &Env, c: &Config, p: &Position) -> Result<(), Error> {
    let s = custody(e, c, p)?;
    if !s.authorized {
        return Err(Error::IssuerUnauthorized);
    }
    if s.shortfall > 0 {
        return Err(Error::CollateralShortfall);
    }
    Ok(())
}
fn release_checks(e: &Env, c: &Config, p: &Position) -> Result<(), Error> {
    if c.paused {
        return Err(Error::ContractPaused);
    }
    if !p.impaired {
        return Err(Error::PositionNotImpaired);
    }
    if p.debt_amount != 0 {
        return Err(Error::OutstandingDebt);
    }
    positive(p.collateral_amount)?;
    check_custody(e, c, p)?;
    if !authorized(e, &c.collateral_asset, &c.borrower)? {
        return Err(Error::IssuerUnauthorized);
    }
    Ok(())
}
fn latest(e: &Env, c: &Config) -> Result<OracleObservation, Error> {
    match OracleClient::new(e, &c.oracle).try_latest() {
        Ok(Ok(v)) => Ok(v),
        _ => Err(Error::NavUnavailable),
    }
}
fn within_band(price: i128, reference: i128, bps: u32) -> Result<(), Error> {
    let delta = sub(price, reference)?
        .checked_abs()
        .ok_or(Error::ArithmeticOverflow)?;
    if mul(delta, BPS)? > mul(reference, i128::from(bps))? {
        return Err(Error::NavDeviationTooLarge);
    }
    Ok(())
}
fn validate_nav(e: &Env, c: &Config, n: &OracleObservation) -> Result<(), Error> {
    if n.paused {
        return Err(Error::NavPaused);
    }
    if n.price <= 0 || n.decimals != c.risk.nav_decimals {
        return Err(Error::NavInvalid);
    }
    let now = e.ledger().timestamp();
    if n.timestamp > now {
        return Err(Error::NavFuture);
    }
    if now
        .checked_sub(n.timestamp)
        .ok_or(Error::ArithmeticOverflow)?
        > c.risk.nav_max_age_seconds
    {
        return Err(Error::NavStale);
    }
    if let Some(old) = accepted(e) {
        if n.timestamp < old.timestamp || n.sequence < old.sequence {
            return Err(Error::NavTimestampRegression);
        }
        if n.sequence == old.sequence && n != &old {
            return Err(Error::NavInvalid);
        }
        within_band(n.price, old.price, c.risk.nav_max_deviation_bps)?;
    }
    within_band(
        n.price,
        c.risk.initial_nav_anchor,
        c.risk.nav_max_deviation_bps,
    )
}
fn usable_nav(e: &Env, c: &Config) -> Result<OracleObservation, Error> {
    let n = latest(e, c)?;
    validate_nav(e, c, &n)?;
    if accepted(e).as_ref() != Some(&n) {
        return Err(Error::NavNotAccepted);
    }
    Ok(n)
}
fn value(amount: i128, n: &OracleObservation) -> Result<i128, Error> {
    div(mul(amount, n.price)?, SCALE)
}
fn max_debt(value: i128, c: &Config) -> Result<i128, Error> {
    div(mul(value, i128::from(c.risk.max_ltv_bps))?, BPS)
}
fn borrower_view(c: &Config, borrower: &Address) -> Result<(), Error> {
    if borrower != &c.borrower {
        Err(Error::BorrowerNotApproved)
    } else {
        Ok(())
    }
}
fn impair(e: &Env, p: &mut Position, reason: ImpairmentReason) {
    e.storage().persistent().remove(&Key::ReleaseApproved);
    if !p.impaired || p.impairment_reason != reason {
        p.impaired_at = Some(e.ledger().timestamp());
    }
    p.impaired = true;
    p.impairment_reason = reason.clone();
    e.events()
        .publish((symbol_short!("impaired"),), (reason, p.impaired_at));
}

#[contractimpl]
impl RwaCreditLine {
    pub fn __constructor(
        e: Env,
        admin: Address,
        borrower: Address,
        collateral_asset: Address,
        debt_asset: Address,
        oracle: Address,
        risk_config: RiskConfig,
    ) -> Result<(), Error> {
        if risk_config != RiskConfig::default() {
            return Err(Error::InvalidConfig);
        }
        if collateral_asset == debt_asset
            || admin == borrower
            || borrower == e.current_contract_address()
        {
            return Err(Error::InvalidAddress);
        }
        if collateral_asset.executable() != Some(Executable::StellarAsset)
            || debt_asset.executable() != Some(Executable::StellarAsset)
        {
            return Err(Error::InvalidConfig);
        }
        if !matches!(oracle.executable(), Some(Executable::Wasm(_))) {
            return Err(Error::InvalidConfig);
        }
        let ca = token::StellarAssetClient::new(&e, &collateral_asset);
        let da = token::StellarAssetClient::new(&e, &debt_asset);
        let collateral_issuer = match ca.try_admin() {
            Ok(Ok(a)) => a,
            _ => return Err(Error::InvalidConfig),
        };
        let debt_issuer = match da.try_admin() {
            Ok(Ok(a)) => a,
            _ => return Err(Error::InvalidConfig),
        };
        if collateral_issuer == debt_issuer
            || borrower == collateral_issuer
            || borrower == debt_issuer
        {
            return Err(Error::InvalidAddress);
        }
        if token::Client::new(&e, &collateral_asset).decimals() != 7
            || token::Client::new(&e, &debt_asset).decimals() != 7
        {
            return Err(Error::InvalidConfig);
        }
        let c = Config {
            admin,
            borrower,
            collateral_asset,
            debt_asset,
            collateral_issuer,
            debt_issuer,
            oracle,
            risk: risk_config,
            paused: false,
        };
        e.storage().instance().set(&Key::Config, &c);
        save_position(&e, &Position::default());
        e.events().publish((symbol_short!("init"),), c);
        Ok(())
    }
    pub fn config(e: Env) -> Result<Config, Error> {
        cfg(&e)
    }
    pub fn set_paused(e: Env, paused: bool) -> Result<(), Error> {
        let mut c = cfg(&e)?;
        c.admin.require_auth();
        c.paused = paused;
        e.storage().instance().set(&Key::Config, &c);
        touch(&e);
        e.events().publish((symbol_short!("pause"),), paused);
        Ok(())
    }
    pub fn set_supplier(e: Env, supplier: Address, approved: bool) -> Result<(), Error> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        if supplier == c.borrower
            || supplier == e.current_contract_address()
            || supplier == c.collateral_issuer
            || supplier == c.debt_issuer
        {
            return Err(Error::InvalidAddress);
        }
        let key = Key::Supplier(supplier.clone());
        e.storage().persistent().set(&key, &approved);
        touch_key(&e, &key);
        touch(&e);
        e.events()
            .publish((symbol_short!("supplier"), supplier), approved);
        Ok(())
    }
    pub fn set_authorized_liquidator(
        e: Env,
        liquidator: Address,
        approved: bool,
    ) -> Result<(), Error> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        if liquidator == c.borrower
            || liquidator == e.current_contract_address()
            || liquidator == c.collateral_issuer
            || liquidator == c.debt_issuer
        {
            return Err(Error::InvalidAddress);
        }
        let key = Key::Liquidator(liquidator.clone());
        e.storage().persistent().set(&key, &approved);
        touch_key(&e, &key);
        touch(&e);
        e.events()
            .publish((symbol_short!("liqallow"), liquidator), approved);
        Ok(())
    }
    pub fn accept_nav(e: Env) -> Result<OracleObservation, Error> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        let n = latest(&e, &c)?;
        validate_nav(&e, &c, &n)?;
        e.storage().instance().set(&Key::AcceptedNav, &n);
        touch(&e);
        e.events().publish((symbol_short!("navaccept"),), n.clone());
        Ok(n)
    }
    pub fn mark_impaired(e: Env, reason: ImpairmentReason) -> Result<(), Error> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        let mut p = pos(&e);
        if reason == ImpairmentReason::None {
            return Err(Error::InvalidConfig);
        }
        impair(&e, &mut p, reason);
        save_position(&e, &p);
        Ok(())
    }
    pub fn reconcile_collateral(e: Env) -> Result<CustodyStatus, Error> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        let mut p = pos(&e);
        let s = custody(&e, &c, &p)?;
        if s.shortfall > 0 {
            p.collateral_amount = s.actual;
            p.collateral_loss_amount = add(p.collateral_loss_amount, s.shortfall)?;
            impair(&e, &mut p, ImpairmentReason::CollateralShortfall);
        }
        if !s.authorized && s.shortfall == 0 {
            impair(&e, &mut p, ImpairmentReason::VaultAuthorizationRevoked);
        }
        save_position(&e, &p);
        e.events().publish((symbol_short!("reconcile"),), s.clone());
        Ok(s)
    }
    pub fn release_approved(e: Env) -> bool {
        approved(&e, &Key::ReleaseApproved)
    }
    pub fn approve_collateral_release(e: Env) -> Result<(), Error> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        let p = pos(&e);
        release_checks(&e, &c, &p)?;
        e.storage().persistent().set(&Key::ReleaseApproved, &true);
        touch_key(&e, &Key::ReleaseApproved);
        save_position(&e, &p);
        e.events()
            .publish((symbol_short!("releaseok"),), p.collateral_amount);
        Ok(())
    }
    pub fn withdraw_recovered_collateral(e: Env, borrower: Address) -> Result<(), Error> {
        let c = cfg(&e)?;
        actor(&c, &borrower)?;
        if !approved(&e, &Key::ReleaseApproved) {
            return Err(Error::ReleaseNotApproved);
        }
        let mut p = pos(&e);
        release_checks(&e, &c, &p)?;
        let amount = p.collateral_amount;
        transfer(
            &e,
            &c.collateral_asset,
            &e.current_contract_address(),
            &borrower,
            amount,
        )?;
        p.collateral_amount = 0;
        e.storage().persistent().remove(&Key::ReleaseApproved);
        save_position(&e, &p);
        e.events()
            .publish((symbol_short!("recovered"), borrower), amount);
        Ok(())
    }
    pub fn deposit_collateral(e: Env, borrower: Address, amount: i128) -> Result<(), Error> {
        let c = cfg(&e)?;
        actor(&c, &borrower)?;
        positive(amount)?;
        let mut p = pos(&e);
        active(&c, &p)?;
        check_custody(&e, &c, &p)?;
        p.collateral_amount = add(p.collateral_amount, amount)?;
        transfer(
            &e,
            &c.collateral_asset,
            &borrower,
            &e.current_contract_address(),
            amount,
        )?;
        save_position(&e, &p);
        e.events()
            .publish((symbol_short!("deposit"), borrower), amount);
        Ok(())
    }
    pub fn draw_to_supplier(
        e: Env,
        borrower: Address,
        supplier: Address,
        invoice_ref: BytesN<32>,
        amount: i128,
    ) -> Result<(), Error> {
        let c = cfg(&e)?;
        actor(&c, &borrower)?;
        let mut p = pos(&e);
        active(&c, &p)?;
        positive(amount)?;
        check_custody(&e, &c, &p)?;
        let supplier_key = Key::Supplier(supplier.clone());
        if !approved(&e, &supplier_key) {
            return Err(Error::SupplierNotApproved);
        }
        let invoice_key = Key::Invoice(invoice_ref.clone());
        if approved(&e, &invoice_key) {
            return Err(Error::InvoiceAlreadyUsed);
        }
        let n = usable_nav(&e, &c)?;
        let debt = add(p.debt_amount, amount)?;
        if debt > max_debt(value(p.collateral_amount, &n)?, &c)? {
            return Err(Error::ExceedsMaxLtv);
        }
        if balance(&e, &c.debt_asset, &e.current_contract_address())? < amount {
            return Err(Error::InsufficientLiquidity);
        }
        transfer(
            &e,
            &c.debt_asset,
            &e.current_contract_address(),
            &supplier,
            amount,
        )?;
        p.debt_amount = debt;
        save_position(&e, &p);
        e.storage().persistent().set(&invoice_key, &true);
        touch_key(&e, &invoice_key);
        touch_key(&e, &supplier_key);
        e.events().publish(
            (symbol_short!("paid"), borrower, supplier),
            (invoice_ref, amount),
        );
        Ok(())
    }
    pub fn repay(e: Env, borrower: Address, amount: i128) -> Result<(), Error> {
        let c = cfg(&e)?;
        actor(&c, &borrower)?;
        positive(amount)?;
        let mut p = pos(&e);
        if amount > p.debt_amount {
            return Err(Error::InsufficientDebt);
        }
        transfer(
            &e,
            &c.debt_asset,
            &borrower,
            &e.current_contract_address(),
            amount,
        )?;
        p.debt_amount = sub(p.debt_amount, amount)?;
        save_position(&e, &p);
        e.events()
            .publish((symbol_short!("repay"), borrower), amount);
        Ok(())
    }
    pub fn withdraw_collateral(e: Env, borrower: Address, amount: i128) -> Result<(), Error> {
        let c = cfg(&e)?;
        actor(&c, &borrower)?;
        positive(amount)?;
        let mut p = pos(&e);
        active(&c, &p)?;
        check_custody(&e, &c, &p)?;
        if amount > p.collateral_amount {
            return Err(Error::InsufficientCollateral);
        }
        let remaining = sub(p.collateral_amount, amount)?;
        if p.debt_amount > 0 {
            let n = usable_nav(&e, &c)?;
            if p.debt_amount > max_debt(value(remaining, &n)?, &c)? {
                return Err(Error::ExceedsMaxLtv);
            }
        }
        transfer(
            &e,
            &c.collateral_asset,
            &e.current_contract_address(),
            &borrower,
            amount,
        )?;
        p.collateral_amount = remaining;
        save_position(&e, &p);
        e.events()
            .publish((symbol_short!("withdraw"), borrower), amount);
        Ok(())
    }
    pub fn liquidate(
        e: Env,
        liquidator: Address,
        borrower: Address,
        debt_amount: i128,
    ) -> Result<i128, Error> {
        let c = cfg(&e)?;
        liquidator.require_auth();
        let key = Key::Liquidator(liquidator.clone());
        if !approved(&e, &key) {
            return Err(Error::UnauthorizedLiquidator);
        }
        if !authorized(&e, &c.collateral_asset, &liquidator)? {
            return Err(Error::IssuerUnauthorized);
        }
        borrower_view(&c, &borrower)?;
        if liquidator == borrower
            || liquidator == e.current_contract_address()
            || liquidator == c.collateral_issuer
            || liquidator == c.debt_issuer
        {
            return Err(Error::InvalidAddress);
        }
        let mut p = pos(&e);
        active(&c, &p)?;
        check_custody(&e, &c, &p)?;
        let n = usable_nav(&e, &c)?;
        if p.debt_amount <= 0 {
            return Err(Error::InsufficientDebt);
        }
        if mul(
            value(p.collateral_amount, &n)?,
            i128::from(c.risk.liquidation_threshold_bps),
        )? > mul(p.debt_amount, BPS)?
        {
            return Err(Error::PositionHealthy);
        }
        positive(debt_amount)?;
        if debt_amount > p.debt_amount {
            return Err(Error::InsufficientDebt);
        }
        let out = ceil_div(
            mul(
                mul(debt_amount, SCALE)?,
                add(BPS, i128::from(c.risk.liquidation_bonus_bps))?,
            )?,
            mul(n.price, BPS)?,
        )?;
        if out > p.collateral_amount {
            return Err(Error::InsufficientCollateral);
        }
        transfer(
            &e,
            &c.debt_asset,
            &liquidator,
            &e.current_contract_address(),
            debt_amount,
        )?;
        transfer(
            &e,
            &c.collateral_asset,
            &e.current_contract_address(),
            &liquidator,
            out,
        )?;
        p.debt_amount = sub(p.debt_amount, debt_amount)?;
        p.collateral_amount = sub(p.collateral_amount, out)?;
        save_position(&e, &p);
        touch_key(&e, &key);
        e.events().publish(
            (symbol_short!("liquidate"), borrower, liquidator),
            (debt_amount, out),
        );
        Ok(out)
    }
    pub fn position(e: Env, borrower: Address) -> Result<Position, Error> {
        borrower_view(&cfg(&e)?, &borrower)?;
        Ok(pos(&e))
    }
    pub fn custody_status(e: Env) -> Result<CustodyStatus, Error> {
        custody(&e, &cfg(&e)?, &pos(&e))
    }
    pub fn supplier_approved(e: Env, supplier: Address) -> bool {
        approved(&e, &Key::Supplier(supplier))
    }
    pub fn liquidator_status(e: Env, liquidator: Address) -> Result<LiquidatorStatus, Error> {
        let c = cfg(&e)?;
        Ok(LiquidatorStatus {
            protocol_approved: approved(&e, &Key::Liquidator(liquidator.clone())),
            issuer_authorized: authorized(&e, &c.collateral_asset, &liquidator)?,
        })
    }
    pub fn nav_status(e: Env) -> Result<NavStatus, Error> {
        let c = cfg(&e)?;
        let result = usable_nav(&e, &c);
        Ok(NavStatus {
            accepted: accepted(&e).into(),
            latest: latest(&e, &c).ok().into(),
            error: result.err().map(|err| err as u32),
        })
    }
    pub fn collateral_value(e: Env, borrower: Address) -> Result<i128, Error> {
        let c = cfg(&e)?;
        borrower_view(&c, &borrower)?;
        value(pos(&e).collateral_amount, &usable_nav(&e, &c)?)
    }
    pub fn max_borrowable(e: Env, borrower: Address) -> Result<i128, Error> {
        let c = cfg(&e)?;
        borrower_view(&c, &borrower)?;
        let p = pos(&e);
        if p.impaired || c.paused {
            return Ok(0);
        }
        check_custody(&e, &c, &p)?;
        let limit = max_debt(value(p.collateral_amount, &usable_nav(&e, &c)?)?, &c)?;
        Ok(if limit > p.debt_amount {
            sub(limit, p.debt_amount)?
        } else {
            0
        })
    }
    pub fn health_factor_bps(e: Env, borrower: Address) -> Result<Option<i128>, Error> {
        let c = cfg(&e)?;
        borrower_view(&c, &borrower)?;
        let p = pos(&e);
        if p.debt_amount == 0 {
            return Ok(None);
        }
        Ok(Some(div(
            mul(
                value(p.collateral_amount, &usable_nav(&e, &c)?)?,
                i128::from(c.risk.liquidation_threshold_bps),
            )?,
            p.debt_amount,
        )?))
    }
}
#[cfg(test)]
mod test;
