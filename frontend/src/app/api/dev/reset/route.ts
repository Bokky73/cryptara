import { NextResponse } from "next/server";
import { resetDevEnvironment } from "@/server/dev/seed";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";

export const POST = withApiHandler(
  {
    rateLimit: "writeSensitive",
    span: "dev.reset",
  },
  async () => {
    if (process.env.APP_MODE === "production") {
      return jsonError({
        code: "auth_error",
        message: "Dev reset disabled in production.",
        status: 403,
      });
    }
    return NextResponse.json(await resetDevEnvironment());
  },
);
