import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/components/AppShell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => (
    <>
      <nav aria-label="Primary" />
      {children}
    </>
  ),
}));

vi.mock("@/lib/webVitals", () => ({
  observeWebVitals: vi.fn(),
}));

import { OfflineBanner } from "@/components/OfflineBanner";
import { OfflineInteractionGuard } from "@/components/OfflineInteractionGuard";
import { RouteErrorBoundary } from "@/components/RouteErrorBoundary";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { WebVitalsReporter } from "@/components/WebVitalsReporter";
import { observeWebVitals } from "@/lib/webVitals";
import type { WebVitalMetric } from "@/lib/webVitals";

const OFFLINE_STORE_KEY = "cryptara:offline-readonly:v1";
const REFRESH_KEY = "cryptara:offline-refresh-required";

function setOnline(value: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, value });
}

function dispatchOnline(value: boolean) {
  setOnline(value);
  act(() => {
    window.dispatchEvent(new Event(value ? "online" : "offline"));
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  setOnline(true);
  delete document.documentElement.dataset.offlineLocked;
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// OfflineBanner
// ---------------------------------------------------------------------------

describe("OfflineBanner", () => {
  it("renders nothing while online with no pending refresh", () => {
    const { container } = render(<OfflineBanner />);
    expect(container.textContent).toBe("");
  });

  it("shows the offline read-only banner, cached count, and staleness timestamp", () => {
    setOnline(false);
    window.localStorage.setItem(
      OFFLINE_STORE_KEY,
      JSON.stringify({
        scans: [{ id: "s1", capturedAt: "2026-01-01T10:00:00.000Z", source: "scan", data: {} }],
        portfolios: [{ id: "p1", capturedAt: "2026-01-01T11:00:00.000Z", source: "portfolio", data: {} }],
      }),
    );
    render(<OfflineBanner />);

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Offline read-only mode");
    expect(status.textContent).toContain("2 cached items");
    expect(status.textContent).toMatch(/Synced /);
    expect(status.textContent).toContain("Showing locally cached snapshots");
    expect(screen.getByRole("link", { name: "View cached data (2)" }).getAttribute("href")).toBe("/offline");
  });

  it("responds to online and offline window events", () => {
    setOnline(false);
    render(<OfflineBanner />);
    expect(screen.getByRole("status").textContent).toContain("Offline read-only mode");

    dispatchOnline(true);
    const restored = screen.getByRole("status");
    expect(restored.textContent).toContain("Connection restored");
    expect(screen.getByRole("button", { name: "Refresh now" })).toBeTruthy();
    expect(window.sessionStorage.getItem(REFRESH_KEY)).toBe("1");

    dispatchOnline(false);
    expect(screen.getByRole("status").textContent).toContain("Offline read-only mode");
  });
});

// ---------------------------------------------------------------------------
// OfflineInteractionGuard
// ---------------------------------------------------------------------------

describe("OfflineInteractionGuard", () => {
  it("blocks mutating controls while offline and shows a notice, while allowing opt-out controls", () => {
    setOnline(false);
    const mutate = vi.fn();
    render(
      <div>
        <button type="button" onClick={mutate}>
          Mutate
        </button>
        <button type="button" data-offline-allow>
          Allowed
        </button>
        <OfflineInteractionGuard />
      </div>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Mutate" }));
    expect(mutate).not.toHaveBeenCalled();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Offline Protection Active");
    expect(alert.textContent).toContain("You are currently offline");
    expect(document.documentElement.dataset.offlineLocked).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss alert" }));
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Allowed" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("blocks actions after reconnecting until the user refreshes to sync state", () => {
    setOnline(false);
    const mutate = vi.fn();
    render(
      <div>
        <button type="button" onClick={mutate}>
          Mutate
        </button>
        <OfflineInteractionGuard />
      </div>,
    );

    dispatchOnline(true);
    fireEvent.click(screen.getByRole("button", { name: "Mutate" }));

    expect(mutate).not.toHaveBeenCalled();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Network connection restored");
    expect(alert.textContent).toContain("Refresh now");
  });

  it("does not block controls while online with no pending refresh", () => {
    const mutate = vi.fn();
    render(
      <div>
        <button type="button" onClick={mutate}>
          Mutate
        </button>
        <OfflineInteractionGuard />
      </div>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Mutate" }));
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.documentElement.dataset.offlineLocked).toBe("false");
  });
});

// ---------------------------------------------------------------------------
// RouteErrorBoundary
// ---------------------------------------------------------------------------

describe("RouteErrorBoundary", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("renders the route recovery panel with correlation IDs and retries cleanly", () => {
    const retry = vi.fn();
    render(
      <RouteErrorBoundary
        error={{ digest: "corr-123", requestId: "req-456", message: "Upstream failure", code: "provider_timeout" }}
        retry={retry}
        boundary="scan"
      />,
    );

    const panel = screen.getByRole("alert");
    expect(panel.textContent).toContain("Provider data unavailable");
    expect(panel.textContent).toContain("Reference:");
    expect(panel.textContent).toContain("corr-123");
    expect(panel.textContent).toContain("Request ID:");
    expect(panel.textContent).toContain("req-456");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);

    expect(console.error).toHaveBeenCalled();
    const logged = (console.error as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    const parsed = JSON.parse(logged);
    expect(parsed).toMatchObject({
      event: "client_error_boundary",
      boundary: "scan",
      reference: "corr-123",
      requestId: "req-456",
    });
  });

  it("uses reset as the retry handler when retry is not provided", () => {
    const reset = vi.fn();
    render(<RouteErrorBoundary error={new Error("boom")} reset={reset} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("shows an honest title for non-retryable wallet errors", () => {
    render(<RouteErrorBoundary error={{ message: "Wallet rejected", code: "wallet_rejection" }} retry={vi.fn()} />);
    const panel = screen.getByRole("alert");
    expect(panel.textContent).toContain("Wallet connection required");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// ServiceWorkerRegister
// ---------------------------------------------------------------------------

type SWListener = (event: MessageEvent) => void;

function installServiceWorker() {
  const listeners = new Set<SWListener>();
  const serviceWorker = {
    register: vi.fn().mockResolvedValue(undefined),
    addEventListener: vi.fn((type: string, listener: SWListener) => {
      if (type === "message") listeners.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: SWListener) => {
      if (type === "message") listeners.delete(listener);
    }),
    controller: { postMessage: vi.fn() },
  };
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
  return { serviceWorker, listeners };
}

describe("ServiceWorkerRegister", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "readyState");
  });

  it("is a safe no-op when serviceWorkers are unsupported", () => {
    Reflect.deleteProperty(navigator, "serviceWorker");
    const { container } = render(<ServiceWorkerRegister />);
    expect(container.textContent).toBe("");
  });

  it("does not register in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    const { serviceWorker } = installServiceWorker();
    Object.defineProperty(document, "readyState", { configurable: true, value: "complete" });
    render(<ServiceWorkerRegister />);
    expect(serviceWorker.register).not.toHaveBeenCalled();
  });

  it("registers /sw.js in production and wires update messages", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { serviceWorker, listeners } = installServiceWorker();
    Object.defineProperty(document, "readyState", { configurable: true, value: "complete" });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const originalLocation = window.location;
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, reload, pathname: "/", search: "", hash: "" },
    });

    const { unmount } = render(<ServiceWorkerRegister />);
    expect(serviceWorker.register).toHaveBeenCalledWith("/sw.js");
    expect(serviceWorker.addEventListener).toHaveBeenCalledWith("message", expect.any(Function));

    const listener = [...listeners][0];
    act(() => {
      listener({ data: { type: "SW_CACHE_UPDATED" } } as MessageEvent);
    });
    expect(confirm).toHaveBeenCalled();
    expect(serviceWorker.controller.postMessage).toHaveBeenCalledWith({ type: "SW_SKIP_WAITING" });
    expect(reload).toHaveBeenCalled();

    Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
    unmount();
    expect(serviceWorker.removeEventListener).toHaveBeenCalledWith("message", expect.any(Function));
  });

  it("keeps the current version when the user declines the reload prompt", () => {
    vi.stubEnv("NODE_ENV", "production");
    const { serviceWorker, listeners } = installServiceWorker();
    Object.defineProperty(document, "readyState", { configurable: true, value: "complete" });
    vi.spyOn(window, "confirm").mockReturnValue(false);

    render(<ServiceWorkerRegister />);
    const listener = [...listeners][0];
    act(() => {
      listener({ data: { type: "SW_CACHE_UPDATED" } } as MessageEvent);
    });
    expect(serviceWorker.controller.postMessage).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// WebVitalsReporter
// ---------------------------------------------------------------------------

describe("WebVitalsReporter", () => {
  let captured: ((metric: WebVitalMetric) => void) | undefined;
  let unsubscribe: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    captured = undefined;
    unsubscribe = vi.fn();
    vi.mocked(observeWebVitals).mockImplementation((callback) => {
      captured = callback;
      return unsubscribe;
    });
  });

  it("reports budget breaches via console.warn and in-budget metrics via console.info", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);

    const { unmount } = render(<WebVitalsReporter />);
    expect(observeWebVitals).toHaveBeenCalledTimes(1);
    expect(captured).toBeTypeOf("function");

    act(() => {
      captured!({ name: "LCP", value: 5000, id: "v1" });
      captured!({ name: "LCP", value: 1000, id: "v2" });
      captured!({ name: "CLS", value: 0.25, id: "v3" });
    });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("[web-vitals] LCP = 5000ms (desktop) (over budget of 2500ms)"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("[web-vitals] CLS = 0.250 (desktop) (over budget of 0.1)"));
    expect(info).toHaveBeenCalledWith("[web-vitals] LCP = 1000ms (desktop)");

    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("sends sampled budget breaches to the beacon endpoint in production without console logging", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_WEB_VITALS_BEACON_URL", "https://beacon.example/collect");
    vi.stubEnv("NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE", "1");
    const sendBeacon = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: sendBeacon });
    window.history.replaceState(null, "", "/scan/0x1234567890abcdef1234567890abcdef12345678?secret=1");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);

    render(<WebVitalsReporter />);
    act(() => {
      captured!({ name: "LCP", value: 5000, id: "v1" });
      captured!({ name: "LCP", value: 1000, id: "v2" });
    });

    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(sendBeacon.mock.calls[0][0]).toBe("https://beacon.example/collect");
    const payload = JSON.parse(sendBeacon.mock.calls[0][1] as string);
    expect(payload).toMatchObject({ name: "LCP", value: 5000, budget: 2500, profile: "desktop", path: "/scan/[id]" });
    Reflect.deleteProperty(navigator, "sendBeacon");
  });

  it("does not send beacons when no endpoint is configured", () => {
    vi.stubEnv("NODE_ENV", "production");
    const sendBeacon = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: sendBeacon });

    render(<WebVitalsReporter />);
    act(() => {
      captured!({ name: "LCP", value: 5000, id: "v1" });
    });
    expect(sendBeacon).not.toHaveBeenCalled();
    Reflect.deleteProperty(navigator, "sendBeacon");
  });
});
