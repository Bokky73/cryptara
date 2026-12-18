import type { NextRequest } from "next/server";
import { ApiError, jsonError } from "@/server/api/errors";
import { resolveWalletSessionAsync } from "@/server/security/walletSession";
import type { Capability } from "./capabilities";
import { evaluateCapability } from "./evaluator";
import { createSubject, subjectFromRequest, type AuthzSubject } from "./subject";
import type { AuthzResource } from "./ownership";

export interface RouteGuardOptions {
  requireWalletSession?: boolean;
  capability?: Capability;
  suppliedWallet?: (request: NextRequest) => string | null | undefined;
}

export interface RouteGuardResult {
  wallet?: string;
  subject: AuthzSubject;
}

/**
 * Route-level authentication and capability guard compatible with `withApiHandler({ auth })`.
 * Rejects unauthenticated callers with 401 and cross-wallet or unauthorized callers with 403.
 */
export function routeGuard(
  options: RouteGuardOptions = {},
): (request: NextRequest) => Promise<RouteGuardResult> {
  return async (request: NextRequest): Promise<RouteGuardResult> => {
    if (options.requireWalletSession) {
      const suppliedWallet = options.suppliedWallet?.(request);
      const session = await resolveWalletSessionAsync(request, { suppliedWallet });
      if (session.response) {
        const status = session.response.status === 403 ? 403 : 401;
        throw new ApiError(
          "auth_error",
          status === 403
            ? "The supplied wallet does not match the active wallet session."
            : "Wallet session authentication is required.",
          status,
          { retryable: false, recoveryAction: "reconnect" },
        );
      }

      const subject = createSubject({ walletAddress: session.wallet });
      if (options.capability) {
        const decision = evaluateCapability(subject, options.capability, {
          walletAddress: session.wallet,
        });
        if (!decision.allowed) {
          throw new ApiError(
            "auth_error",
            "The requested capability is not available.",
            403,
            {
              retryable: false,
              recoveryAction: "reconnect",
              details: { reason: decision.reason, capability: decision.capability },
            },
          );
        }
      }

      return { wallet: session.wallet, subject };
    }

    const subject = subjectFromRequest(request);
    if (options.capability) {
      const decision = evaluateCapability(subject, options.capability, {});
      if (!decision.allowed) {
        throw new ApiError(
          "auth_error",
          "The requested capability is not available.",
          subject.kind === "anonymous" ? 401 : 403,
          {
            retryable: false,
            recoveryAction: "reconnect",
            details: { reason: decision.reason, capability: decision.capability },
          },
        );
      }
    }

    return { wallet: subject.walletAddress, subject };
  };
}

export function withCapability<T>(input: {
  request: Request;
  capability: Capability;
  resource?: AuthzResource;
  handler: (subject: ReturnType<typeof subjectFromRequest>) => Promise<T> | T;
}) {
  const resource = input.resource ?? {};
  const subject = subjectFromRequest(input.request, { chainFamily: resource.chainFamily, network: resource.network });
  const decision = evaluateCapability(subject, input.capability, resource);
  if (!decision.allowed) {
    return jsonError({ code: "auth_error", message: "The requested capability is not available.", status: 403, recoveryAction: "reconnect", details: { reason: decision.reason, capability: decision.capability } });
  }
  return input.handler(subject);
}
