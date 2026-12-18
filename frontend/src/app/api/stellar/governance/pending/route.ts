import { NextResponse } from "next/server";
import { readPendingQueue } from "@/server/stellar/governance";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";

export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  {
    rateLimit: "readPublic",
    span: "stellar.governance.pending",
  },
  async () => {
    const result = await readPendingQueue();
    if (result.state === "provider_error" || result.state === "malformed" || result.state === "unsupported_version") {
      return jsonError(
        { code: "provider_timeout", message: "Failed to fetch pending governance queue", status: 502 },
        { legacy: { error: "Failed to fetch pending governance queue", state: result.state, warnings: result.warnings } },
      );
    }
    const active = result.items.filter((item) => !item.cancelled);
    return NextResponse.json({
      state: result.state,
      pendingCount: active.length,
      pendingQueue: active,
      verified: true,
      ledger: result.ledger,
      warnings: result.warnings,
      timestamp: result.observedAtSecs,
    });
  },
);
