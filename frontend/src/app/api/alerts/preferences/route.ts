import { NextResponse } from "next/server";
import { z } from "zod";
import { withCacheHeaders } from "@/server/cache/strategy";
import { withApiHandler } from "@/server/api/withApiHandler";
import { jsonError } from "@/server/api/errors";
import { routeGuard } from "@/server/security/authz";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";
import {
  chainFamilySchema,
  networkSchema,
  validateChainScopedWallet,
} from "@/server/security/inputValidation";
import { getNotificationPreferences, upsertNotificationPreferences } from "@/server/storage";
import { defaultNotificationPreferences, ALERT_CHANNELS } from "@/server/observability/alerts/preferences/model";
import { assertSafeOutboundUrl } from "@/server/security/urlSafety";
import type { NotificationPreferences } from "@/server/types";

const channelNameSchema = z.enum(["in_app", "email", "telegram", "discord", "slack", "pagerduty"]);
const severitySchema = z.enum(["low", "medium", "high", "critical"]);
const categorySchema = z.enum([
  "critical_risk",
  "liquidity",
  "ownership",
  "security",
  "market",
  "portfolio",
  "stellar",
  "infrastructure",
]);
const digestCadenceSchema = z.enum(["off", "hourly", "daily", "weekly"]);

const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;

const channelPrefSchema = z.object({
  enabled: z.boolean().default(true),
  minimumSeverity: severitySchema.default("low"),
  categories: z.record(categorySchema, z.boolean()).optional(),
  webhookUrl: z.string().min(1).optional(),
});

const quietHoursSchema = z.object({
  enabled: z.boolean().default(false),
  start: z.string().regex(hhmm, "expected HH:MM").default("22:00"),
  end: z.string().regex(hhmm, "expected HH:MM").default("07:00"),
  timeZone: z.string().min(1).max(64).default("UTC"),
});

const querySchema = z.object({
  walletAddress: z.string().min(1).optional(),
  chainFamily: chainFamilySchema.optional(),
  network: networkSchema.optional(),
});

const preferencesPatchSchema = z.object({
  walletAddress: z.string().min(1),
  chainFamily: chainFamilySchema.optional(),
  network: networkSchema.optional(),
  channels: z.record(channelNameSchema, channelPrefSchema).optional(),
  quietHours: quietHoursSchema.optional(),
  digestCadence: digestCadenceSchema.optional(),
  dedupeWindowMinutes: z.number().min(0).max(1440).optional(),
});

function resolveScope(wallet: string, chainFamily?: string, network?: string) {
  const family = chainFamily === "stellar" ? "stellar" : "evm";
  const net = network && network.trim() ? network.trim() : family === "stellar" ? "stellar-testnet" : "legacy-evm";
  return { chainFamily: family as "evm" | "stellar", network: net, walletAddress: wallet };
}

export const GET = withApiHandler(
  {
    querySchema,
    rateLimit: "alertRead",
    auth: routeGuard({ requireWalletSession: true }),
    span: "alerts.preferences.get",
  },
  async ({ request, query }) => {
    const session = await resolveWalletSessionAsync(request, {
      suppliedWallet: query.walletAddress,
    });
    if (session.response) return session.response;
    const wallet = session.wallet!;

    const scope = resolveScope(wallet, query.chainFamily, query.network);
    const existing = await getNotificationPreferences(scope);

    const preferences: NotificationPreferences =
      existing ?? defaultNotificationPreferences({ walletAddress: wallet, chainFamily: scope.chainFamily, network: scope.network });

    return withCacheHeaders(NextResponse.json(preferences), "alerts");
  },
);

export const PUT = withApiHandler(
  {
    schema: preferencesPatchSchema,
    rateLimit: "alertRuleWrite",
    auth: routeGuard({ requireWalletSession: true }),
    span: "alerts.preferences.put",
  },
  async ({ request, body }) => {
    const session = await resolveWalletSessionAsync(request, { suppliedWallet: body.walletAddress });
    if (session.response) return session.response;
    const wallet = session.wallet!;

    if (!validateChainScopedWallet({
      walletAddress: body.walletAddress,
      chainFamily: body.chainFamily,
      network: body.network,
    })) {
      return jsonError({
        code: "validation_error",
        message: "wallet does not match the requested chain scope",
        status: 400,
      });
    }

    const scope = resolveScope(wallet, body.chainFamily, body.network);
    const base = await getNotificationPreferences(scope);
    const defaults = defaultNotificationPreferences({
      walletAddress: wallet,
      chainFamily: scope.chainFamily,
      network: scope.network,
    });

    const mergedChannels = { ...defaults.channels };
    for (const channel of ALERT_CHANNELS) {
      const patch = body.channels?.[channel];
      if (!patch) continue;
      if (patch.webhookUrl) {
        try {
          assertSafeOutboundUrl(patch.webhookUrl);
        } catch (error) {
          return jsonError({
            code: "validation_error",
            message: error instanceof Error ? error.message : "Unsafe webhook URL",
            status: 400,
          });
        }
      }
      mergedChannels[channel] = {
        ...mergedChannels[channel],
        ...patch,
        categories: patch.categories ?? mergedChannels[channel].categories,
      };
    }

    const merged: NotificationPreferences = {
      id: base?.id,
      walletAddress: wallet,
      chainFamily: scope.chainFamily,
      network: scope.network,
      channels: mergedChannels,
      quietHours: {
        ...defaults.quietHours,
        ...(base?.quietHours ?? {}),
        ...body.quietHours,
      },
      digestCadence: body.digestCadence ?? base?.digestCadence ?? defaults.digestCadence,
      dedupeWindowMinutes: body.dedupeWindowMinutes ?? base?.dedupeWindowMinutes ?? defaults.dedupeWindowMinutes,
      updatedAt: new Date().toISOString(),
    };

    const saved = await upsertNotificationPreferences(merged);

    return withCacheHeaders(NextResponse.json(saved), "alerts");
  },
);
