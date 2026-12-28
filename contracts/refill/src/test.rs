extern crate std;

use super::*;
use soroban_sdk::testutils::{Address as _, Ledger};

const P: i128 = 10_000_000; // one point, in stroops

struct Setup<'a> {
    env: Env,
    issuer: Address,
    dist: Address,
    token: TokenClient<'a>,
    sac: StellarAssetClient<'a>,
    refill: RefillClient<'a>,
}

fn setup() -> Setup<'static> {
    let env = Env::default();
    env.mock_all_auths();
    let issuer = Address::generate(&env);
    let dist = Address::generate(&env);
    let asset = env.register_stellar_asset_contract_v2(issuer.clone());
    let token_id = asset.address();
    let limits = Limits { min: 100_000 * P, max: 1_000_000 * P, daily_cap: 500_000 * P };
    let id = env.register(Refill, (issuer.clone(), token_id.clone(), dist.clone(), limits));
    let sac = StellarAssetClient::new(&env, &token_id);
    sac.set_admin(&id);
    Setup {
        token: TokenClient::new(&env, &token_id),
        sac,
        refill: RefillClient::new(&env, &id),
        env,
        issuer,
        dist,
    }
}

#[test]
fn does_nothing_above_min() {
    let s = setup();
    s.sac.mint(&s.dist, &(200_000 * P));
    assert_eq!(s.refill.refill(), 0);
    assert_eq!(s.token.balance(&s.dist), 200_000 * P);
}

#[test]
fn tops_up_to_max_minus_5_percent_within_daily_cap() {
    let s = setup();
    s.sac.mint(&s.dist, &(600_000 * P));
    // above min: nothing
    assert_eq!(s.refill.refill(), 0);
    // spend down below min (simulate payments out)
    let other = Address::generate(&s.env);
    s.token.transfer(&s.dist, &other, &(550_000 * P));
    assert_eq!(s.token.balance(&s.dist), 50_000 * P);
    // target is 950,000; need 900,000 but cap is 500,000
    assert_eq!(s.refill.refill(), 500_000 * P);
    assert_eq!(s.token.balance(&s.dist), 550_000 * P);
    // cap used up today
    s.token.transfer(&s.dist, &other, &(500_000 * P));
    assert_eq!(s.refill.refill(), 0);
    // next day the cap resets
    s.env.ledger().with_mut(|l| l.timestamp += DAY);
    assert_eq!(s.refill.refill(), 500_000 * P);
    assert_eq!(s.refill.status().minted_today, 500_000 * P);
}

#[test]
fn big_gap_is_capped() {
    let s = setup();
    s.sac.mint(&s.dist, &(99_000 * P));
    // needs 851,000 to reach 950,000, but the daily cap is 500,000
    assert_eq!(s.refill.refill(), 500_000 * P);
    assert_eq!(s.token.balance(&s.dist), 599_000 * P);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn paused_refuses() {
    let s = setup();
    s.refill.set_paused(&true);
    s.refill.refill();
}

#[test]
fn admin_calls_need_the_issuer() {
    let s = setup();
    let l = Limits { min: 10 * P, max: 100 * P, daily_cap: 50 * P };
    s.refill.set_limits(&l);
    assert_eq!(
        s.env.auths()[0].0,
        s.issuer,
        "set_limits must be authorized by the issuer"
    );
    assert_eq!(s.refill.status().limits, l);
}

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn rejects_min_above_target() {
    let s = setup();
    s.refill.set_limits(&Limits { min: 96 * P, max: 100 * P, daily_cap: 50 * P });
}

#[test]
fn release_mint_hands_rights_back() {
    let s = setup();
    s.refill.release_mint(&s.issuer);
    assert_eq!(s.sac.admin(), s.issuer);
}

#[test]
fn small_gap_mints_only_what_is_needed() {
    let s = setup();
    s.refill.set_limits(&Limits { min: 900_000 * P, max: 1_000_000 * P, daily_cap: 500_000 * P });
    s.sac.mint(&s.dist, &(899_000 * P));
    assert_eq!(s.refill.refill(), 51_000 * P);
    assert_eq!(s.token.balance(&s.dist), 950_000 * P);
}
