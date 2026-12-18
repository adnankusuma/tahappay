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
   window at once names the exact set of milestone indexes the
   batch covers, and the call reverts if the set still inside
   its window is not exactly that set. When no window is open
   the batch reverts with WrongState whatever set was signed,
   empty included, so an empty signed set never reads as a
   successful no-op dispute.
   It only moves when both sides sign the same split, so neither side
   can take the money alone. A dispute does not stop the freelancer
   delivering later milestones before the deadline; delivery order
   is enforced, settlement can run in parallel, so the payer may
   face several review windows at once.
6. Milestones that were never submitted go back to the payer after the
   job deadline, or earlier if both sides sign a mutual cancel.
   Both calls name the exact refund, and revert if the refund that
   would execute is not the one that was signed. When no milestone
   is left pending the refund would be zero, and both calls revert
   with WrongState even when zero is the amount that was signed,
   so an exact match only succeeds on a refund above zero.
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

Thirty-nine tests cover the happy path, the silent-payer claim at the exact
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
window at once and reverting when the signed index set no longer
matches, including a signed set that would slide to a different
set of the same size,
funding after the agreed fund-by time, one of two signatures not
enough for a both-sides call including both sweeps, a payout that a
fee-skimming token tries to short-change reverting in full,
funding that a fee-on-top token tries to overcharge the payer
for reverting in full, funding from a payer who does not hold
the total and a payout from an escrow drained below the
milestone both reverting against a token that permits
overdrafts, and every mutating call failing without the right
signature.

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
defeat the cross-checks between them. The same goes for
`NODE_USE_SYSTEM_CA` set to anything but `0` or empty, and for
`SSL_CERT_FILE`, `SSL_CERT_DIR`, `OPENSSL_CONF`, `OPENSSL_MODULES`,
or `OPENSSL_ENGINES` set with any value, because each of those can
change which certificates are trusted or load code into the TLS
stack. It also refuses with
`NODE_OPTIONS`, `NODE_PATH`, or `NODE_COMPILE_CACHE` set, with
any value, because those can preload code, steer module
resolution for the SDK dependencies, or hand back cached
bytecode that is not what the SDK files on disk say; Node
applies them before the script starts, so the refusal stops
the demo signing under them rather than undoing them. Every
dynamic loader variable is refused the same way, the whole
`LD_` and `DYLD_` families by prefix and `GLIBC_TUNABLES` with
them, because they can load code into Node itself or steer
which libraries it loads before the script starts. Redirects
are refused too: the demo's own Horizon and friendbot
requests and its RPC client follow none, so the servers it
names are the servers that answer. Proxy variables are allowed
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
PATH=/usr/local/bin:/usr/bin:/bin bash scripts/demo.sh
```

Run it with a clean `PATH` like that, adjusting the directories
to where the Stellar CLI and Python 3 actually live. The script
refuses a `PATH` with a relative or empty entry, resolves the
programs it runs to absolute paths before doing anything else,
and prints the Stellar CLI and Python 3 it resolved so they can
be checked.

The shell demo needs Stellar CLI 30.1.0, the version the recorded
run used, and Python 3, which it uses to read the passwd entry and
to check the job terms the CLI returns. Generate the identities
from a normal shell, with no `XDG_CONFIG_HOME` set, so they land
in `.config/stellar` under your account home directory; that is
where the script reads them from, by an explicit config directory
taken from the passwd entry. It refuses to run with any dynamic
loader variable set, the whole `LD_` and `DYLD_` families by
prefix and `GLIBC_TUNABLES` with them, rather than clearing
them: the loader has already applied them to the shell before
the script starts, so clearing them would only protect the
programs it runs. The same goes for `BASH_ENV` and for
functions imported through the environment as `BASH_FUNC_...`
entries, either of which could redefine the programs the
script relies on before its first line runs. The script clears
the rest of its environment before it does anything else:
`CDPATH`, every `STELLAR_`, `CARGO_`, `RUST`, and `GIT_`
variable by prefix (which covers
`RUSTFLAGS`, `RUST_LOG`, the rustc wrappers, the cargo and
rustup home and toolchain pointers, and the git config, hook,
and template pointers), the XDG base directory variables
`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`,
`XDG_STATE_HOME`, `XDG_RUNTIME_DIR`, `XDG_CONFIG_DIRS`, and
`XDG_DATA_DIRS`, `SSL_CERT_FILE` and `SSL_CERT_DIR`,
`OPENSSL_CONF`, `OPENSSL_MODULES`, and `OPENSSL_ENGINES`, and
the toolchain pointers a build script might call, `CC`, `CXX`,
`CPP`, `AS`, `AR`, `LD`, `RANLIB`, `STRIP`, `NM`, `OBJCOPY`,
and `OBJDUMP`, each in its plain, `HOST_`, `TARGET_`, and
`_FOR_BUILD` spellings, except `LD_FOR_BUILD`, which the
`LD_` refusal above already stops. It refuses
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

- Contract: `CA4FVBGZ7U3ZW5QTRGBSQMCTXW5QGF64IA6JYURIHK7BZWOGVKST7YUF`
- Deploy: `f07e4ccca44a08801627c069a98bf1194db9983567ce2db0f7e6bfbe8e8d262c`
- Fund: `f2d8984896defe039e2b68be3e3be27ddf9b1335c7012d12dcb4a2cbd8c4db43`
- Submit milestone 1: `4364117511d07602dff1ef8bd5cfe88865aae1237195e774d52ca0d33aee4450`
- Approve milestone 1: `0235a6196041a26ac232fbc0ecf94a447bc3a487f8aa2ca26fd401c66ca33d15`
- Submit milestone 2: `460e2da660801af4ccff515b2dc6b180a3d3c8180da6dc3c13a92f5ccd92415c`
- Dispute milestone 2: `53c9c84f7047ee02e237b64ff472b50f5e9afcc93b768ce90ab27fed8fb1e520`
- Resolve 60/40: `03565c29b1cc280e87e59f5dcb1a205aa4405e9b8194ce1d982e65400909e169`

Contract wasm hash: `0c4eaa56dea78a701a7874f9ef7a73e2700d91416bf298a201006f278b3f9c08`. The web page refuses to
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
bundle in `web/vendor/LICENSE-stellar-sdk`. The page is
read-only, and if the hosting allows response headers,
`frame-ancestors 'none'` belongs in a header there, since a
meta content security policy cannot set it. No build step:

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
| `dispute_all(expected_indexes)` | payer | Freezes every submitted milestone still inside its window, bound to the exact signed set of indexes |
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
  checks the payer actually holds the full amount, the contract
  received exactly that amount, and the payer was debited
  exactly that amount, and every payout checks the contract
  holds the amount and the exact amount left it and arrived, so
  a fee-skimming or overdraft-permitting token reverts instead
  of leaving the escrow short, overcharging the payer,
  underpaying the freelancer, or paying out of an escrow that
  no longer holds the milestone. A
  token that lies about its own balances is outside that
  protection. A classic asset still needs the freelancer to
  hold a trustline before payouts can land, and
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
- The shell demo refuses relative or empty `PATH` entries,
  `BASH_ENV`, and functions imported through the environment,
  and prints the Stellar CLI and Python 3 it resolved, but the
  absolute `PATH` directories are still the caller's choice:
  run it with a clean `PATH` and check the printed paths.
- The shell demo refuses to run when `HOME` differs from the
  passwd-entry home, which is a real limitation in containers and
  SSO setups where the two legitimately disagree.

## Licence

MIT
