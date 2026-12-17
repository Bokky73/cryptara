import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@/server/api/errors";
import { withCapability } from "@/server/security/authz/routeGuard";
import type { Capability } from "@/server/security/authz/capabilities";
import { resolveWalletSession } from "@/server/security/walletSession";

const EVM_ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
const STELLAR_ADDRESS_PATTERN = /^G[A-Z2-7]{55}$/;

export type RecoveryChainFamily = "evm" | "stellar";

export function detectWalletChainFamily(walletAddress: string): RecoveryChainFamily | null {
  const trimmed = walletAddress.trim();
  if (EVM_ADDRESS_PATTERN.test(trimmed)) return "evm";
  if (STELLAR_ADDRESS_PATTERN.test(trimmed)) return "stellar";
  return null;
}

export function walletsMatchForChain(
  left: string,
  right: string,
  chainFamily: RecoveryChainFamily,
): boolean {
  if (chainFamily === "stellar") {
    return left.trim() === right.trim();
  }
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/**
 * `withApiHandler` auth hook enforcing a verified wallet session cookie before
 * any recovery payload is parsed or processed.
 */
export function requireRecoveryWalletSession(request: NextRequest): string {
  const resolution = resolveWalletSession(request);
  if (resolution.response) {
    throw new ApiError("auth_error", "Wallet session is required for recovery actions.", 401, {
      retryable: false,
      recoveryAction: "reconnect",
    });
  }
  return resolution.wallet;
}

export type RecoveryAuthzResult =
  | { ok: true; wallet: string }
  | { ok: false; response: Response };

/**
 * Enforces wallet-session AuthZ, centralized `routeGuard` capability + ownership
 * checks, and EVM/Stellar chain-family compatibility for recovery mutations.
 */
export async function enforceRecoveryAuthz(input: {
  request: Request;
  suppliedWallet?: string;
  recordWallet?: string;
  chainFamily: RecoveryChainFamily;
  network?: string;
  capability?: Capability;
}): Promise<RecoveryAuthzResult> {
  const session = resolveWalletSession(input.request, {
    suppliedWallet: input.suppliedWallet,
  });

  if (session.response) {
    return { ok: false, response: session.response };
  }

  const walletFamily = detectWalletChainFamily(session.wallet);
  if (walletFamily !== input.chainFamily) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "wallet_chain_family_mismatch",
          detail: `Authenticated ${walletFamily ?? "unknown"} wallet cannot execute ${input.chainFamily} recovery actions.`,
        },
        { status: 403 },
      ),
    };
  }

  if (
    input.recordWallet &&
    !walletsMatchForChain(input.recordWallet, session.wallet, input.chainFamily)
  ) {
    return {
      ok: false,
      response: NextResponse.json({ error: "wallet_mismatch" }, { status: 403 }),
    };
  }

  const ownerWallet = input.recordWallet ?? input.suppliedWallet ?? session.wallet;
  const guardResult = await withCapability<RecoveryAuthzResult>({
    request: input.request,
    capability: input.capability ?? "execution:prepare",
    resource: {
      ownerWallet,
      chainFamily: input.chainFamily,
      network: input.network,
    },
    handler: () => ({ ok: true, wallet: session.wallet }),
  });

  if (guardResult instanceof Response) {
    return { ok: false, response: guardResult };
  }

  return guardResult;
}
