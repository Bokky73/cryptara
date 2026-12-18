import { NextResponse } from "next/server";
import { seedDevEnvironment } from "@/server/dev/seed";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";

export const POST = withApiHandler(
  {
    rateLimit: "writeSensitive",
    span: "dev.seed",
  },
  async () => {
    if (process.env.APP_MODE === "production") {
      return jsonError({
        code: "auth_error",
        message: "Dev seed disabled in production.",
        status: 403,
      });
    }
    return NextResponse.json(await seedDevEnvironment());
  },
);
