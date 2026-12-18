# TahapPay

Milestone escrow for freelance work on Stellar.

## The problem

I am from Indonesia, and a lot of freelancers here work for clients
abroad. The trust problem never changes: the client does not want to
pay before the work exists, and the freelancer does not want to work
before the money exists. Platforms solve it by standing in the middle
and taking a cut, and the worst part is not even the cut. It is that a
client who goes silent can stall a payment for weeks, and the
freelancer has no move to make.

## What I built

TahapPay puts the money in a Soroban contract before work starts,
split into milestones. The freelancer delivers a milestone and anchors
the hash of the work on-chain. That starts a review window. The payer
can approve and pay immediately, or dispute inside the window, which
freezes the milestone until both sides sign the same split. If the
payer does nothing, the window runs out and the freelancer claims the
milestone without them. Silence means yes, enforced by the contract
instead of by a support ticket.

Milestones that are never submitted go back to the payer after the job
deadline, or earlier when both sides sign a mutual cancel, so the
payer is not locked in forever either. A dispute on one milestone
does not block delivering the next one before the deadline. Each
mutating call emits an event marking the change, and the creation
event carries the job terms. The events are a trail rather than a
complete audit record on their own, since a single-milestone
dispute event names only the milestone index. Read with the ledger
transactions that carried the calls, and with archive data once
events age out of RPC retention, they help reconstruct a job's
history with no server and no indexer.

The contract interface, with every argument, is
__constructor(payer, freelancer, token, amounts, review_window,
deadline, fund_by), fund(), submit_proof(index, proof_hash),
approve(index, proof_hash), claim_after_window(index),
dispute(index, proof_hash), dispute_all(expected_indexes),
resolve(index, freelancer_bps), reclaim_unsubmitted(expected_refund),
cancel_pending(expected_refund), sweep_excess(to, expected_excess),
sweep_token(token, to, expected_amount, min_credit), and get_job().
For sweep_token, expected_amount must be that asset's exact whole
balance in the contract. There is no partial sweep of a stray
asset, and if more of it arrives after both sides sign, the call
reverts until they sign again for the new whole balance.
min_credit is the least the recipient must receive, which lets a
fee-skimming stray token be rescued under a lower signed floor
while the debit stays exact.

## It runs

Testnet contract:
CC2YWMCEKNAMBJUI2PJ5KAKKBSO5I62PM6NSXBJZEIMPTVYNX652DS2R

That job funded 10 XLM across two milestones. The first was submitted
and approved. The second was submitted, disputed, and settled 60/40
with both signatures. The seven core job transaction hashes are in the README,
and the contract balance ended at zero.

To run it yourself, first check the prerequisites in the README
(Rust, Stellar CLI, and Node versions). Then: stellar contract build
--locked, npm ci, then node scripts/demo.mjs. The demo makes its own
testnet accounts, so there are no accounts or keys to set up first.
There is also a static page in web/ that reads TahapPay jobs after
checking the contract code against the published
wasm hash. That match, the job, and the token balance are the RPC's
reports, not independently verified by the page, and amounts render
in the token's base units with no symbol or decimals guessed, so
the demo job's 10 XLM shows as 100,000,000 base units. Serve it from
the repository root with python3 -m http.server --bind 127.0.0.1
--directory web 8000 and open http://127.0.0.1:8000; opening the
file directly does not work. That page is testnet only: its testnet
Soroban RPC endpoint and network passphrase are fixed in the page,
so a mainnet contract id will not be found there.
Repository: https://github.com/adnankusuma/tahappay

## Testing

Forty-four contract tests, all passing. They cover the happy path, the
silent-payer claim at the exact second the window ends, a dispute
freezing both sides out, a dispute arriving after the review
window has closed, submitting before the job is funded, a bad
milestone index and a split above 10,000 basis points, delivering
a later milestone while an
earlier one is disputed, mutual cancel, split rounding where the
dust goes to the payer and the payouts always add up, both split
extremes, a disputed split on a near-maximum amount, reclaiming
unsubmitted milestones, submitted work surviving the deadline,
out-of-order submissions, double funding, double release,
constructor validation including degenerate and zero addresses in
every position, a freelancer that is another asset's StellarAsset
contract and can never sign, sweep recipients of that same kind,
the payer
signature and a token that does not exist, submission and funding
at or after the deadline, a zero
proof hash, the same proof being rejected for a second milestone,
stray tokens being swept to an agreed recipient without touching
escrow, a different asset being swept only at its exact whole
balance with a stale amount reverting and a stray token equal to
either party or this contract rejected, a fee-skimming stray token
rescued under a signed minimum
credit, cancel and sweep amounts bound to what both sides signed,
approval and dispute bound to the submitted proof hash, reclaim
bound to the signed refund, dispute-all freezing every open window
and bound to the exact signed set of indexes, including a signed
set that would slide to a different set of the same size and a
call with no window open reverting even for an empty signed set,
funding expiry, one-of-two signatures failing for resolve, cancel,
and both sweeps, a
fee-skimming token payout reverting in full, funding that a
fee-on-top token tries to overcharge the payer for reverting in
full, funding and payout reverting when the sender does not
hold the amount against a token that permits overdrafts, and
calls failing without the right signature.

## What is not done

It is testnet only and unaudited. There is no wallet interface yet:
the browser page only reads jobs, and the lifecycle runs through the
demo scripts or direct contract calls. Job terms and amounts are
public to anyone holding the contract id. A disputed milestone needs both
sides to agree on a split; there is no arbitrator yet, because picking
who gets to arbitrate is its own problem and I would rather ship the
honest version than a fake one. The proof hash shows a file existed at
a point in time, not that the work is good. That judgement is what the
review window is for.
