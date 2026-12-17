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

Sixteen tests cover the happy path, the silent-payer claim at the exact
second the window ends, disputes, split rounding (dust goes to the
payer and the two payouts always add up to the milestone), reclaiming
unsubmitted milestones, out-of-order submissions, double funding,
double release, constructor validation, submission and funding at
or after the deadline, a zero proof hash, a disputed split on a
near-maximum amount, and every mutating call failing without the
right signature.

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

- Contract: `CB5LG6OA2YA7NLXNHFWIV5UUDLT3TUD2D7KDTXBRWXTP6KP4EP6OEXWE`
- Deploy: `99af32005f156f46ae3653bc27cdb29234416ba7978c373e8a11d107f802020a`
- Fund: `2eb89b2d732fdc92f27d68dd0f032796a4eca6fab6bf81f414ec9000808640f4`
- Submit milestone 1: `a12e5d913cad891f29d90c342668ac0f4fc7523d94730db5238228089092928a`
- Approve milestone 1: `b20ab1df12148868bddde0d8128460f9abe058d8c7a64de17bdf5ab82b2bcd25`
- Submit milestone 2: `ecbf5175b1336a74f029bbbb6041c33f77533847d81e99b08639b7b739b5d0ea`
- Dispute milestone 2: `9b8e7d841fcad9b82579850bb6cc0c592649f3c7d8284b71753da393b0f8ca21`
- Resolve 60/40: `b3f8a49e9d323391ba8764f36564a45cd9ad65815a1850eef3925ef2934ba238`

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
- The token is assumed to be a standard Stellar asset. Funding
  checks the contract actually received the full amount, so a
  fee-on-transfer token is rejected instead of leaving the escrow
  short. A classic asset still needs the freelancer to hold a
  trustline before payouts can land.
- The review window has a one hour floor because silence pays.
  Pick a window you would be happy to be paid by default under.
- Contract storage is extended on every change, but a dispute left
  untouched for months can still archive and need a restore before
  calls work again. The money is not lost, it is just asleep.
- One contract per job. Deployment is cheap on Stellar, and it keeps
  every job's money and history isolated from every other job.

## Licence

MIT
