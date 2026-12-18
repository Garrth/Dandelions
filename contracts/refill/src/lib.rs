//! Dandelions refill contract (TESTNET EXPERIMENT).
//!
//! Keeps the distribution account topped up with points, within fixed rules:
//! - Nothing happens while the distribution balance is at or above `min`.
//! - Below `min`, it mints enough to bring the balance up to `max` minus 5%.
//! - It never mints more than `daily_cap` in one day (UTC, by ledger time).
//!
//! Anyone may call `refill`, because the rules decide the amount, not the caller.
//! The `admin` is the issuer account. When the issuer is a 2-of-3 multisig
//! account, every admin call (change limits, pause, hand back mint rights)
//! needs 2 of the 3 signers, the same as minting by hand.
//!
//! For `refill` to work, the issuer must first make this contract the admin of
//! the points token's Stellar Asset Contract (`set_admin`). `release_mint`
//! hands that right back to the issuer (or to a new contract).
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token::{StellarAssetClient, TokenClient},
    Address, Env,
};

const DAY: u64 = 86_400;
// Storage lives about a year between touches; every call extends it.
const TTL_THRESHOLD: u32 = 500_000;
const TTL_EXTEND: u32 = 6_000_000;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Limits {
    /// Refill only when the distribution balance drops below this.
    pub min: i128,
    /// Refill up to this, minus 5%.
    pub max: i128,
    /// Most that may be minted in one day.
    pub daily_cap: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Status {
    pub admin: Address,
    pub token: Address,
    pub distribution: Address,
    pub limits: Limits,
    pub paused: bool,
    pub day: u64,
    pub minted_today: i128,
}

#[contracttype]
enum Key {
    Admin,
    Token,
    Distribution,
    Limits,
    Paused,
    Day,
    MintedToday,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadySetUp = 1,
    BadLimits = 2,
    Paused = 3,
}

#[contractevent(topics = ["refill"], data_format = "single-value")]
pub struct Refilled {
    #[topic]
    pub distribution: Address,
    pub amount: i128,
}

#[contractevent(topics = ["limits"], data_format = "single-value")]
pub struct LimitsChanged {
    pub limits: Limits,
}

#[contractevent(topics = ["paused"], data_format = "single-value")]
pub struct PausedChanged {
    pub paused: bool,
}

#[contract]
pub struct Refill;

fn check(env: &Env, l: &Limits) {
    if l.min < 0 || l.max <= 0 || l.daily_cap <= 0 || l.min > target(l.max) {
        panic_with_error!(env, Error::BadLimits);
    }
}

/// Top up to max minus 5%, as Garth set it.
fn target(max: i128) -> i128 {
    max - max * 5 / 100
}

fn admin(env: &Env) -> Address {
    env.storage().instance().get(&Key::Admin).unwrap()
}

fn bump(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

#[contractimpl]
impl Refill {
    /// One-time setup. `admin` should be the (multisig) issuer account.
    pub fn __constructor(
        env: Env,
        admin: Address,
        token: Address,
        distribution: Address,
        limits: Limits,
    ) {
        check(&env, &limits);
        let s = env.storage().instance();
        if s.has(&Key::Admin) {
            panic_with_error!(&env, Error::AlreadySetUp);
        }
        s.set(&Key::Admin, &admin);
        s.set(&Key::Token, &token);
        s.set(&Key::Distribution, &distribution);
        s.set(&Key::Limits, &limits);
        s.set(&Key::Paused, &false);
        s.set(&Key::Day, &0u64);
        s.set(&Key::MintedToday, &0i128);
        bump(&env);
    }

    /// Anyone can call this. Returns how many points (in stroops) were minted.
    pub fn refill(env: Env) -> i128 {
        bump(&env);
        let s = env.storage().instance();
        if s.get::<_, bool>(&Key::Paused).unwrap() {
            panic_with_error!(&env, Error::Paused);
        }
        let token: Address = s.get(&Key::Token).unwrap();
        let dist: Address = s.get(&Key::Distribution).unwrap();
        let l: Limits = s.get(&Key::Limits).unwrap();

        let balance = TokenClient::new(&env, &token).balance(&dist);
        if balance >= l.min {
            return 0;
        }

        let today = env.ledger().timestamp() / DAY;
        let mut minted: i128 = s.get(&Key::MintedToday).unwrap();
        if s.get::<_, u64>(&Key::Day).unwrap() != today {
            minted = 0;
        }
        let room = l.daily_cap - minted;
        let amount = (target(l.max) - balance).min(room);
        if amount <= 0 {
            return 0;
        }

        StellarAssetClient::new(&env, &token).mint(&dist, &amount);
        s.set(&Key::Day, &today);
        s.set(&Key::MintedToday, &(minted + amount));
        Refilled { distribution: dist, amount }.publish(&env);
        amount
    }

    /// Change the rules. Needs the issuer's signers.
    pub fn set_limits(env: Env, limits: Limits) {
        admin(&env).require_auth();
        check(&env, &limits);
        env.storage().instance().set(&Key::Limits, &limits);
        bump(&env);
        LimitsChanged { limits }.publish(&env);
    }

    /// Stop or restart refills. Needs the issuer's signers.
    pub fn set_paused(env: Env, paused: bool) {
        admin(&env).require_auth();
        env.storage().instance().set(&Key::Paused, &paused);
        bump(&env);
        PausedChanged { paused }.publish(&env);
    }

    /// Give the mint right back (to the issuer, or to a replacement contract).
    /// Needs the issuer's signers.
    pub fn release_mint(env: Env, new_admin: Address) {
        admin(&env).require_auth();
        let token: Address = env.storage().instance().get(&Key::Token).unwrap();
        StellarAssetClient::new(&env, &token).set_admin(&new_admin);
    }

    /// Everything about the contract, for the stats panel.
    pub fn status(env: Env) -> Status {
        let s = env.storage().instance();
        let today = env.ledger().timestamp() / DAY;
        let day: u64 = s.get(&Key::Day).unwrap();
        let minted: i128 = if day == today { s.get(&Key::MintedToday).unwrap() } else { 0 };
        Status {
            admin: s.get(&Key::Admin).unwrap(),
            token: s.get(&Key::Token).unwrap(),
            distribution: s.get(&Key::Distribution).unwrap(),
            limits: s.get(&Key::Limits).unwrap(),
            paused: s.get(&Key::Paused).unwrap(),
            day: today,
            minted_today: minted,
        }
    }
}

#[cfg(test)]
mod test;
