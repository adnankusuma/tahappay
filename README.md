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
4. The payer approves and the milestone pays out immediately. The
   approval names the proof hash being approved, so a signature
   collected against one delivery cannot release a different one.
   Or the payer says nothing, the window runs out, and the
   freelancer claims it without the payer. Silence can no longer
   be used to stall a payment.
5. If the payer disputes inside the window, naming the proof hash
   being disputed, that milestone freezes. Disputing every open
   window at once names how many milestones the batch covers, and
   the call reverts if that count no longer matches.
   It only moves when both sides sign the same split, so neither side
   can take the money alone. A dispute does not stop the freelancer
   delivering later milestones before the deadline; delivery order
   is enforced, settlement can run in parallel, so the payer may
   face several review windows at once.
6. Milestones that were never submitted go back to the payer after the
   job deadline, or earlier if both sides sign a mutual cancel.
   Both calls name the exact refund, and revert if the refund that
   would execute is not the one that was signed.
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
or newer for the JavaScript demo, Python 3 for the shell demo
and the web page server, and bash for the shell demo. Dependency versions are locked in `Cargo.lock` and
`package-lock.json`; the commands below use `--locked` and
`npm ci` so they do not drift.

```bash
cargo test --locked
```

Thirty-five tests cover the happy path, the silent-payer claim at the exact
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
matches the state, approval and dispute reverting on a proof hash
that is not the submitted one, reclaim reverting on a signed
refund that no longer matches, dispute-all freezing every open
window at once and reverting when the signed count no longer
matches,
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

The JavaScript demo refuses some environment settings rather than
run under them. It will not run with `NODE_EXTRA_CA_CERTS` set, or
with `NODE_TLS_REJECT_UNAUTHORIZED` set to `0`, because a planted
CA bundle or switched-off certificate checking would let whoever
sits on the connection answer for both the RPC and Horizon and
defeat the cross-checks between them. Proxy variables are allowed
in general: for the https services the demo talks to, a proxy only
opens a CONNECT tunnel and the TLS session runs end to end through
it, so the proxy cannot read or forge the answers. The exception
is a plaintext local `RPC_URL` over http, where a proxy could
answer in place of the local server; with a local http RPC the
demo refuses to run while any of `http_proxy`, `https_proxy`,
`all_proxy`, `HTTP_PROXY`, `HTTPS_PROXY`, or `ALL_PROXY` is set.

There is also a shell version, `scripts/demo.sh`, for anyone who
prefers the Stellar CLI. It needs Python 3 and two funded testnet
identities named `payer` and `freelancer`:

```bash
stellar keys generate payer --network testnet --fund
stellar keys generate freelancer --network testnet --fund
bash scripts/demo.sh
```

The shell demo needs Stellar CLI 30.1.0, the version the recorded
run used, and Python 3, which it uses to read the passwd entry and
to check the job terms the CLI returns. Generate the identities
from a normal shell, with no `XDG_CONFIG_HOME` set, so they land
in `.config/stellar` under your account home directory; that is
where the script reads them from, by an explicit config directory
taken from the passwd entry. The script clears its environment
before it does anything else: `CDPATH`, every `STELLAR_`,
`CARGO_`, and `RUST` variable by prefix (which covers
`RUSTFLAGS`, `RUST_LOG`, the rustc wrappers, and the cargo and
rustup home and toolchain pointers), the `XDG_` directory
variables, `SSL_CERT_FILE` and `SSL_CERT_DIR`, and the toolchain
pointers a build script might call, `CC`, `CXX`, `CPP`, `AS`,
`AR`, `LD`, `RANLIB`, `STRIP`, `NM`, `OBJCOPY`, and `OBJDUMP`,
including their host, target, and for-build spellings. It refuses
to run, rather than guess, when a `.env` file sits in the repo
root or any directory above it, when a `.stellar` entry or a
`.cargo/config` or `.cargo/config.toml` sits in the repo root,
when the passwd entry cannot be read, when `HOME` differs from
the home directory in the passwd entry, because cargo, rustup,
and the CLI cache still follow `HOME` even with the identities
pinned, when the payer and freelancer identities resolve to the
same account, or when the built wasm hash does not match the
published pin.

A run from 18 December 2026, if you would rather inspect than deploy:

- Contract: `CDX224GAEYUB5HKL25LASMUVU7VRUURS3ORE6PTHFN7PZZTFV4ICM6WN`
- Deploy: `0e8a09caffec67b3a98438cbc1ba144231c78554129903db432804158dc50a8e`
- Fund: `95e7f09f9eab9915075bfd90d07dce4aaaf07b002c49c88d4df95cab0e66037c`
- Submit milestone 1: `a7e5977d0e91aabb9065b9c5831bbfa104655848f36c8849d142deb1bdbb9a0a`
- Approve milestone 1: `69245dcc7b4a98c54ccc955930ca428da15562a311b87eef0a836812286da0e5`
- Submit milestone 2: `ea830fff93790be5e4426713979a81cba5e87411befc7e6454bc84415c3fd53c`
- Dispute milestone 2: `b0108e5897088c40a155037f172f243ef8889eea9c333e21a430da4f845fede5`
- Resolve 60/40: `7c5537098d62cc84ce7c06c3186ec63969f509fa43492f253bf5ba4dfed3463c`

Contract wasm hash: `552335ee1d7fcfc237d16bc2cf947fe2ca9395e788460e0c2765e45d04498f66`. The web page refuses to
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
| `approve(index, proof_hash)` | payer | Releases a submitted milestone now, bound to the submitted proof hash |
| `claim_after_window` | freelancer | Releases a submitted milestone after the window |
| `dispute(index, proof_hash)` | payer | Freezes a submitted milestone inside the window, bound to the submitted proof hash |
| `dispute_all(expected_count)` | payer | Freezes every submitted milestone still inside its window, bound to the signed count |
| `resolve` | payer and freelancer | Settles a dispute with an agreed split in basis points |
| `reclaim_unsubmitted(expected_refund)` | payer | Takes back never-submitted milestones after the deadline, bound to the signed refund amount |
| `cancel_pending(expected_refund)` | payer and freelancer | Refunds never-submitted milestones early, by mutual agreement on the exact amount |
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
  review window. Any job left untouched longer than that, disputed
  or not, can archive and need a restore before calls work again. The money is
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
- The shell demo's final checks trust the single hardcoded RPC it
  talks to; unlike the JavaScript demo, it does not cross-check
  them against Horizon.
- The shell demo trusts `PATH` and the shell it runs in, including
  any functions imported through the environment, to provide the
  real Stellar CLI, Python 3, and core utilities.
- The shell demo refuses to run when `HOME` differs from the
  passwd-entry home, which is a real limitation in containers and
  SSO setups where the two legitimately disagree.

## Licence

MIT
