# TahapPay

Milestone escrow for freelance work, built on Stellar.

Indonesian freelancers get paid by clients abroad all the time, and the
trust problem is always the same: the client does not want to pay before
the work exists, the freelancer does not want to work before the money
exists. TahapPay puts the money in a Soroban contract up front, split
into milestones, and then takes both sides' excuses away.

## How a job runs

1. The payer deploys one contract for the job and signs the terms:
   who pays, who works, which token, how much each milestone is
   worth, how long the review window lasts, and the job deadline.
   The token has to be a contract that already exists.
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
   can take the money alone. A dispute does not stop the freelancer
   delivering later milestones before the deadline; delivery order
   is enforced, settlement can run in parallel, so the payer may
   face several review windows at once.
6. Milestones that were never submitted go back to the payer after the
   job deadline, or earlier if both sides sign a mutual cancel.
   Submitted work is never clawed back either way.

Every state change emits an event carrying the terms or the reason
— creation with both parties, token, amounts, window and deadline;
release marked as approval or as a silence claim; refunds and
cancels naming the milestone indexes. Together with the ledger
transactions, the full history of a job can be audited without a
server, an indexer, or an account with us.

## Why this shape

Freelance platforms already solve this, but they take a cut, hold the
money in their own accounts, and can freeze a freelancer out with no
recourse. TahapPay keeps the two parts that matter — money locked
before work starts, and a deadline after which silence means yes — and
drops the platform in the middle. Stellar fits because fees are a
fraction of a cent, settlement takes seconds, and the token can be XLM
or any Stellar asset the two sides already use.

## Run the tests

Prerequisites: Rust with the `wasm32v1-none` target, the Stellar
CLI, and Node 22.12 or newer for the JavaScript demo.

```bash
cargo test --locked
```

Twenty-five tests cover the happy path, the silent-payer claim at the exact
second the window ends, disputes, delivering a later milestone while
an earlier one is disputed, mutual cancel of pending milestones,
split rounding (dust goes to the payer, the two payouts always add
up to the milestone, and both split extremes settle), reclaiming
unsubmitted milestones while submitted ones survive, out-of-order
submissions, double funding, double release, constructor validation
including degenerate addresses, the payer signature, and a token
that does not exist, submission and funding at or after the
deadline, a zero proof hash, a disputed split on a near-maximum
amount, the same proof hash being rejected for a second milestone,
stray tokens being swept to an agreed recipient without touching
escrow, a payout that a fee-skimming token tries to short-change
reverting in full, and every mutating call failing without the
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
stellar contract build --locked
npm ci
node scripts/demo.mjs
```

There is also a shell version, `scripts/demo.sh`, for anyone who
prefers the Stellar CLI. It needs two funded testnet identities
named `payer` and `freelancer`:

```bash
stellar keys generate payer --network testnet --fund
stellar keys generate freelancer --network testnet --fund
bash scripts/demo.sh
```

A run from 18 December 2026, if you would rather inspect than deploy:

- Contract: `CCHFVJPFAT4AOGDV4P2M7N45TAIDNOS7IDTP2RT5I6E5YAJB5V7GSCQL`
- Deploy: `9f18dbd3ecae536a19b02c940f3dde6022f75c344e9540ce2d05a971057ac9e2`
- Fund: `e2ad6229cd2c22372f6e2a0a9125325ef4d3b213a0999edca5188780cd77fea1`
- Submit milestone 1: `1b72ddeeb9f16481a325938537e26ec499335c46f2f7a9fef4df976676518d29`
- Approve milestone 1: `ae90b4d8af2bf59a9b21e8acb2fafd32e957cdaec45ed8bae865eb7070106812`
- Submit milestone 2: `2148ecb7f1ea7535091cb8e73402f92b99efe37471851cea63741b256d462921`
- Dispute milestone 2: `1419b5e37654bc5e60e2974a3f8ed06df89bcd5373713ce4b669c81fca29b4de`
- Resolve 60/40: `c991a88d85cd5c660a534287daf682d7fdb1a8659775575e1d38b058c279c679`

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
| `__constructor` | payer | Creates the job with its milestones, review window and deadline |
| `fund` | payer | Moves the full amount into the contract, once |
| `submit_proof` | freelancer | Anchors the work hash, starts the review window |
| `approve` | payer | Releases a submitted milestone now |
| `claim_after_window` | freelancer | Releases a submitted milestone after the window |
| `dispute` | payer | Freezes a submitted milestone inside the window |
| `resolve` | payer and freelancer | Settles a dispute with an agreed split in basis points |
| `reclaim_unsubmitted` | payer | Takes back never-submitted milestones after the deadline |
| `cancel_pending` | payer and freelancer | Refunds never-submitted milestones early, by mutual agreement |
| `sweep_excess` | payer and freelancer | Sends tokens above what open milestones owe to an agreed recipient |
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
- The token is assumed to be a standard Stellar asset, and both
  sides pin its exact contract address before work starts. Funding
  checks the contract actually received the full amount, and every
  payout checks the exact amount left the contract and arrived, so
  a fee-skimming token reverts instead of leaving the escrow short
  or the freelancer underpaid. A token that lies about its own
  balances is outside that protection. A classic asset still needs
  the freelancer to hold a trustline before payouts can land, and
  an issuer with clawback or freeze powers keeps those powers over
  escrowed funds, so check who issues the token. The freelancer
  checks the token address and the funded flag before starting.
- The review window has a one hour floor because silence pays.
  Pick a window you would be happy to be paid by default under.
- Contract storage is topped up to 500,000 ledgers, roughly a
  month, on every change. A dispute left untouched longer than
  that can archive and need a restore before calls work again. The
  money is not lost, it is just asleep. Longer storage bumps would
  rent the contract code for months up front and make deployment
  far more expensive.
- A proof hash can only be used once per job, so the same delivery
  cannot be sold as two milestones in one job. Nothing stops the
  same hash appearing in a different job; that is a reputation
  problem, not a contract one. Tokens sent to the contract by
  mistake can be swept to a recipient both sides sign for, but only
  the amount above what open milestones still owe.
- One contract per job. Deployment is cheap on Stellar, and it keeps
  every job's money and history isolated from every other job.

## Licence

MIT
