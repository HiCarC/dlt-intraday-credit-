#![no_std]
use soroban_sdk::{contractclient, contracterror, contracttype, Address, Env};

pub const SCALE: i128 = 10_000_000;
pub const BPS: i128 = 10_000;
pub const TTL_THRESHOLD: u32 = 518_400;
pub const TTL_EXTEND: u32 = 1_555_200;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum CreditError {
    InvalidConfig = 100,
    BorrowerMismatch = 101,
    InvalidRole = 102,
    InvalidAmount = 103,
    Overflow = 104,
    StateUnavailable = 105,
    Paused = 110,
    PositionImpaired = 111,
    VaultUnauthorized = 112,
    CollateralShortfall = 113,
    TokenInvocationFailed = 114,
    NoCollateralShortfall = 115,
    SupplierNotApproved = 120,
    InvoiceAlreadyUsed = 121,
    InsufficientLiquidity = 122,
    InsufficientCollateral = 123,
    InsufficientDebt = 124,
    LtvExceeded = 130,
    NotLiquidatable = 140,
    UnauthorizedLiquidator = 141,
    IssuerUnauthorized = 142,
    Slippage = 143,
    NoNav = 160,
    OracleUnavailable = 161,
    OraclePaused = 162,
    InvalidNav = 163,
    NavDecimalsMismatch = 164,
    NavFuture = 165,
    NavStale = 166,
    NavRegressed = 167,
    NavDeviation = 168,
    NavUnaccepted = 169,
}
pub type Error = CreditError;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum OracleError {
    NoObservation = 200,
    Overflow = 201,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleObservation {
    pub price: i128,
    pub decimals: u32,
    pub timestamp: u64,
    pub sequence: u64,
    pub paused: bool,
}

#[contractclient(name = "OracleClient")]
pub trait OracleInterface {
    fn latest(e: Env) -> Result<OracleObservation, OracleError>;
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RiskConfig {
    pub max_ltv_bps: u32,
    pub liquidation_threshold_bps: u32,
    pub liquidation_bonus_bps: u32,
    pub nav_max_age_seconds: u64,
    pub nav_max_deviation_bps: u32,
    pub initial_nav_anchor: i128,
}
impl Default for RiskConfig {
    fn default() -> Self {
        Self {
            max_ltv_bps: 8000,
            liquidation_threshold_bps: 9000,
            liquidation_bonus_bps: 200,
            nav_max_age_seconds: 3600,
            nav_max_deviation_bps: 2000,
            initial_nav_anchor: SCALE,
        }
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreditConfig {
    pub admin: Address,
    pub borrower: Address,
    pub collateral_asset: Address,
    pub debt_asset: Address,
    pub collateral_issuer: Address,
    pub debt_issuer: Address,
    pub oracle: Address,
    pub risk: RiskConfig,
}
pub type Config = CreditConfig;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ImpairmentReason {
    None,
    VaultAuthorizationRevoked,
    CollateralShortfall,
    AdminDecision,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Position {
    pub collateral_amount: i128,
    pub debt_amount: i128,
    pub collateral_loss_amount: i128,
    pub impaired: bool,
    pub impairment_reason: ImpairmentReason,
    pub impaired_at: Option<u64>,
}

impl Default for Position {
    fn default() -> Self {
        Self {
            collateral_amount: 0,
            debt_amount: 0,
            collateral_loss_amount: 0,
            impaired: false,
            impairment_reason: ImpairmentReason::None,
            impaired_at: None,
        }
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustodyStatus {
    pub recorded_collateral: i128,
    pub actual_collateral: Option<i128>,
    pub vault_authorized: Option<bool>,
    pub issue: Option<u32>,
}
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LiquidatorStatus {
    pub protocol_approved: bool,
    pub issuer_authorized: Option<bool>,
    pub issue: Option<u32>,
}
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NavStatus {
    pub latest: ObservationState,
    pub accepted: ObservationState,
    pub issue: Option<u32>,
}

// SDK 29.0.1 requires an explicit optional wrapper for nested custom values.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ObservationState {
    None,
    Some(OracleObservation),
}
impl From<Option<OracleObservation>> for ObservationState {
    fn from(value: Option<OracleObservation>) -> Self {
        match value {
            Some(n) => Self::Some(n),
            None => Self::None,
        }
    }
}
