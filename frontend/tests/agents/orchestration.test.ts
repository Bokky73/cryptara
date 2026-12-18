import { describe, it, expect, vi } from "vitest";
import { getCandidateHoldings } from "../../src/server/agents/orchestration";

// ... existing tests ...

describe("portfolio_review candidate holdings", () => {
  it("preserves mixed EVM and Stellar holdings without dropping Stellar assets", () => {
    const holdings = [
      { tokenAddress: "0x1234567890abcdef1234567890abcdef12345678", balance: "100" },
      { tokenAddress: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM", balance: "50" },
      { tokenAddress: "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN", balance: "25" },
    ];

    const candidates = getCandidateHoldings(holdings);

    expect(candidates).toHaveLength(3);
    expect(candidates.map((c) => c.tokenAddress)).toEqual([
      "0x1234567890abcdef1234567890abcdef12345678",
      "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
      "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    ]);
  });
});
