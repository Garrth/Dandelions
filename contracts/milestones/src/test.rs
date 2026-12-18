extern crate std;

use super::*;
use soroban_sdk::{testutils::Address as _, token::StellarAssetClient, vec};

const P: i128 = 10_000_000;

struct Setup<'a> {
    env: Env,
    funder: Address,
    owner: Address,
    checkers: [Address; 3],
    token: TokenClient<'a>,
    c: MilestonesClient<'a>,
}

fn setup() -> Setup<'static> {
    let env = Env::default();
    env.mock_all_auths();
    let issuer = Address::generate(&env);
    let funder = Address::generate(&env);
    let owner = Address::generate(&env);
    let checkers = [Address::generate(&env), Address::generate(&env), Address::generate(&env)];
    let token_id = env.register_stellar_asset_contract_v2(issuer).address();
    StellarAssetClient::new(&env, &token_id).mint(&funder, &(10_000 * P));
    let id = env.register(Milestones, ());
    Setup {
        token: TokenClient::new(&env, &token_id),
        c: MilestonesClient::new(&env, &id),
        env,
        funder,
        owner,
        checkers,
    }
}

fn make(s: &Setup) -> u64 {
    let ck = vec![&s.env, s.checkers[0].clone(), s.checkers[1].clone(), s.checkers[2].clone()];
    s.c.create(
        &s.funder,
        &s.owner,
        &s.token.address,
        &vec![&s.env, 1_000 * P, 2_000 * P],
        &ck,
        &2,
    )
}

#[test]
fn locks_then_pays_each_milestone_after_two_of_three() {
    let s = setup();
    let id = make(&s);
    assert_eq!(s.token.balance(&s.funder), 7_000 * P);
    assert_eq!(s.c.locked(&id), 3_000 * P);

    assert!(!s.c.approve(&id, &0, &s.checkers[0]));
    assert_eq!(s.token.balance(&s.owner), 0);
    assert!(s.c.approve(&id, &0, &s.checkers[2]));
    assert_eq!(s.token.balance(&s.owner), 1_000 * P);

    assert!(!s.c.approve(&id, &1, &s.checkers[1]));
    assert!(s.c.approve(&id, &1, &s.checkers[0]));
    assert_eq!(s.token.balance(&s.owner), 3_000 * P);
    assert_eq!(s.c.locked(&id), 0);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn same_checker_cannot_approve_twice() {
    let s = setup();
    let id = make(&s);
    s.c.approve(&id, &0, &s.checkers[0]);
    s.c.approve(&id, &0, &s.checkers[0]);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn outsiders_cannot_approve() {
    let s = setup();
    let id = make(&s);
    let stranger = Address::generate(&s.env);
    s.c.approve(&id, &0, &stranger);
}

#[test]
#[should_panic(expected = "Error(Contract, #5)")]
fn milestones_go_in_order() {
    let s = setup();
    let id = make(&s);
    s.c.approve(&id, &1, &s.checkers[0]);
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn owner_cannot_be_a_checker() {
    let s = setup();
    let ck = vec![&s.env, s.owner.clone(), s.checkers[1].clone()];
    s.c.create(&s.funder, &s.owner, &s.token.address, &vec![&s.env, 10 * P], &ck, &1);
}

#[test]
fn cancel_returns_only_unpaid_points() {
    let s = setup();
    let id = make(&s);
    s.c.approve(&id, &0, &s.checkers[0]);
    s.c.approve(&id, &0, &s.checkers[1]);
    assert_eq!(s.c.cancel(&id), 2_000 * P);
    assert_eq!(s.token.balance(&s.funder), 9_000 * P);
    assert_eq!(s.token.balance(&s.owner), 1_000 * P);
    assert_eq!(s.c.locked(&id), 0);
}

#[test]
#[should_panic(expected = "Error(Contract, #6)")]
fn no_approvals_after_cancel() {
    let s = setup();
    let id = make(&s);
    s.c.cancel(&id);
    s.c.approve(&id, &0, &s.checkers[0]);
}
