import { NextResponse } from "next/server";
import { z } from "zod";
import { engageKillSwitch, getKillSwitchState, reenableKillSwitch } from "@/server/autoMode/sandbox";
import { withApiHandler } from "@/server/api/withApiHandler";
import { routeGuard } from "@/server/security/authz";

export const runtime = "nodejs";

const querySchema = z.object({
  chainFamily: z.enum(["evm", "stellar"]).default("evm"),
  network: z.string().trim().min(1).max(64).default("legacy-evm"),
});

const bodySchema = z.object({
  action: z.enum(["engage", "reenable"]),
  chainFamily: z.enum(["evm", "stellar"]).default("evm"),
  network: z.string().trim().min(1).max(64).default("legacy-evm"),
  actor: z.string().trim().min(1).max(80).default("operator"),
  reason: z.string().trim().min(1).max(200).default("operator_request"),
});

export const GET = withApiHandler(
  {
    querySchema,
    rateLimit: "readAuthenticated",
    auth: routeGuard({ requireWalletSession: true }),
    span: "auto-mode.kill-switch.get",
  },
  async ({ query }) => {
    return NextResponse.json(
      await getKillSwitchState({ chainFamily: query.chainFamily, network: query.network }),
    );
  },
);

export const POST = withApiHandler(
  {
    schema: bodySchema,
    rateLimit: "writeSensitive",
    auth: routeGuard({ requireWalletSession: true }),
    span: "auto-mode.kill-switch.post",
  },
  async ({ body }) => {
    const scope = { chainFamily: body.chainFamily, network: body.network };
    if (body.action === "reenable") {
      return NextResponse.json(await reenableKillSwitch(scope, body.actor));
    }
    return NextResponse.json(await engageKillSwitch(scope, body.actor, body.reason));
  },
);
