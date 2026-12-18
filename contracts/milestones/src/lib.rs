//! Dandelions milestone payments contract (TESTNET EXPERIMENT).
//!
//! A funder (normally the distribution account) locks a project's points in
//! this contract up front, split into milestones. Each milestone is paid to the
//! project owner automatically once enough of the project's checkers approve it.
//!
//! - Nobody, including the funder, can take locked points for themselves.
//! - A checker can approve each milestone once. Checkers can't be the owner.
//! - Milestones are paid in order: approving #2 before #1 is paid is refused.
//! - The funder can cancel a project; only the unpaid points go back to it.
//!   (Later this should need checkers or a vote too, not the funder alone.)
//!
//! Checker approval uses `require_auth`, so a checker can be a plain account,
//! a multisig account, or a passkey smart wallet.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token::TokenClient, Address, Env, Vec,
};

const TTL_THRESHOLD: u32 = 500_000;
const TTL_EXTEND: u32 = 6_000_000;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Project {
    pub funder: Address,
    pub owner: Address,
    pub token: Address,
    /// Amount for each milestone, in order.
    pub milestones: Vec<i128>,
    pub checkers: Vec<Address>,
    /// How many checker approvals release a milestone.
    pub needed: u32,
    /// How many milestones have been paid so far.
    pub paid: u32,
    /// Approvals for the next unpaid milestone.
    pub approvals: Vec<Address>,
    pub cancelled: bool,
}

#[contracttype]
enum Key {
    NextId,
    Project(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    BadProject = 1,
    NotFound = 2,
    NotAChecker = 3,
    AlreadyApproved = 4,
    WrongMilestone = 5,
    Finished = 6,
}

#[contractevent(topics = ["created"], data_format = "single-value")]
pub struct Created {
    #[topic]
    pub id: u64,
    pub total: i128,
}

#[contractevent(topics = ["approved"], data_format = "vec")]
pub struct Approved {
    #[topic]
    pub id: u64,
    pub milestone: u32,
    pub checker: Address,
}

#[contractevent(topics = ["paid"], data_format = "vec")]
pub struct Paid {
    #[topic]
    pub id: u64,
    pub milestone: u32,
    pub amount: i128,
}

#[contractevent(topics = ["cancelled"], data_format = "single-value")]
pub struct Cancelled {
    #[topic]
    pub id: u64,
    pub refunded: i128,
}

#[contract]
pub struct Milestones;

fn load(env: &Env, id: u64) -> Project {
    let key = Key::Project(id);
    let p: Project = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| panic_with_error!(env, Error::NotFound));
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    p
}

fn save(env: &Env, id: u64, p: &Project) {
    let key = Key::Project(id);
    env.storage().persistent().set(&key, p);
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

fn unpaid(p: &Project) -> i128 {
    let mut sum = 0;
    for i in p.paid..p.milestones.len() {
        sum += p.milestones.get_unchecked(i);
    }
    sum
}

#[contractimpl]
impl Milestones {
    /// Lock the whole project budget in this contract. Needs the funder's signature(s).
    pub fn create(
        env: Env,
        funder: Address,
        owner: Address,
        token: Address,
        milestones: Vec<i128>,
        checkers: Vec<Address>,
        needed: u32,
    ) -> u64 {
        funder.require_auth();
        if milestones.is_empty()
            || needed == 0
            || needed > checkers.len()
            || checkers.contains(&owner)
        {
            panic_with_error!(&env, Error::BadProject);
        }
        // no duplicate checkers
        for i in 0..checkers.len() {
            for j in (i + 1)..checkers.len() {
                if checkers.get_unchecked(i) == checkers.get_unchecked(j) {
                    panic_with_error!(&env, Error::BadProject);
                }
            }
        }
        let mut total: i128 = 0;
        for m in milestones.iter() {
            if m <= 0 {
                panic_with_error!(&env, Error::BadProject);
            }
            total += m;
        }

        TokenClient::new(&env, &token).transfer(&funder, &env.current_contract_address(), &total);

        let id: u64 = env.storage().instance().get(&Key::NextId).unwrap_or(0);
        env.storage().instance().set(&Key::NextId, &(id + 1));
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
        let p = Project {
            funder,
            owner,
            token,
            milestones,
            checkers,
            needed,
            paid: 0,
            approvals: Vec::new(&env),
            cancelled: false,
        };
        save(&env, id, &p);
        Created { id, total }.publish(&env);
        id
    }

    /// A checker signs off on a milestone. When enough have, the owner is paid.
    /// `milestone` must be the next unpaid one (0 is the first).
    /// Returns true if this approval released the payment.
    pub fn approve(env: Env, id: u64, milestone: u32, checker: Address) -> bool {
        checker.require_auth();
        let mut p = load(&env, id);
        if p.cancelled || p.paid >= p.milestones.len() {
            panic_with_error!(&env, Error::Finished);
        }
        if milestone != p.paid {
            panic_with_error!(&env, Error::WrongMilestone);
        }
        if !p.checkers.contains(&checker) {
            panic_with_error!(&env, Error::NotAChecker);
        }
        if p.approvals.contains(&checker) {
            panic_with_error!(&env, Error::AlreadyApproved);
        }
        p.approvals.push_back(checker.clone());
        Approved { id, milestone, checker }.publish(&env);

        let released = p.approvals.len() >= p.needed;
        if released {
            let amount = p.milestones.get_unchecked(milestone);
            TokenClient::new(&env, &p.token).transfer(
                &env.current_contract_address(),
                &p.owner,
                &amount,
            );
            p.paid += 1;
            p.approvals = Vec::new(&env);
            Paid { id, milestone, amount }.publish(&env);
        }
        save(&env, id, &p);
        released
    }

    /// Stop the project and send the unpaid points back to the funder.
    pub fn cancel(env: Env, id: u64) -> i128 {
        let mut p = load(&env, id);
        p.funder.require_auth();
        if p.cancelled || p.paid >= p.milestones.len() {
            panic_with_error!(&env, Error::Finished);
        }
        let refund = unpaid(&p);
        TokenClient::new(&env, &p.token).transfer(&env.current_contract_address(), &p.funder, &refund);
        p.cancelled = true;
        save(&env, id, &p);
        Cancelled { id, refunded: refund }.publish(&env);
        refund
    }

    pub fn project(env: Env, id: u64) -> Project {
        load(&env, id)
    }

    /// Points still locked for this project.
    pub fn locked(env: Env, id: u64) -> i128 {
        let p = load(&env, id);
        if p.cancelled { 0 } else { unpaid(&p) }
    }
}

#[cfg(test)]
mod test;
