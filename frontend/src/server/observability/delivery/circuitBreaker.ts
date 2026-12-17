import "server-only";
import { HttpTransportError } from "@/server/observability/delivery/http";

export type CircuitState = "closed" | "open" | "half_open";

export type CircuitBreakerConfig = {
  failureThreshold?: number;
  resetTimeoutMs?: number;
};

type ChannelBreakerEntry = {
  state: CircuitState;
  consecutiveFailures: number;
  openedAt?: number;
};

const DEFAULT_FAILURE_THRESHOLD = 5;
const DEFAULT_RESET_TIMEOUT_MS = 30_000;

const breakers = new Map<string, ChannelBreakerEntry>();

function getOrCreateEntry(channel: string): ChannelBreakerEntry {
  let entry = breakers.get(channel);
  if (!entry) {
    entry = { state: "closed", consecutiveFailures: 0 };
    breakers.set(channel, entry);
  }
  return entry;
}

/**
 * Check whether an alert delivery attempt is allowed for `channel`.
 * Transitions an expired "open" circuit to "half_open" to allow a probe.
 * Throws a retryable `HttpTransportError` ("circuit_open") when open.
 */
export function assertChannelCircuitClosed(
  channel: string,
  config: CircuitBreakerConfig = {},
  now: number = Date.now(),
): void {
  const resetTimeoutMs = config.resetTimeoutMs ?? DEFAULT_RESET_TIMEOUT_MS;
  const entry = getOrCreateEntry(channel);

  if (entry.state === "open") {
    const elapsed = entry.openedAt !== undefined ? now - entry.openedAt : 0;
    if (elapsed >= resetTimeoutMs) {
      entry.state = "half_open";
      return;
    }
    throw new HttpTransportError(
      "circuit_open",
      `Circuit breaker is open for channel "${channel}".`,
      { retryable: true, terminal: false },
    );
  }
}

export function recordChannelSuccess(channel: string): void {
  const entry = getOrCreateEntry(channel);
  entry.state = "closed";
  entry.consecutiveFailures = 0;
  entry.openedAt = undefined;
}

export function recordChannelFailure(
  channel: string,
  config: CircuitBreakerConfig = {},
  now: number = Date.now(),
): void {
  const threshold = config.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
  const entry = getOrCreateEntry(channel);

  entry.consecutiveFailures += 1;
  if (entry.state === "half_open" || entry.consecutiveFailures >= threshold) {
    entry.state = "open";
    entry.openedAt = now;
  }
}

export function getChannelCircuitState(channel: string): Readonly<ChannelBreakerEntry> {
  return { ...getOrCreateEntry(channel) };
}

export function resetChannelCircuits(channel?: string): void {
  if (channel) {
    breakers.delete(channel);
  } else {
    breakers.clear();
  }
}
