use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, Address, BytesN, Env, Vec,
};

struct Setup {
    env: Env,
    payer: Address,
    freelancer: Address,
    token: Address,
    contract: Address,
}

fn setup(amounts: &[i128], review_window: u64, deadline_offset: u64) -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);

    let payer = Address::generate(&env);
    let freelancer = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(token_admin.clone())
        .address();
    let mint_amount = amounts.iter().sum::<i128>().max(10_000_000);
    token::StellarAssetClient::new(&env, &token).mint(&payer, &mint_amount);

    let mut amounts_vec = Vec::new(&env);
    for amount in amounts {
        amounts_vec.push_back(*amount);
    }
    let contract = env.register(
        TahapPay,
        (
            payer.clone(),
            freelancer.clone(),
            token.clone(),
            amounts_vec,
            review_window,
            1_000_000 + deadline_offset,
            1_000_000 + deadline_offset,
        ),
    );
    Setup {
        env,
        payer,
        freelancer,
        token,
        contract,
    }
}

fn client(setup: &Setup) -> TahapPayClient<'_> {
    TahapPayClient::new(&setup.env, &setup.contract)
}

fn balance(setup: &Setup, who: &Address) -> i128 {
    token::Client::new(&setup.env, &setup.token).balance(who)
}

fn hash(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

fn advance(env: &Env, seconds: u64) {
    env.ledger()
        .with_mut(|ledger| ledger.timestamp += seconds);
}

#[test]
fn happy_path_approve_releases_each_milestone() {
    let setup = setup(&[300, 700], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    assert_eq!(balance(&setup, &setup.contract), 1000);

    client.submit_proof(&0, &hash(&setup.env, 1));
    client.approve(&0, &hash(&setup.env, 1));
    assert_eq!(balance(&setup, &setup.freelancer), 300);

    client.submit_proof(&1, &hash(&setup.env, 2));
    client.approve(&1, &hash(&setup.env, 2));
    assert_eq!(balance(&setup, &setup.freelancer), 1000);
    assert_eq!(balance(&setup, &setup.contract), 0);
}

#[test]
fn silent_payer_cannot_block_payment_forever() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 7));

    // One second before the window ends the claim must still fail.
    advance(&setup.env, 3599);
    assert_eq!(
        client.try_claim_after_window(&0),
        Err(Ok(Error::ReviewWindowOpen))
    );

    advance(&setup.env, 1);
    client.claim_after_window(&0);
    assert_eq!(balance(&setup, &setup.freelancer), 500);
}

#[test]
fn dispute_freezes_then_both_sign_the_split() {
    let setup = setup(&[1000], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 3));
    client.dispute(&0, &hash(&setup.env, 3));

    // Neither side can move disputed money alone.
    assert_eq!(client.try_approve(&0, &hash(&setup.env, 3)), Err(Ok(Error::WrongState)));
    advance(&setup.env, 7200);
    assert_eq!(
        client.try_claim_after_window(&0),
        Err(Ok(Error::WrongState))
    );

    let payer_before = balance(&setup, &setup.payer);
    client.resolve(&0, &6000);
    assert_eq!(balance(&setup, &setup.freelancer), 600);
    assert_eq!(balance(&setup, &setup.payer), payer_before + 400);
    assert_eq!(balance(&setup, &setup.contract), 0);
}

#[test]
fn resolve_rounding_dust_goes_to_payer_and_never_creates_money() {
    // 101 units at 3333 bps: freelancer gets 33, payer gets 68.
    let setup = setup(&[101], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 4));
    client.dispute(&0, &hash(&setup.env, 4));
    let payer_before = balance(&setup, &setup.payer);
    client.resolve(&0, &3333);
    assert_eq!(balance(&setup, &setup.freelancer), 33);
    assert_eq!(balance(&setup, &setup.payer), payer_before + 68);
    assert_eq!(balance(&setup, &setup.contract), 0);
}

#[test]
fn dispute_after_window_is_too_late() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 5));
    advance(&setup.env, 3600);
    assert_eq!(
        client.try_dispute(&0, &hash(&setup.env, 5)),
        Err(Ok(Error::ReviewWindowClosed))
    );
}

#[test]
fn unsubmitted_milestones_come_back_after_deadline() {
    let setup = setup(&[300, 700], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 6));
    client.approve(&0, &hash(&setup.env, 6));

    // Too early: the freelancer still has time to deliver milestone two.
    assert_eq!(
        client.try_reclaim_unsubmitted(&700),
        Err(Ok(Error::DeadlineNotReached))
    );

    advance(&setup.env, 86_400);
    let payer_before = balance(&setup, &setup.payer);
    assert_eq!(client.reclaim_unsubmitted(&700), 700);
    assert_eq!(balance(&setup, &setup.payer), payer_before + 700);
    assert_eq!(balance(&setup, &setup.contract), 0);

    // A second reclaim has nothing left to take.
    assert_eq!(
        client.try_reclaim_unsubmitted(&700),
        Err(Ok(Error::WrongState))
    );
}

#[test]
fn submitted_work_survives_the_deadline() {
    let setup = setup(&[500], 3600, 7200);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 8));
    advance(&setup.env, 7200);
    // Nothing pending, so reclaim finds nothing, and the freelancer can
    // still claim through the review window path.
    assert_eq!(
        client.try_reclaim_unsubmitted(&0),
        Err(Ok(Error::WrongState))
    );
    client.claim_after_window(&0);
    assert_eq!(balance(&setup, &setup.freelancer), 500);
}

#[test]
fn milestones_must_be_submitted_in_order() {
    let setup = setup(&[100, 100], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    assert_eq!(
        client.try_submit_proof(&1, &hash(&setup.env, 9)),
        Err(Ok(Error::OutOfOrder))
    );
}

#[test]
fn double_fund_and_double_release_are_rejected() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    assert_eq!(client.try_fund(), Err(Ok(Error::AlreadyFunded)));

    client.submit_proof(&0, &hash(&setup.env, 10));
    client.approve(&0, &hash(&setup.env, 10));
    assert_eq!(client.try_approve(&0, &hash(&setup.env, 10)), Err(Ok(Error::WrongState)));
    assert_eq!(
        client.try_claim_after_window(&0),
        Err(Ok(Error::WrongState))
    );
    assert_eq!(balance(&setup, &setup.freelancer), 500);
}

#[test]
fn submit_before_funding_is_rejected() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    assert_eq!(
        client.try_submit_proof(&0, &hash(&setup.env, 11)),
        Err(Ok(Error::NotFunded))
    );
}

#[test]
fn bad_index_and_bad_split_are_rejected() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    assert_eq!(client.try_approve(&9, &hash(&setup.env, 12)), Err(Ok(Error::BadIndex)));
    client.submit_proof(&0, &hash(&setup.env, 12));
    client.dispute(&0, &hash(&setup.env, 12));
    assert_eq!(client.try_resolve(&0, &10_001), Err(Ok(Error::BadSplit)));
}

#[test]
fn constructor_rejects_nonsense() {
    extern crate std;
    use std::panic::{catch_unwind, AssertUnwindSafe};
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);
    let payer = Address::generate(&env);
    let freelancer = Address::generate(&env);
    // A real token, so each case below fails for its stated reason
    // and not at the token executable check, which would mask a
    // deleted amount, window, or deadline rejection.
    let token_admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();

    // Same person on both sides.
    let result = catch_unwind(AssertUnwindSafe(|| env.register(
        TahapPay,
        (
            payer.clone(),
            payer.clone(),
            token.clone(),
            Vec::from_array(&env, [100]),
            3600u64,
            2_000_000u64,
            2_000_000u64,
        ),
    )));
    assert!(result.is_err());

    // Zero amount milestone.
    let result = catch_unwind(AssertUnwindSafe(|| env.register(
        TahapPay,
        (
            payer.clone(),
            freelancer.clone(),
            token.clone(),
            Vec::from_array(&env, [0]),
            3600u64,
            2_000_000u64,
            2_000_000u64,
        ),
    )));
    assert!(result.is_err());

    // Review window below the floor.
    let result = catch_unwind(AssertUnwindSafe(|| env.register(
        TahapPay,
        (
            payer.clone(),
            freelancer.clone(),
            token.clone(),
            Vec::from_array(&env, [100]),
            10u64,
            2_000_000u64,
            2_000_000u64,
        ),
    )));
    assert!(result.is_err());

    // Deadline already passed.
    let result = catch_unwind(AssertUnwindSafe(|| env.register(
        TahapPay,
        (
            payer.clone(),
            freelancer.clone(),
            token.clone(),
            Vec::from_array(&env, [100]),
            3600u64,
            999_999u64,
            999_999u64,
        ),
    )));
    assert!(result.is_err());

    // Deadline absurdly far out, the classic milliseconds-for-seconds
    // typo that would lock the payer money for millennia.
    let result = catch_unwind(AssertUnwindSafe(|| env.register(
        TahapPay,
        (
            payer.clone(),
            freelancer.clone(),
            token.clone(),
            Vec::from_array(&env, [100]),
            3600u64,
            1_000_000_000_000u64,
            1_000_000_000_000u64,
        ),
    )));
    assert!(result.is_err());

    // Empty milestone list, a negative amount, and eleven
    // milestones, one past the cap.
    for amounts in [
        Vec::new(&env),
        Vec::from_array(&env, [-100i128]),
        Vec::from_array(&env, [1i128; 11]),
    ] {
        let result = catch_unwind(AssertUnwindSafe(|| {
            env.register(
                TahapPay,
                (
                    payer.clone(),
                    freelancer.clone(),
                    token.clone(),
                    amounts,
                    3600u64,
                    2_000_000u64,
                    2_000_000u64,
                ),
            )
        }));
        assert!(result.is_err());
    }

    // Review window above the thirty-day ceiling, and a fund-by
    // time after the deadline it must sit inside.
    for (window, deadline, fund_by) in [
        (30 * 24 * 3600 + 1, 2_000_000u64, 2_000_000u64),
        (3600u64, 2_000_000u64, 2_000_001u64),
    ] {
        let result = catch_unwind(AssertUnwindSafe(|| {
            env.register(
                TahapPay,
                (
                    payer.clone(),
                    freelancer.clone(),
                    token.clone(),
                    Vec::from_array(&env, [100i128]),
                    window,
                    deadline,
                    fund_by,
                ),
            )
        }));
        assert!(result.is_err());
    }
}

#[test]
fn submit_and_fund_at_or_after_deadline_are_rejected() {
    // One second before the deadline a submission still works.
    let setup1 = setup(&[500], 3600, 7200);
    let client1 = client(&setup1);
    client1.fund();
    advance(&setup1.env, 7199);
    client1.submit_proof(&0, &hash(&setup1.env, 21));

    // At the deadline, and after it, a late submission cannot defeat
    // the payer reclaim.
    let setup2 = setup(&[500], 3600, 7200);
    let client2 = client(&setup2);
    client2.fund();
    advance(&setup2.env, 7200);
    assert_eq!(
        client2.try_submit_proof(&0, &hash(&setup2.env, 22)),
        Err(Ok(Error::DeadlinePassed))
    );
    advance(&setup2.env, 1);
    assert_eq!(
        client2.try_submit_proof(&0, &hash(&setup2.env, 22)),
        Err(Ok(Error::DeadlinePassed))
    );
    let payer_before = balance(&setup2, &setup2.payer);
    assert_eq!(client2.reclaim_unsubmitted(&500), 500);
    assert_eq!(balance(&setup2, &setup2.payer), payer_before + 500);

    // Funding a job whose deadline already passed is rejected too.
    let setup3 = setup(&[500], 3600, 7200);
    let client3 = client(&setup3);
    advance(&setup3.env, 7200);
    assert_eq!(client3.try_fund(), Err(Ok(Error::DeadlinePassed)));
}

#[test]
fn zero_proof_hash_is_rejected() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    assert_eq!(
        client.try_submit_proof(&0, &hash(&setup.env, 0)),
        Err(Ok(Error::ZeroProof))
    );
    assert_eq!(
        client.get_job().milestones.get_unchecked(0).state,
        MilestoneState::Pending
    );
}

#[test]
fn resolve_huge_amount_does_not_overflow() {
    let amount = i128::MAX / 2;
    let setup = setup(&[amount], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 23));
    client.dispute(&0, &hash(&setup.env, 23));
    client.resolve(&0, &6000);
    let expected = (amount / 10_000) * 6000 + ((amount % 10_000) * 6000) / 10_000;
    assert_eq!(balance(&setup, &setup.freelancer), expected);
    assert_eq!(balance(&setup, &setup.contract), 0);
}

#[test]
fn calls_without_the_right_signature_fail() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 24));
    // A stray token to try sweeping without signatures below. Minted
    // now, while authorization is still mocked.
    let other_admin = Address::generate(&setup.env);
    let other = setup
        .env
        .register_stellar_asset_contract_v2(other_admin)
        .address();
    token::StellarAssetClient::new(&setup.env, &other).mint(&setup.contract, &10);
    // Drop every mocked authorization. Each mutating call must now
    // fail instead of moving money or state.
    setup.env.mock_auths(&[]);
    assert!(client.try_approve(&0, &hash(&setup.env, 24)).is_err());
    assert!(client.try_dispute(&0, &hash(&setup.env, 24)).is_err());
    assert!(client.try_claim_after_window(&0).is_err());
    assert!(client.try_resolve(&0, &5000).is_err());
    assert!(client.try_reclaim_unsubmitted(&500).is_err());
    assert!(client.try_submit_proof(&0, &hash(&setup.env, 25)).is_err());
    assert!(client.try_sweep_excess(&setup.payer.clone(), &1).is_err());
    assert!(client.try_sweep_token(&other.clone(), &setup.payer.clone(), &10, &10).is_err());
    assert!(client.try_dispute_all(&Vec::from_array(&setup.env, [0u32])).is_err());
    assert!(client.try_cancel_pending(&700).is_err());
    assert_eq!(balance(&setup, &setup.contract), 500);

    // Funding without the payer signature fails too.
    let setup2 = crate::test::setup(&[500], 3600, 86_400);
    setup2.env.mock_auths(&[]);
    assert!(crate::test::client(&setup2).try_fund().is_err());
    assert_eq!(balance(&setup2, &setup2.contract), 0);
}


#[test]
fn constructor_rejects_degenerate_addresses() {
    extern crate std;
    use std::panic::{catch_unwind, AssertUnwindSafe};
    // Token equal to the payer, then token equal to the freelancer.
    for token_is_payer in [true, false] {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);
        let payer = Address::generate(&env);
        let freelancer = Address::generate(&env);
        let bad_token = if token_is_payer {
            payer.clone()
        } else {
            freelancer.clone()
        };
        let result = catch_unwind(AssertUnwindSafe(|| {
            env.register(
                TahapPay,
                (
                    payer,
                    freelancer,
                    bad_token,
                    Vec::from_array(&env, [100]),
                    3600u64,
                    2_000_000u64,
                    2_000_000u64,
                ),
            )
        }));
        assert!(result.is_err());
    }

    // A normal distinct setup still registers fine.
    let setup = setup(&[100], 3600, 86_400);
    assert_eq!(client(&setup).get_job().total, 100);
}

#[test]
fn same_proof_cannot_be_sold_twice() {
    let setup = setup(&[300, 700], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 31));
    client.approve(&0, &hash(&setup.env, 31));
    assert_eq!(
        client.try_submit_proof(&1, &hash(&setup.env, 31)),
        Err(Ok(Error::DuplicateProof))
    );
    // A different delivery for milestone two still works.
    client.submit_proof(&1, &hash(&setup.env, 32));
}

#[test]
fn stray_tokens_can_be_swept_but_escrow_cannot() {
    let setup = setup(&[300, 700], 3600, 86_400);
    let client = client(&setup);
    let mint = token::StellarAssetClient::new(&setup.env, &setup.token);

    // Tokens that arrive before funding are not part of the job.
    mint.mint(&setup.contract, &250);
    let payer_before = balance(&setup, &setup.payer);
    assert_eq!(client.sweep_excess(&setup.payer.clone(), &250), 250);
    assert_eq!(balance(&setup, &setup.payer), payer_before + 250);

    client.fund();
    // Nothing above the open milestones, so nothing to sweep.
    assert_eq!(client.try_sweep_excess(&setup.payer.clone(), &1), Err(Ok(Error::WrongState)));

    mint.mint(&setup.contract, &100);
    client.submit_proof(&0, &hash(&setup.env, 33));
    assert_eq!(client.sweep_excess(&setup.payer.clone(), &100), 100);
    // Milestone money is untouched by the sweep.
    assert_eq!(balance(&setup, &setup.contract), 1000);
    client.approve(&0, &hash(&setup.env, 33));
    assert_eq!(balance(&setup, &setup.freelancer), 300);
}


#[test]
fn later_milestone_can_be_delivered_while_earlier_is_disputed() {
    // Review window far longer than the time to the deadline. The
    // payer disputes milestone one; that must not stop the freelancer
    // delivering milestone two before the deadline, and reclaim after
    // the deadline must not take the delivered milestone.
    let setup = setup(&[500, 500], 30 * 24 * 3600, 7 * 24 * 3600);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 41));
    client.dispute(&0, &hash(&setup.env, 41));
    client.submit_proof(&1, &hash(&setup.env, 42));

    advance(&setup.env, 7 * 24 * 3600);
    assert_eq!(
        client.try_reclaim_unsubmitted(&0),
        Err(Ok(Error::WrongState))
    );
    client.resolve(&0, &10_000);
    advance(&setup.env, 30 * 24 * 3600);
    client.claim_after_window(&1);
    assert_eq!(balance(&setup, &setup.freelancer), 1000);
    assert_eq!(balance(&setup, &setup.contract), 0);
}

#[test]
fn both_sides_can_cancel_pending_milestones_early() {
    let setup = setup(&[300, 700], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 43));

    // Only the pending milestone comes back; the submitted one keeps
    // its normal path.
    let payer_before = balance(&setup, &setup.payer);
    assert_eq!(client.cancel_pending(&700), 700);
    assert_eq!(balance(&setup, &setup.payer), payer_before + 700);
    assert_eq!(
        client.try_submit_proof(&1, &hash(&setup.env, 44)),
        Err(Ok(Error::WrongState))
    );
    client.approve(&0, &hash(&setup.env, 43));
    assert_eq!(balance(&setup, &setup.freelancer), 300);
    assert_eq!(balance(&setup, &setup.contract), 0);
    assert_eq!(client.try_cancel_pending(&700), Err(Ok(Error::WrongState)));
}

#[test]
fn resolve_at_the_split_extremes() {
    for bps in [0u32, 10_000] {
        let setup = setup(&[500], 3600, 86_400);
        let client = client(&setup);
        client.fund();
        client.submit_proof(&0, &hash(&setup.env, 45));
        client.dispute(&0, &hash(&setup.env, 45));
        let payer_before = balance(&setup, &setup.payer);
        client.resolve(&0, &bps);
        if bps == 0 {
            assert_eq!(balance(&setup, &setup.freelancer), 0);
            assert_eq!(balance(&setup, &setup.payer), payer_before + 500);
        } else {
            assert_eq!(balance(&setup, &setup.freelancer), 500);
            assert_eq!(balance(&setup, &setup.payer), payer_before);
        }
        assert_eq!(balance(&setup, &setup.contract), 0);
    }
}

#[test]
fn reclaim_leaves_submitted_milestones_alone() {
    let setup = setup(&[300, 700], 3600, 7200);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 46));
    advance(&setup.env, 7200);
    assert_eq!(client.reclaim_unsubmitted(&700), 700);
    client.claim_after_window(&0);
    assert_eq!(balance(&setup, &setup.freelancer), 300);
    assert_eq!(balance(&setup, &setup.contract), 0);
}

#[test]
fn constructor_needs_payer_signature_and_a_real_token() {
    extern crate std;
    use std::panic::{catch_unwind, AssertUnwindSafe};

    // No mocked auth: naming a payer who did not sign must fail.
    let env = Env::default();
    env.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);
    let payer = Address::generate(&env);
    let freelancer = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let result = catch_unwind(AssertUnwindSafe(|| {
        env.register(
            TahapPay,
            (
                payer.clone(),
                freelancer.clone(),
                token.clone(),
                Vec::from_array(&env, [100]),
                3600u64,
                2_000_000u64,
                2_000_000u64,
            ),
        )
    }));
    assert!(result.is_err());

    // A token address with no contract deployed behind it is rejected
    // even when the payer does sign.
    let env2 = Env::default();
    env2.mock_all_auths();
    env2.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);
    let payer2 = Address::generate(&env2);
    let freelancer2 = Address::generate(&env2);
    let ghost_token = Address::generate(&env2);
    let result = catch_unwind(AssertUnwindSafe(|| {
        env2.register(
            TahapPay,
            (
                payer2,
                freelancer2,
                ghost_token,
                Vec::from_array(&env2, [100]),
                3600u64,
                2_000_000u64,
                2_000_000u64,
            ),
        )
    }));
    assert!(result.is_err());
}

// A token that can be switched into skimming payouts after funding:
// mode 1 credits the recipient one unit short, mode 2 debits the
// sender one unit extra. Funding happens in mode 0 so it passes the
// funding check; the payout check is what has to catch these.
#[contract]
pub struct FeeToken;

#[contracttype]
enum FeeKey {
    Balance(Address),
    Mode,
}

#[contractimpl]
impl FeeToken {
    pub fn __constructor(env: Env, holder: Address, amount: i128) {
        env.storage()
            .instance()
            .set(&FeeKey::Balance(holder), &amount);
        env.storage().instance().set(&FeeKey::Mode, &0u32);
    }

    pub fn set_mode(env: Env, mode: u32) {
        env.storage().instance().set(&FeeKey::Mode, &mode);
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        env.storage()
            .instance()
            .get(&FeeKey::Balance(id))
            .unwrap_or(0)
    }

    pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
        from.require_auth();
        let mode: u32 = env.storage().instance().get(&FeeKey::Mode).unwrap_or(0);
        let debit = if mode == 2 { amount + 1 } else { amount };
        let credit = if mode == 1 { amount - 1 } else { amount };
        let from_balance = Self::balance(env.clone(), from.clone());
        let to_balance = Self::balance(env.clone(), to.clone());
        env.storage()
            .instance()
            .set(&FeeKey::Balance(from), &(from_balance - debit));
        env.storage()
            .instance()
            .set(&FeeKey::Balance(to), &(to_balance + credit));
    }
}

#[test]
fn payout_that_does_not_move_the_exact_amount_reverts() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);
    let payer = Address::generate(&env);
    let freelancer = Address::generate(&env);
    let token = env.register(FeeToken, (payer.clone(), 10_000i128));
    let contract = env.register(
        TahapPay,
        (
            payer.clone(),
            freelancer.clone(),
            token.clone(),
            Vec::from_array(&env, [500i128, 500]),
            3600u64,
            1_086_400u64,
            1_086_400u64,
        ),
    );
    let client = TahapPayClient::new(&env, &contract);
    let fee = FeeTokenClient::new(&env, &token);
    client.fund();
    client.submit_proof(&0, &hash(&env, 47));

    for mode in [1u32, 2] {
        fee.set_mode(&mode);
        assert_eq!(client.try_approve(&0, &hash(&env, 47)), Err(Ok(Error::BadAmount)));
        assert_eq!(
            client.get_job().milestones.get_unchecked(0).state,
            MilestoneState::Submitted
        );
        assert_eq!(fee.balance(&contract), 1000);
        assert_eq!(fee.balance(&freelancer), 0);
    }

    fee.set_mode(&0);
    client.approve(&0, &hash(&env, 47));
    assert_eq!(fee.balance(&freelancer), 500);
}

#[test]
fn funding_that_overcharges_the_payer_reverts() {
    // Mode 2 credits the contract the full total but debits the
    // payer one unit extra. Checking only what the contract
    // received would let that funding through at a price the
    // payer never signed, so the debit side is checked too.
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);
    let payer = Address::generate(&env);
    let freelancer = Address::generate(&env);
    let token = env.register(FeeToken, (payer.clone(), 10_000i128));
    let contract = env.register(
        TahapPay,
        (
            payer.clone(),
            freelancer.clone(),
            token.clone(),
            Vec::from_array(&env, [500i128, 500]),
            3600u64,
            1_086_400u64,
            1_086_400u64,
        ),
    );
    let client = TahapPayClient::new(&env, &contract);
    let fee = FeeTokenClient::new(&env, &token);

    fee.set_mode(&2);
    assert_eq!(client.try_fund(), Err(Ok(Error::BadAmount)));
    assert!(!client.get_job().funded);
    assert_eq!(fee.balance(&payer), 10_000);
    assert_eq!(fee.balance(&contract), 0);

    // The short-credit side reverts the same way, and neither
    // failure wedges the job: an honest transfer still funds it.
    fee.set_mode(&1);
    assert_eq!(client.try_fund(), Err(Ok(Error::BadAmount)));
    assert!(!client.get_job().funded);
    assert_eq!(fee.balance(&payer), 10_000);
    assert_eq!(fee.balance(&contract), 0);

    fee.set_mode(&0);
    client.fund();
    assert!(client.get_job().funded);
    assert_eq!(fee.balance(&payer), 9_000);
    assert_eq!(fee.balance(&contract), 1000);
}


#[test]
fn cancel_and_sweep_bind_the_signed_amount() {
    // Cancel signed for 1000 of pending milestones; a submission
    // landing first changes the refund, so the stale cancel reverts.
    let setup = setup(&[300, 700], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 51));
    assert_eq!(client.try_cancel_pending(&1000), Err(Ok(Error::BadAmount)));
    assert_eq!(client.cancel_pending(&700), 700);

    // Sweep signed for 100 of excess; more stray tokens arriving
    // first make the stale sweep revert instead of sweeping extra.
    let setup2 = crate::test::setup(&[500], 3600, 86_400);
    let client2 = crate::test::client(&setup2);
    let mint = token::StellarAssetClient::new(&setup2.env, &setup2.token);
    client2.fund();
    mint.mint(&setup2.contract, &100);
    mint.mint(&setup2.contract, &50);
    assert_eq!(
        client2.try_sweep_excess(&setup2.payer.clone(), &100),
        Err(Ok(Error::BadAmount))
    );
    assert_eq!(client2.sweep_excess(&setup2.freelancer.clone(), &150), 150);
    assert_eq!(balance(&setup2, &setup2.freelancer), 150);
    // The contract and the token cannot be the sweep recipient.
    mint.mint(&setup2.contract, &10);
    assert_eq!(
        client2.try_sweep_excess(&setup2.contract.clone(), &10),
        Err(Ok(Error::DegenerateAddress))
    );
    assert_eq!(
        client2.try_sweep_excess(&setup2.token.clone(), &10),
        Err(Ok(Error::DegenerateAddress))
    );
}

#[test]
fn dispute_all_freezes_every_open_window_at_once() {
    let setup = setup(&[100, 200, 300], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 52));
    client.submit_proof(&1, &hash(&setup.env, 53));
    client.submit_proof(&2, &hash(&setup.env, 54));
    let disputed = client.dispute_all(&Vec::from_array(&setup.env, [0u32, 1, 2]));
    assert_eq!(disputed.len(), 3);
    advance(&setup.env, 7200);
    for index in 0..3 {
        assert_eq!(
            client.try_claim_after_window(&index),
            Err(Ok(Error::WrongState))
        );
    }
    // Nothing left inside a window to dispute.
    // Nothing disputable is WrongState even for an empty signed
    // set, never a successful no-op.
    assert_eq!(
        client.try_dispute_all(&Vec::new(&setup.env)),
        Err(Ok(Error::WrongState))
    );
}

#[test]
fn funding_after_the_fund_by_time_is_rejected() {
    // Deadline a day out, but funding was only agreed for one hour.
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);
    let payer = Address::generate(&env);
    let freelancer = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    token::StellarAssetClient::new(&env, &token).mint(&payer, &10_000);
    let contract = env.register(
        TahapPay,
        (
            payer,
            freelancer,
            token,
            Vec::from_array(&env, [500i128]),
            3600u64,
            1_086_400u64,
            1_003_600u64,
        ),
    );
    let client = TahapPayClient::new(&env, &contract);
    advance(&env, 3600);
    assert_eq!(client.try_fund(), Err(Ok(Error::DeadlinePassed)));
}

#[test]
fn one_of_two_signatures_is_not_enough() {
    use soroban_sdk::testutils::{MockAuth, MockAuthInvoke};
    use soroban_sdk::IntoVal;

    let setup = setup(&[300, 700], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 55));
    client.dispute(&0, &hash(&setup.env, 55));

    // Only the payer authorizes resolve: the freelancer signature is
    // missing, so the call fails and nothing moves.
    setup.env.mock_auths(&[MockAuth {
        address: &setup.payer,
        invoke: &MockAuthInvoke {
            contract: &setup.contract,
            fn_name: "resolve",
            args: Vec::from_array(
                &setup.env,
                [0u32.into_val(&setup.env), 6000u32.into_val(&setup.env)],
            ),
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_resolve(&0, &6000).is_err());
    assert_eq!(balance(&setup, &setup.contract), 1000);

    // Only the freelancer authorizes cancel: same result.
    setup.env.mock_auths(&[MockAuth {
        address: &setup.freelancer,
        invoke: &MockAuthInvoke {
            contract: &setup.contract,
            fn_name: "cancel_pending",
            args: Vec::from_array(&setup.env, [700i128.into_val(&setup.env)]),
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_cancel_pending(&700).is_err());
    assert_eq!(balance(&setup, &setup.contract), 1000);

    // The sweeps are both-signed too. Give the contract an excess
    // and a stray token, then try each sweep with only one of the
    // two signatures, each way round.
    setup.env.mock_all_auths();
    let mint = token::StellarAssetClient::new(&setup.env, &setup.token);
    mint.mint(&setup.contract, &40);
    let other_admin = Address::generate(&setup.env);
    let other = setup
        .env
        .register_stellar_asset_contract_v2(other_admin)
        .address();
    token::StellarAssetClient::new(&setup.env, &other).mint(&setup.contract, &25);

    for signer in [&setup.payer, &setup.freelancer] {
        setup.env.mock_auths(&[MockAuth {
            address: signer,
            invoke: &MockAuthInvoke {
                contract: &setup.contract,
                fn_name: "sweep_excess",
                args: Vec::from_array(
                    &setup.env,
                    [
                        setup.payer.clone().into_val(&setup.env),
                        40i128.into_val(&setup.env),
                    ],
                ),
                sub_invokes: &[],
            },
        }]);
        assert!(client.try_sweep_excess(&setup.payer.clone(), &40).is_err());

        setup.env.mock_auths(&[MockAuth {
            address: signer,
            invoke: &MockAuthInvoke {
                contract: &setup.contract,
                fn_name: "sweep_token",
                args: Vec::from_array(
                    &setup.env,
                    [
                        other.clone().into_val(&setup.env),
                        setup.freelancer.clone().into_val(&setup.env),
                        25i128.into_val(&setup.env),
                        25i128.into_val(&setup.env),
                    ],
                ),
                sub_invokes: &[],
            },
        }]);
        assert!(client
            .try_sweep_token(&other.clone(), &setup.freelancer.clone(), &25, &25)
            .is_err());
    }
    // Nothing moved under a single signature.
    assert_eq!(balance(&setup, &setup.contract), 1040);
    assert_eq!(token::Client::new(&setup.env, &other).balance(&setup.contract), 25);
}


#[test]
fn stray_other_token_can_be_swept_by_both_sides() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    let other_admin = Address::generate(&setup.env);
    let other = setup
        .env
        .register_stellar_asset_contract_v2(other_admin)
        .address();
    token::StellarAssetClient::new(&setup.env, &other).mint(&setup.contract, &77);
    // The job token cannot go through this path.
    assert_eq!(
        client.try_sweep_token(&setup.token.clone(), &setup.payer.clone(), &500, &500),
        Err(Ok(Error::DegenerateAddress))
    );
    // Neither can the job token be the recipient: the stray balance
    // would land on the escrow token contract and stay locked.
    assert_eq!(
        client.try_sweep_token(&other.clone(), &setup.token.clone(), &77, &77),
        Err(Ok(Error::DegenerateAddress))
    );
    // A stale amount reverts; the exact signed amount sweeps.
    assert_eq!(
        client.try_sweep_token(&other.clone(), &setup.freelancer.clone(), &76, &76),
        Err(Ok(Error::BadAmount))
    );
    assert_eq!(
        client.sweep_token(&other.clone(), &setup.freelancer.clone(), &77, &77),
        77
    );
    assert_eq!(token::Client::new(&setup.env, &other).balance(&setup.freelancer), 77);
    assert_eq!(balance(&setup, &setup.contract), 500);
}

#[test]
fn fee_token_stray_rescue_needs_a_signed_credit_floor() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    // A stray token that skims one unit on every transfer, sitting
    // in the contract by mistake.
    let stray = setup.env.register(FeeToken, (setup.contract.clone(), 100i128));
    let fee = FeeTokenClient::new(&setup.env, &stray);
    fee.set_mode(&1);

    // The credit floor must be positive and no more than the amount.
    assert_eq!(
        client.try_sweep_token(&stray.clone(), &setup.freelancer.clone(), &100, &0),
        Err(Ok(Error::BadAmount))
    );
    assert_eq!(
        client.try_sweep_token(&stray.clone(), &setup.freelancer.clone(), &100, &101),
        Err(Ok(Error::BadAmount))
    );
    // Demanding the exact credit from a fee token reverts, and the
    // stray balance stays where it was.
    assert_eq!(
        client.try_sweep_token(&stray.clone(), &setup.freelancer.clone(), &100, &100),
        Err(Ok(Error::BadAmount))
    );
    assert_eq!(fee.balance(&setup.contract), 100);
    assert_eq!(fee.balance(&setup.freelancer), 0);

    // Both sides sign a floor the fee token can meet: the debit is
    // still the exact 100, the freelancer receives 99, and the job
    // escrow is untouched.
    assert_eq!(
        client.sweep_token(&stray.clone(), &setup.freelancer.clone(), &100, &99),
        100
    );
    assert_eq!(fee.balance(&setup.contract), 0);
    assert_eq!(fee.balance(&setup.freelancer), 99);
    assert_eq!(balance(&setup, &setup.contract), 500);
}

#[test]
fn approve_with_wrong_proof_hash_reverts() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 61));
    // An approval signed against a different delivery must not
    // release this one.
    assert_eq!(
        client.try_approve(&0, &hash(&setup.env, 62)),
        Err(Ok(Error::ProofMismatch))
    );
    assert_eq!(
        client.get_job().milestones.get_unchecked(0).state,
        MilestoneState::Submitted
    );
    assert_eq!(balance(&setup, &setup.freelancer), 0);
    client.approve(&0, &hash(&setup.env, 61));
    assert_eq!(balance(&setup, &setup.freelancer), 500);
}

#[test]
fn dispute_with_wrong_proof_hash_reverts() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 63));
    assert_eq!(
        client.try_dispute(&0, &hash(&setup.env, 64)),
        Err(Ok(Error::ProofMismatch))
    );
    assert_eq!(
        client.get_job().milestones.get_unchecked(0).state,
        MilestoneState::Submitted
    );
    client.dispute(&0, &hash(&setup.env, 63));
    assert_eq!(
        client.get_job().milestones.get_unchecked(0).state,
        MilestoneState::Disputed
    );
}

#[test]
fn reclaim_with_wrong_expected_refund_reverts() {
    let setup = setup(&[300, 700], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 65));
    advance(&setup.env, 86_400);
    // Signed for both milestones coming back, but milestone one was
    // delivered, so the refund that would execute is only 700.
    let payer_before = balance(&setup, &setup.payer);
    assert_eq!(
        client.try_reclaim_unsubmitted(&1000),
        Err(Ok(Error::BadAmount))
    );
    assert_eq!(balance(&setup, &setup.payer), payer_before);
    assert_eq!(
        client.get_job().milestones.get_unchecked(1).state,
        MilestoneState::Pending
    );
    assert_eq!(client.reclaim_unsubmitted(&700), 700);
    assert_eq!(balance(&setup, &setup.payer), payer_before + 700);
}

#[test]
fn dispute_all_with_wrong_expected_set_reverts() {
    let setup = setup(&[100, 200, 300], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 66));
    client.submit_proof(&1, &hash(&setup.env, 67));
    // Signed when one window was open; a second submission joined
    // the set before the batch landed. The same indexes in the
    // wrong order, or with one repeated, are not the signed set
    // either.
    for expected in [[0u32, 0], [1, 0]] {
        assert_eq!(
            client.try_dispute_all(&Vec::from_array(&setup.env, expected)),
            Err(Ok(Error::SetMismatch))
        );
    }
    assert_eq!(
        client.try_dispute_all(&Vec::from_array(&setup.env, [0u32])),
        Err(Ok(Error::SetMismatch))
    );
    for index in 0..2 {
        assert_eq!(
            client.get_job().milestones.get_unchecked(index).state,
            MilestoneState::Submitted
        );
    }
    let disputed = client.dispute_all(&Vec::from_array(&setup.env, [0u32, 1]));
    assert_eq!(disputed.len(), 2);
}

#[test]
fn dispute_all_signed_set_cannot_slide_to_a_same_size_set() {
    // The batch is signed for milestones 0 and 1. Before it lands,
    // milestone 2 is submitted and milestone 0 leaves its review
    // window, so the disputable set is now 1 and 2: same size,
    // different milestones. The signed set must revert and freeze
    // nothing; only the set that is actually open can be disputed.
    let setup = setup(&[100, 200, 300], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    client.submit_proof(&0, &hash(&setup.env, 70));
    advance(&setup.env, 1800);
    client.submit_proof(&1, &hash(&setup.env, 71));
    client.submit_proof(&2, &hash(&setup.env, 72));
    advance(&setup.env, 1800);
    assert_eq!(
        client.try_dispute_all(&Vec::from_array(&setup.env, [0u32, 1])),
        Err(Ok(Error::SetMismatch))
    );
    for index in 0..3 {
        assert_eq!(
            client.get_job().milestones.get_unchecked(index).state,
            MilestoneState::Submitted
        );
    }
    let disputed = client.dispute_all(&Vec::from_array(&setup.env, [1u32, 2]));
    assert_eq!(disputed, Vec::from_array(&setup.env, [1u32, 2]));
    assert_eq!(
        client.get_job().milestones.get_unchecked(0).state,
        MilestoneState::Submitted
    );
    for index in 1..3 {
        assert_eq!(
            client.get_job().milestones.get_unchecked(index).state,
            MilestoneState::Disputed
        );
    }
}

#[test]
fn funding_from_a_payer_who_does_not_hold_the_total_reverts() {
    // The fee token double permits overdrafts: its transfer moves
    // the exact amount whatever the sender holds. A payer holding
    // 400 against a 500 total must not fund the job into a
    // negative balance.
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);
    let payer = Address::generate(&env);
    let freelancer = Address::generate(&env);
    let token = env.register(FeeToken, (payer.clone(), 400i128));
    let contract = env.register(
        TahapPay,
        (
            payer.clone(),
            freelancer.clone(),
            token.clone(),
            Vec::from_array(&env, [500i128]),
            3600u64,
            1_086_400u64,
            1_086_400u64,
        ),
    );
    let client = TahapPayClient::new(&env, &contract);
    let fee = FeeTokenClient::new(&env, &token);

    assert_eq!(client.try_fund(), Err(Ok(Error::BadAmount)));
    assert!(!client.get_job().funded);
    assert_eq!(fee.balance(&payer), 400);
    assert_eq!(fee.balance(&contract), 0);
}

#[test]
fn payout_from_an_escrow_below_the_milestone_reverts() {
    // Same overdraft-permitting token on the payout side. The job
    // funds honestly, then the escrow is drained to 100 under a
    // 500 milestone. Approving must revert and leave the
    // milestone submitted, not pay 500 out of 100.
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);
    let payer = Address::generate(&env);
    let freelancer = Address::generate(&env);
    let token = env.register(FeeToken, (payer.clone(), 10_000i128));
    let contract = env.register(
        TahapPay,
        (
            payer.clone(),
            freelancer.clone(),
            token.clone(),
            Vec::from_array(&env, [500i128]),
            3600u64,
            1_086_400u64,
            1_086_400u64,
        ),
    );
    let client = TahapPayClient::new(&env, &contract);
    let fee = FeeTokenClient::new(&env, &token);
    client.fund();
    client.submit_proof(&0, &hash(&env, 73));
    fee.transfer(&contract, &payer, &400);
    assert_eq!(fee.balance(&contract), 100);

    assert_eq!(client.try_approve(&0, &hash(&env, 73)), Err(Ok(Error::BadAmount)));
    assert_eq!(
        client.get_job().milestones.get_unchecked(0).state,
        MilestoneState::Submitted
    );
    assert_eq!(fee.balance(&contract), 100);
    assert_eq!(fee.balance(&freelancer), 0);
}

#[test]
fn constructor_rejects_zero_addresses() {
    extern crate std;
    use std::panic::{catch_unwind, AssertUnwindSafe};
    // The all-zero payload in both representable forms: account and
    // contract. Each position is tried, with the other two addresses
    // valid and distinct, so the zero is the only defect. A real
    // token is used where the token is not the zero under test.
    let zero_account = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    let zero_contract = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
    for zero in [zero_account, zero_contract] {
        for position in 0..3 {
            let env = Env::default();
            env.mock_all_auths();
            env.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);
            let payer = Address::generate(&env);
            let freelancer = Address::generate(&env);
            let token_admin = Address::generate(&env);
            let token = env
                .register_stellar_asset_contract_v2(token_admin)
                .address();
            let zero_address = Address::from_str(&env, zero);
            let (payer, freelancer, token) = match position {
                0 => (zero_address, freelancer, token),
                1 => (payer, zero_address, token),
                _ => (payer, freelancer, zero_address),
            };
            let result = catch_unwind(AssertUnwindSafe(|| {
                env.register(
                    TahapPay,
                    (
                        payer,
                        freelancer,
                        token,
                        Vec::from_array(&env, [100i128]),
                        3600u64,
                        2_000_000u64,
                        2_000_000u64,
                    ),
                )
            }));
            assert!(result.is_err(), "zero {zero} at position {position}");
        }
    }
}

#[test]
fn sweep_token_rejects_token_equal_to_a_party_or_this_contract() {
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    // The stray token may not be the payer, the freelancer, or this
    // contract: its transfer would run with that party's authority.
    // The check fires before any balance or signature handling, so
    // the amounts here never get a chance to matter.
    for bad_token in [&setup.payer, &setup.freelancer, &setup.contract] {
        assert_eq!(
            client.try_sweep_token(bad_token, &setup.payer.clone(), &1, &1),
            Err(Ok(Error::DegenerateAddress))
        );
    }
    assert_eq!(balance(&setup, &setup.contract), 500);
}

#[test]
fn sweeps_reject_zero_recipient_and_zero_token() {
    // A zero recipient can never move what it receives: nobody
    // holds the zero account key and no contract sits at the zero
    // contract id. Both sweeps refuse it in either address form,
    // and sweep_token refuses a zero token outright instead of
    // relying on the executable check to catch it later.
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    let mint = token::StellarAssetClient::new(&setup.env, &setup.token);
    mint.mint(&setup.contract, &100);
    let other_admin = Address::generate(&setup.env);
    let other = setup
        .env
        .register_stellar_asset_contract_v2(other_admin)
        .address();
    token::StellarAssetClient::new(&setup.env, &other).mint(&setup.contract, &77);

    let zero_account = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    let zero_contract = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
    for zero in [zero_account, zero_contract] {
        let zero_address = Address::from_str(&setup.env, zero);
        assert_eq!(
            client.try_sweep_excess(&zero_address, &100),
            Err(Ok(Error::DegenerateAddress)),
            "zero recipient {zero} for sweep_excess"
        );
        assert_eq!(
            client.try_sweep_token(&other.clone(), &zero_address, &77, &77),
            Err(Ok(Error::DegenerateAddress)),
            "zero recipient {zero} for sweep_token"
        );
        assert_eq!(
            client.try_sweep_token(&zero_address, &setup.payer.clone(), &1, &1),
            Err(Ok(Error::DegenerateAddress)),
            "zero token {zero} for sweep_token"
        );
    }

    // Nothing moved, and the rejected attempts do not wedge the
    // real sweeps.
    assert_eq!(balance(&setup, &setup.contract), 600);
    assert_eq!(
        token::Client::new(&setup.env, &other).balance(&setup.contract),
        77
    );
    assert_eq!(client.sweep_excess(&setup.payer.clone(), &100), 100);
    assert_eq!(
        client.sweep_token(&other.clone(), &setup.freelancer.clone(), &77, &77),
        77
    );
    assert_eq!(balance(&setup, &setup.contract), 500);
}

#[test]
fn constructor_rejects_freelancer_that_can_never_sign() {
    extern crate std;
    use std::panic::{catch_unwind, AssertUnwindSafe};
    // A StellarAsset contract can never authorize a job call, so
    // naming one as freelancer would fund a job nobody can
    // submit, claim, resolve, or cancel. Mocked auths would hide
    // that in the happy tests, so the rejection has to happen at
    // creation, beside the zero-address rejection.
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|ledger| ledger.timestamp = 1_000_000);
    let payer = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let other_admin = Address::generate(&env);
    let asset = env
        .register_stellar_asset_contract_v2(other_admin)
        .address();
    let result = catch_unwind(AssertUnwindSafe(|| {
        env.register(
            TahapPay,
            (
                payer,
                asset,
                token,
                Vec::from_array(&env, [100i128]),
                3600u64,
                2_000_000u64,
                2_000_000u64,
            ),
        )
    }));
    assert!(result.is_err());
}

#[test]
fn sweeps_reject_recipient_that_can_never_move_tokens() {
    // A third asset's StellarAsset contract only ever moves its
    // own asset, so sweeping job-token excess or a stray token to
    // it would turn the rescue into a permanent lock. Both sweeps
    // refuse it, and the real sweeps still work afterwards.
    let setup = setup(&[500], 3600, 86_400);
    let client = client(&setup);
    client.fund();
    let mint = token::StellarAssetClient::new(&setup.env, &setup.token);
    mint.mint(&setup.contract, &100);
    let other_admin = Address::generate(&setup.env);
    let other = setup
        .env
        .register_stellar_asset_contract_v2(other_admin)
        .address();
    token::StellarAssetClient::new(&setup.env, &other).mint(&setup.contract, &77);
    let third_admin = Address::generate(&setup.env);
    let third = setup
        .env
        .register_stellar_asset_contract_v2(third_admin)
        .address();

    assert_eq!(
        client.try_sweep_excess(&third.clone(), &100),
        Err(Ok(Error::DegenerateAddress))
    );
    assert_eq!(
        client.try_sweep_token(&other.clone(), &third.clone(), &77, &77),
        Err(Ok(Error::DegenerateAddress))
    );
    assert_eq!(balance(&setup, &setup.contract), 600);
    assert_eq!(client.sweep_excess(&setup.payer.clone(), &100), 100);
    assert_eq!(
        client.sweep_token(&other.clone(), &setup.freelancer.clone(), &77, &77),
        77
    );
    assert_eq!(balance(&setup, &setup.contract), 500);
}
