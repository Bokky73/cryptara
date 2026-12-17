import { NextResponse } from "next/server";
import { z } from "zod";
import { RiskSnapshotInputError } from "@/server/snapshots/redaction";
import { createRiskSnapshot } from "@/server/snapshots/store";
import type { TokenScanResult } from "@/server/types";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";

const MAX_REQUEST_BYTES = 512 * 1024;
const createSchema = z
  .object({
    report: z.unknown(),
    expiresInSeconds: z.number().int().positive().optional(),
  })
  .strict();

function noStore(response: NextResponse) {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}

export const POST = withApiHandler(
  {
    schema: createSchema,
    maxBodyBytes: MAX_REQUEST_BYTES,
    rateLimit: { namespace: "risk-snapshots:create", limit: 10, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "snapshots.create",
  },
  async ({ request, body }) => {
    const session = await resolveWalletSessionAsync(request);
    if (session.response) return session.response;

    try {
      const created = await createRiskSnapshot(body.report as TokenScanResult, {
        ttlSeconds: body.expiresInSeconds,
        ownerWallet: session.wallet,
      });
      return noStore(
        NextResponse.json(
          {
            ...created,
            shareUrl: `/snapshots/${created.id}`,
            downloadUrl: `/api/snapshots/${created.id}?download=1`,
          },
          { status: 201 },
        ),
      );
    } catch (error) {
      if (error instanceof RiskSnapshotInputError || error instanceof z.ZodError || error instanceof TypeError) {
        return noStore(jsonError({ code: "validation_error", message: error.message, status: 400 }));
      }
      console.error("Risk snapshot creation failed", error);
      return noStore(
        jsonError({ code: "internal_error", message: "Risk snapshot could not be created.", status: 500 }),
      );
    }
  },
);
