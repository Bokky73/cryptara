#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    vec, Address, BytesN, Env, FromVal, IntoVal, String, Symbol, Val, Vec as SorobanVec,
};

const INSTANCE_TTL_THRESHOLD: u32 = 30 * 24 * 60 * 60 / 5;
const INSTANCE_TTL_EXTEND_TO: u32 = 120 * 24 * 60 * 60 / 5;

const LEDGER_TTL_THRESHOLD: u32 = 60 * 24 * 60 * 60 / 5;
const LEDGER_TTL_EXTEND_TO: u32 = 365 * 24 * 60 * 60 / 5;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Policy,
    Agent,
    ConsumedIntent(BytesN<32>),
    Balance(Address, Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    NotAgent = 1,
    ZeroAmount = 2,
    ZeroRecipient = 3,
    IntentInvalid = 4,
    PolicyCallFailed = 5,
    IntentAlreadyConsumed = 6,
    UserMismatch = 7,
    InsufficientBalance = 8,
    AmountOverflow = 9,
}

#[contractevent]
pub struct Withdrawn {
    #[topic]
    pub user: Address,
    #[topic]
    pub token: Address,
    pub amount: i128,
    #[topic]
    pub intent_hash: BytesN<32>,
}

#[contractevent]
pub struct UserWithdrawn {
    #[topic]
    pub user: Address,
    #[topic]
    pub token: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Deposited {
    #[topic]
    pub user: Address,
    #[topic]
    pub token: Address,
    pub amount: i128,
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
}

fn extend_entry(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, LEDGER_TTL_THRESHOLD, LEDGER_TTL_EXTEND_TO);
}

fn get_intent_validity(
    env: &Env,
    policy: &Address,
    intent_hash: BytesN<32>,
    token: Address,
    amount: i128,
) -> bool {
    let args: SorobanVec<Val> = vec![
        env,
        intent_hash.into_val(env),
        token.into_val(env),
        amount.into_val(env),
    ];
    let result: Val = env.invoke_contract(policy, &Symbol::new(env, "get_intent_validity"), args);
    let tuple: (bool, String) = <(bool, String)>::from_val(env, &result);
    tuple.0
}

fn get_intent_user(env: &Env, policy: &Address, intent_hash: BytesN<32>) -> Address {
    let args: SorobanVec<Val> = vec![env, intent_hash.into_val(env)];
    let result: Val = env.invoke_contract(policy, &Symbol::new(env, "get_intent_user"), args);
    <Address>::from_val(env, &result)
}

#[contract]
pub struct VaultContract;

#[contractimpl]
impl VaultContract {
    pub fn initialize(env: Env, policy: Address, agent: Address) {
        if env.storage().instance().has(&DataKey::Policy) {
            panic_with_error!(&env, VaultError::NotAgent);
        }
        env.storage().instance().set(&DataKey::Policy, &policy);
        env.storage().instance().set(&DataKey::Agent, &agent);
        bump_instance(&env);
    }

    pub fn deposit(env: Env, user: Address, token: Address, amount: i128) {
        user.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, VaultError::ZeroAmount);
        }

        let contract = env.current_contract_address();
        token::Client::new(&env, &token).transfer(&user, &contract, &amount);

        let balance_key = DataKey::Balance(user.clone(), token.clone());
        let balance: i128 = env.storage().persistent().get(&balance_key).unwrap_or(0);
        let new_balance = balance
            .checked_add(amount)
            .unwrap_or_else(|| panic_with_error!(&env, VaultError::AmountOverflow));
        env.storage().persistent().set(&balance_key, &new_balance);
        extend_entry(&env, &balance_key);

        Deposited {
            user,
            token,
            amount,
        }
        .publish(&env);
        bump_instance(&env);
    }

    pub fn withdraw(
        env: Env,
        token: Address,
        amount: i128,
        recipient: Address,
        intent_hash: BytesN<32>,
    ) {
        let agent: Address = env.storage().instance().get(&DataKey::Agent).unwrap();
        agent.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, VaultError::ZeroAmount);
        }

        let consumed_key = DataKey::ConsumedIntent(intent_hash.clone());
        if env.storage().persistent().has(&consumed_key) {
            panic_with_error!(&env, VaultError::IntentAlreadyConsumed);
        }

        let policy: Address = env.storage().instance().get(&DataKey::Policy).unwrap();
        if !get_intent_validity(&env, &policy, intent_hash.clone(), token.clone(), amount) {
            panic_with_error!(&env, VaultError::IntentInvalid);
        }

        env.storage().persistent().set(&consumed_key, &true);
        extend_entry(&env, &consumed_key);

        let decision_user = get_intent_user(&env, &policy, intent_hash.clone());
        if decision_user != recipient {
            panic_with_error!(&env, VaultError::UserMismatch);
        }

        let balance_key = DataKey::Balance(recipient.clone(), token.clone());
        let balance: i128 = env.storage().persistent().get(&balance_key).unwrap_or(0);
        if balance < amount {
            panic_with_error!(&env, VaultError::InsufficientBalance);
        }
        let new_balance = balance
            .checked_sub(amount)
            .unwrap_or_else(|| panic_with_error!(&env, VaultError::InsufficientBalance));
        env.storage().persistent().set(&balance_key, &new_balance);
        extend_entry(&env, &balance_key);

        let contract = env.current_contract_address();
        token::Client::new(&env, &token).transfer(&contract, &recipient, &amount);

        Withdrawn {
            user: recipient,
            token,
            amount,
            intent_hash,
        }
        .publish(&env);
        bump_instance(&env);
    }

    /// Trustless escape hatch: a depositor can always withdraw their own
    /// balance directly, independent of agent liveness or policy pause state.
    pub fn user_withdraw(env: Env, user: Address, token: Address, amount: i128) {
        user.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, VaultError::ZeroAmount);
        }

        let balance_key = DataKey::Balance(user.clone(), token.clone());
        let balance: i128 = env.storage().persistent().get(&balance_key).unwrap_or(0);
        if balance < amount {
            panic_with_error!(&env, VaultError::InsufficientBalance);
        }
        env.storage()
            .persistent()
            .set(&balance_key, &(balance - amount));
        extend_entry(&env, &balance_key);

        let contract = env.current_contract_address();
        token::Client::new(&env, &token).transfer(&contract, &user, &amount);

        UserWithdrawn {
            user,
            token,
            amount,
        }
        .publish(&env);
        bump_instance(&env);
    }

    pub fn user_balance(env: Env, user: Address, token: Address) -> i128 {
        let balance_key = DataKey::Balance(user, token);
        let balance: i128 = env.storage().persistent().get(&balance_key).unwrap_or(0);
        if env.storage().persistent().has(&balance_key) {
            extend_entry(&env, &balance_key);
        }
        bump_instance(&env);
        balance
    }
}

#[cfg(test)]
mod test;
