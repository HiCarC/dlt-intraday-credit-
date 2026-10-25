#![no_std]
use rwa_common::{Error, OracleObservation, TTL_EXTEND, TTL_THRESHOLD};
use soroban_sdk::{contract, contractimpl, contracttype, symbol_short, Address, Env};

#[contract]
pub struct MockNavOracle;
#[contracttype]
#[derive(Clone)]
enum Key {
    Admin,
    Observation,
    Paused,
}
fn touch(e: &Env) {
    e.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}
fn admin(e: &Env) -> Result<Address, Error> {
    e.storage()
        .instance()
        .get(&Key::Admin)
        .ok_or(Error::InvalidConfig)
}

#[contractimpl]
impl MockNavOracle {
    pub fn __constructor(e: Env, admin: Address) {
        e.storage().instance().set(&Key::Admin, &admin);
        e.storage().instance().set(&Key::Paused, &false);
        touch(&e);
        e.events().publish((symbol_short!("init"),), admin);
    }
    pub fn publish(e: Env, price: i128, timestamp: u64) -> Result<(), Error> {
        admin(&e)?.require_auth();
        let previous: Option<OracleObservation> = e.storage().instance().get(&Key::Observation);
        let sequence = match previous {
            Some(p) => p.sequence.checked_add(1).ok_or(Error::ArithmeticOverflow)?,
            None => 1,
        };
        let paused = e
            .storage()
            .instance()
            .get(&Key::Paused)
            .ok_or(Error::InvalidConfig)?;
        let next = OracleObservation {
            price,
            decimals: 7,
            timestamp,
            sequence,
            paused,
        };
        e.storage().instance().set(&Key::Observation, &next);
        touch(&e);
        e.events().publish((symbol_short!("publish"),), next);
        Ok(())
    }
    pub fn set_paused(e: Env, paused: bool) -> Result<(), Error> {
        admin(&e)?.require_auth();
        e.storage().instance().set(&Key::Paused, &paused);
        let previous: Option<OracleObservation> = e.storage().instance().get(&Key::Observation);
        if let Some(mut p) = previous {
            p.paused = paused;
            p.sequence = p.sequence.checked_add(1).ok_or(Error::ArithmeticOverflow)?;
            e.storage().instance().set(&Key::Observation, &p);
        }
        touch(&e);
        e.events().publish((symbol_short!("pause"),), paused);
        Ok(())
    }
    pub fn latest(e: Env) -> Result<OracleObservation, Error> {
        e.storage()
            .instance()
            .get(&Key::Observation)
            .ok_or(Error::NavUnavailable)
    }
}
