import { StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import { buildCanonicalTokenId, getSymbolCollisionRisk, isSorobanSacContract } from "@/server/identity/identityGraph";
import { CanonicalTokenRegistry, resolveCanonicalTokenIdentity } from "@/server/identity/canonicalResolver";
import { buildCanonicalAssetId, getWatchlistIdentityKey } from "@/server/identity/tokenIdentity";

const G = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const G2 = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 3));
const C = StrKey.encodeContract(Buffer.alloc(32, 2));
const USDC_LOWER = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDC_CHECKSUM = getAddress(USDC_LOWER); // genuine EIP-55

describe("EVM canonicalization", () => {
  it("normalises checksum and lowercase addresses to one id", () => {
    const a = buildCanonicalAssetId({ chain: "1", contractAddress: USDC_CHECKSUM });
    const b = buildCanonicalAssetId({ chain: "eip155:1", contractAddress: USDC_LOWER });
    expect(a).toBe(`eip155:1/erc20:${USDC_LOWER}`);
    expect(a).toBe(b);
  });

  it("keeps the same address on different chains distinct", () => {
    expect(buildCanonicalAssetId({ chain: "1", contractAddress: USDC_LOWER })).not.toBe(buildCanonicalAssetId({ chain: "8453", contractAddress: USDC_LOWER }));
  });

  it("falls back gracefully for unknown chains, bad addresses and missing data", () => {
    expect(buildCanonicalAssetId({})).toBe("unknown-chain:unknown-asset");
    expect(buildCanonicalAssetId({ chain: "base", contractAddress: "not-an-address" })).toBe("base:unknown-asset");
    expect(buildCanonicalAssetId({ chain: "base", assetKey: " ABC " })).toBe("base:abc");
    expect(buildCanonicalAssetId({ chain: "base", contractAddress: USDC_LOWER })).toBe(`base:${USDC_LOWER}`);
  });

  it("builds watchlist keys that dedupe case variants", () => {
    expect(getWatchlistIdentityKey({ chain: "1", contractAddress: USDC_CHECKSUM })).toBe(getWatchlistIdentityKey({ chain: "1", contractAddress: USDC_LOWER }));
    expect(getWatchlistIdentityKey({ chain: "base", symbol: "PEPE" })).toBe("base:mainnet:unknown-asset:pepe");
    expect(getWatchlistIdentityKey({ chain: "base", network: "Sepolia" })).toBe("base:sepolia:unknown-asset");
    expect(getWatchlistIdentityKey({ chain: "base", assetKey: "Foo" })).toBe("base:foo");
  });

  it("builds CAIP-style ids from contract addresses", () => {
    expect(buildCanonicalTokenId({ chain: "eip155:1", contractAddress: USDC_CHECKSUM })).toBe(`eip155:1/erc20:${USDC_LOWER}`);
    expect(buildCanonicalTokenId({ chain: "ethereum", contractAddress: USDC_LOWER })).toBe(`eip155:ethereum/erc20:${USDC_LOWER}`);
    expect(buildCanonicalTokenId({ symbol: "ETH" })).toBeUndefined();
  });
});

describe("Stellar StrKey handling (G... vs C...)", () => {
  it("distinguishes accounts from contracts", () => {
    expect(isSorobanSacContract(C)).toBe(true);
    expect(isSorobanSacContract(G)).toBe(false);
    expect(isSorobanSacContract(undefined)).toBe(false);
  });

  it("builds classic, SAC and issuer-only ids", () => {
    expect(buildCanonicalTokenId({ chain: "stellar:testnet", contractAddress: `usdc:${G}` })).toBe(`stellar:testnet/asset:USDC:${G}`);
    expect(buildCanonicalTokenId({ chain: "stellar", contractAddress: C })).toBe(`stellar:stellar/asset:${C}`);
    expect(buildCanonicalTokenId({ chain: "stellar", contractAddress: G, symbol: "usdc" })).toBe(`stellar:stellar/asset:USDC:${G}`);
    expect(buildCanonicalTokenId({ chain: "stellar", contractAddress: G })).toBeUndefined();
  });

  it("builds asset ids for native, contract and code:issuer assets", () => {
    expect(buildCanonicalAssetId({ chain: "stellar", assetType: "native", network: "public" })).toBe("stellar:mainnet/native");
    expect(buildCanonicalAssetId({ chain: "stellar", network: "testnet", contractAddress: C.toLowerCase() })).toBe("stellar:testnet/unknown-asset"); // lowercase is not a valid StrKey
    expect(buildCanonicalAssetId({ chain: "stellar", assetKey: "usdc", issuer: G })).toBe(`stellar:mainnet/asset:USDC:${G}`);
    expect(buildCanonicalAssetId({ chain: "stellar", assetKey: "usdc", issuer: "bad" })).toBe("stellar:mainnet/asset:USDC:bad");
    expect(buildCanonicalAssetId({ chain: "stellar", assetKey: "usdc" })).toBe("stellar:mainnet/asset:USDC");
    expect(buildCanonicalAssetId({ chain: "stellar" })).toBe("stellar:mainnet/unknown-asset");
    expect(buildCanonicalAssetId({ chain: "stellar", network: "test", contractAddress: C })).toBe(`stellar:testnet/contract:${C}`);
  });
});

describe("canonical resolver", () => {
  it("resolves EVM tokens and rejects invalid checksums/addresses", () => {
    const ok = resolveCanonicalTokenIdentity({ chain: "base", contractAddress: USDC_LOWER, symbol: "usdc", source: "t" });
    expect(ok.status).toBe("resolved");
    expect(ok.identityKey).toBe(`eip155:base/erc20:${USDC_LOWER}`);
    // Flip the case of one letter so the mixed-case checksum no longer matches.
    const badChecksum = USDC_CHECKSUM.replace(/[a-f]/i, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
    expect(resolveCanonicalTokenIdentity({ chain: "base", contractAddress: badChecksum, source: "t" }).status).toBe("rejected");
    const invalid = resolveCanonicalTokenIdentity({ chain: "base", contractAddress: "0x123", source: "t" });
    expect(invalid.status).toBe("rejected");
    expect(invalid.warnings.join()).toMatch(/invalid/);
  });

  it("extracts addresses from CAIP-19 and explorer URLs", () => {
    const caip = resolveCanonicalTokenIdentity({ chain: "base", contractAddress: `eip155:8453/erc20:${USDC_LOWER}`, source: "t" });
    const url = resolveCanonicalTokenIdentity({ chain: "base", contractAddress: `https://basescan.org/token/${USDC_LOWER}`, source: "t" });
    expect(caip.identityKey).toBe(url.identityKey);
  });

  it("resolves Stellar native, issuer assets and contracts; rejects bad issuers", () => {
    expect(resolveCanonicalTokenIdentity({ chain: "stellar", assetKey: "native", source: "t" }).identityKey).toMatch(/asset:native$/);
    expect(resolveCanonicalTokenIdentity({ chain: "stellar", symbol: "XLM", source: "t" }).status).toBe("resolved");
    expect(resolveCanonicalTokenIdentity({ chain: "stellar", assetKey: "USDC", issuer: G, source: "t" }).status).toBe("resolved");
    expect(resolveCanonicalTokenIdentity({ chain: "stellar", contractAddress: C, source: "t" }).status).toBe("resolved");
    expect(resolveCanonicalTokenIdentity({ chain: "stellar", assetKey: "USDC", issuer: "GBAD", source: "t" }).status).toBe("rejected");
    expect(resolveCanonicalTokenIdentity({ chain: "stellar", contractAddress: G, source: "t" }).status).toBe("unresolved");
    expect(resolveCanonicalTokenIdentity({ chain: "stellar", symbol: "ABC", source: "t" }).status).toBe("unresolved");
  });

  it("marks bridge-wrapped candidates on another chain as ambiguous", () => {
    const wrapped = { chain: "polygon", contractAddress: "0x2791bca1f2de4661ed88a30c99a7a9449aa84174", symbol: "USDC", source: "bridge" };
    const result = resolveCanonicalTokenIdentity({ chain: "ethereum", contractAddress: USDC_LOWER, symbol: "USDC", source: "native", candidates: [wrapped] });
    expect(result.status).toBe("ambiguous");
    expect(result.candidates).toHaveLength(2);
    expect(result.confidence).toBe(0.25);
  });

  it("deduplicates identical candidates", () => {
    const same = { chain: "base", contractAddress: USDC_CHECKSUM, source: "b" };
    expect(resolveCanonicalTokenIdentity({ chain: "base", contractAddress: USDC_LOWER, source: "a", candidates: [same] }).status).toBe("resolved");
  });

  it("requires acknowledgement for homoglyph, zero-width and mixed-script labels", () => {
    const base = { chain: "base", contractAddress: USDC_LOWER, source: "t" };
    expect(resolveCanonicalTokenIdentity({ ...base, symbol: "US\u0441" }).status).toBe("rejected");
    expect(resolveCanonicalTokenIdentity({ ...base, tokenName: "Us\u200Bdc" }).status).toBe("rejected");
    expect(resolveCanonicalTokenIdentity({ ...base, tokenName: "Usdc\u03B1" }).warnings.join()).toMatch(/mixes writing/);
    const acked = resolveCanonicalTokenIdentity({ ...base, symbol: "US\u0441", warningAcknowledged: true });
    expect(acked.status).toBe("resolved");
    expect(acked.confidence).toBe(0.62);
  });

  it("caches only resolved results and honours ttl and invalidation", () => {
    let t = 0;
    const registry = new CanonicalTokenRegistry(100, () => t);
    const input = { chain: "base", contractAddress: USDC_LOWER, source: "t" };
    const first = registry.resolve(input);
    first.warnings.push("mutated");
    expect(registry.resolve(input).warnings).not.toContain("mutated");
    t = 200;
    expect(registry.resolve(input).status).toBe("resolved");
    registry.invalidate(first.identityKey);
    registry.invalidate();
    expect(registry.resolve({ chain: "base", contractAddress: "0x1", source: "t" }).status).toBe("rejected");
  });
});

describe("symbol collision risk", () => {
  it("scales risk with missing context", () => {
    expect(getSymbolCollisionRisk("goat").risk).toBe("high");
    expect(getSymbolCollisionRisk("goat", USDC_LOWER, "base").risk).toBe("medium");
    expect(getSymbolCollisionRisk("usdc").risk).toBe("low");
  });
});
