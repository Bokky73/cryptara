import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

// ---------------------------------------------------------------------------
// Mocked hooks / fetch used by the execution-security components
// ---------------------------------------------------------------------------
const mockUseWallet = vi.fn();
const mockUseNetwork = vi.fn();
const mockUseSimulation = vi.fn();
const mockUseAutoMode = vi.fn();

vi.mock('@/hooks/useWallet', () => ({
  useWallet: () => mockUseWallet(),
}));

vi.mock('@/hooks/useNetwork', () => ({
  useNetwork: () => mockUseNetwork(),
}));

vi.mock('@/hooks/useSimulation', () => ({
  useSimulation: () => mockUseSimulation(),
}));

vi.mock('@/hooks/useAutoMode', () => ({
  useAutoMode: () => mockUseAutoMode(),
}));

// ---------------------------------------------------------------------------
// Component imports (after mocks are registered)
// ---------------------------------------------------------------------------
import TransactionPreview from '@/components/TransactionPreview';
import SimulationResultPanel from '@/components/SimulationResultPanel';
import SigningVerificationWarning from '@/components/SigningVerificationWarning';
import AutoModeGuardrailPanel from '@/components/AutoModeGuardrailPanel';

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------
const baseWallet = {
  address: '0x1234567890abcdef1234567890abcdef12345678',
  connected: true,
  serverCanSign: false,
};

const baseNetwork = {
  chainId: 1,
  name: 'Ethereum Mainnet',
  shortName: 'ETH',
  isTestnet: false,
};

const baseSimulation = {
  status: 'success' as const,
  expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
  revertReason: null as string | null,
  estimatedGas: '21000',
  simulationId: 'sim-1',
};

const baseAutoMode = {
  enabled: true,
  dailySpendLimit: 1000,
  dailySpendUsed: 250,
  killSwitchEngaged: false,
  engageKillSwitch: vi.fn(),
  confirmKillSwitch: vi.fn(),
  cancelKillSwitch: vi.fn(),
  pendingKillSwitch: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockUseWallet.mockReturnValue(baseWallet);
  mockUseNetwork.mockReturnValue(baseNetwork);
  mockUseSimulation.mockReturnValue(baseSimulation);
  mockUseAutoMode.mockReturnValue(baseAutoMode);

  // Default fetch mock for any component-level data fetching
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({}),
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// ===========================================================================
// TransactionPreview
// ===========================================================================
describe('TransactionPreview', () => {
  const previewProps = {
    tokenIn: { symbol: 'USDC', amount: '1500.5', decimals: 6 },
    tokenOut: { symbol: 'WETH', amount: '0.4321', decimals: 18 },
    slippageBps: 50,
    slippageCeilingBps: 100,
    serverCanSign: false,
  };

  it('renders exact token-in and token-out amounts', () => {
    render(<TransactionPreview {...previewProps} />);

    expect(screen.getByText(/1500\.5/)).toBeInTheDocument();
    expect(screen.getByText(/USDC/)).toBeInTheDocument();
    expect(screen.getByText(/0\.4321/)).toBeInTheDocument();
    expect(screen.getByText(/WETH/)).toBeInTheDocument();
  });

  it('displays the slippage ceiling', () => {
    render(<TransactionPreview {...previewProps} />);

    // 100 bps ceiling => 1.00%
    expect(screen.getByText(/1(\.0+)?%/)).toBeInTheDocument();
  });

  it('renders the network badge', () => {
    render(<TransactionPreview {...previewProps} />);

    expect(screen.getByText(/Ethereum Mainnet/i)).toBeInTheDocument();
  });

  it('shows the non-custodial serverCanSign: false indicator', () => {
    render(<TransactionPreview {...previewProps} serverCanSign={false} />);

    const indicator = screen.getByTestId('server-can-sign-indicator');
    expect(indicator).toBeInTheDocument();
    expect(indicator).toHaveTextContent(/false/i);
    expect(screen.getByText(/non-custodial/i)).toBeInTheDocument();
  });

  it('flags a warning when serverCanSign is true', () => {
    render(<TransactionPreview {...previewProps} serverCanSign={true} />);

    const indicator = screen.getByTestId('server-can-sign-indicator');
    expect(indicator).toHaveTextContent(/true/i);
  });
});

// ===========================================================================
// SimulationResultPanel
// ===========================================================================
describe('SimulationResultPanel', () => {
  it('shows a fresh simulation expiry warning when quote is still valid', () => {
    mockUseSimulation.mockReturnValue({
      ...baseSimulation,
      status: 'success',
      expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    });

    render(<SimulationResultPanel />);

    expect(screen.getByTestId('simulation-expiry')).toHaveTextContent(/fresh|valid/i);
    expect(screen.queryByText(/stale|expired/i)).not.toBeInTheDocument();
  });

  it('shows a stale simulation expiry warning when quote has expired', () => {
    mockUseSimulation.mockReturnValue({
      ...baseSimulation,
      status: 'success',
      expiresAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    });

    render(<SimulationResultPanel />);

    expect(screen.getByTestId('simulation-expiry')).toHaveTextContent(/stale|expired/i);
  });

  it('displays the revert reason when simulation fails', () => {
    mockUseSimulation.mockReturnValue({
      ...baseSimulation,
      status: 'reverted',
      revertReason: 'ERC20: transfer amount exceeds balance',
    });

    render(<SimulationResultPanel />);

    expect(
      screen.getByText(/ERC20: transfer amount exceeds balance/i),
    ).toBeInTheDocument();
  });

  it('blocks the approve CTA when simulation has failed', () => {
    mockUseSimulation.mockReturnValue({
      ...baseSimulation,
      status: 'reverted',
      revertReason: 'execution reverted',
    });

    render(<SimulationResultPanel />);

    const approveButton = screen.getByRole('button', { name: /approve/i });
    expect(approveButton).toBeDisabled();
  });

  it('enables the approve CTA when simulation succeeds and is fresh', () => {
    mockUseSimulation.mockReturnValue({
      ...baseSimulation,
      status: 'success',
      expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    });

    render(<SimulationResultPanel />);

    const approveButton = screen.getByRole('button', { name: /approve/i });
    expect(approveButton).toBeEnabled();
  });
});

// ===========================================================================
// SigningVerificationWarning
// ===========================================================================
describe('SigningVerificationWarning', () => {
  it('renders an EIP-712 domain mismatch danger alert', () => {
    render(
      <SigningVerificationWarning
        standard="EIP-712"
        expectedDomain={{ name: 'Permit2', chainId: 1, verifyingContract: '0xabc' }}
        actualDomain={{ name: 'Permit2', chainId: 137, verifyingContract: '0xabc' }}
      />,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toBeInTheDocument();
    expect(alert).toHaveTextContent(/domain mismatch/i);
    expect(alert).toHaveTextContent(/EIP-712/i);
  });

  it('renders a SEP-10 domain mismatch danger alert', () => {
    render(
      <SigningVerificationWarning
        standard="SEP-10"
        expectedDomain={{ homeDomain: 'example.com', webAuthDomain: 'auth.example.com' }}
        actualDomain={{ homeDomain: 'evil.com', webAuthDomain: 'auth.example.com' }}
      />,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toBeInTheDocument();
    expect(alert).toHaveTextContent(/domain mismatch/i);
    expect(alert).toHaveTextContent(/SEP-10/i);
  });

  it('provides a refresh button that re-verifies the domain', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);

    render(
      <SigningVerificationWarning
        standard="EIP-712"
        expectedDomain={{ name: 'Permit2', chainId: 1, verifyingContract: '0xabc' }}
        actualDomain={{ name: 'Permit2', chainId: 137, verifyingContract: '0xabc' }}
        onRefresh={onRefresh}
      />,
    );

    const refreshButton = screen.getByRole('button', { name: /refresh|re-?verify/i });
    fireEvent.click(refreshButton);

    await waitFor(() => {
      expect(onRefresh).toHaveBeenCalledTimes(1);
    });
  });

  it('does not render a danger alert when domains match', () => {
    render(
      <SigningVerificationWarning
        standard="EIP-712"
        expectedDomain={{ name: 'Permit2', chainId: 1, verifyingContract: '0xabc' }}
        actualDomain={{ name: 'Permit2', chainId: 1, verifyingContract: '0xabc' }}
      />,
    );

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

// ===========================================================================
// AutoModeGuardrailPanel
// ===========================================================================
describe('AutoModeGuardrailPanel', () => {
  it('engages the kill switch and requires confirmation', async () => {
    const engageKillSwitch = vi.fn();
    const confirmKillSwitch = vi.fn();

    mockUseAutoMode.mockReturnValue({
      ...baseAutoMode,
      killSwitchEngaged: false,
      pendingKillSwitch: false,
      engageKillSwitch,
      confirmKillSwitch,
    });

    const { rerender } = render(<AutoModeGuardrailPanel />);

    const engageButton = screen.getByRole('button', { name: /engage kill switch/i });
    fireEvent.click(engageButton);

    expect(engageKillSwitch).toHaveBeenCalledTimes(1);

    // Simulate pending confirmation state
    mockUseAutoMode.mockReturnValue({
      ...baseAutoMode,
      killSwitchEngaged: false,
      pendingKillSwitch: true,
      engageKillSwitch,
      confirmKillSwitch,
    });

    rerender(<AutoModeGuardrailPanel />);

    const confirmButton = screen.getByRole('button', { name: /confirm/i });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(confirmKillSwitch).toHaveBeenCalledTimes(1);
    });
  });

  it('allows cancelling a pending kill-switch confirmation', () => {
    const cancelKillSwitch = vi.fn();

    mockUseAutoMode.mockReturnValue({
      ...baseAutoMode,
      pendingKillSwitch: true,
      cancelKillSwitch,
    });

    render(<AutoModeGuardrailPanel />);

    const cancelButton = screen.getByRole('button', { name: /cancel/i });
    fireEvent.click(cancelButton);

    expect(cancelKillSwitch).toHaveBeenCalledTimes(1);
  });

  it('renders the live daily spend budget meter', () => {
    mockUseAutoMode.mockReturnValue({
      ...baseAutoMode,
      dailySpendLimit: 1000,
      dailySpendUsed: 250,
    });

    render(<AutoModeGuardrailPanel />);

    const meter = screen.getByTestId('daily-spend-meter');
    expect(meter).toBeInTheDocument();
    expect(meter).toHaveTextContent(/250/);
    expect(meter).toHaveTextContent(/1000/);
  });

  it('clamps the budget meter at 100% when spend exceeds the limit', () => {
    mockUseAutoMode.mockReturnValue({
      ...baseAutoMode,
      dailySpendLimit: 1000,
      dailySpendUsed: 1500,
    });

    render(<AutoModeGuardrailPanel />);

    const meter = screen.getByTestId('daily-spend-meter');
    const progressBar = screen.getByRole('progressbar');

    expect(meter).toHaveTextContent(/1500/);
    expect(progressBar).toHaveAttribute('aria-valuenow', '100');
    expect(progressBar).toHaveAttribute('aria-valuemax', '100');
  });

  it('clamps the budget meter at 0% when spend is negative', () => {
    mockUseAutoMode.mockReturnValue({
      ...baseAutoMode,
      dailySpendLimit: 1000,
      dailySpendUsed: -50,
    });

    render(<AutoModeGuardrailPanel />);

    const progressBar = screen.getByRole('progressbar');
    expect(progressBar).toHaveAttribute('aria-valuenow', '0');
  });
});