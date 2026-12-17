import { NextResponse } from "next/server";
import { z } from "zod";
import { scanDiscoveryCandidate } from "@/server/discovery/pipeline";
import { assertApprovalOnly } from "@/server/security/policy";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";

const discoveryCandidateSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  chain: z.string().min(1).max(40),
  contractAddress: z.string().max(80).optional(),
  pairAddress: z.string().max(120).optional(),
  pairUrl: z.string().url().optional(),
  symbol: z.string().max(32).optional(),
  tokenName: z.string().max(120).optional(),
  assetKey: z.string().max(180).optional(),
  issuer: z.string().max(64).optional(),
  assetType: z.enum(["native", "classic", "contract", "issuer_account"]).optional(),
  source: z.enum(["dexscreener", "stellar_market", "manual"]).default("manual"),
  sourceUrl: z.string().url().optional(),
  discoveredAt: z.string().datetime().optional(),
  metrics: z
    .object({
      liquidityUsd: z.number().min(0).optional(),
      volume24hUsd: z.number().min(0).optional(),
      fdvUsd: z.number().min(0).optional(),
      fdvLiquidityRatio: z.number().min(0).optional(),
      priceChange24hPercent: z.number().optional(),
      pairAgeDays: z.number().min(0).optional(),
    })
    .optional(),
  raw: z.record(z.string(), z.unknown()).optional(),
});

const bodySchema = z.object({
  candidate: discoveryCandidateSchema,
  walletAddress: z.string().max(80).optional(),
});

export const POST = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: { namespace: "discovery:scan", limit: 20, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "discovery.scan",
  },
  async ({ request, body }) => {
    try {
      assertApprovalOnly({ autoExecute: false });
    } catch (error) {
      return jsonError({
        code: "auth_error",
        message: error instanceof Error ? error.message : "Auto-execute policy blocked.",
        status: 403,
      });
    }

    const session = await resolveWalletSessionAsync(request, {
      suppliedWallet: body.walletAddress,
    });
    if (session.response) return session.response;

    try {
      const scan = await scanDiscoveryCandidate(
        {
          id: body.candidate.id ?? `candidate_${Date.now().toString(36)}`,
          chain: body.candidate.chain,
          contractAddress: body.candidate.contractAddress,
          pairAddress: body.candidate.pairAddress,
          pairUrl: body.candidate.pairUrl,
          symbol: body.candidate.symbol,
          tokenName: body.candidate.tokenName,
          assetKey: body.candidate.assetKey,
          issuer: body.candidate.issuer,
          assetType: body.candidate.assetType,
          source: body.candidate.source,
          sourceUrl: body.candidate.sourceUrl,
          discoveredAt: body.candidate.discoveredAt ?? new Date().toISOString(),
          metrics: body.candidate.metrics ?? {},
          raw: body.candidate.raw ?? {},
        },
        { walletAddress: session.wallet },
      );

      return NextResponse.json({
        scan: {
          ...scan,
          results: scan.results,
          decision: scan.decision,
          sourceLineage: scan.sourceLineage,
          missingData: scan.missingData,
          classification: scan.classification,
          classificationReasons: scan.classificationReasons,
          confidence: scan.confidence,
          candidate: scan.candidate,
          identity: scan.identity,
          scannedAt: scan.scannedAt,
        },
        executionGuarantees: {
          serverCanSign: false,
          autoExecute: false,
          transactionPrepared: false,
        },
      });
    } catch (error) {
      return jsonError({
        code: "internal_error",
        message: error instanceof Error ? error.message : "Discovery scan failed",
        status: 500,
      });
    }
  },
);
