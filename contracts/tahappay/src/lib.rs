#![no_std]

//! TahapPay: milestone escrow for freelance work on Stellar.
//!
//! One contract instance holds the money for one job. The payer funds the
//! full amount up front, the freelancer anchors a hash of the delivered
//! work for each milestone, and then one of three things can happen:
//!
//! 1. The payer approves and the milestone is paid straight away.
//! 2. The payer stays silent past the review window and the freelancer
//!    claims the milestone without needing the payer online.
//! 3. The payer disputes inside the window. The money stays locked
//!    until both sides sign the same split.
//!
//! Milestones that are never submitted can be reclaimed by the payer
//! after the job deadline. Nothing in here trusts an off-chain server:
//! every state change is an on-chain call with an event, so the whole
//! history of a job can be rebuilt from the ledger alone.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, BytesN,
    Env, Executable, Vec,
};

const MAX_MILESTONES: u32 = 10;
const MIN_REVIEW_WINDOW: u64 = 3600; // one hour floor, silence pays so shorter is unsafe
const MAX_REVIEW_WINDOW: u64 = 30 * 24 * 60 * 60; // thirty days
const MAX_JOB_DURATION: u64 = 5 * 365 * 24 * 60 * 60; // five years, guards unit typos
// The all-zero payload is representable in both address forms: an
// account whose Ed25519 key is 32 zero bytes, and a contract whose
// id hash is 32 zero bytes. Nobody can sign for the first and no
// contract can be deployed at the second, so either one as a party
// or token would create a job that can never settle.
const ZERO_ACCOUNT: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ZERO_CONTRACT: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyFunded = 1,
    NotFunded = 2,
    WrongState = 3,
    BadIndex = 4,
    BadAmount = 5,
    BadWindow = 6,
    BadDeadline = 7,
    SameParty = 8,
    TooManyMilestones = 9,
    ReviewWindowOpen = 10,
    ReviewWindowClosed = 11,
    DeadlineNotReached = 12,
    OutOfOrder = 13,
    BadSplit = 14,
    DeadlinePassed = 15,
    ZeroProof = 16,
    DegenerateAddress = 17,
    DuplicateProof = 18,
    ProofMismatch = 19,
    SetMismatch = 20,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MilestoneState {
    Pending = 0,
    Submitted = 1,
    Disputed = 2,
    Released = 3,
    Resolved = 4,
    Refunded = 5,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Milestone {
    pub amount: i128,
    pub state: MilestoneState,
    /// Hash of the delivered work (for example the SHA-256 of a zip or a
    /// git commit). Zero until the freelancer submits.
    pub proof_hash: BytesN<32>,
    pub submitted_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Job {
    pub payer: Address,
    pub freelancer: Address,
    pub token: Address,
    pub total: i128,
    pub funded: bool,
    pub review_window: u64,
    pub deadline: u64,
    pub fund_by: u64,
    pub milestones: Vec<Milestone>,
}

#[contracttype]
enum DataKey {
    Job,
}

#[contract]
pub struct TahapPay;

#[contractimpl]
impl TahapPay {
    /// Create the escrow for one job. `amounts` holds one entry per
    /// milestone, in the token's smallest unit. The contract starts
    /// unfunded; call `fund` next.
    pub fn __constructor(
        env: Env,
        payer: Address,
        freelancer: Address,
        token: Address,
        amounts: Vec<i128>,
        review_window: u64,
        deadline: u64,
        fund_by: u64,
    ) -> Result<(), Error> {
        // Reject zero addresses before asking for a signature: a zero
        // payer could never sign, a zero freelancer could never be
        // paid or submit, and a zero token can never pay out. Naming
        // the failure here keeps it a clean DegenerateAddress instead
        // of an impossible authorization or a later dead end.
        if Self::is_zero_address(&env, &payer)
            || Self::is_zero_address(&env, &freelancer)
            || Self::is_zero_address(&env, &token)
        {
            return Err(Error::DegenerateAddress);
        }
        // The freelancer may not be a StellarAsset contract: it
        // only ever moves its own asset and can never authorize a
        // job call, so naming one would fund a job nobody can
        // submit, claim, resolve, or cancel, with the deadline
        // reclaim as the payer's only exit. An account that does
        // not exist yet and an undeployed contract id are not
        // refused here: the account can be funded and the contract
        // deployed later, so the two sides still check the exact
        // freelancer address before funding. The payer needs no
        // matching check: deployment requires the payer signature.
        if Self::is_stellar_asset(&freelancer) {
            return Err(Error::DegenerateAddress);
        }
        // The payer signs the terms at deployment, so nobody can create
        // a job that names someone else as the payer. The freelancer
        // still checks the token address and the funded flag before
        // starting work; submitting proof is their consent.
        payer.require_auth();
        if payer == freelancer {
            return Err(Error::SameParty);
        }
        // Degenerate setups lock money or let the contract authorize
        // itself through a token callback: the token must be its own
        // contract, and neither party may be this contract.
        let contract = env.current_contract_address();
        if token == payer
            || token == freelancer
            || token == contract
            || payer == contract
            || freelancer == contract
        {
            return Err(Error::DegenerateAddress);
        }
        if amounts.is_empty() {
            return Err(Error::BadAmount);
        }
        if amounts.len() > MAX_MILESTONES {
            return Err(Error::TooManyMilestones);
        }
        if !(MIN_REVIEW_WINDOW..=MAX_REVIEW_WINDOW).contains(&review_window) {
            return Err(Error::BadWindow);
        }
        let now = env.ledger().timestamp();
        if deadline <= now || deadline > now.saturating_add(MAX_JOB_DURATION) {
            return Err(Error::BadDeadline);
        }
        // Funding has its own expiry inside the signed terms. A payer
        // authorization collected at agreement time cannot be executed
        // years later, after circumstances changed, just because the
        // job deadline is far away.
        if fund_by <= now || fund_by > deadline {
            return Err(Error::BadDeadline);
        }

        // The token must be a contract that already exists. An account
        // address or a contract id with nothing deployed can never pay
        // out, and accepting it would only create a useless job that
        // looks real. This cannot prove the token is the asset the two
        // sides agreed on; they still pin the exact address.
        match token.executable() {
            Some(Executable::Wasm(_)) | Some(Executable::StellarAsset) => {}
            _ => return Err(Error::DegenerateAddress),
        }

        let mut total: i128 = 0;
        let mut milestones = Vec::new(&env);
        for amount in amounts.iter() {
            if amount <= 0 {
                return Err(Error::BadAmount);
            }
            total = total.checked_add(amount).ok_or(Error::BadAmount)?;
            milestones.push_back(Milestone {
                amount,
                state: MilestoneState::Pending,
                proof_hash: BytesN::from_array(&env, &[0u8; 32]),
                submitted_at: 0,
            });
        }

        let job = Job {
            payer,
            freelancer,
            token,
            total,
            funded: false,
            review_window,
            deadline,
            fund_by,
            milestones,
        };
        env.storage().instance().set(&DataKey::Job, &job);
        // Same TTL bump as every later save, so a job left unfunded
        // for a while does not archive sooner than the README says.
        env.storage().instance().extend_ttl(650_000, 700_000);
        env.events().publish(
            (symbol_short!("created"),),
            (
                job.payer.clone(),
                job.freelancer.clone(),
                job.token.clone(),
                amounts,
                job.review_window,
                job.deadline,
                job.fund_by,
            ),
        );
        Ok(())
    }

    /// The payer moves the full job amount into the contract. This can
    /// only happen once, so the freelancer can rely on the balance.
    pub fn fund(env: Env) -> Result<(), Error> {
        let mut job = Self::load(&env);
        if job.funded {
            return Err(Error::AlreadyFunded);
        }
        if env.ledger().timestamp() >= job.deadline
            || env.ledger().timestamp() >= job.fund_by
        {
            return Err(Error::DeadlinePassed);
        }
        job.payer.require_auth();
        job.funded = true;
        Self::save(&env, &job);

        let client = token::Client::new(&env, &job.token);
        let contract = env.current_contract_address();
        let before = client.balance(&contract);
        let payer_before = client.balance(&job.payer);
        // The payer must actually hold the total. A token that
        // permits overdrafts would otherwise move the exact amount
        // and leave the payer below zero, so the escrow would be
        // backed by a negative balance instead of real funds.
        if before < 0 || payer_before < job.total {
            return Err(Error::BadAmount);
        }
        client.transfer(&job.payer, &contract, &job.total);
        // A fee-on-transfer or rebasing token must not leave the escrow
        // short of the amount the milestones promise to pay out, and a
        // token that charges its fee on top must not debit the payer
        // more than the signed total either. Both sides of the move
        // have to be exact, the same way payouts are checked.
        let received = client
            .balance(&contract)
            .checked_sub(before)
            .ok_or(Error::BadAmount)?;
        let debited = payer_before
            .checked_sub(client.balance(&job.payer))
            .ok_or(Error::BadAmount)?;
        if received != job.total || debited != job.total {
            return Err(Error::BadAmount);
        }
        env.events().publish((symbol_short!("funded"),), job.total);
        Ok(())
    }

    /// The freelancer anchors the hash of the delivered work. Milestones
    /// are submitted in order; skipping ahead is rejected so the payer
    /// always reviews the oldest open piece of work first.
    pub fn submit_proof(env: Env, index: u32, proof_hash: BytesN<32>) -> Result<(), Error> {
        let mut job = Self::load(&env);
        if !job.funded {
            return Err(Error::NotFunded);
        }
        if env.ledger().timestamp() >= job.deadline {
            return Err(Error::DeadlinePassed);
        }
        if proof_hash == BytesN::from_array(&env, &[0u8; 32]) {
            return Err(Error::ZeroProof);
        }
        job.freelancer.require_auth();
        // The same delivery cannot be sold twice: a proof hash already
        // anchored for another milestone of this job is rejected, so a
        // silent payer never pays twice for one piece of work.
        for other in job.milestones.iter() {
            if other.proof_hash == proof_hash {
                return Err(Error::DuplicateProof);
            }
        }

        let mut milestone = Self::milestone(&job, index)?;
        if milestone.state != MilestoneState::Pending {
            return Err(Error::WrongState);
        }
        // Delivery order is enforced, settlement is not: an earlier
        // milestone that is already submitted or disputed does not
        // block delivering the next one. Otherwise a silent or
        // disputing payer could run the clock out on later milestones
        // the freelancer was ready to deliver before the deadline.
        // The trade-off is that the payer may face several review
        // windows at the same time.
        for earlier in job.milestones.iter().take(index as usize) {
            if earlier.state == MilestoneState::Pending {
                return Err(Error::OutOfOrder);
            }
        }

        milestone.state = MilestoneState::Submitted;
        milestone.proof_hash = proof_hash.clone();
        milestone.submitted_at = env.ledger().timestamp();
        job.milestones.set(index, milestone);
        Self::save(&env, &job);
        env.events()
            .publish((symbol_short!("submitted"), index), proof_hash);
        Ok(())
    }

    /// The payer is happy with the work and releases the milestone now.
    /// The signed call names the proof hash being approved, so an
    /// approval signed against one delivery cannot land on another
    /// delivery that reached the milestone first.
    pub fn approve(env: Env, index: u32, proof_hash: BytesN<32>) -> Result<(), Error> {
        let mut job = Self::load(&env);
        job.payer.require_auth();
        let mut milestone = Self::milestone(&job, index)?;
        if milestone.state != MilestoneState::Submitted {
            return Err(Error::WrongState);
        }
        if milestone.proof_hash != proof_hash {
            return Err(Error::ProofMismatch);
        }
        milestone.state = MilestoneState::Released;
        let amount = milestone.amount;
        job.milestones.set(index, milestone);
        Self::save(&env, &job);
        Self::pay(&env, &job, &job.freelancer.clone(), amount)?;
        env.events().publish(
            (symbol_short!("released"), index),
            (amount, symbol_short!("approve")),
        );
        Ok(())
    }

    /// The review window passed with no dispute, so the freelancer can
    /// take the milestone even if the payer never comes back online.
    pub fn claim_after_window(env: Env, index: u32) -> Result<(), Error> {
        let mut job = Self::load(&env);
        job.freelancer.require_auth();
        let mut milestone = Self::milestone(&job, index)?;
        if milestone.state != MilestoneState::Submitted {
            return Err(Error::WrongState);
        }
        let claimable_at = milestone
            .submitted_at
            .checked_add(job.review_window)
            .ok_or(Error::BadWindow)?;
        if env.ledger().timestamp() < claimable_at {
            return Err(Error::ReviewWindowOpen);
        }
        milestone.state = MilestoneState::Released;
        let amount = milestone.amount;
        job.milestones.set(index, milestone);
        Self::save(&env, &job);
        Self::pay(&env, &job, &job.freelancer.clone(), amount)?;
        env.events().publish(
            (symbol_short!("released"), index),
            (amount, symbol_short!("claim")),
        );
        Ok(())
    }

    /// The payer disputes inside the review window. After this the
    /// milestone can only move through `resolve`, signed by both sides.
    /// The signed call names the proof hash being disputed, for the
    /// same reason approval does.
    pub fn dispute(env: Env, index: u32, proof_hash: BytesN<32>) -> Result<(), Error> {
        let mut job = Self::load(&env);
        job.payer.require_auth();
        let mut milestone = Self::milestone(&job, index)?;
        if milestone.state != MilestoneState::Submitted {
            return Err(Error::WrongState);
        }
        if milestone.proof_hash != proof_hash {
            return Err(Error::ProofMismatch);
        }
        let window_ends = milestone
            .submitted_at
            .checked_add(job.review_window)
            .ok_or(Error::BadWindow)?;
        if env.ledger().timestamp() >= window_ends {
            return Err(Error::ReviewWindowClosed);
        }
        milestone.state = MilestoneState::Disputed;
        job.milestones.set(index, milestone);
        Self::save(&env, &job);
        env.events().publish((symbol_short!("disputed"), index), ());
        Ok(())
    }

    /// Dispute every submitted milestone that is still inside its
    /// review window, in one call. Delivery can run ahead of
    /// settlement, so the payer may face several windows at once;
    /// this keeps the protective action as cheap as the batch
    /// submission it answers. Milestones whose window already ended
    /// are skipped. The signed call names the exact set of indexes
    /// it disputes, in ascending order, and the call reverts unless
    /// the set that would be disputed is exactly that set. A count
    /// alone would not bind the set: a batch signed for milestones
    /// 0 and 1 could otherwise land after milestone 2 was submitted
    /// and milestone 0 left its window, and freeze 1 and 2 instead.
    /// When nothing can be disputed the call reverts with WrongState
    /// whatever `expected_indexes` holds, empty included, so an
    /// empty signed set never reads as a successful no-op dispute.
    pub fn dispute_all(env: Env, expected_indexes: Vec<u32>) -> Result<Vec<u32>, Error> {
        let mut job = Self::load(&env);
        job.payer.require_auth();
        let now = env.ledger().timestamp();
        // Work out the set first, change nothing yet. The signed
        // call names the exact indexes it disputes, so a batch
        // signed against one set of open windows cannot land on a
        // different set of the same size after another submission
        // joined and an older window closed.
        let mut disputed = Vec::new(&env);
        for index in 0..job.milestones.len() {
            let milestone = job.milestones.get_unchecked(index);
            if milestone.state != MilestoneState::Submitted {
                continue;
            }
            let window_ends = milestone
                .submitted_at
                .checked_add(job.review_window)
                .ok_or(Error::BadWindow)?;
            if now < window_ends {
                disputed.push_back(index);
            }
        }
        if disputed.is_empty() {
            return Err(Error::WrongState);
        }
        if disputed.len() != expected_indexes.len()
            || disputed
                .iter()
                .zip(expected_indexes.iter())
                .any(|(actual, expected)| actual != expected)
        {
            return Err(Error::SetMismatch);
        }
        for index in disputed.iter() {
            let mut milestone = job.milestones.get_unchecked(index);
            milestone.state = MilestoneState::Disputed;
            job.milestones.set(index, milestone);
        }
        Self::save(&env, &job);
        env.events()
            .publish((symbol_short!("disputed"),), disputed.clone());
        Ok(disputed)
    }

    /// Settle a disputed milestone. Both parties must sign the same
    /// split; `freelancer_bps` is the freelancer's share in basis
    /// points (10_000 means everything). Rounding dust goes to the
    /// payer, so the two payouts always add up to the milestone amount.
    pub fn resolve(env: Env, index: u32, freelancer_bps: u32) -> Result<(), Error> {
        if freelancer_bps > 10_000 {
            return Err(Error::BadSplit);
        }
        let mut job = Self::load(&env);
        job.payer.require_auth();
        job.freelancer.require_auth();
        let mut milestone = Self::milestone(&job, index)?;
        if milestone.state != MilestoneState::Disputed {
            return Err(Error::WrongState);
        }
        let amount = milestone.amount;
        // Split before multiplying so a very large milestone cannot
        // overflow and lock a disputed payout forever.
        let bps = freelancer_bps as i128;
        let freelancer_share = (amount / 10_000) * bps + ((amount % 10_000) * bps) / 10_000;
        let payer_share = amount - freelancer_share;

        milestone.state = MilestoneState::Resolved;
        job.milestones.set(index, milestone);
        Self::save(&env, &job);

        if freelancer_share > 0 {
            Self::pay(&env, &job, &job.freelancer.clone(), freelancer_share)?;
        }
        if payer_share > 0 {
            Self::pay(&env, &job, &job.payer.clone(), payer_share)?;
        }
        env.events().publish(
            (symbol_short!("resolved"), index),
            (freelancer_bps, freelancer_share, payer_share),
        );
        Ok(())
    }

    /// After the job deadline the payer takes back every milestone that
    /// was never submitted. Submitted work is untouched: it still goes
    /// through approval, the review window, or a dispute. The signed
    /// call names the exact refund, as the mutual cancel does, so a
    /// reclaim signed against one set of pending milestones cannot
    /// execute a different refund after the state moved.
    pub fn reclaim_unsubmitted(env: Env, expected_refund: i128) -> Result<i128, Error> {
        let mut job = Self::load(&env);
        if !job.funded {
            return Err(Error::NotFunded);
        }
        job.payer.require_auth();
        if env.ledger().timestamp() < job.deadline {
            return Err(Error::DeadlineNotReached);
        }

        let mut refund: i128 = 0;
        let mut refunded = Vec::new(&env);
        for index in 0..job.milestones.len() {
            let mut milestone = job.milestones.get_unchecked(index);
            if milestone.state == MilestoneState::Pending {
                milestone.state = MilestoneState::Refunded;
                refund = refund.checked_add(milestone.amount).ok_or(Error::BadAmount)?;
                job.milestones.set(index, milestone);
                refunded.push_back(index);
            }
        }
        if refund == 0 {
            return Err(Error::WrongState);
        }
        if refund != expected_refund {
            return Err(Error::BadAmount);
        }
        Self::save(&env, &job);
        Self::pay(&env, &job, &job.payer.clone(), refund)?;
        env.events()
            .publish((symbol_short!("refunded"),), (refund, refunded));
        Ok(refund)
    }

    /// Both sides agree to call the job off before the deadline.
    /// Every milestone that was never submitted is refunded to the
    /// payer. Submitted or disputed milestones are untouched and keep
    /// their normal paths. Neither side can do this alone, so the
    /// payer cannot pull the escrow out from under work in progress
    /// and the freelancer cannot force an early refund.
    pub fn cancel_pending(env: Env, expected_refund: i128) -> Result<i128, Error> {
        let mut job = Self::load(&env);
        if !job.funded {
            return Err(Error::NotFunded);
        }
        job.payer.require_auth();
        job.freelancer.require_auth();

        let mut refund: i128 = 0;
        let mut refunded = Vec::new(&env);
        for index in 0..job.milestones.len() {
            let mut milestone = job.milestones.get_unchecked(index);
            if milestone.state == MilestoneState::Pending {
                milestone.state = MilestoneState::Refunded;
                refund = refund.checked_add(milestone.amount).ok_or(Error::BadAmount)?;
                job.milestones.set(index, milestone);
                refunded.push_back(index);
            }
        }
        if refund == 0 {
            return Err(Error::WrongState);
        }
        // Both signatures bind this exact amount. If a milestone was
        // submitted after the cancel was signed, the refund no longer
        // matches what was agreed and the call reverts instead of
        // executing a different outcome.
        if refund != expected_refund {
            return Err(Error::BadAmount);
        }
        Self::save(&env, &job);
        Self::pay(&env, &job, &job.payer.clone(), refund)?;
        env.events()
            .publish((symbol_short!("cancelled"),), (refund, refunded));
        Ok(refund)
    }

    /// Tokens sent to this contract by mistake are not part of the job.
    /// Anything above what the open milestones still owe can be sent
    /// to an agreed recipient, so an accidental transfer is not locked
    /// forever and escrowed milestone money can never be touched by
    /// this call. Both sides sign, and the recipient is part of what
    /// they sign: the contract cannot tell who sent stray tokens, so
    /// neither side gets to pocket them alone.
    pub fn sweep_excess(env: Env, to: Address, expected_excess: i128) -> Result<i128, Error> {
        let job = Self::load(&env);
        // The recipient may not be this contract, the token contract,
        // an all-zero address, or another asset's StellarAsset
        // contract. Sending the excess to this contract rescues
        // nothing, a StellarAsset contract can never move a
        // different asset it receives, and nobody can sign for a
        // zero account or deploy at a zero contract id, so each of
        // those would turn a rescue into a permanent lock.
        if Self::is_zero_address(&env, &to)
            || to == env.current_contract_address()
            || to == job.token
            || Self::is_stellar_asset(&to)
        {
            return Err(Error::DegenerateAddress);
        }
        job.payer.require_auth();
        job.freelancer.require_auth();
        let mut owed: i128 = 0;
        if job.funded {
            for milestone in job.milestones.iter() {
                if milestone.state == MilestoneState::Pending
                    || milestone.state == MilestoneState::Submitted
                    || milestone.state == MilestoneState::Disputed
                {
                    owed = owed.checked_add(milestone.amount).ok_or(Error::BadAmount)?;
                }
            }
        }
        let client = token::Client::new(&env, &job.token);
        let excess = client
            .balance(&env.current_contract_address())
            .checked_sub(owed)
            .ok_or(Error::BadAmount)?;
        if excess <= 0 {
            return Err(Error::WrongState);
        }
        // Same binding as cancel: stray tokens that arrived after
        // both sides signed are not swept under the old agreement.
        if excess != expected_excess {
            return Err(Error::BadAmount);
        }
        Self::save(&env, &job);
        Self::pay(&env, &job, &to, excess)?;
        env.events()
            .publish((symbol_short!("swept"),), (excess, to));
        Ok(excess)
    }

    /// A different asset sent to this contract by mistake has no
    /// other way out. Both sides sign the exact token, recipient,
    /// and amount. The job token itself is refused here; it goes
    /// through sweep_excess so escrow backing is never touched.
    /// `min_credit` is the least the recipient must actually receive.
    /// It equals `expected_amount` for a normal token. A stray token
    /// that skims a transfer fee can still be rescued by signing a
    /// lower floor, while the debit from this contract must always
    /// be the exact signed amount, so a sweep can never take more
    /// than both sides agreed to move.
    pub fn sweep_token(
        env: Env,
        token: Address,
        to: Address,
        expected_amount: i128,
        min_credit: i128,
    ) -> Result<i128, Error> {
        let job = Self::load(&env);
        // The stray token must be its own contract, exactly as the
        // job token must at creation: if it were the payer, the
        // freelancer, or this contract, its transfer callback could
        // act with that party's authority during the sweep. Neither
        // the token nor the recipient may be an all-zero address,
        // for the same reason the constructor refuses them: a zero
        // recipient can never move what it receives.
        if Self::is_zero_address(&env, &token)
            || Self::is_zero_address(&env, &to)
            || token == job.token
            || token == job.payer
            || token == job.freelancer
            || token == env.current_contract_address()
            || to == env.current_contract_address()
            || to == token
            || to == job.token
            || Self::is_stellar_asset(&to)
        {
            return Err(Error::DegenerateAddress);
        }
        if min_credit <= 0 || min_credit > expected_amount {
            return Err(Error::BadAmount);
        }
        match token.executable() {
            Some(Executable::Wasm(_)) | Some(Executable::StellarAsset) => {}
            _ => return Err(Error::DegenerateAddress),
        }
        job.payer.require_auth();
        job.freelancer.require_auth();
        let client = token::Client::new(&env, &token);
        let balance = client.balance(&env.current_contract_address());
        if balance <= 0 || balance != expected_amount {
            return Err(Error::BadAmount);
        }
        Self::save(&env, &job);
        Self::pay_token_min(&env, &token, &to, balance, min_credit)?;
        env.events()
            .publish((symbol_short!("swept"),), (balance, to, token, min_credit));
        Ok(balance)
    }

    /// Read the whole job in one call. The web page uses this to render
    /// the audit trail without an indexer.
    pub fn get_job(env: Env) -> Job {
        Self::load(&env)
    }

    fn is_stellar_asset(address: &Address) -> bool {
        matches!(address.executable(), Some(Executable::StellarAsset))
    }

    fn is_zero_address(env: &Env, address: &Address) -> bool {
        *address == Address::from_str(env, ZERO_ACCOUNT)
            || *address == Address::from_str(env, ZERO_CONTRACT)
    }

    fn load(env: &Env) -> Job {
        env.storage()
            .instance()
            .get(&DataKey::Job)
            .expect("job not created")
    }

    fn save(env: &Env, job: &Job) {
        env.storage().instance().set(&DataKey::Job, job);
        // Top the instance up to 700,000 ledgers whenever a change
        // finds it below 650,000, so at least about 650,000 ledgers
        // (roughly five weeks) remain after the last change. That
        // covers even the longest review window without a restore.
        env.storage()
            .instance()
            .extend_ttl(650_000, 700_000);
    }

    fn milestone(job: &Job, index: u32) -> Result<Milestone, Error> {
        job.milestones.get(index).ok_or(Error::BadIndex)
    }

    fn pay(env: &Env, job: &Job, to: &Address, amount: i128) -> Result<(), Error> {
        Self::pay_token(env, &job.token, to, amount)
    }

    fn pay_token(env: &Env, token: &Address, to: &Address, amount: i128) -> Result<(), Error> {
        Self::pay_token_min(env, token, to, amount, amount)
    }

    // The debit must always be exact. The credit must reach
    // `min_credit`, which is the full amount everywhere except a
    // stray-token sweep both sides signed with a lower floor.
    fn pay_token_min(
        env: &Env,
        token: &Address,
        to: &Address,
        amount: i128,
        min_credit: i128,
    ) -> Result<(), Error> {
        let client = token::Client::new(env, token);
        let contract = env.current_contract_address();
        let contract_before = client.balance(&contract);
        let recipient_before = client.balance(to);
        // The contract must actually hold the amount. A token that
        // permits overdrafts would otherwise pay out the exact
        // amount from an escrow that no longer holds it and leave
        // the contract below zero, marking a milestone paid with
        // money that was never there.
        if contract_before < amount || recipient_before < 0 {
            return Err(Error::BadAmount);
        }
        client.transfer(&contract, to, &amount);
        // A token that skims a fee on the way out, or debits the
        // contract more than the milestone amount, must not leave a
        // milestone marked paid while the money says otherwise. Any
        // mismatch reverts the whole call, state included. A token
        // that lies about balance() is outside this check and stays
        // part of the standard-token assumption.
        let debited = contract_before
            .checked_sub(client.balance(&contract))
            .ok_or(Error::BadAmount)?;
        let credited = client
            .balance(to)
            .checked_sub(recipient_before)
            .ok_or(Error::BadAmount)?;
        if debited != amount || credited < min_credit || credited > amount {
            return Err(Error::BadAmount);
        }
        Ok(())
    }
}

#[cfg(test)]
mod test;
