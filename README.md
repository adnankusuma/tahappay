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

Nineteen tests cover the happy path, the silent-payer claim at the exact
second the window ends, disputes, split rounding (dust goes to the
payer and the two payouts always add up to the milestone), reclaiming
unsubmitted milestones, out-of-order submissions, double funding,
double release, constructor validation including degenerate addresses, submission and funding at
or after the deadline, a zero proof hash, a disputed split on a
near-maximum amount, the same proof hash being rejected for a second
milestone, stray tokens being swept without touching escrow, and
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
stellar contract build
npm ci
node scripts/demo.mjs
```

A run from 18 December 2026, if you would rather inspect than deploy:

- Contract: `CDLGH2G2CFIEVTANOUNSJ7PHKS7P7QNURPM25WZC5TQLQ3STGMTOGSYK`
- Deploy: `59397c8f4fa15f114010a4bf9852f00468e9edfadef5c49b71e73454c93d3c51`
- Fund: `648d9786dadcf1979b3bbec76aa73addab702233102c8e272abf81bae3697f26`
- Submit milestone 1: `8544e70a7d9f14e503511ec489cec8d349b6c3998e48fcaf07e79b8da9609139`
- Approve milestone 1: `cb58bc30e8a1f37216457c7cc29734ce1920167945878383dbebf004ba9fc0f5`
- Submit milestone 2: `6a9482749b342b0f09ad62ccb91b93ea1aa49cd260219ffdef0d583bc3d72c0b`
- Dispute milestone 2: `56d5dc865f8e7bb07d2422ff9905375fb99c86ecbb3472792eb15045c33d8448`
- Resolve 60/40: `6172f4db346f914b6af4e7aa6bfc2951e013bf19f84120166d1894acf41b15c2`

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
| `sweep_excess` | payer | Takes back tokens sent to the contract by mistake, above what open milestones owe |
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
- Contract storage is extended on every change, about a month at a
  time, but a dispute left untouched longer than that can archive
  and need a restore before calls work again. The money is not lost,
  it is just asleep. Longer storage bumps would rent the contract
  code for months up front and make deployment far more expensive.
- A proof hash can only be used once per job, so the same delivery
  cannot be sold as two milestones. Tokens sent to the contract by
  mistake can be swept back by the payer, but only the amount above
  what open milestones still owe.
- One contract per job. Deployment is cheap on Stellar, and it keeps
  every job's money and history isolated from every other job.

## Licence

MIT
