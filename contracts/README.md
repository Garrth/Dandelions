# Dandelions points contracts (testnet experiments)

**Testnet only.** Nothing here is meant for mainnet until counsel has reviewed
how points go live.

Two Soroban smart contracts for the DANDELION points token on Stellar:

| Contract | What it does |
|---|---|
| `refill/` | Keeps the distribution account topped up. Below `min`, it mints up to `max` minus 5%, never more than `daily_cap` a day. Anyone can call `refill`; the rules decide the amount. |
| `milestones/` | Locks a project's points up front, split into milestones. Each milestone is paid to the project owner once enough of the project's checkers approve it. |

## Who controls what

- The **issuer** account is a 2-of-3 multisig (signers A, B, C; its own key has weight 0).
- The refill contract's **admin is the issuer account**, so changing limits, pausing,
  or handing back the mint right needs 2 of the 3 signers.
- The refill contract can only mint because the issuer made it the admin of the
  DANDELION Stellar Asset Contract. `release_mint` gives that right back.
- No AI can sign for any of these accounts. Rai may recommend limits; people sign.

## Build and test

Needs Rust and the `stellar` CLI (v30 or newer).

```
cd contracts
cargo test
stellar contract build
```

## Testnet setup used (Dec 2026)

| Role | Address |
|---|---|
| Issuer (2-of-3 multisig) | `GBVXDO2ETBZCR5FCJPC5IBI3SKTU5GJGVFPOANSWLV6PLGACHTK5TAZZ` |
| Distribution | `GCMESAMYP2SMRJLU344REOQ5PRR3BZTGMHPU24LE3C6QKVJ33GW3BLRT` |
| Member (test) | `GDR3J5VBAC2DOCL3FEUBVIJAC5I73EQE5K2ORWEO24VQLQMMQ3M53NMU` |
| Asset | `DANDELION` (alphanumeric 12) issued by the issuer above |

Testnet is reset every few months; these addresses will disappear then.

## Not done yet

- Burning points above `max` (needs the distribution account to sign, so it is a
  separate step, not part of `refill`).
- Cancelling a milestone project currently needs only the funder. It should also
  need checkers or a vote.
- Random picking of checkers and signers from the approved list.
- An outside security audit before anything holds real value.
