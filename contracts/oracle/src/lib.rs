#![no_std]
use rwa_common::{OracleError, OracleObservation, TTL_EXTEND};
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};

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
    let target = TTL_EXTEND.min(e.storage().max_ttl());
    e.storage().instance().extend_ttl(target / 3, target);
    e.deployer()
        .extend_ttl(e.current_contract_address(), target / 3, target);
}
fn admin(e: &Env) -> Result<Address, OracleError> {
    e.storage()
        .instance()
        .get(&Key::Admin)
        .ok_or(OracleError::NoObservation)
}

#[contractimpl]
impl MockNavOracle {
    pub fn __constructor(e: Env, admin: Address) {
        e.storage().instance().set(&Key::Admin, &admin);
        e.storage().instance().set(&Key::Paused, &false);
        touch(&e);
    }
    pub fn publish(e: Env, price: i128, timestamp: u64) -> Result<(), OracleError> {
        admin(&e)?.require_auth();
        let previous: Option<OracleObservation> = e.storage().instance().get(&Key::Observation);
        let sequence = match previous {
            Some(p) => p.sequence.checked_add(1).ok_or(OracleError::Overflow)?,
            None => 1,
        };
        let paused = e
            .storage()
            .instance()
            .get(&Key::Paused)
            .ok_or(OracleError::NoObservation)?;
        let next = OracleObservation {
            price,
            decimals: 7,
            timestamp,
            sequence,
            paused,
        };
        e.storage().instance().set(&Key::Observation, &next);
        touch(&e);
        e.events()
            .publish((soroban_sdk::Symbol::new(&e, "OraclePublished"),), next);
        Ok(())
    }
    pub fn set_paused(e: Env, paused: bool) -> Result<(), OracleError> {
        admin(&e)?.require_auth();
        e.storage().instance().set(&Key::Paused, &paused);
        let previous: Option<OracleObservation> = e.storage().instance().get(&Key::Observation);
        if let Some(mut p) = previous {
            p.paused = paused;
            e.storage().instance().set(&Key::Observation, &p);
        }
        touch(&e);
        e.events().publish(
            (soroban_sdk::Symbol::new(&e, "OraclePauseChanged"),),
            paused,
        );
        Ok(())
    }
    pub fn latest(e: Env) -> Result<OracleObservation, OracleError> {
        e.storage()
            .instance()
            .get(&Key::Observation)
            .ok_or(OracleError::NoObservation)
    }
}
