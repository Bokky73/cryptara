# Agent notes

## Verification commands

### Soroban (Rust)
- Tests: `cd soroban && cargo test --locked`
- Single package: `cargo test --package cryptara-vault --locked`
- Clippy: `cargo clippy --all-targets -- -D warnings`
- Format: `cargo fmt --check`
- Build: `stellar contract build --manifest-path soroban/Cargo.toml` (needs stellar-cli 30 or newer for soroban-sdk 30; CI currently pins `STELLAR_CLI_VERSION: "26.1.0"` in `.github/workflows/ci.yml`)
- Build script: `scripts/build-soroban.sh`

### Hardhat (Solidity)
- Tests: `cd backend/contracts && npx hardhat test`
- Compile: `npx hardhat compile`
- Solidity 0.8.24, `evmVersion: paris`, `viaIR: true` (`backend/contracts/hardhat.config.ts`)

### Frontend (Next.js)
- Node.js `>=22 <23`, npm 10.9.4 (root `package.json` `engines` / `packageManager`)
- Install: `npm ci && npm ci --prefix frontend`
- Quality gate: `npm run quality:gate`
- Unit tests: `npm --prefix frontend run test:unit`; E2E: `npm run test:e2e`

## Known issues
- Lockfile regeneration (`cargo generate-lockfile` without `--locked`) can pull incompatible sub-dependency versions; always use `--locked` for CI
- Soroban SDK pinned at `=30.0.0` (`soroban/Cargo.toml` `[workspace.dependencies]`, locked in `soroban/Cargo.lock`); cross-contract calls must use `env.invoke_contract` with `Vec<Val>` args (not `env.call` with tuples)
- Rust toolchain is pinned to `1.93.0` with the `wasm32v1-none` target; `rust-toolchain.toml` and `soroban/rust-toolchain.toml` must stay identical (checked by `scripts/build-soroban.sh`). They currently differ by one line: the root file also sets `profile = "minimal"`.
