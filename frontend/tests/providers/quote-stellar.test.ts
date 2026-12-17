import { describe, expect, it, vi } from "vitest";
import { Asset } from "@stellar/stellar-sdk";

const strictSendPathsMock = vi.fn();

vi.mock("@stellar/stellar-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stellar/stellar-sdk")>();
  return {
    ...actual,
    Horizon: {
      Server: vi.fn().mockImplementation(() => ({
        strictSendPaths: strictSendPathsMock,
      })),
    },
    SorobanRpc: {
      Server: vi.fn().mockImplementation(() => ({
        getHealth: vi.fn().mockResolvedValue({ status: "healthy" }),
      })),
    },
  };
});

import { stellarQuoteProvider } from "../../src/server/providers/quote/stellar";

describe("stellarQuoteProvider", () => {
  it("passes strictly [toAsset] as destinationAssets", async () => {
    const fromAsset = Asset.native();
    const toAsset = new Asset("USDC", "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN");

    strictSendPathsMock.mockReturnValue({
      call: vi.fn().mockResolvedValue({
        records: [
          {
            destination_amount: "100",
            path: [{ asset_type: "native" }],
          },
        ],
      }),
    });

    await stellarQuoteProvider.getQuote({
      fromAsset,
      toAsset,
      amount: "10",
    });

    expect(strictSendPathsMock).toHaveBeenCalledWith(fromAsset, "10", [toAsset]);
  });

  it("serializes native XLM intermediate hops without throwing", async () => {
    const fromAsset = Asset.native();
    const toAsset = new Asset("USDC", "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN");

    strictSendPathsMock.mockReturnValue({
      call: vi.fn().mockResolvedValue({
        records: [
          {
            destination_amount: "100",
            path: [
              { asset_type: "native" },
              {
                asset_type: "credit_alphanum4",
                asset_code: "USDC",
                asset_issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
              },
            ],
          },
        ],
      }),
    });

    const quote = await stellarQuoteProvider.getQuote({
      fromAsset,
      toAsset,
      amount: "10",
    });

    expect(quote?.path).toEqual([
      "XLM",
      "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    ]);
  });

  it("quoted output asset strictly matches toAsset", async () => {
    const fromAsset = Asset.native();
    const toAsset = new Asset("USDC", "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN");

    strictSendPathsMock.mockReturnValue({
      call: vi.fn().mockResolvedValue({
        records: [{ destination_amount: "100", path: [] }],
      }),
    });

    const quote = await stellarQuoteProvider.getQuote({
      fromAsset,
      toAsset,
      amount: "10",
    });

    expect(quote?.toAsset).toBe(
      "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    );
  });
});
