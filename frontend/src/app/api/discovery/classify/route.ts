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
  symbol: z.string().max(32).optional(),
  tokenName: z.string().max(120).optional(),
  assetKey: z.string().max(180).optional(),
  issuer: z.string().max(64).optional(),
  assetType: z.enum(["native", "classic", "contract", "issuer_account"]).optional(),
  source: z.enum(["dexscreener", "stellar_market", "manual"]).default("manual"),
  metrics: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});

const bodySchema = z.object({
  candidate: discoveryCandidateSchema,
  walletAddress: z.string().max(80).optional(),
});

export const POST = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: { namespace: "discovery:classify", limit: 25, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "discovery.classify",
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
          symbol: body.candidate.symbol,
          tokenName: body.candidate.tokenName,
          assetKey: body.candidate.assetKey,
          issuer: body.candidate.issuer,
          assetType: body.candidate.assetType,
          source: body.candidate.source,
          discoveredAt: new Date().toISOString(),
          metrics: body.candidate.metrics ?? {},
          raw: {},
        },
        { walletAddress: session.wallet },
      );

      return NextResponse.json({
        classification: scan.classification,
        classificationReasons: scan.classificationReasons,
        confidence: scan.confidence,
        identityConfidence: scan.identity.confidence,
        identityConfidenceLabel: scan.identity.confidenceLabel,
        identityKey: scan.identity.identityKey,
        sourceCoverage: scan.sourceLineage.length,
        missingData: scan.missingData,
        executionGuarantees: {
          serverCanSign: false,
          autoExecute: false,
          transactionPrepared: false,
        },
      });
    } catch (error) {
      return jsonError({
        code: "internal_error",
        message: error instanceof Error ? error.message : "Classify failed",
        status: 500,
      });
    }
  },
);
