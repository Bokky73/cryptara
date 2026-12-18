// solidity-coverage settings for `npm run coverage`.
// `json-summary` writes coverage/coverage-summary.json, which
// scripts/check-coverage-floor.mjs reads to enforce the CI coverage floor.
module.exports = {
  skipFiles: ["MockERC20.sol"],
  istanbulReporter: ["text", "text-summary", "lcov", "json-summary"],
};
