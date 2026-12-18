#![cfg(test)]

extern crate std;

use super::*;
use cryptara_policy::{PolicyContract, PolicyContractClient};
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Ledger as _,
    },
    token::StellarAssetClient,
    Address, Env,
};

const INITIAL_TIMESTAMP: u64 = 1_700_000_000;

fn setup() -> (
    Env,
    VaultContractClient<'static>,
    Address,
    Address,
    Address,
    Address,
) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(INITIAL_TIMESTAMP);
    env.ledger().set_sequence_number(1_000);

    let policy_id = env.register(PolicyContract, ());
    let policy_client = PolicyContractClient::new(&env, &policy_id);

    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let user = Address::generate(&env);

    policy_client.initialize(&owner, &owner, &agent);
    policy_client.set_limits(&10_000_000_000i128, &100, &5_000_000_000i128);

    let stellar = env.register_stellar_asset_contract_v2(agent.clone());
    let token = stellar.address();
    policy_client.allow_asset(&token);

    let vault_id = env.register(VaultContract, ());
    let vault_client = VaultContractClient::new(&env, &vault_id);
    vault_client.initialize(&policy_id, &agent);

    let token_client = StellarAssetClient::new(&env, &token);
    token_client.mint(&user, &1_000_000_000i128);

    (env, vault_client, agent, user, token, policy_id)
}

#[test]
fn deposit_and_withdraw() {
    let (env, vault, _agent, user, token, policy_id) = setup();

    vault.deposit(&user, &token, &100_000_000i128);
    assert_eq!(vault.user_balance(&user, &token), 100_000_000);

    let policy_client = PolicyContractClient::new(&env, &policy_id);
    let decision = policy_client.apply_policy(
        &user,
        &100_000_000i128,
        &50,
        &(INITIAL_TIMESTAMP + 3_600),
    );
    let intent = policy_client.create_intent(
        &decision,
        &token,
        &100_000_000i128,
        &(INITIAL_TIMESTAMP + 1_800),
        &50,
    );

    vault.withdraw(&token, &50_000_000i128, &user, &intent);

    assert_eq!(vault.user_balance(&user, &token), 50_000_000);
}

#[test]
fn user_withdraw_escape_hatch() {
    let (_env, vault, _agent, user, token, _policy_id) = setup();

    vault.deposit(&user, &token, &100_000_000i128);
    vault.user_withdraw(&user, &token, &40_000_000i128);

    assert_eq!(vault.user_balance(&user, &token), 60_000_000);
}

#[test]
fn user_withdraw_rejects_over_balance() {
    let (_env, vault, _agent, user, token, _policy_id) = setup();

    vault.deposit(&user, &token, &10_000_000i128);

    let result = vault.try_user_withdraw(&user, &token, &20_000_000i128);
    assert_eq!(result, Err(Ok(VaultError::InsufficientBalance)));
    assert_eq!(vault.user_balance(&user, &token), 10_000_000);
}

#[test]
fn reject_zero_and_negative_deposit() {
    let (_env, vault, _agent, user, token, _policy_id) = setup();

    for amount in [0i128, -1i128, i128::MIN] {
        let result = vault.try_deposit(&user, &token, &amount);
        assert_eq!(
            result,
            Err(Ok(VaultError::ZeroAmount)),
            "deposit of {amount} should be rejected"
        );
    }
    assert_eq!(vault.user_balance(&user, &token), 0);
}

#[test]
fn reject_zero_and_negative_withdraw() {
    let (env, vault, _agent, user, token, policy_id) = setup();

    vault.deposit(&user, &token, &100_000_000i128);

    let policy_client = PolicyContractClient::new(&env, &policy_id);
    let decision = policy_client.apply_policy(
        &user,
        &100_000_000i128,
        &50,
        &(INITIAL_TIMESTAMP + 3_600),
    );
    let intent = policy_client.create_intent(
        &decision,
        &token,
        &100_000_000i128,
        &(INITIAL_TIMESTAMP + 1_800),
        &50,
    );

    for amount in [0i128, -1i128, i128::MIN] {
        let result = vault.try_withdraw(&token, &amount, &user, &intent);
        assert_eq!(
            result,
            Err(Ok(VaultError::ZeroAmount)),
            "withdraw of {amount} should be rejected"
        );
    }
    assert_eq!(vault.user_balance(&user, &token), 100_000_000);
}

#[test]
fn deposit_overflow_is_structured_error() {
    let (env, vault, _agent, user, token, _policy_id) = setup();

    // Seed the stored balance near i128::MAX so a subsequent deposit overflows.
    let balance_key = DataKey::Balance(user.clone(), token.clone());
    env.as_contract(&vault.address, || {
        env.storage()
            .persistent()
            .set(&balance_key, &(i128::MAX - 1));
    });

    let result = vault.try_deposit(&user, &token, &10i128);
    assert_eq!(result, Err(Ok(VaultError::AmountOverflow)));
    assert_eq!(vault.user_balance(&user, &token), i128::MAX - 1);
}

#[test]
fn reject_reused_intent() {
    let (env, vault, _agent, user, token, policy_id) = setup();

    vault.deposit(&user, &token, &100_000_000i128);

    let policy_client = PolicyContractClient::new(&env, &policy_id);
    let decision = policy_client.apply_policy(
        &user,
        &100_000_000i128,
        &50,
        &(INITIAL_TIMESTAMP + 3_600),
    );
    let intent = policy_client.create_intent(
        &decision,
        &token,
        &50_000_000i128,
        &(INITIAL_TIMESTAMP + 1_800),
        &50,
    );

    vault.withdraw(&token, &50_000_000i128, &user, &intent);

    let replay = vault.try_withdraw(&token, &50_000_000i128, &user, &intent);
    assert_eq!(replay, Err(Ok(VaultError::IntentAlreadyConsumed)));
    assert_eq!(vault.user_balance(&user, &token), 50_000_000);
}

#[test]
fn withdraw_insufficient_balance_is_structured_error() {
    let (env, vault, _agent, user, token, policy_id) = setup();

    vault.deposit(&user, &token, &10_000_000i128);

    let policy_client = PolicyContractClient::new(&env, &policy_id);
    let decision = policy_client.apply_policy(
        &user,
        &50_000_000i128,
        &50,
        &(INITIAL_TIMESTAMP + 3_600),
    );
    let intent = policy_client.create_intent(
        &decision,
        &token,
        &20_000_000i128,
        &(INITIAL_TIMESTAMP + 1_800),
        &50,
    );

    let result = vault.try_withdraw(&token, &20_000_000i128, &user, &intent);
    assert_eq!(result, Err(Ok(VaultError::InsufficientBalance)));
    assert_eq!(vault.user_balance(&user, &token), 10_000_000);
}

#[test]
fn instance_ttl_extends_below_threshold() {
    let (env, vault, _agent, user, token, _policy_id) = setup();

    vault.deposit(&user, &token, &100_000_000i128);

    // Advance past the instance TTL threshold and touch the contract.
    env.ledger()
        .set_sequence_number(env.ledger().sequence() + INSTANCE_TTL_THRESHOLD + 1);
    vault.user_balance(&user, &token);

    let ttl = env.as_contract(&vault.address, || env.storage().instance().get_ttl());
    assert!(ttl >= INSTANCE_TTL_THRESHOLD);
}

#[test]
fn balance_survives_180_day_progression() {
    let (env, vault, _agent, user, token, _policy_id) = setup();

    vault.deposit(&user, &token, &100_000_000i128);

    // 180 days at ~5s/ledger, advancing in chunks so each read bumps TTLs.
    let total_ledgers: u32 = 180 * 24 * 60 * 60 / 5;
    let chunk: u32 = 500_000;
    let mut advanced: u32 = 0;
    while advanced < total_ledgers {
        let step = core::cmp::min(chunk, total_ledgers - advanced);
        env.ledger()
            .set_sequence_number(env.ledger().sequence() + step);
        advanced += step;
        assert_eq!(vault.user_balance(&user, &token), 100_000_000);
    }

    let balance_key = DataKey::Balance(user.clone(), token.clone());
    let ttl = env.as_contract(&vault.address, || {
        env.storage().persistent().get_ttl(&balance_key)
    });
    assert!(ttl >= LEDGER_TTL_THRESHOLD);
}

#[test]
fn active_authorization_survives_180_day_progression() {
    let (env, vault, _agent, user, token, policy_id) = setup();

    vault.deposit(&user, &token, &100_000_000i128);

    let policy_client = PolicyContractClient::new(&env, &policy_id);
    let decision = policy_client.apply_policy(
        &user,
        &100_000_000i128,
        &50,
        &(INITIAL_TIMESTAMP + 3_600),
    );
    let intent = policy_client.create_intent(
        &decision,
        &token,
        &100_000_000i128,
        &(INITIAL_TIMESTAMP + 1_800),
        &50,
    );

    // Advance in chunks to simulate 180 days of ledger progression while keeping entries alive.
    let total_ledgers: u32 = 180 * 24 * 60 * 60 / 5;
    let chunk: u32 = 500_000;
    let mut advanced: u32 = 0;
    while advanced < total_ledgers {
        let step = core::cmp::min(chunk, total_ledgers - advanced);
        env.ledger()
            .set_sequence_number(env.ledger().sequence() + step);
        advanced += step;
        let _ = vault.user_balance(&user, &token);
    }

    vault.withdraw(&token, &50_000_000i128, &user, &intent);
    assert_eq!(vault.user_balance(&user, &token), 50_000_000);

    let consumed_key = DataKey::ConsumedIntent(intent.clone());
    let ttl = env.as_contract(&vault.address, || {
        env.storage().persistent().get_ttl(&consumed_key)
    });
    assert!(ttl >= LEDGER_TTL_THRESHOLD);
}
