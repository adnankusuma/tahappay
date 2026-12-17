# TahapPay

Milestone escrow for freelance work, built on Stellar.

Indonesian freelancers get paid by clients abroad all the time, and the
trust problem is always the same: the client does not want to pay before
the work exists, the freelancer does not want to work before the money
exists. TahapPay puts the money in a Soroban contract up front, split
into milestones, and then takes both sides' excuses away.

## How a job runs

1. The payer deploys one contract for the job: who pays, who works,
   which token, how much each milestone is worth, how long the review
   window lasts, and the job deadline.
2. The payer funds the full amount. From here the freelancer can see
   the money sitting in the contract before writing a single line.
3. The freelancer delivers a milestone and anchors the hash of the
   work on-chain (the SHA-256 of a zip, a git commit, whatever the two
   sides agreed on). The hash starts the review window.
4. The payer approves and the milestone pays out immediately. Or the
   payer says nothing, the window runs out, and the freelancer claims
   it without the payer. Silence can no longer be used to stall a
   payment.
5. If the payer disputes inside the window, that milestone freezes.
   It only moves when both sides sign the same split, so neither side
   can take the money alone.
6. Milestones that were never submitted go back to the payer after the
   job deadline. Submitted work is never clawed back that way.

Every step emits an event, so the full history of a job — funded,
submitted, disputed, released — can be rebuilt from the ledger. No
server, no indexer, no account with us.

## Why this shape

Freelance platforms already solve this, but they take a cut, hold the
money in their own accounts, and can freeze a freelancer out with no
recourse. TahapPay keeps the two parts that matter — money locked
before work starts, and a deadline after which silence means yes — and
drops the platform in the middle. Stellar fits because fees are a
fraction of a cent, settlement takes seconds, and the token can be XLM
or any Stellar asset the two sides already use.

## Run the tests

```bash
cargo test
```

Twelve tests cover the happy path, the silent-payer claim at the exact
second the window ends, disputes, split rounding (dust goes to the
payer and the two payouts always add up to the milestone), reclaiming
unsubmitted milestones, out-of-order submissions, double funding,
double release, and constructor validation.

## Run it on testnet

Build the contract, install the one JavaScript dependency, and run
the demo. It creates two throwaway testnet accounts, funds them from
friendbot, deploys the contract with the native XLM token, funds two
milestones, submits a proof hash, approves the first milestone,
disputes the second, and settles it with a 60/40 split signed by both
sides. Every transaction hash is printed so each step can be checked
on a testnet explorer.

```bash
stellar contract build
npm install
node scripts/demo.mjs
```

A run from 18 December 2026, if you would rather inspect than deploy:

- Contract: `CB5VNFNLX5DAAQSXD5WKFXWARBQHCY7LBMNTI3OEMH6Y7S7ZERDDCQQC`
- Deploy: `ee9a3a5a0295eb58a7f652e77a632d398ad9c320b3e692262fbab5f36427dc86`
- Fund: `7b09ea008a1d92ec8c9d5410a1e7dca8c09d3fa1dd8868ab346fe121ba589e0c`
- Submit milestone 1: `4cf965907a7ad44b74b19407c387d06d1ec046d534cf528208d7db945ce67a8f`
- Approve milestone 1: `14bffc4cbc2fcc3423ddcf17d3259c95b8442a5c1b27c05a601a7e395daee0ef`
- Submit milestone 2: `4638f07fc529240ef7dfbb09b71f8ce87004a4f8fb2a22ac04c04e9edeab9ba5`
- Dispute milestone 2: `b6d2ba2d53d1e40e8594aed199d6298a65f3bd113a8a890c7d04546af8b10877`
- Resolve 60/40: `cf139a9a48935496df9f1de1c3386977cd293168d41a72f2bff3144409364332`

Milestone 1 ended Released, milestone 2 ended Resolved, and the
contract balance went back to zero.

## Read a job from the browser

`web/index.html` is a single static page. Paste a contract id and it
reads the job straight from Soroban RPC and renders the milestone
states and proof hashes. No build step:

```bash
python3 -m http.server --directory web 8000
```

## Contract interface

| Function | Who signs | What it does |
| --- | --- | --- |
| `__constructor` | deployer | Creates the job with its milestones, review window and deadline |
| `fund` | payer | Moves the full amount into the contract, once |
| `submit_proof` | freelancer | Anchors the work hash, starts the review window |
| `approve` | payer | Releases a submitted milestone now |
| `claim_after_window` | freelancer | Releases a submitted milestone after the window |
| `dispute` | payer | Freezes a submitted milestone inside the window |
| `resolve` | payer and freelancer | Settles a dispute with an agreed split in basis points |
| `reclaim_unsubmitted` | payer | Takes back never-submitted milestones after the deadline |
| `get_job` | anyone | Reads the whole job in one call |

## Honest limits

- This is a testnet build for Stellar Hacks: Full Orbit. It has not
  been audited, so do not put real money in it yet.
- A disputed milestone needs both sides to agree on a split. There is
  no third-party arbitrator in this version, which means a stubborn
  party can keep disputed money locked. That is deliberate for now:
  adding an arbitrator means deciding who gets to be one.
- The proof hash proves a specific file existed at a specific time.
  It does not prove the work is good. That judgement is what the
  review window is for.
- One contract per job. Deployment is cheap on Stellar, and it keeps
  every job's money and history isolated from every other job.

## Licence

MIT
