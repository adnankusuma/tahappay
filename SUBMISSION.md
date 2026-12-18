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
does not block delivering the next one before the deadline. Every
state change emits an event with the terms or the reason, so the
history of a job can be audited from the ledger with no server and
no indexer.

## It runs

Testnet contract:
CCB5NOYWQGUIHS2UAXMGD7VJ3JTHQCFGTBG5T2AONM5TP4F24CIGOOUY

That job funded 10 XLM across two milestones. The first was submitted
and approved. The second was submitted, disputed, and settled 60/40
with both signatures. The seven core job transaction hashes are in the README,
and the contract balance ended at zero.

To run it yourself, first check the prerequisites in the README
(Rust, Stellar CLI, and Node versions). Then: stellar contract build
--locked, npm ci, then node scripts/demo.mjs. The demo makes its own
testnet accounts, so there are no accounts or keys to set up first.
There is also a static page in web/ that reads TahapPay jobs from
Soroban RPC after checking the contract code against the published
wasm hash. Repository: https://github.com/adnankusuma/tahappay

## Testing

Thirty-nine contract tests, all passing. They cover the happy path, the
silent-payer claim at the exact second the window ends, a dispute
freezing both sides out, delivering a later milestone while an
earlier one is disputed, mutual cancel, split rounding where the
dust goes to the payer and the payouts always add up, reclaiming
unsubmitted milestones, submitted work surviving the deadline,
out-of-order submissions, double funding, double release,
constructor validation including degenerate addresses, the payer
signature and a token that does not exist, late submission, a zero
proof hash, the same proof being rejected for a second milestone,
stray tokens being swept to an agreed recipient without touching
escrow, a fee-skimming stray token rescued under a signed minimum
credit, cancel and sweep amounts bound to what both sides signed,
approval and dispute bound to the submitted proof hash, reclaim
bound to the signed refund, dispute-all bound to the exact signed set of indexes,
funding expiry, one-of-two signatures failing, a
fee-skimming token payout reverting in full, funding that a
fee-on-top token tries to overcharge the payer for reverting in
full, funding and payout reverting when the sender does not
hold the amount against a token that permits overdrafts, and
calls failing without the right signature.

## What is not done

It is testnet only and unaudited. A disputed milestone needs both
sides to agree on a split; there is no arbitrator yet, because picking
who gets to arbitrate is its own problem and I would rather ship the
honest version than a fake one. The proof hash shows a file existed at
a point in time, not that the work is good. That judgement is what the
review window is for.
