import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import KeyboardShortcutsModal from '../../src/components/KeyboardShortcutsModal';
import TokenComparisonDrawer from '../../src/components/TokenComparisonDrawer';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

interface ComparisonToken {
  id: string;
  symbol: string;
  name: string;
  compositeScore: number;
  agentScores: Record<string, number>;
  liquidityDepthUsd: number;
  riskDrivers: string[];
}

const makeToken = (overrides: Partial<ComparisonToken> = {}): ComparisonToken => ({
  id: 'tok-1',
  symbol: 'ETH',
  name: 'Ethereum',
  compositeScore: 82,
  agentScores: {
    liquidity: 88,
    volatility: 74,
    sentiment: 80,
    security: 86,
  },
  liquidityDepthUsd: 12_500_000,
  riskDrivers: ['High concentration', 'Elevated volatility'],
  ...overrides,
});

const tokenA = makeToken({
  id: 'tok-a',
  symbol: 'ETH',
  name: 'Ethereum',
  compositeScore: 82,
  agentScores: { liquidity: 88, volatility: 74, sentiment: 80, security: 86 },
  liquidityDepthUsd: 12_500_000,
  riskDrivers: ['High concentration', 'Elevated volatility'],
});

const tokenB = makeToken({
  id: 'tok-b',
  symbol: 'SOL',
  name: 'Solana',
  compositeScore: 71,
  agentScores: { liquidity: 65, volatility: 58, sentiment: 84, security: 77 },
  liquidityDepthUsd: 4_200_000,
  riskDrivers: ['Network outages', 'Validator concentration'],
});

const tokenC = makeToken({
  id: 'tok-c',
  symbol: 'ARB',
  name: 'Arbitrum',
  compositeScore: 76,
  agentScores: { liquidity: 79, volatility: 70, sentiment: 72, security: 83 },
  liquidityDepthUsd: 8_100_000,
  riskDrivers: ['Token unlock schedule'],
});

const tokenD = makeToken({
  id: 'tok-d',
  symbol: 'OP',
  name: 'Optimism',
  compositeScore: 68,
  agentScores: { liquidity: 62, volatility: 66, sentiment: 70, security: 74 },
  liquidityDepthUsd: 3_400_000,
  riskDrivers: ['Governance risk', 'Bridge dependency'],
});

// ---------------------------------------------------------------------------
// KeyboardShortcutsModal tests
// ---------------------------------------------------------------------------

describe('KeyboardShortcutsModal', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("opens when pressing '?' and closes when pressing Escape", async () => {
    const user = userEvent.setup();
    render(<KeyboardShortcutsModal />);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.keyboard('?');

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it("does not open when '?' is typed inside an input", async () => {
    const user = userEvent.setup();
    render(
      <div>
        <input aria-label="Search tokens" />
        <KeyboardShortcutsModal />
      </div>,
    );

    const input = screen.getByLabelText('Search tokens');
    await user.click(input);
    await user.keyboard('?');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it("does not open when '?' is typed inside a textarea", async () => {
    const user = userEvent.setup();
    render(
      <div>
        <textarea aria-label="Notes" />
        <KeyboardShortcutsModal />
      </div>,
    );

    const textarea = screen.getByLabelText('Notes');
    await user.click(textarea);
    await user.keyboard('?');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('traps focus within the modal while open', async () => {
    const user = userEvent.setup();
    render(<KeyboardShortcutsModal />);

    await user.keyboard('?');

    const dialog = await screen.findByRole('dialog');
    const focusable = within(dialog).getAllByRole('button');
    expect(focusable.length).toBeGreaterThan(0);

    // Focus should be inside the dialog after opening.
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Tab through all focusable elements; focus must never escape the dialog.
    for (let i = 0; i < focusable.length + 2; i += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }

    // Shift+Tab should also stay within the dialog.
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('lists global navigation, command palette, theme toggle, and table shortcuts', async () => {
    const user = userEvent.setup();
    render(<KeyboardShortcutsModal />);

    await user.keyboard('?');
    const dialog = await screen.findByRole('dialog');

    // Command palette shortcut
    expect(within(dialog).getByText(/command palette/i)).toBeInTheDocument();
    // Theme toggle shortcut
    expect(within(dialog).getByText(/theme/i)).toBeInTheDocument();
    // Table shortcuts
    expect(within(dialog).getByText(/table/i)).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// TokenComparisonDrawer tests
// ---------------------------------------------------------------------------

describe('TokenComparisonDrawer', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders side-by-side composite risk, per-agent scores, liquidity depth, and risk deltas for 2 tokens', () => {
    render(
      <TokenComparisonDrawer
        open
        tokens={[tokenA, tokenB]}
        onClose={vi.fn()}
      />,
    );

    const drawer = screen.getByRole('dialog', { name: /token comparison/i });
    expect(drawer).toBeInTheDocument();

    // Both tokens present side-by-side
    expect(within(drawer).getByText('ETH')).toBeInTheDocument();
    expect(within(drawer).getByText('SOL')).toBeInTheDocument();

    // Composite risk scores
    expect(within(drawer).getByText('82')).toBeInTheDocument();
    expect(within(drawer).getByText('71')).toBeInTheDocument();

    // Per-agent scores
    expect(within(drawer).getByText(/liquidity/i)).toBeInTheDocument();
    expect(within(drawer).getByText(/volatility/i)).toBeInTheDocument();
    expect(within(drawer).getByText(/sentiment/i)).toBeInTheDocument();
    expect(within(drawer).getByText(/security/i)).toBeInTheDocument();

    // Liquidity depth
    expect(within(drawer).getByText(/liquidity depth/i)).toBeInTheDocument();

    // Risk deltas (difference between tokens)
    expect(within(drawer).getByText(/delta/i)).toBeInTheDocument();

    // Key risk drivers
    expect(within(drawer).getByText(/high concentration/i)).toBeInTheDocument();
    expect(within(drawer).getByText(/network outages/i)).toBeInTheDocument();
  });

  it('renders comparison for 3 tokens', () => {
    render(
      <TokenComparisonDrawer
        open
        tokens={[tokenA, tokenB, tokenC]}
        onClose={vi.fn()}
      />,
    );

    const drawer = screen.getByRole('dialog', { name: /token comparison/i });
    expect(within(drawer).getByText('ETH')).toBeInTheDocument();
    expect(within(drawer).getByText('SOL')).toBeInTheDocument();
    expect(within(drawer).getByText('ARB')).toBeInTheDocument();
  });

  it('renders comparison for 4 tokens', () => {
    render(
      <TokenComparisonDrawer
        open
        tokens={[tokenA, tokenB, tokenC, tokenD]}
        onClose={vi.fn()}
      />,
    );

    const drawer = screen.getByRole('dialog', { name: /token comparison/i });
    expect(within(drawer).getByText('ETH')).toBeInTheDocument();
    expect(within(drawer).getByText('SOL')).toBeInTheDocument();
    expect(within(drawer).getByText('ARB')).toBeInTheDocument();
    expect(within(drawer).getByText('OP')).toBeInTheDocument();
  });

  it('refuses to compare fewer than 2 tokens', () => {
    render(
      <TokenComparisonDrawer
        open
        tokens={[tokenA]}
        onClose={vi.fn()}
      />,
    );

    // Should show a message indicating at least 2 tokens are required,
    // and must not render the comparison table.
    expect(
      screen.getByText(/select at least 2 tokens/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('table'),
    ).not.toBeInTheDocument();
  });

  it('refuses to compare more than 4 tokens', () => {
    const tokenE = makeToken({
      id: 'tok-e',
      symbol: 'MATIC',
      name: 'Polygon',
      compositeScore: 64,
      agentScores: { liquidity: 60, volatility: 62, sentiment: 66, security: 70 },
      liquidityDepthUsd: 2_100_000,
      riskDrivers: ['Bridge risk'],
    });

    render(
      <TokenComparisonDrawer
        open
        tokens={[tokenA, tokenB, tokenC, tokenD, tokenE]}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/select at most 4 tokens/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('table'),
    ).not.toBeInTheDocument();
  });

  it('calls onClose when the close button is clicked', () => {
    const onClose = vi.fn();
    render(
      <TokenComparisonDrawer
        open
        tokens={[tokenA, tokenB]}
        onClose={onClose}
      />,
    );

    const closeButton = screen.getByRole('button', { name: /close/i });
    fireEvent.click(closeButton);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not render when closed', () => {
    render(
      <TokenComparisonDrawer
        open={false}
        tokens={[tokenA, tokenB]}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.queryByRole('dialog', { name: /token comparison/i }),
    ).not.toBeInTheDocument();
  });
});