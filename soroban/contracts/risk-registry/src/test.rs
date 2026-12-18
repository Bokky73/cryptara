extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    vec, Address, BytesN, Env, IntoVal, String, Symbol,
};

fn setup() -> (Env, RiskRegistryClient<'static>, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_700_000_000);
    let contract_id = env.register(RiskRegistry, ());
    let client = RiskRegistryClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let publisher = Address::generate(&env);
    client.initialize(&admin, &vec![&env, publisher.clone()]);
    (env, client, admin, publisher)
}

fn make_asset_id(env: &Env, fill: u8) -> BytesN<32> {
    BytesN::from_array(env, &[fill; 32])
}

fn make_report_hash(env: &Env, fill: u8) -> BytesN<32> {
    BytesN::from_array(env, &[fill; 32])
}

fn make_input(
    env: &Env,
    asset_fill: u8,
    hash_fill: u8,
    score: u32,
    confidence_bps: u32,
) -> RiskRecordInput {
    make_input_with_verdict(env, asset_fill, hash_fill, score, confidence_bps, "WARN")
}

fn make_input_with_verdict(
    env: &Env,
    asset_fill: u8,
    hash_fill: u8,
    score: u32,
    confidence_bps: u32,
    verdict: &str,
) -> RiskRecordInput {
    RiskRecordInput {
        asset_id: make_asset_id(env, asset_fill),
        network: Symbol::new(env, "testnet"),
        asset_label: String::from_str(env, "XLM"),
        score,
        confidence_bps,
        verdict: Symbol::new(env, verdict),
        report_hash: make_report_hash(env, hash_fill),
        evidence_uri: String::from_str(env, "ipfs://"),
        updated_at: 1_700_000_000,
    }
}

// ─── Initialization ─────────────────────────────────────────────────

#[test]
fn initializes_with_admin_and_publishers() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_700_000_000);
    let contract_id = env.register(RiskRegistry, ());
    let client = RiskRegistryClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let publisher = Address::generate(&env);

    client.initialize(&admin, &vec![&env, publisher.clone()]);

    assert_eq!(client.admin(), admin);
    assert!(client.is_publisher(&publisher));
    assert!(!client.is_paused());
    assert_eq!(client.pending_admin(), None);
    assert_eq!(client.version(), 2);
}

#[test]
fn rejects_double_initialization() {
    let (env, client, _admin, _publisher) = setup();
    let other_admin = Address::generate(&env);
    let result = client.try_initialize(&other_admin, &vec![&env]);
    assert_eq!(result, Err(Ok(RegistryError::AlreadyInitialized)));
}

#[test]
fn uninitialized_contract_rejects_calls() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_700_000_000);
    let contract_id = env.register(RiskRegistry, ());
    let client = RiskRegistryClient::new(&env, &contract_id);

    let asset_id = make_asset_id(&env, 1);
    let report_hash = make_report_hash(&env, 2);
    let network = Symbol::new(&env, "testnet");

    let result = client.try_publish_risk(
        &Address::generate(&env),
        &asset_id,
        &network,
        &String::from_str(&env, "XLM"),
        &50,
        &10_000,
        &Symbol::new(&env, "WARN"),
        &report_hash,
        &String::from_str(&env, "ipfs://"),
        &1_700_000_000,
    );
    assert_eq!(result, Err(Ok(RegistryError::NotInitialized)));
}

// ─── Authorization ──────────────────────────────────────────────────

#[test]
fn unauthorized_publisher_cannot_publish() {
    let (env, client, _admin, _publisher) = setup();
    let unknown = Address::generate(&env);
    let asset_id = make_asset_id(&env, 1);
    let report_hash = make_report_hash(&env, 2);
    let network = Symbol::new(&env, "testnet");

    let result = client.try_publish_risk(
        &unknown,
        &asset_id,
        &network,
        &String::from_str(&env, "XLM"),
        &50,
        &10_000,
        &Symbol::new(&env, "WARN"),
        &report_hash,
        &String::from_str(&env, "ipfs://"),
        &1_700_000_000,
    );
    assert_eq!(result, Err(Ok(RegistryError::UnauthorizedPublisher)));
}

#[test]
fn admin_can_authorize_and_revoke_publisher() {
    let (_env, client, _admin, publisher) = setup();
    assert!(client.is_publisher(&publisher));

    client.set_publisher(&publisher, &false);
    assert!(!client.is_publisher(&publisher));

    client.set_publisher(&publisher, &true);
    assert!(client.is_publisher(&publisher));
}

#[test]
fn non_admin_cannot_set_publisher() {
    let env = Env::default();
    env.ledger().set_timestamp(1_700_000_000);
    let contract_id = env.register(RiskRegistry, ());
    let client = RiskRegistryClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let publisher = Address::generate(&env);
    let stranger = Address::generate(&env);

    let publishers = vec![&env, publisher];
    client
        .mock_auths(&[MockAuth {
            address: &admin,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "initialize",
                args: (&admin, &publishers).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .initialize(&admin, &publishers);

    let replacement = Address::generate(&env);
    let result = client
        .mock_auths(&[MockAuth {
            address: &stranger,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "set_publisher",
                args: (&replacement, &true).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_set_publisher(&replacement, &true);
    assert!(
        result.is_err(),
        "Non-admin must not be able to set publishers"
    );
}

#[test]
fn non_admin_cannot_pause_or_propose_admin() {
    let env = Env::default();
    env.ledger().set_timestamp(1_700_000_000);
    let contract_id = env.register(RiskRegistry, ());
    let client = RiskRegistryClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let publisher = Address::generate(&env);
    let stranger = Address::generate(&env);

    let publishers = vec![&env, publisher];
    client
        .mock_auths(&[MockAuth {
            address: &admin,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "initialize",
                args: (&admin, &publishers).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .initialize(&admin, &publishers);

    let pause_res = client
        .mock_auths(&[MockAuth {
            address: &stranger,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "pause",
                args: soroban_sdk::Vec::new(&env),
                sub_invokes: &[],
            },
        }])
        .try_pause();
    assert!(pause_res.is_err(), "Non-admin must not be able to pause");

    let next_admin = Address::generate(&env);
    let propose_res = client
        .mock_auths(&[MockAuth {
            address: &stranger,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "propose_admin",
                args: (&next_admin,).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_propose_admin(&next_admin);
    assert!(
        propose_res.is_err(),
        "Non-admin must not be able to propose a new admin"
    );
}

// ─── Bounds & Verdict Allowlist ─────────────────────────────────────

#[test]
fn rejects_invalid_score() {
    let (env, client, _admin, publisher) = setup();
    let asset_id = make_asset_id(&env, 1);
    let report_hash = make_report_hash(&env, 2);
    let network = Symbol::new(&env, "testnet");

    let result = client.try_publish_risk(
        &publisher,
        &asset_id,
        &network,
        &String::from_str(&env, "XLM"),
        &101,
        &10_000,
        &Symbol::new(&env, "WARN"),
        &report_hash,
        &String::from_str(&env, "ipfs://"),
        &1_700_000_000,
    );
    assert_eq!(result, Err(Ok(RegistryError::InvalidScore)));
}

#[test]
fn rejects_invalid_confidence() {
    let (env, client, _admin, publisher) = setup();
    let asset_id = make_asset_id(&env, 1);
    let report_hash = make_report_hash(&env, 2);
    let network = Symbol::new(&env, "testnet");

    let result = client.try_publish_risk(
        &publisher,
        &asset_id,
        &network,
        &String::from_str(&env, "XLM"),
        &50,
        &10_001,
        &Symbol::new(&env, "WARN"),
        &report_hash,
        &String::from_str(&env, "ipfs://"),
        &1_700_000_000,
    );
    assert_eq!(result, Err(Ok(RegistryError::InvalidConfidence)));
}

#[test]
fn rejects_long_asset_label() {
    let (env, client, _admin, publisher) = setup();
    let asset_id = make_asset_id(&env, 1);
    let report_hash = make_report_hash(&env, 2);
    let network = Symbol::new(&env, "testnet");

    let long_label = String::from_str(&env, &"A".repeat(65));
    let result = client.try_publish_risk(
        &publisher,
        &asset_id,
        &network,
        &long_label,
        &50,
        &10_000,
        &Symbol::new(&env, "WARN"),
        &report_hash,
        &String::from_str(&env, "ipfs://"),
        &1_700_000_000,
    );
    assert_eq!(result, Err(Ok(RegistryError::InvalidAssetLabel)));
}

#[test]
fn accepts_all_canonical_verdicts_and_rejects_unrecognized_verdict() {
    let (env, client, _admin, publisher) = setup();
    let network = Symbol::new(&env, "testnet");

    let canonical = ["ALLOW", "WARN", "BLOCK", "LOW", "MEDIUM", "HIGH", "CRITICAL"];
    for (idx, verdict) in canonical.iter().enumerate() {
        let asset_id = make_asset_id(&env, (idx as u8) + 1);
        let report_hash = make_report_hash(&env, (idx as u8) + 10);
        let rec = client.publish_risk(
            &publisher,
            &asset_id,
            &network,
            &String::from_str(&env, "XLM"),
            &40,
            &9_500,
            &Symbol::new(&env, verdict),
            &report_hash,
            &String::from_str(&env, "ipfs://"),
            &1_700_000_000,
        );
        assert_eq!(rec.verdict, Symbol::new(&env, verdict));
    }

    // Unrecognized verdict must be rejected with RegistryError::InvalidVerdict
    let bad_asset = make_asset_id(&env, 99);
    let bad_res = client.try_publish_risk(
        &publisher,
        &bad_asset,
        &network,
        &String::from_str(&env, "XLM"),
        &40,
        &9_500,
        &Symbol::new(&env, "watch"),
        &make_report_hash(&env, 99),
        &String::from_str(&env, "ipfs://"),
        &1_700_000_000,
    );
    assert_eq!(bad_res, Err(Ok(RegistryError::InvalidVerdict)));

    // Batch publish containing an invalid verdict must roll back atomically
    let batch = vec![
        &env,
        make_input_with_verdict(&env, 80, 80, 20, 9_000, "ALLOW"),
        make_input_with_verdict(&env, 81, 81, 80, 9_000, "UNKNOWN"),
    ];
    let batch_res = client.try_publish_batch(&publisher, &batch);
    assert_eq!(batch_res, Err(Ok(RegistryError::InvalidVerdict)));
    assert!(client.get_risk(&make_asset_id(&env, 80), &network).is_none());
}

// ─── Revision Chaining & Historical Lookup ──────────────────────────

#[test]
fn genesis_record_has_zero_prev_hash_and_revision_one() {
    let (env, client, _admin, publisher) = setup();
    let asset_id = make_asset_id(&env, 1);
    let report_hash = make_report_hash(&env, 2);
    let network = Symbol::new(&env, "testnet");

    client.publish_risk(
        &publisher,
        &asset_id,
        &network,
        &String::from_str(&env, "XLM"),
        &50,
        &10_000,
        &Symbol::new(&env, "WARN"),
        &report_hash,
        &String::from_str(&env, "ipfs://"),
        &1_700_000_000,
    );

    let record = client.get_risk(&asset_id, &network).unwrap();
    assert_eq!(record.revision, 1);
    assert_eq!(record.prev_report_hash, BytesN::from_array(&env, &[0u8; 32]));
    assert_eq!(record.report_hash, report_hash);

    let rev1 = client.get_risk_revision(&asset_id, &network, &1).unwrap();
    assert_eq!(rev1, record);
}

#[test]
fn subsequent_record_links_prev_hash_and_preserves_historical_revisions() {
    let (env, client, _admin, publisher) = setup();
    let asset_id = make_asset_id(&env, 1);
    let network = Symbol::new(&env, "testnet");
    let first_hash = make_report_hash(&env, 2);
    let second_hash = make_report_hash(&env, 3);

    client.publish_risk(
        &publisher,
        &asset_id,
        &network,
        &String::from_str(&env, "XLM"),
        &25,
        &10_000,
        &Symbol::new(&env, "ALLOW"),
        &first_hash,
        &String::from_str(&env, "ipfs://rev1"),
        &1_700_000_000,
    );
    client.publish_risk(
        &publisher,
        &asset_id,
        &network,
        &String::from_str(&env, "XLM"),
        &85,
        &9_000,
        &Symbol::new(&env, "CRITICAL"),
        &second_hash,
        &String::from_str(&env, "ipfs://rev2"),
        &1_700_000_000,
    );

    let latest = client.get_risk(&asset_id, &network).unwrap();
    assert_eq!(latest.revision, 2);
    assert_eq!(latest.prev_report_hash, first_hash);
    assert_eq!(latest.report_hash, second_hash);
    assert_eq!(latest.score, 85);
    assert_eq!(latest.verdict, Symbol::new(&env, "CRITICAL"));

    // Both historical revisions remain independently queryable
    let rev1 = client.get_risk_revision(&asset_id, &network, &1).unwrap();
    assert_eq!(rev1.revision, 1);
    assert_eq!(rev1.prev_report_hash, BytesN::from_array(&env, &[0u8; 32]));
    assert_eq!(rev1.report_hash, first_hash);
    assert_eq!(rev1.score, 25);
    assert_eq!(rev1.verdict, Symbol::new(&env, "ALLOW"));

    let rev2 = client.get_risk_revision(&asset_id, &network, &2).unwrap();
    assert_eq!(rev2, latest);

    assert!(client.get_risk_revision(&asset_id, &network, &3).is_none());
}

// ─── Pause Circuit Breaker ──────────────────────────────────────────

#[test]
fn pause_blocks_publishing_and_unpause_restores_it() {
    let (env, client, _admin, publisher) = setup();
    let asset_id = make_asset_id(&env, 7);
    let network = Symbol::new(&env, "testnet");

    client.pause();
    assert!(client.is_paused());

    let single_res = client.try_publish_risk(
        &publisher,
        &asset_id,
        &network,
        &String::from_str(&env, "XLM"),
        &50,
        &9_000,
        &Symbol::new(&env, "WARN"),
        &make_report_hash(&env, 7),
        &String::from_str(&env, "ipfs://"),
        &1_700_000_000,
    );
    assert_eq!(single_res, Err(Ok(RegistryError::ContractPaused)));

    let batch_res = client.try_publish_batch(
        &publisher,
        &vec![&env, make_input(&env, 7, 7, 50, 9_000)],
    );
    assert_eq!(batch_res, Err(Ok(RegistryError::ContractPaused)));

    client.unpause();
    assert!(!client.is_paused());

    let published = client.publish_risk(
        &publisher,
        &asset_id,
        &network,
        &String::from_str(&env, "XLM"),
        &50,
        &9_000,
        &Symbol::new(&env, "WARN"),
        &make_report_hash(&env, 7),
        &String::from_str(&env, "ipfs://"),
        &1_700_000_000,
    );
    assert_eq!(published.revision, 1);
}

// ─── Two-Step Admin Transfer ────────────────────────────────────────

#[test]
fn two_step_admin_transfer_requires_propose_and_accept() {
    let (env, client, admin, _publisher) = setup();

    // Accepting before any proposal fails with NoPendingAdmin
    assert_eq!(client.try_accept_admin(), Err(Ok(RegistryError::NoPendingAdmin)));

    // Proposing the current admin fails with InvalidAdmin
    assert_eq!(
        client.try_propose_admin(&admin),
        Err(Ok(RegistryError::InvalidAdmin))
    );

    let new_admin = Address::generate(&env);
    client.propose_admin(&new_admin);
    assert_eq!(client.admin(), admin);
    assert_eq!(client.pending_admin(), Some(new_admin.clone()));

    client.accept_admin();
    assert_eq!(client.admin(), new_admin);
    assert_eq!(client.pending_admin(), None);

    // Accepting again now fails because PendingAdmin was cleared
    assert_eq!(client.try_accept_admin(), Err(Ok(RegistryError::NoPendingAdmin)));
}

#[test]
fn accept_admin_rejects_non_pending_caller() {
    let env = Env::default();
    env.ledger().set_timestamp(1_700_000_000);
    let contract_id = env.register(RiskRegistry, ());
    let client = RiskRegistryClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let new_admin = Address::generate(&env);
    let stranger = Address::generate(&env);
    let publishers = vec![&env, Address::generate(&env)];

    client
        .mock_auths(&[MockAuth {
            address: &admin,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "initialize",
                args: (&admin, &publishers).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .initialize(&admin, &publishers);

    client
        .mock_auths(&[MockAuth {
            address: &admin,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "propose_admin",
                args: (&new_admin,).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .propose_admin(&new_admin);

    // Stranger cannot accept admin transfer
    let stranger_accept = client
        .mock_auths(&[MockAuth {
            address: &stranger,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "accept_admin",
                args: soroban_sdk::Vec::new(&env),
                sub_invokes: &[],
            },
        }])
        .try_accept_admin();
    assert!(stranger_accept.is_err());

    // Pending admin succeeds
    client
        .mock_auths(&[MockAuth {
            address: &new_admin,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "accept_admin",
                args: soroban_sdk::Vec::new(&env),
                sub_invokes: &[],
            },
        }])
        .accept_admin();
    assert_eq!(client.admin(), new_admin);
}

// ─── Batch publish ──────────────────────────────────────────────────

#[test]
fn publish_batch_publishes_multiple_records() {
    let (env, client, _admin, publisher) = setup();
    let records = vec![
        &env,
        make_input(&env, 1, 10, 50, 10_000),
        make_input(&env, 2, 20, 60, 9_000),
    ];

    client.publish_batch(&publisher, &records);

    let network = Symbol::new(&env, "testnet");
    let r1 = client.get_risk(&make_asset_id(&env, 1), &network).unwrap();
    let r2 = client.get_risk(&make_asset_id(&env, 2), &network).unwrap();
    assert_eq!(r1.revision, 1);
    assert_eq!(r2.revision, 1);
    assert_eq!(r1.report_hash, make_report_hash(&env, 10));
    assert_eq!(r2.report_hash, make_report_hash(&env, 20));
}

#[test]
fn publish_batch_rejects_oversized_batch() {
    let (env, client, _admin, publisher) = setup();
    let mut records = vec![&env];
    for i in 0..11u8 {
        records.push_back(make_input(&env, i, i, 50, 10_000));
    }

    let result = client.try_publish_batch(&publisher, &records);
    assert_eq!(result, Err(Ok(RegistryError::BatchTooLarge)));
}

#[test]
fn publish_batch_rolls_back_on_invalid_score() {
    let (env, client, _admin, publisher) = setup();
    let records = vec![
        &env,
        make_input(&env, 1, 10, 50, 10_000),
        make_input(&env, 2, 20, 101, 10_000),
    ];

    let result = client.try_publish_batch(&publisher, &records);
    assert_eq!(result, Err(Ok(RegistryError::InvalidScore)));

    let network = Symbol::new(&env, "testnet");
    assert!(client.get_risk(&make_asset_id(&env, 1), &network).is_none());
    assert!(client.get_risk(&make_asset_id(&env, 2), &network).is_none());
}

#[test]
fn publish_batch_rolls_back_on_invalid_confidence() {
    let (env, client, _admin, publisher) = setup();
    let records = vec![
        &env,
        make_input(&env, 1, 10, 50, 10_000),
        make_input(&env, 2, 20, 50, 10_001),
    ];

    let result = client.try_publish_batch(&publisher, &records);
    assert_eq!(result, Err(Ok(RegistryError::InvalidConfidence)));

    let network = Symbol::new(&env, "testnet");
    assert!(client.get_risk(&make_asset_id(&env, 1), &network).is_none());
}

#[test]
fn publish_batch_chains_revisions_across_calls_and_indexes_history() {
    let (env, client, _admin, publisher) = setup();
    let network = Symbol::new(&env, "testnet");
    let asset_id = make_asset_id(&env, 1);

    let first = vec![&env, make_input_with_verdict(&env, 1, 10, 50, 10_000, "LOW")];
    client.publish_batch(&publisher, &first);

    let second = vec![&env, make_input_with_verdict(&env, 1, 11, 55, 9_500, "HIGH")];
    client.publish_batch(&publisher, &second);

    let record = client.get_risk(&asset_id, &network).unwrap();
    assert_eq!(record.revision, 2);
    assert_eq!(record.prev_report_hash, make_report_hash(&env, 10));
    assert_eq!(record.report_hash, make_report_hash(&env, 11));

    let rev1 = client.get_risk_revision(&asset_id, &network, &1).unwrap();
    assert_eq!(rev1.revision, 1);
    assert_eq!(rev1.report_hash, make_report_hash(&env, 10));
    assert_eq!(rev1.verdict, Symbol::new(&env, "LOW"));

    let rev2 = client.get_risk_revision(&asset_id, &network, &2).unwrap();
    assert_eq!(rev2, record);
}
