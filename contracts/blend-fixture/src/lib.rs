#![no_std]
// Deliberately synthetic testnet dependencies. Not a production oracle or backstop.
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, BytesN, Env, Map, Symbol,
};
#[contracttype]
#[derive(Clone)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}
#[contracttype]
#[derive(Clone)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}
#[contracttype]
#[derive(Clone)]
pub struct PoolBackstopData {
    pub tokens: i128,
    pub shares: i128,
    pub q4w_pct: i128,
    pub blnd: i128,
    pub usdc: i128,
    pub token_spot_price: i128,
}
#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    Uninitialized = 1,
    TestnetOnly = 2,
}
#[contract]
pub struct FixtureServices;
#[contractimpl]
impl FixtureServices {
    pub fn __constructor(e: Env, admin: Address) -> Result<(), Error> {
        let testnet = [
            206, 224, 48, 45, 89, 132, 77, 50, 189, 202, 145, 92, 130, 3, 221, 68, 179, 63, 187,
            126, 220, 25, 5, 30, 163, 122, 190, 223, 40, 236, 212, 114,
        ];
        if e.ledger().network_id() != BytesN::from_array(&e, &testnet) {
            return Err(Error::TestnetOnly);
        }
        e.storage()
            .instance()
            .set(&Symbol::new(&e, "Admin"), &admin);
        Ok(())
    }
    pub fn set_prices(e: Env, prices: Map<Address, i128>, timestamp: u64) -> Result<(), Error> {
        let a: Address = e
            .storage()
            .instance()
            .get(&Symbol::new(&e, "Admin"))
            .ok_or(Error::Uninitialized)?;
        a.require_auth();
        e.storage()
            .instance()
            .set(&Symbol::new(&e, "Prices"), &prices);
        e.storage()
            .instance()
            .set(&Symbol::new(&e, "Time"), &timestamp);
        e.storage().instance().extend_ttl(10_000, 100_000);
        Ok(())
    }
    pub fn decimals(_e: Env) -> u32 {
        7
    }
    pub fn lastprice(e: Env, asset: Asset) -> Option<PriceData> {
        let m: Map<Address, i128> = e.storage().instance().get(&Symbol::new(&e, "Prices"))?;
        let t: u64 = e.storage().instance().get(&Symbol::new(&e, "Time"))?;
        match asset {
            Asset::Stellar(a) => m.get(a).map(|price| PriceData {
                price,
                timestamp: t,
            }),
            _ => None,
        }
    }
    pub fn pool_data(_e: Env, _pool: Address) -> PoolBackstopData {
        PoolBackstopData {
            tokens: 1_000_000_000_000_000,
            shares: 1_000_000_000_000_000,
            q4w_pct: 0,
            blnd: 10_000_000_000_000,
            usdc: 10_000_000_000_000,
            token_spot_price: 10_000_000,
        }
    }
}
