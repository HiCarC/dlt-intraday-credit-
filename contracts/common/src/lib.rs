#![no_std]
use soroban_sdk::{contractclient, contracterror, contracttype, Address, Env};

pub const SCALE: i128 = 10_000_000;
pub const BPS: i128 = 10_000;
pub const TTL_THRESHOLD: u32 = 10_000;
pub const TTL_EXTEND: u32 = 100_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    Unauthorized = 1,
    InvalidConfig = 2,
    InvalidAmount = 3,
    InvalidAddress = 4,
    ContractPaused = 5,
    PositionImpaired = 6,
    InvoiceAlreadyUsed = 7,
    InsufficientCollateral = 8,
    ExceedsMaxLtv = 9,
    InsufficientLiquidity = 10,
    InsufficientDebt = 11,
    UnauthorizedLiquidator = 12,
    PositionHealthy = 13,
    NavUnavailable = 14,
    NavStale = 15,
    NavInvalid = 16,
    NavDeviationTooLarge = 17,
    ArithmeticOverflow = 18,
    BorrowerNotApproved = 19,
    SupplierNotApproved = 20,
    IssuerUnauthorized = 21,
    CollateralShortfall = 22,
    NavFuture = 23,
    NavNotAccepted = 24,
    NavTimestampRegression = 25,
    TokenInvocationFailed = 26,
    NavPaused = 27,
    OutstandingDebt = 28,
    ReleaseNotApproved = 29,
    PositionNotImpaired = 30,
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
    fn latest(e: Env) -> Result<OracleObservation, Error>;
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RiskConfig {
    pub max_ltv_bps: u32,
    pub liquidation_threshold_bps: u32,
    pub liquidation_bonus_bps: u32,
    pub nav_max_age_seconds: u64,
    pub nav_max_deviation_bps: u32,
    pub nav_decimals: u32,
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
            nav_decimals: 7,
            initial_nav_anchor: SCALE,
        }
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub borrower: Address,
    pub collateral_asset: Address,
    pub debt_asset: Address,
    pub collateral_issuer: Address,
    pub debt_issuer: Address,
    pub oracle: Address,
    pub risk: RiskConfig,
    pub paused: bool,
}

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
    pub recorded: i128,
    pub actual: i128,
    pub authorized: bool,
    pub shortfall: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LiquidatorStatus {
    pub protocol_approved: bool,
    pub issuer_authorized: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NavStatus {
    pub accepted: ObservationState,
    pub latest: ObservationState,
    pub error: Option<u32>,
}

// Explicit optional wrapper avoids the SDK host XDR conversion limitation for
// Option<user-defined types> nested inside a contract struct.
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
