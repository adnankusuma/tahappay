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
   worth, how long the review window lasts, the job deadline, and
   the fund-by time after which funding is no longer accepted.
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
— creation with both parties, token, amounts, window, deadline
and fund-by time;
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

Prerequisites, with the versions the recorded demo ran on: Rust
1.100.1 with the `wasm32v1-none` target (`rustup target add
wasm32v1-none`), Stellar CLI 30.1.0, Node 22.12 to 22.x or 24
or newer for the JavaScript demo, Python 3 for the web page
server, and bash for the shell demo. Dependency versions are locked in `Cargo.lock` and
`package-lock.json`; the commands below use `--locked` and
`npm ci` so they do not drift.

```bash
cargo test --locked
```

Thirty-one tests cover the happy path, the silent-payer claim at the exact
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
escrow, a fee-skimming stray token rescued under a signed minimum
credit, cancel and sweep reverting when the signed amount no longer
matches the state, dispute-all freezing every open window at once,
funding after the agreed fund-by time, one of two signatures not
enough for a both-sides call including both sweeps, a payout that a
fee-skimming token tries to short-change reverting in full, and
every mutating call failing without the right signature.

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

- Contract: `CAKECUZ3EP5OHLDU5MIUYCG6COWWGYCZCGDKUPDJI67GNXTSS2HTN42V`
- Deploy: `f3ca66261606212878c79de314642532a8724dbaaaf398e2ffc5242d271093ef`
- Fund: `a4ef8540e9fe0f23437da8e3a9bf594848f16ca4753f092b4fedfc189b804d33`
- Submit milestone 1: `fba8a4aa7e8d14951fb9fbcb5bf4d03345e9a4fbbde710bb75b6b0773d64bb31`
- Approve milestone 1: `f733674687345a88fdf5dac5236c8552f0a0f562e17560fb4dc49082a7b4a01d`
- Submit milestone 2: `45491682b5d8156d79bf22f20511e8967abf62702e5b514c9998874534e06b1a`
- Dispute milestone 2: `40ce4307c7d2eb6303a44ea4162ecdad429632d84211388b72ec10686758a3f4`
- Resolve 60/40: `1e6bfa91bd247513cfa55c4d4d0aeeccd85eba5c2f5dce3210a56d9af3e05823`

Contract wasm hash: `8a8c6a0cdeb282864747287fd3345eabfacae6193f93791a20ad74aec65a3f66`. The web page refuses to
render a job whose contract code does not match this hash.

Milestone 1 ended Released, milestone 2 ended Resolved, and the
contract balance went back to zero.

## Read a job from the browser

`web/index.html` is a static page with the Stellar SDK bundled in
`web/vendor/`, so it loads nothing from a CDN. Paste a contract id
and it checks the contract code against the published wasm hash,
reads the job and the token balance from Soroban RPC, and renders
the milestone states and full proof hashes. The bundled file is
`dist/stellar-sdk.min.js` from `@stellar/stellar-sdk` 17.5.0, the
version locked in `package-lock.json`, copied byte for byte. Its
SHA-256 is
`22e181ee26d454b446b6ce1906842d007d59a3747d9e6a87109c45749eb367d7`,
and CI compares it against the installed package on every run. The
SDK is Apache-2.0 licensed; the licence text sits next to the
bundle in `web/vendor/LICENSE-stellar-sdk`. No build step:

```bash
python3 -m http.server --directory web 8000
```

## Contract interface

| Function | Who signs | What it does |
| --- | --- | --- |
| `__constructor` | payer | Creates the job with the parties, token, milestones, review window, deadline and fund-by time |
| `fund` | payer | Moves the full amount into the contract, once |
| `submit_proof` | freelancer | Anchors the work hash, starts the review window |
| `approve` | payer | Releases a submitted milestone now |
| `claim_after_window` | freelancer | Releases a submitted milestone after the window |
| `dispute` | payer | Freezes a submitted milestone inside the window |
| `dispute_all` | payer | Freezes every submitted milestone still inside its window |
| `resolve` | payer and freelancer | Settles a dispute with an agreed split in basis points |
| `reclaim_unsubmitted` | payer | Takes back never-submitted milestones after the deadline |
| `cancel_pending` | payer and freelancer | Refunds never-submitted milestones early, by mutual agreement on the exact amount |
| `sweep_excess` | payer and freelancer | Sends an agreed exact amount above what open milestones owe to an agreed recipient |
| `sweep_token` | payer and freelancer | Rescues a different asset sent to the contract by mistake, with a signed minimum the recipient must receive |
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
- Contract storage is topped up toward 700,000 ledgers on every
  change, leaving at least about 650,000 ledgers, roughly five
  weeks, after the last change. That covers even the longest
  review window. A dispute left untouched longer than that can
  archive and need a restore before calls work again. The money is
  not lost, it is just asleep. Longer storage bumps would rent the
  contract code for months up front and make deployment far more
  expensive.
- Job limits: 1 to 10 milestones, review window between one hour
  and thirty days, deadline at most five years out, funding only
  until the agreed fund-by time. The freelancer does not sign the
  terms at creation; submitting the first proof is their consent,
  after checking the token address and the funded flag. Reading a
  job needs a Stellar RPC endpoint, and old events eventually age
  out of RPC retention, so a full audit of an old job needs ledger
  archive data.
- A proof hash can only be used once per job, so the same delivery
  cannot be sold as two milestones in one job. Nothing stops the
  same hash appearing in a different job; that is a reputation
  problem, not a contract one. Tokens sent to the contract by
  mistake can be swept to a recipient both sides sign for, but only
  the amount above what open milestones still owe. A different
  asset sent by mistake can be swept the same way. Both sides sign
  the exact amount and the least the recipient must receive, so a
  stray token that skims a transfer fee can still be rescued under
  a lower signed floor while the debit stays exact.
- One contract per job. Deployment is cheap on Stellar, and it keeps
  every job's money and history isolated from every other job.

## Licence

MIT
