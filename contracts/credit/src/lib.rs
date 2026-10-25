#![no_std]
use rwa_common::{
    Config, CreditConfig, CreditError, CustodyStatus, Error, ImpairmentReason, LiquidatorStatus,
    NavStatus, OracleClient, OracleError, OracleObservation, Position, BPS, SCALE, TTL_EXTEND,
};
use soroban_sdk::Executable;
use soroban_sdk::{contract, contractimpl, contracttype, token, Address, BytesN, Env};

#[contract]
pub struct RwaCreditLine;
#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    Position,
    AcceptedNav,
    Paused,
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
fn pos(e: &Env) -> Result<Position, Error> {
    e.storage()
        .persistent()
        .get(&Key::Position)
        .ok_or(Error::StateUnavailable)
}
fn accepted(e: &Env) -> Option<OracleObservation> {
    e.storage().instance().get(&Key::AcceptedNav)
}
fn approved(e: &Env, key: &Key) -> bool {
    e.storage().persistent().get(key).unwrap_or(false)
}
fn ttl(e: &Env) -> u32 {
    TTL_EXTEND.min(e.storage().max_ttl())
}
fn paused(e: &Env) -> bool {
    e.storage().instance().get(&Key::Paused).unwrap_or(false)
}
fn touch(e: &Env) {
    let target = TTL_EXTEND.min(e.storage().max_ttl());
    e.storage().instance().extend_ttl(target / 3, target);
    e.deployer()
        .extend_ttl(e.current_contract_address(), target / 3, target);
}
fn save_position(e: &Env, p: &Position) {
    e.storage().persistent().set(&Key::Position, p);
    e.storage()
        .persistent()
        .extend_ttl(&Key::Position, ttl(e) / 3, ttl(e));
    touch(e);
}
fn touch_key(e: &Env, key: &Key) {
    if e.storage().persistent().has(key) {
        e.storage().persistent().extend_ttl(key, ttl(e) / 3, ttl(e));
    }
}
fn actor(c: &Config, borrower: &Address) -> Result<(), Error> {
    if borrower != &c.borrower {
        return Err(Error::BorrowerMismatch);
    }
    borrower.require_auth();
    Ok(())
}
fn active(e: &Env, p: &Position) -> Result<(), Error> {
    if paused(e) {
        return Err(Error::Paused);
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
    a.checked_add(b).ok_or(Error::Overflow)
}
fn sub(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_sub(b).ok_or(Error::Overflow)
}
fn mul(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_mul(b).ok_or(Error::Overflow)
}
fn div(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_div(b).ok_or(Error::Overflow)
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
fn custody(e: &Env, c: &Config, p: &Position) -> CustodyStatus {
    let vault = e.current_contract_address();
    let auth = authorized(e, &c.collateral_asset, &vault);
    let actual = balance(e, &c.collateral_asset, &vault);
    let issue = if auth.is_err() || actual.is_err() {
        Some(Error::TokenInvocationFailed)
    } else if auth == Ok(false) {
        Some(Error::VaultUnauthorized)
    } else if actual.as_ref().is_ok_and(|v| *v < p.collateral_amount) {
        Some(Error::CollateralShortfall)
    } else {
        None
    };
    CustodyStatus {
        recorded_collateral: p.collateral_amount,
        actual_collateral: actual.ok(),
        vault_authorized: auth.ok(),
        issue: issue.map(|err| err as u32),
    }
}
fn check_custody(e: &Env, c: &Config, p: &Position) -> Result<(), Error> {
    let s = custody(e, c, p);
    if s.actual_collateral.is_none() || s.vault_authorized.is_none() {
        return Err(Error::TokenInvocationFailed);
    }
    if s.vault_authorized == Some(false) {
        return Err(Error::VaultUnauthorized);
    }
    if s.actual_collateral.is_some_and(|v| v < p.collateral_amount) {
        return Err(Error::CollateralShortfall);
    }
    Ok(())
}
fn latest(e: &Env, c: &Config) -> Result<OracleObservation, Error> {
    match OracleClient::new(e, &c.oracle).try_latest() {
        Ok(Ok(v)) => Ok(v),
        Err(Ok(OracleError::NoObservation)) => Err(Error::NoNav),
        _ => Err(Error::OracleUnavailable),
    }
}
fn within_band(price: i128, reference: i128, bps: u32) -> Result<(), Error> {
    let delta = sub(price, reference)?
        .checked_abs()
        .ok_or(Error::Overflow)?;
    if mul(delta, BPS)? > mul(reference, i128::from(bps))? {
        return Err(Error::NavDeviation);
    }
    Ok(())
}
fn validate_nav(e: &Env, c: &Config, n: &OracleObservation) -> Result<(), Error> {
    if n.paused {
        return Err(Error::OraclePaused);
    }
    if n.decimals != 7 {
        return Err(Error::NavDecimalsMismatch);
    }
    if n.price <= 0 || n.sequence == 0 {
        return Err(Error::InvalidNav);
    }
    let now = e.ledger().timestamp();
    if n.timestamp > now {
        return Err(Error::NavFuture);
    }
    if now.checked_sub(n.timestamp).ok_or(Error::Overflow)? > c.risk.nav_max_age_seconds {
        return Err(Error::NavStale);
    }
    if let Some(old) = accepted(e) {
        if n.timestamp < old.timestamp || n.sequence < old.sequence {
            return Err(Error::NavRegressed);
        }
        if n.sequence == old.sequence && n != &old {
            return Err(Error::InvalidNav);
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
        return Err(Error::NavUnaccepted);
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
        Err(Error::BorrowerMismatch)
    } else {
        Ok(())
    }
}
fn impair(e: &Env, borrower: &Address, p: &mut Position, reason: ImpairmentReason) {
    p.impaired_at = Some(e.ledger().timestamp());
    p.impaired = true;
    p.impairment_reason = reason.clone();
    e.events().publish(
        (soroban_sdk::Symbol::new(&e, "ImpairmentRecorded"),),
        (borrower.clone(), reason, e.ledger().timestamp()),
    );
}

#[contractimpl]
impl RwaCreditLine {
    pub fn __constructor(e: Env, config: CreditConfig) -> Result<(), CreditError> {
        let c = config;
        let r = &c.risk;
        if r.max_ltv_bps == 0
            || r.max_ltv_bps >= r.liquidation_threshold_bps
            || r.liquidation_threshold_bps >= 10000
            || r.liquidation_bonus_bps >= 10000
            || mul(
                i128::from(r.liquidation_threshold_bps),
                add(BPS, i128::from(r.liquidation_bonus_bps))?,
            )? >= BPS * BPS
            || r.nav_max_age_seconds == 0
            || r.nav_max_deviation_bps == 0
            || r.nav_max_deviation_bps >= 10000
            || r.initial_nav_anchor <= 0
        {
            return Err(Error::InvalidConfig);
        }
        let vault = e.current_contract_address();
        let roles = [&c.admin, &c.borrower, &c.collateral_issuer, &c.debt_issuer];
        for (i, a) in roles.iter().enumerate() {
            if *a == &vault || roles.iter().skip(i + 1).any(|b| a == b) {
                return Err(Error::InvalidRole);
            }
        }
        let deps = [&c.oracle, &c.collateral_asset, &c.debt_asset, &vault];
        for (i, a) in deps.iter().enumerate() {
            if deps.iter().skip(i + 1).any(|b| a == b) {
                return Err(Error::InvalidConfig);
            }
        }
        for asset in [&c.collateral_asset, &c.debt_asset] {
            if asset.executable() != Some(Executable::StellarAsset)
                || token::Client::new(&e, asset).try_decimals() != Ok(Ok(7))
            {
                return Err(Error::InvalidConfig);
            }
        }
        e.storage().instance().set(&Key::Config, &c);
        e.storage().instance().set(&Key::Paused, &false);
        save_position(&e, &Position::default());
        Ok(())
    }
    pub fn config(e: Env) -> CreditConfig {
        cfg(&e).unwrap_or_else(|err| soroban_sdk::panic_with_error!(&e, err))
    }
    pub fn is_paused(e: Env) -> bool {
        paused(&e)
    }
    pub fn set_paused(e: Env, paused: bool) -> Result<(), CreditError> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        e.storage().instance().set(&Key::Paused, &paused);
        touch(&e);
        e.events()
            .publish((soroban_sdk::Symbol::new(&e, "PausedChanged"),), paused);
        Ok(())
    }
    pub fn set_supplier(e: Env, supplier: Address, approved: bool) -> Result<(), CreditError> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        if supplier == c.borrower
            || supplier == e.current_contract_address()
            || supplier == c.collateral_issuer
            || supplier == c.debt_issuer
        {
            return Err(Error::InvalidRole);
        }
        let key = Key::Supplier(supplier.clone());
        e.storage().persistent().set(&key, &approved);
        touch_key(&e, &key);
        touch(&e);
        e.events().publish(
            (
                soroban_sdk::Symbol::new(&e, "SupplierApprovalChanged"),
                supplier,
            ),
            approved,
        );
        Ok(())
    }
    pub fn set_authorized_liquidator(
        e: Env,
        liquidator: Address,
        approved: bool,
    ) -> Result<(), CreditError> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        if liquidator == c.borrower
            || liquidator == e.current_contract_address()
            || liquidator == c.collateral_issuer
            || liquidator == c.debt_issuer
        {
            return Err(Error::InvalidRole);
        }
        let key = Key::Liquidator(liquidator.clone());
        e.storage().persistent().set(&key, &approved);
        touch_key(&e, &key);
        touch(&e);
        e.events().publish(
            (
                soroban_sdk::Symbol::new(&e, "LiquidatorApprovalChanged"),
                liquidator,
            ),
            approved,
        );
        Ok(())
    }
    pub fn accept_nav(e: Env) -> Result<(), CreditError> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        let n = latest(&e, &c)?;
        validate_nav(&e, &c, &n)?;
        e.storage().instance().set(&Key::AcceptedNav, &n);
        touch(&e);
        e.events()
            .publish((soroban_sdk::Symbol::new(&e, "NavAccepted"),), n.clone());
        Ok(())
    }
    pub fn mark_impaired(e: Env, reason: ImpairmentReason) -> Result<(), CreditError> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        let mut p = pos(&e)?;
        if reason == ImpairmentReason::None {
            return Err(Error::InvalidConfig);
        }
        impair(&e, &c.borrower, &mut p, reason);
        save_position(&e, &p);
        Ok(())
    }
    pub fn reconcile_collateral(e: Env) -> Result<i128, CreditError> {
        let c = cfg(&e)?;
        c.admin.require_auth();
        let mut p = pos(&e)?;
        let actual = balance(&e, &c.collateral_asset, &e.current_contract_address())?;
        let old = p.collateral_amount;
        if actual >= old {
            return Err(Error::NoCollateralShortfall);
        }
        let loss = sub(old, actual)?;
        p.collateral_amount = actual;
        p.collateral_loss_amount = add(p.collateral_loss_amount, loss)?;
        impair(
            &e,
            &c.borrower,
            &mut p,
            ImpairmentReason::CollateralShortfall,
        );
        save_position(&e, &p);
        e.events().publish(
            (soroban_sdk::Symbol::new(&e, "CollateralReconciled"),),
            (c.borrower, old, actual, loss, p.collateral_loss_amount),
        );
        Ok(loss)
    }
    pub fn deposit_collateral(e: Env, borrower: Address, amount: i128) -> Result<(), CreditError> {
        let c = cfg(&e)?;
        actor(&c, &borrower)?;
        let mut p = pos(&e)?;
        active(&e, &p)?;
        check_custody(&e, &c, &p)?;
        positive(amount)?;
        p.collateral_amount = add(p.collateral_amount, amount)?;
        transfer(
            &e,
            &c.collateral_asset,
            &borrower,
            &e.current_contract_address(),
            amount,
        )?;
        save_position(&e, &p);
        e.events().publish(
            (
                soroban_sdk::Symbol::new(&e, "CollateralDeposited"),
                borrower,
            ),
            amount,
        );
        Ok(())
    }
    pub fn draw_to_supplier(
        e: Env,
        borrower: Address,
        supplier: Address,
        invoice_ref: BytesN<32>,
        amount: i128,
    ) -> Result<(), CreditError> {
        let c = cfg(&e)?;
        actor(&c, &borrower)?;
        let mut p = pos(&e)?;
        active(&e, &p)?;
        check_custody(&e, &c, &p)?;
        positive(amount)?;
        if supplier == c.borrower
            || supplier == e.current_contract_address()
            || supplier == c.collateral_issuer
            || supplier == c.debt_issuer
        {
            return Err(Error::InvalidRole);
        }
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
            return Err(Error::LtvExceeded);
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
            (
                soroban_sdk::Symbol::new(&e, "SupplierPaid"),
                borrower,
                supplier,
            ),
            (invoice_ref, amount),
        );
        Ok(())
    }
    pub fn repay(e: Env, borrower: Address, amount: i128) -> Result<(), CreditError> {
        let c = cfg(&e)?;
        actor(&c, &borrower)?;
        positive(amount)?;
        let mut p = pos(&e)?;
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
        e.events().publish(
            (soroban_sdk::Symbol::new(&e, "Repaid"), borrower),
            (amount, p.debt_amount),
        );
        Ok(())
    }
    pub fn withdraw_collateral(e: Env, borrower: Address, amount: i128) -> Result<(), CreditError> {
        let c = cfg(&e)?;
        actor(&c, &borrower)?;
        let mut p = pos(&e)?;
        active(&e, &p)?;
        check_custody(&e, &c, &p)?;
        positive(amount)?;
        if amount > p.collateral_amount {
            return Err(Error::InsufficientCollateral);
        }
        let remaining = sub(p.collateral_amount, amount)?;
        if p.debt_amount > 0 {
            let n = usable_nav(&e, &c)?;
            if p.debt_amount > max_debt(value(remaining, &n)?, &c)? {
                return Err(Error::LtvExceeded);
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
        e.events().publish(
            (
                soroban_sdk::Symbol::new(&e, "CollateralWithdrawn"),
                borrower,
            ),
            amount,
        );
        Ok(())
    }
    pub fn liquidate(
        e: Env,
        liquidator: Address,
        borrower: Address,
        debt_amount: i128,
        min_collateral_out: i128,
    ) -> Result<i128, CreditError> {
        let c = cfg(&e)?;
        liquidator.require_auth();
        let key = Key::Liquidator(liquidator.clone());
        if !approved(&e, &key) {
            return Err(Error::UnauthorizedLiquidator);
        }
        if authorized(&e, &c.collateral_asset, &liquidator) != Ok(true) {
            return Err(Error::IssuerUnauthorized);
        }
        if liquidator == borrower
            || liquidator == e.current_contract_address()
            || liquidator == c.collateral_issuer
            || liquidator == c.debt_issuer
        {
            return Err(Error::InvalidRole);
        }
        borrower_view(&c, &borrower)?;
        let mut p = pos(&e)?;
        active(&e, &p)?;
        check_custody(&e, &c, &p)?;
        let n = usable_nav(&e, &c)?;
        if p.debt_amount <= 0 {
            return Err(Error::NotLiquidatable);
        }
        if mul(
            value(p.collateral_amount, &n)?,
            i128::from(c.risk.liquidation_threshold_bps),
        )? > mul(p.debt_amount, BPS)?
        {
            return Err(Error::NotLiquidatable);
        }
        positive(debt_amount)?;
        if debt_amount > p.debt_amount {
            return Err(Error::InsufficientDebt);
        }
        positive(min_collateral_out)?;
        let out = div(
            mul(
                mul(debt_amount, SCALE)?,
                add(BPS, i128::from(c.risk.liquidation_bonus_bps))?,
            )?,
            mul(n.price, BPS)?,
        )?;
        if out > p.collateral_amount {
            return Err(Error::InsufficientCollateral);
        }
        if out < min_collateral_out {
            return Err(Error::Slippage);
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
            (
                soroban_sdk::Symbol::new(&e, "LiquidationExecuted"),
                borrower,
                liquidator,
            ),
            (debt_amount, out, n.sequence),
        );
        Ok(out)
    }
    pub fn position(e: Env, borrower: Address) -> Result<Position, CreditError> {
        borrower_view(&cfg(&e)?, &borrower)?;
        Ok(pos(&e)?)
    }
    pub fn custody_status(e: Env) -> Result<CustodyStatus, CreditError> {
        Ok(custody(&e, &cfg(&e)?, &pos(&e)?))
    }
    pub fn supplier_approved(e: Env, supplier: Address) -> bool {
        approved(&e, &Key::Supplier(supplier))
    }
    pub fn liquidator_status(e: Env, liquidator: Address) -> LiquidatorStatus {
        match cfg(&e) {
            Ok(c) => {
                let auth = authorized(&e, &c.collateral_asset, &liquidator).ok();
                LiquidatorStatus {
                    protocol_approved: approved(&e, &Key::Liquidator(liquidator)),
                    issuer_authorized: auth,
                    issue: if auth == Some(true) {
                        None
                    } else {
                        Some(Error::IssuerUnauthorized as u32)
                    },
                }
            }
            Err(err) => LiquidatorStatus {
                protocol_approved: false,
                issuer_authorized: None,
                issue: Some(err as u32),
            },
        }
    }
    pub fn nav_status(e: Env) -> NavStatus {
        match cfg(&e) {
            Ok(c) => NavStatus {
                accepted: accepted(&e).into(),
                latest: latest(&e, &c).ok().into(),
                issue: usable_nav(&e, &c).err().map(|err| err as u32),
            },
            Err(err) => NavStatus {
                accepted: accepted(&e).into(),
                latest: None::<OracleObservation>.into(),
                issue: Some(err as u32),
            },
        }
    }
    pub fn collateral_value(e: Env, borrower: Address) -> Result<i128, CreditError> {
        let c = cfg(&e)?;
        borrower_view(&c, &borrower)?;
        value(pos(&e)?.collateral_amount, &usable_nav(&e, &c)?)
    }
    pub fn max_borrowable(e: Env, borrower: Address) -> Result<i128, CreditError> {
        let c = cfg(&e)?;
        borrower_view(&c, &borrower)?;
        let p = pos(&e)?;
        let limit = max_debt(value(p.collateral_amount, &usable_nav(&e, &c)?)?, &c)?;
        Ok(if limit > p.debt_amount {
            sub(limit, p.debt_amount)?
        } else {
            0
        })
    }
    pub fn health_factor_bps(e: Env, borrower: Address) -> Result<Option<i128>, CreditError> {
        let c = cfg(&e)?;
        borrower_view(&c, &borrower)?;
        let p = pos(&e)?;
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
