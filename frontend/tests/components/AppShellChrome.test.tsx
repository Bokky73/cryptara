import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const navState = vi.hoisted(() => ({ pathname: "/" }));

vi.mock("next/navigation", () => ({
  usePathname: () => navState.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={typeof href === "string" ? href : "#"} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("next/image", () => ({
  default: ({ alt, ...rest }: { alt: string }) => <img alt={alt} {...rest} />,
}));

vi.mock("@/components/WalletConnectButton", () => ({
  WalletConnectButton: () => <button type="button">Connect wallet</button>,
}));

vi.mock("@/components/commandPalette/CommandTrigger", () => ({
  CommandTrigger: () => <button type="button">Search routes</button>,
}));

const wagmiState = vi.hoisted(() => ({
  account: { chain: undefined as { name?: string } | undefined, chainId: undefined as number | undefined, isConnected: false },
  switchChainAsync: vi.fn(),
  isPending: false,
  chains: [{ id: 1, name: "Ethereum" }] as { id: number; name: string }[],
}));

vi.mock("wagmi", () => ({
  useAccount: () => wagmiState.account,
  useSwitchChain: () => ({
    chains: wagmiState.chains,
    switchChainAsync: wagmiState.switchChainAsync,
    isPending: wagmiState.isPending,
  }),
}));

const stellarState = vi.hoisted(() => ({
  networkStatus: undefined as { kind: string; message?: string } | undefined,
  sessionNotice: undefined as string | undefined,
}));

vi.mock("@/providers/StellarWalletProvider", () => ({
  useStellarWallet: () => stellarState,
}));

import { I18nProvider } from "@/i18n/I18nProvider";
import { messages } from "@/i18n/messages";
import { createFormatters } from "@/i18n/format";
import { ThemeProvider } from "@/theme/ThemeProvider";
import { AppShell } from "@/components/AppShell";
import { ThemeToggle } from "@/components/ThemeToggle";
import { NetworkMismatchNotice } from "@/components/NetworkMismatchNotice";
import { FeatureGateNotice } from "@/components/FeatureGateNotice";

function renderI18n(ui: React.ReactElement) {
  return render(
    <I18nProvider locale="en" timeZone="UTC" t={messages("en")} format={createFormatters("en", "UTC")}>
      {ui}
    </I18nProvider>,
  );
}

beforeEach(() => {
  navState.pathname = "/";
  wagmiState.account = { chain: undefined, chainId: undefined, isConnected: false };
  wagmiState.switchChainAsync.mockReset().mockResolvedValue(undefined);
  wagmiState.isPending = false;
  wagmiState.chains = [{ id: 1, name: "Ethereum" }];
  stellarState.networkStatus = undefined;
  stellarState.sessionNotice = undefined;
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// AppShell
// ---------------------------------------------------------------------------

describe("AppShell", () => {
  it("renders the skip-to-main-content link and main landmark", () => {
    renderI18n(
      <ThemeProvider>
        <AppShell>
          <p>Page content</p>
        </AppShell>
      </ThemeProvider>,
    );
    const skip = screen.getByRole("link", { name: "Skip to main content" });
    expect(skip.getAttribute("href")).toBe("#main-content");
    const main = screen.getByRole("main");
    expect(main.getAttribute("id")).toBe("main-content");
    expect(within(main).getByText("Page content")).toBeTruthy();
  });

  it("marks the active route with aria-current=page", () => {
    navState.pathname = "/alerts";
    renderI18n(
      <ThemeProvider>
        <AppShell>
          <p>Alerts page</p>
        </AppShell>
      </ThemeProvider>,
    );
    const desktopNav = screen.getByRole("navigation", { name: "Primary" });
    const active = within(desktopNav).getByRole("link", { name: "Alerts" });
    expect(active.getAttribute("aria-current")).toBe("page");
    expect(within(desktopNav).getAllByRole("link", { name: "Scan" }).every((link) => link.getAttribute("aria-current") === null)).toBe(true);
  });

  it("opens the mobile drawer, moves focus into it, and closes on Escape", () => {
    renderI18n(
      <ThemeProvider>
        <AppShell>
          <p>Page content</p>
        </AppShell>
      </ThemeProvider>,
    );
    const trigger = screen.getByRole("button", { name: "Open navigation menu" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const drawer = screen.getByRole("dialog", { name: "Navigation menu" });
    expect(drawer.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(within(drawer).getByRole("button", { name: "Close navigation menu" }));

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Navigation menu" })).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("closes the mobile drawer with its close button and restores focus", () => {
    renderI18n(
      <ThemeProvider>
        <AppShell>
          <p>Page content</p>
        </AppShell>
      </ThemeProvider>,
    );
    const trigger = screen.getByRole("button", { name: "Open navigation menu" });
    fireEvent.click(trigger);
    const drawer = screen.getByRole("dialog", { name: "Navigation menu" });
    fireEvent.click(within(drawer).getByRole("button", { name: "Close navigation menu" }));
    expect(screen.queryByRole("dialog", { name: "Navigation menu" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

// ---------------------------------------------------------------------------
// ThemeToggle
// ---------------------------------------------------------------------------

describe("ThemeToggle", () => {
  it("switches between light, dark, and high-contrast themes and persists the choice", () => {
    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );

    const light = screen.getByRole("button", { name: /Light theme/ });
    const dark = screen.getByRole("button", { name: /Dark theme/ });
    const highContrast = screen.getByRole("button", { name: /High contrast theme/ });

    expect(dark.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(light);
    expect(light.getAttribute("aria-pressed")).toBe("true");
    expect(light.getAttribute("aria-label")).toContain("selected");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem("cryptara-theme")).toBe("light");

    fireEvent.click(dark);
    expect(dark.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.localStorage.getItem("cryptara-theme")).toBe("dark");

    fireEvent.click(highContrast);
    expect(highContrast.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.theme).toBe("high-contrast");
    expect(window.localStorage.getItem("cryptara-theme")).toBe("high-contrast");
    expect(screen.getByText("Current theme: High contrast")).toBeTruthy();
  });

  it("restores a stored theme preference on mount", () => {
    window.localStorage.setItem("cryptara-theme", "high-contrast");
    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );
    expect(screen.getByRole("button", { name: /High contrast theme/ }).getAttribute("aria-pressed")).toBe("true");
  });
});

// ---------------------------------------------------------------------------
// NetworkMismatchNotice
// ---------------------------------------------------------------------------

describe("NetworkMismatchNotice", () => {
  it("shows a switch-network warning when the EVM wallet chain is unsupported", async () => {
    wagmiState.account = { chain: { name: "Unknown Chain" }, chainId: 999, isConnected: true };
    render(<NetworkMismatchNotice />);

    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("EVM Network Mismatch")).toBeTruthy();
    expect(alert.textContent).toContain("unsupported network (Unknown Chain)");

    const switchButton = within(alert).getByRole("button", { name: /Switch to Ethereum/ });
    fireEvent.click(switchButton);
    expect(wagmiState.switchChainAsync).toHaveBeenCalledWith({ chainId: 1 });
  });

  it("stays silent when the EVM wallet is on a supported chain", () => {
    wagmiState.account = { chain: { name: "Ethereum" }, chainId: 1, isConnected: true };
    const { container } = render(<NetworkMismatchNotice />);
    expect(container.textContent).toBe("");
  });

  it("shows a blocking Stellar mismatch warning with Freighter guidance", () => {
    stellarState.networkStatus = {
      kind: "mismatch",
      message: "Wallet is on Stellar Public but this app is configured for Testnet.",
    };
    render(<NetworkMismatchNotice />);

    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("Stellar Network Notice")).toBeTruthy();
    expect(alert.textContent).toContain("Wallet is on Stellar Public");
    expect(alert.textContent).toContain("Open Freighter");
  });

  it("renders a non-blocking Stellar status and a session notice", () => {
    stellarState.networkStatus = { kind: "warning", message: "Network is still resolving." };
    const { rerender } = render(<NetworkMismatchNotice />);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Network is still resolving.");
    expect(screen.queryByRole("alert")).toBeNull();

    stellarState.networkStatus = undefined;
    stellarState.sessionNotice = "Wallet session expired. Reconnect to continue.";
    rerender(<NetworkMismatchNotice />);
    expect(screen.getByRole("status").textContent).toContain("Wallet session expired");
  });

  it("renders nothing when both networks match and there is no session notice", () => {
    stellarState.networkStatus = { kind: "match" };
    const { container } = render(<NetworkMismatchNotice />);
    expect(container.textContent).toBe("");
  });
});

// ---------------------------------------------------------------------------
// FeatureGateNotice
// ---------------------------------------------------------------------------

describe("FeatureGateNotice", () => {
  it("explains a disabled feature with the matching default detail and remediation link", () => {
    render(<FeatureGateNotice feature="Auto execution" reason="testnet_only" />);
    const status = screen.getByRole("status");
    expect(within(status).getByText("Auto execution")).toBeTruthy();
    expect(within(status).getByText("Testnet Only")).toBeTruthy();
    expect(status.textContent).toContain("only enabled on testnets");
    const link = within(status).getByRole("link", { name: /Switch to Testnet/ });
    expect(link.getAttribute("href")).toBe("/operations");
  });

  it("calls onAction for a wallet-required gate without a link", () => {
    const onAction = vi.fn();
    render(<FeatureGateNotice feature="Auto execution" reason="wallet_required" onAction={onAction} />);
    const button = screen.getByRole("button", { name: "Connect Wallet" });
    fireEvent.click(button);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("honors explicit detail, action text, and action href overrides", () => {
    render(
      <FeatureGateNotice
        feature="Kill switch"
        reason="kill_switch_active"
        detail="Emergency halt is active for this wallet."
        actionText="Open incident"
        actionHref="/operations/inc-42"
      />,
    );
    const status = screen.getByRole("status");
    expect(within(status).getByText("Kill-Switch Active")).toBeTruthy();
    expect(within(status).getByText("Emergency halt is active for this wallet.")).toBeTruthy();
    expect(within(status).getByRole("link", { name: /Open incident/ }).getAttribute("href")).toBe(
      "/operations/inc-42",
    );
  });

  it("formats an unknown reason as a readable label and fallback detail", () => {
    render(<FeatureGateNotice feature="Experimental feed" reason="maintenance_window" />);
    const status = screen.getByRole("status");
    expect(within(status).getByText("Maintenance Window")).toBeTruthy();
    expect(status.textContent).toContain("This capability is temporarily disabled.");
  });
});
