import { NextResponse } from "next/server";
import { z } from "zod";
import { revokeRiskSnapshot } from "@/server/snapshots/store";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";

const SNAPSHOT_ID = /^snapshot_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const bodySchema = z.object({ revocationToken: z.string().min(32).max(256) }).strict();

function noStore(response: NextResponse) {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}

export const POST = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: { namespace: "risk-snapshots:revoke", limit: 10, windowMs: 60_000 },
    auth: routeGuard({ requireWalletSession: true }),
    span: "snapshots.revoke",
  },
  async ({ request, body, params }) => {
    const session = await resolveWalletSessionAsync(request);
    if (session.response) return session.response;

    const { id } = params;
    if (!SNAPSHOT_ID.test(id)) {
      return noStore(jsonError({ code: "validation_error", message: "Invalid snapshot id.", status: 400 }));
    }

    const result = await revokeRiskSnapshot(id, body.revocationToken, undefined, {
      callerWallet: session.wallet,
    });
    if (!result.ok) {
      const status = result.code === "not_found" ? 404 : 403;
      return noStore(
        jsonError(
          {
            code: status === 404 ? "not_found" : "auth_error",
            message: result.detail,
            status,
          },
          { legacy: { error: result.detail, code: result.code } },
        ),
      );
    }
    return noStore(NextResponse.json(result));
  },
);
