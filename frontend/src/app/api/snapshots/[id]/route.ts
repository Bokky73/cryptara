import { NextResponse } from "next/server";
import { z } from "zod";
import { readRiskSnapshot } from "@/server/snapshots/store";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";

const SNAPSHOT_ID = /^snapshot_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const querySchema = z.object({
  download: z.enum(["0", "1"]).optional(),
});

function failureStatus(code: string): number {
  if (code === "not_found") return 404;
  if (code === "expired" || code === "revoked") return 410;
  if (code === "unknown_version") return 422;
  return 409;
}

function secureHeaders(response: Response) {
  response.headers.set("Cache-Control", "no-store, max-age=0");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}

export const GET = withApiHandler(
  {
    querySchema,
    rateLimit: "readPublic",
    span: "snapshots.read",
  },
  async ({ query, params }) => {
    const { id } = params;
    if (!SNAPSHOT_ID.test(id)) {
      return secureHeaders(
        jsonError({ code: "validation_error", message: "Invalid snapshot id.", status: 400 }),
      );
    }

    const result = await readRiskSnapshot(id);
    if (!result.ok) {
      const status = failureStatus(result.code);
      return secureHeaders(
        jsonError(
          {
            code: status === 404 ? "not_found" : "validation_error",
            message: result.detail,
            status,
          },
          { legacy: { error: result.detail, code: result.code } },
        ),
      );
    }

    if (query.download === "1") {
      return secureHeaders(
        new Response(`${JSON.stringify(result.snapshot, null, 2)}\n`, {
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": `attachment; filename="cryptara-${id}.json"`,
          },
        }),
      );
    }
    return secureHeaders(NextResponse.json({ snapshot: result.snapshot }));
  },
);
