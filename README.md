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

Each mutating call emits an event marking the change. Creation
carries both parties, the token, the milestone amounts, the review
window, the deadline, and the fund-by time; a release is marked as
an approval or a silence claim; refunds and cancels name the
milestone indexes. The events are a trail, not a complete audit
record on their own: a single-milestone dispute event, for
example, names only the milestone index, not the proof hash or any
reason for disputing. Read together with the ledger transactions
that carried the calls, and with archive data once events age out
of RPC retention, they help reconstruct a job's history without a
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

Forty-four tests cover the happy path, the silent-payer claim at the exact
second the window ends, disputes, a dispute arriving after the
review window has closed, submitting before the job is funded, a
bad milestone index and a split above 10,000 basis points,
delivering a later milestone while
an earlier one is disputed, mutual cancel of pending milestones,
split rounding (dust goes to the payer, the two payouts always add
up to the milestone, and both split extremes settle), reclaiming
unsubmitted milestones while submitted ones survive, out-of-order
submissions, double funding, double release, constructor validation
including degenerate and zero addresses in every position, a
freelancer that is another asset's StellarAsset contract and can
never sign, sweep recipients of that same kind, the payer
signature, and a token
that does not exist, submission and funding at or after the
deadline, a zero proof hash, a disputed split on a near-maximum
amount, the same proof hash being rejected for a second milestone,
stray tokens being swept to an agreed recipient without touching
escrow, a different asset being swept only when the signed amount
is its exact whole balance in the contract, with a stale amount
reverting and a stray token equal to either party or this contract
rejected, a fee-skimming stray token rescued under a signed minimum
credit, cancel and sweep reverting when the signed amount no longer
matches the state, approval and dispute reverting on a proof hash
that is not the submitted one, reclaim reverting on a signed
refund that no longer matches, dispute-all freezing every open
window at once and reverting when the signed index set no longer
matches, including a signed set that would slide to a different
set of the same size and a call with no window open reverting
even when the signed set is empty,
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
run under them. Node reads a long list of `NODE_` variables
before the script starts, and the list grows between releases,
so the demo refuses every one of them except three, and those
only at the values named here: `NODE_TLS_REJECT_UNAUTHORIZED`
set to `1`, which leaves certificate checking on,
`NODE_USE_SYSTEM_CA` set to `0` or empty, which does not switch
the system CA store on, and `NODE_USE_ENV_PROXY` set to `1`,
which makes fetch honour the proxy variables the paragraph
below allows. Everything else is refused with any value,
including `NODE_EXTRA_CA_CERTS`, `NODE_OPTIONS`, `NODE_PATH`,
`NODE_COMPILE_CACHE`, `NODE_PRESERVE_SYMLINKS`, `NODE_ICU_DATA`,
`NODE_V8_COVERAGE`, `NODE_REDIRECT_WARNINGS`, `NODE_DEBUG`,
and `NODE_DEBUG_NATIVE`, because between
them they can preload code, steer module resolution for the SDK
dependencies, hand back cached bytecode that is not what the
SDK files on disk say, change which certificates are trusted,
route requests through a proxy, or turn on debug and coverage
output. A planted CA bundle or switched-off certificate
checking would let whoever sits on the connection answer for
both the RPC and Horizon and defeat the cross-checks between
them. `DEBUG` is refused with them, because the SDK HTTP stack
reads it and prints request internals when it is set, and so
are `SSL_CERT_FILE`, `SSL_CERT_DIR`, `OPENSSL_CONF`,
`OPENSSL_MODULES`, and `OPENSSL_ENGINES` with any value, because
each of those can change which certificates are trusted or load
code into the TLS stack. Node applies all of these before the
script starts, so the refusal stops the demo signing under them
rather than undoing them. The SDK itself is loaded only after
those refusals: the demo resolves `@stellar/stellar-sdk`
without loading it, requires the answer to sit under this
repo's own `node_modules`, and refuses to run if it resolves
anywhere else, so a checkout where `npm ci` was never run
cannot silently load an SDK left behind in a parent directory.
Every dynamic loader variable is refused the same way, the
whole `LD_` and `DYLD_` families by prefix and
`GLIBC_TUNABLES` with them, because they can load code into
Node itself or steer which libraries it loads before the script
starts. Redirects
are refused too: the demo's own Horizon and friendbot
requests and its RPC client follow none, so the servers it
names are the servers that answer. Response bodies are bounded
the same way: RPC and Horizon answers over a megabyte are
refused while they are still arriving. The demo never asks the
RPC for the latest ledger, because that answer carries the
whole ledger metadata and an honest one can pass a megabyte on
a busy ledger; the sequence and close time it needs come from
the Horizon ledgers record it already fetches, checked against
the simulation answer. Friendbot answers
and Horizon answers the demo is about to refuse or retry are
cancelled unread, so a server streaming without end cannot
hold the demo open. Proxy variables are allowed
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
env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$HOME" bash scripts/demo.sh
```

Run it exactly like that, adjusting only the `PATH` directories
to where the Stellar CLI, Python 3, cargo, and rustc actually
live. The empty
environment matters, and only `PATH` and `HOME` are passed in,
because those are the two things the script legitimately
needs from the calling shell: `PATH` to find the programs it
resolves and prints, and `HOME`, which it checks against the
passwd entry before cargo, rustup, and the CLI cache follow
it. Everything else is left behind, including the variables
bash acts on before the first line of the script runs:
`SHELLOPTS` and `BASHOPTS`, which bash applies from the
environment, the `PS4` prompt and `BASH_XTRACEFD` descriptor
it starts tracing with, with the trace prompt expanded for
the first command as well, `ENV` and `POSIXLY_CORRECT`, and
`BASH_ENV`, which names a file bash sources before the script.
It also leaves behind the families no unset list can name by
wildcard: functions imported through the environment as
`BASH_FUNC_...` entries, which are defined before the first
line and could shadow the programs the script runs, and the
dynamic loader families `LD_...` and `DYLD_...`, which act on
the shell itself before it starts. Code inside the script
cannot undo that first trace expansion, options already
applied to reading its opening lines, a sourced `BASH_ENV`
file, an imported function, or loader settings already
applied to the shell, so the clean invocation is the real
guard. The
script also normalizes its shell options at the top, tracing
off, posix mode and the pattern and glob options off, aliases
and traps cleared, as a second layer for a run that skipped
the clean invocation, but that layer starts one command late
by construction. The script refuses a `PATH` with a relative
or empty entry, resolves every program it runs, the hash and
time limit tools included, to an absolute path before doing
anything else, and prints all of the resolved paths so they
can be checked. Cargo and rustc, which the contract build runs
under the Stellar CLI from the same `PATH`, are resolved and
printed with them before the version check and the build, and
git, the C compiler, and wasm-opt are resolved and printed
when they are present, since a build can reach those too.

The shell demo needs Stellar CLI 30.1.0, the version the recorded
run used, and Python 3, which it uses to read the passwd entry and
to check the job terms the CLI returns. The script asks the CLI
for its version before any other CLI call, prints the version
line, and refuses to run with any other version, so the flags
and output shapes it relies on are the ones that version
produces. Generate the identities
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
`TMPDIR` and `GLOBIGNORE`, with the locale pinned to `LC_ALL=C`
so pattern ranges and sorting mean the same thing on every
machine, `CDPATH`, every `STELLAR_`, `CARGO_`, `RUST`, and `GIT_`
variable by prefix (which covers
`RUSTFLAGS`, `RUST_LOG`, the rustc wrappers, the cargo and
rustup home and toolchain pointers, and the git config, hook,
and template pointers), the XDG base directory variables
`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`,
`XDG_STATE_HOME`, `XDG_RUNTIME_DIR`, `XDG_CONFIG_DIRS`, and
`XDG_DATA_DIRS`, `SSL_CERT_FILE` and `SSL_CERT_DIR`,
`OPENSSL_CONF`, `OPENSSL_MODULES`, and `OPENSSL_ENGINES`,
`SSLKEYLOGFILE`, which names a file OpenSSL appends TLS
session secrets to, `SHELL`, `EDITOR`, `VISUAL`, and `PAGER`,
which name programs other tools run, and `LESSOPEN`, which
names a preprocessor less runs on files it opens, and
the toolchain pointers a build script might call, `CC`, `CXX`,
`CPP`, `AS`, `AR`, `LD`, `RANLIB`, `STRIP`, `NM`, `OBJCOPY`,
and `OBJDUMP`, each in its plain, `HOST_`, `TARGET_`, and
`_FOR_BUILD` spellings, except `LD_FOR_BUILD`, which the
`LD_` refusal above already stops. It refuses
to run, rather than guess, when a `.env` file sits in the repo
root or any directory above it, when a `.stellar` entry, an
extensionless `rust-toolchain` entry, which rustup reads ahead
of `rust-toolchain.toml`, or a
`.cargo/config` or `.cargo/config.toml` sits in the repo root,
when the passwd entry cannot be read, when `HOME` differs from
the home directory in the passwd entry, because cargo, rustup,
and the CLI cache still follow `HOME` even with the identities
pinned, when the payer and freelancer identities resolve to the
same account, when `rust-toolchain.toml` is missing or does not
match the pinned channel and target list byte for byte, which
is the same comparison CI makes and stops a `path` key in that
file pointing rustup at a planted toolchain, or when the built
wasm hash does not match the published pin. CLI output is
capped at 1000000 bytes a call, stdout and stderr each, the
same bound the JavaScript demo puts on response bodies. The
cap is enforced while the CLI runs, through capped pipes and,
outside the contract build, a file size limit in the CLI
subshell, so an oversized answer never fills the disk before
it is refused; passing the cap fails the run instead of
truncating the answer.

A run from 18 December 2026, if you would rather inspect than deploy:

- Contract: `CC2YWMCEKNAMBJUI2PJ5KAKKBSO5I62PM6NSXBJZEIMPTVYNX652DS2R`
- Deploy: `474ae64631d699be44b322fbc1fb7e8d911bc93fbe394c0a04a7e6adcb7cb238`
- Fund: `3b0fdf336beadd8daed94aba0cd71c7fa01cbb7513038816b6b7d62756bc61f9`
- Submit milestone 1: `ca5abc9ff5183dcb485da7ea54d452fc6e723afc5ce0ce319da4fe6a428ad2b6`
- Approve milestone 1: `eb72c176fbeefbb861223205b8a9ed5aa354610238ba9cb47ea9d0df10a4a62b`
- Submit milestone 2: `a64ae3790833561892d8b3fdc5766bc67c467cfa9bbc248343cd967a058bbbcf`
- Dispute milestone 2: `cd2b4a9f321606ac383cd045fcbdf92e95ecc99b3b1a083840c0c937d49817a6`
- Resolve 60/40: `2bbf6a9a39150030941d029cf92a287a4fe4f4d28bea6fecbfb0478245d7923e`

Contract wasm hash: `e5bf34861588e4b07af095490314549b49956f930a847aa00554adb13e36504f`. The web page refuses to
render a job whose contract code does not match this hash.

Milestone 1 ended Released, milestone 2 ended Resolved, and the
contract balance went back to zero.

## Read a job from the browser

`web/index.html` is a static page with the Stellar SDK bundled in
`web/vendor/`, so it loads nothing from a CDN. It is testnet only:
the testnet Soroban RPC endpoint and network passphrase are fixed
in the page, so a mainnet contract id will not be found there.
Paste a testnet contract id
and it checks the contract code against the published wasm hash,
reads the job and the token balance from testnet Soroban RPC, and renders
the milestone states and full proof hashes. That match, the job, and
the balance are the RPC's reports, not independently verified by the
page: a lying RPC could fabricate all three consistently, so check
the contract id and token id against what was agreed. Amounts render
in the token's base units exactly as stored, with no symbol or
decimal count guessed, so the demo job's 10 XLM shows as 100,000,000
base units. The bundled file is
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
python3 -m http.server --bind 127.0.0.1 --directory web 8000
```

Run that from the repository root, then open
http://127.0.0.1:8000 in a browser. Opening `web/index.html` as a
file does not work: the page loads its script as a module, which
browsers refuse over `file://`.

## Contract interface

| Function | Who signs | What it does |
| --- | --- | --- |
| `__constructor(payer, freelancer, token, amounts, review_window, deadline, fund_by)` | payer | Creates the job with the parties, token, milestone amounts, review window, deadline and fund-by time |
| `fund()` | payer | Moves the full amount into the contract, once |
| `submit_proof(index, proof_hash)` | freelancer | Anchors the work hash, starts the review window |
| `approve(index, proof_hash)` | payer | Releases a submitted milestone now, bound to the submitted proof hash |
| `claim_after_window(index)` | freelancer | Releases a submitted milestone after the window |
| `dispute(index, proof_hash)` | payer | Freezes a submitted milestone inside the window, bound to the submitted proof hash |
| `dispute_all(expected_indexes)` | payer | Freezes every submitted milestone still inside its window, bound to the exact signed set of indexes |
| `resolve(index, freelancer_bps)` | payer and freelancer | Settles a dispute with an agreed split, the freelancer share in basis points |
| `reclaim_unsubmitted(expected_refund)` | payer | Takes back never-submitted milestones after the deadline, bound to the signed refund amount |
| `cancel_pending(expected_refund)` | payer and freelancer | Refunds never-submitted milestones early, by mutual agreement on the exact amount |
| `sweep_excess(to, expected_excess)` | payer and freelancer | Sends the exact amount above what open milestones owe to an agreed recipient |
| `sweep_token(token, to, expected_amount, min_credit)` | payer and freelancer | Rescues a different asset sent to the contract by mistake. The signed amount must be that asset's exact whole balance in the contract, so there is no partial sweep, and the recipient must receive at least the signed minimum |
| `get_job()` | anyone | Reads the whole job in one call |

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
  protection. A classic asset still needs each side to hold a
  trustline before money can land with them: the freelancer for
  payouts, and the payer for refunds and dispute shares, so a
  payer who closes their trustline after funding blocks those
  paths until it is re-added. And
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
  after checking the token address and the funded flag. Both sides
  also check the freelancer address itself before funding: the
  constructor refuses a StellarAsset contract there, but an account
  nobody holds the key to, or a contract with no way to authorize,
  can only be caught by checking. Job terms, amounts, parties, and
  proof hashes are public to anyone holding the contract id. There
  is no wallet interface yet: the browser page only reads jobs, and
  the lifecycle runs through the demo scripts or direct contract
  calls. Reading a
  job needs a Stellar RPC endpoint, and old events eventually age
  out of RPC retention, so reconstructing the history of an old
  job needs the ledger transactions and archive data, not the
  events alone.
- A proof hash can only be used once per job, so the same delivery
  cannot be sold as two milestones in one job. Nothing stops the
  same hash appearing in a different job; that is a reputation
  problem, not a contract one. Tokens sent to the contract by
  mistake can be swept to a recipient both sides sign for, but only
  the exact amount above what open milestones still owe. A different
  asset sent by mistake is stricter: both sides sign its exact
  whole balance in the contract, and the call reverts if the
  balance is anything else, so part of a stray balance cannot be
  swept and leave the rest behind, and more of that asset arriving
  after signing means signing again for the new whole balance.
  Both sides also sign
  the least the recipient must receive, so a
  stray token that skims a transfer fee can still be rescued under
  a lower signed floor while the debit stays exact.
- One contract per job. Deployment is cheap on Stellar, and it keeps
  every job's money and history isolated from every other job.
- The shell demo's final checks trust the single hardcoded RPC it
  talks to and the Stellar CLI's own handling of the authorization
  entries it signs; unlike the JavaScript demo, it does not derive
  the contract id locally, check auth entry root invocations
  itself, or cross-check the outcome against Horizon. The
  JavaScript demo is the one that verifies those.
- The shell demo refuses relative or empty `PATH` entries,
  `BASH_ENV`, and functions imported through the environment,
  and prints every program it resolved and the Stellar CLI
  version it found, but the absolute `PATH` directories are
  still the caller's choice: run it with the clean invocation
  above and check the printed paths and version. That
  invocation starts from an empty environment with only `PATH`
  and `HOME` passed in, because shell options handed in
  through `SHELLOPTS` and `BASHOPTS`, a trace prompt handed in
  through `PS4`, a `BASH_ENV` file, functions imported as
  `BASH_FUNC_...` entries, and the `LD_...` and `DYLD_...`
  loader families all act before the first line of the script,
  and the families cannot be unset by wildcard, so only
  starting empty keeps them out entirely; the normalization
  and refusals at the top of the script are a second layer,
  not a substitute. Anything else the calling shell had set,
  proxy variables included, does not reach the demo under that
  invocation.
- The shell demo refuses to run when `HOME` differs from the
  passwd-entry home, which is a real limitation in containers and
  SSO setups where the two legitimately disagree.

## Licence

MIT
