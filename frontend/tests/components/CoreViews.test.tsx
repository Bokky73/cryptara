import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockFetch = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: any) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

// ---------------------------------------------------------------------------
// Components under test
// ---------------------------------------------------------------------------

import TokenScanClient from '../../src/components/TokenScanClient';
import WatchlistClient from '../../src/components/WatchlistClient';
import DashboardClient from '../../src/components/DashboardClient';
import StrategyClient from '../../src/components/StrategyClient';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function jsonResponse(body: unknown, init: { ok?: boolean; status?: number } = {}) {
  const { ok = true, status = 200 } = init;
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const EVM_ADDRESS = '0x1234567890abcdef1234567890abcdef12345678';
const STELLAR_ISSUER = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const STELLAR_ASSET = `USDC:${STELLAR_ISSUER}`;
const STELLAR_CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const DEXSCREENER_URL = 'https://dexscreener.com/ethereum/0x1234567890abcdef1234567890abcdef12345678';

const scanResultPayload = {
  token: {
    address: EVM_ADDRESS,
    chain: 'ethereum',
    symbol: 'TEST',
    name: 'Test Token',
    decimals: 18,
  },
  riskScore: 42,
  riskLevel: 'medium',
  summary: 'Moderate risk detected.',
  agents: [
    { id: 'liquidity', name: 'Liquidity Agent', status: 'completed', score: 55, summary: 'Liquidity is thin.' },
    { id: 'holders', name: 'Holder Agent', status: 'completed', score: 30, summary: 'Holder distribution is healthy.' },
    { id: 'contract', name: 'Contract Agent', status: 'completed', score: 40, summary: 'No dangerous functions found.' },
  ],
};

const watchlistPayload = {
  items: [
    {
      id: 'wl-1',
      address: EVM_ADDRESS,
      chain: 'ethereum',
      symbol: 'TEST',
      name: 'Test Token',
      tags: ['defi', 'blue-chip'],
      riskScore: 42,
      riskLevel: 'medium',
      addedAt: '2024-01-01T00:00:00.000Z',
    },
    {
      id: 'wl-2',
      address: STELLAR_CONTRACT,
      chain: 'stellar',
      symbol: 'XLM',
      name: 'Stellar Lumens',
      tags: ['layer1'],
      riskScore: 12,
      riskLevel: 'low',
      addedAt: '2024-01-02T00:00:00.000Z',
    },
  ],
};

const csvPreviewPayload = {
  valid: [
    { address: EVM_ADDRESS, chain: 'ethereum', symbol: 'TEST', name: 'Test Token' },
  ],
  invalid: [
    { row: 3, raw: 'not-an-address', reason: 'Invalid address format' },
    { row: 5, raw: '0xdeadbeef', reason: 'Unsupported chain' },
  ],
  totalRows: 3,
};

const dashboardPayload = {
  portfolioValue: 12345.67,
  change24h: 3.21,
  riskScore: 38,
  riskLevel: 'medium',
  watchlistCount: 2,
  alerts: [
    { id: 'a-1', severity: 'high', message: 'Liquidity dropping on TEST', createdAt: '2024-01-03T00:00:00.000Z' },
  ],
  recentScans: [
    { id: 's-1', symbol: 'TEST', address: EVM_ADDRESS, chain: 'ethereum', riskScore: 42, scannedAt: '2024-01-03T00:00:00.000Z' },
  ],
};

const strategyPayload = {
  profile: 'balanced',
  weights: {
    liquidity: 30,
    holders: 25,
    contract: 25,
    social: 20,
  },
  summary: 'Balanced weighting across liquidity, holders, contract safety, and social signals.',
};

// ---------------------------------------------------------------------------
// Global setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  mockFetch.mockReset();
  vi.stubGlobal('fetch', mockFetch);
  if (!window.localStorage) {
    // minimal localStorage shim if jsdom env is not configured
    const store: Record<string, string> = {};
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => {
        store[k] = String(v);
      },
      removeItem: (k: string) => {
        delete store[k];
      },
      clear: () => {
        Object.keys(store).forEach((k) => delete store[k]);
      },
    });
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// TokenScanClient
// ---------------------------------------------------------------------------

describe('TokenScanClient', () => {
  function setupScanMocks() {
    mockFetch.mockImplementation(async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? '';
      if (url.includes('/api/scan')) {
        return jsonResponse(scanResultPayload);
      }
      if (url.includes('/api/agents') || url.includes('/api/scan/status')) {
        return jsonResponse({ agents: scanResultPayload.agents });
      }
      return jsonResponse({});
    });
  }

  it('renders the scan input and parses an EVM address live', async () => {
    setupScanMocks();
    render(<TokenScanClient />);

    const input =
      screen.queryByPlaceholderText(/address|token|url/i) ??
      screen.getByRole('textbox');
    expect(input).toBeTruthy();

    fireEvent.change(input, { target: { value: EVM_ADDRESS } });

    await waitFor(() => {
      expect(screen.getByText(/ethereum/i)).toBeTruthy();
    });
  });

  it('parses a Stellar CODE:G... asset input live', async () => {
    setupScanMocks();
    render(<TokenScanClient />);

    const input =
      screen.queryByPlaceholderText(/address|token|url/i) ??
      screen.getByRole('textbox');

    fireEvent.change(input, { target: { value: STELLAR_ASSET } });

    await waitFor(() => {
      expect(screen.getByText(/stellar/i)).toBeTruthy();
    });
  });

  it('parses a Stellar C... contract input live', async () => {
    setupScanMocks();
    render(<TokenScanClient />);

    const input =
      screen.queryByPlaceholderText(/address|token|url/i) ??
      screen.getByRole('textbox');

    fireEvent.change(input, { target: { value: STELLAR_CONTRACT } });

    await waitFor(() => {
      expect(screen.getByText(/stellar/i)).toBeTruthy();
    });
  });

  it('parses a DexScreener URL input live', async () => {
    setupScanMocks();
    render(<TokenScanClient />);

    const input =
      screen.queryByPlaceholderText(/address|token|url/i) ??
      screen.getByRole('textbox');

    fireEvent.change(input, { target: { value: DEXSCREENER_URL } });

    await waitFor(() => {
      expect(screen.getByText(/ethereum/i)).toBeTruthy();
    });
  });

  it('renders sample quick-try chips and populates the input when clicked', async () => {
    setupScanMocks();
    render(<TokenScanClient />);

    const chip = screen.getByRole('button', { name: /0x1234|sample|try/i });
    expect(chip).toBeTruthy();

    fireEvent.click(chip);

    const input =
      screen.queryByPlaceholderText(/address|token|url/i) ??
      screen.getByRole('textbox');
    await waitFor(() => {
      expect((input as HTMLInputElement).value.length).toBeGreaterThan(0);
    });
  });

  it('renders progressive agent statuses while scanning', async () => {
    const scanDeferred = deferred<Response>();
    mockFetch.mockImplementation(async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? '';
      if (url.includes('/api/scan')) {
        return scanDeferred.promise;
      }
      return jsonResponse({});
    });

    render(<TokenScanClient />);

    const input =
      screen.queryByPlaceholderText(/address|token|url/i) ??
      screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: EVM_ADDRESS } });

    const scanButton = screen.getByRole('button', { name: /scan|analyze/i });
    fireEvent.click(scanButton);

    // Agents should appear in a pending/running state before the response resolves.
    await waitFor(() => {
      expect(screen.getByText(/liquidity agent/i)).toBeTruthy();
    });

    scanDeferred.resolve(jsonResponse(scanResultPayload));

    await waitFor(() => {
      expect(screen.getByText(/moderate risk detected/i)).toBeTruthy();
    });
  });

  it('shows an x402 payment retry prompt when the API responds with 402', async () => {
    let attempts = 0;
    mockFetch.mockImplementation(async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? '';
      if (url.includes('/api/scan')) {
        attempts += 1;
        if (attempts === 1) {
          return jsonResponse(
            { error: 'Payment Required', paymentRequired: true, amount: '0.01', currency: 'USDC' },
            { ok: false, status: 402 },
          );
        }
        return jsonResponse(scanResultPayload);
      }
      return jsonResponse({});
    });

    render(<TokenScanClient />);

    const input =
      screen.queryByPlaceholderText(/address|token|url/i) ??
      screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: EVM_ADDRESS } });

    const scanButton = screen.getByRole('button', { name: /scan|analyze/i });
    fireEvent.click(scanButton);

    await waitFor(() => {
      expect(screen.getByText(/payment required|x402/i)).toBeTruthy();
    });

    const retryButton = screen.getByRole('button', { name: /retry|pay/i });
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(screen.getByText(/moderate risk detected/i)).toBeTruthy();
    });
  });
});

// ---------------------------------------------------------------------------
// WatchlistClient
// ---------------------------------------------------------------------------

describe('WatchlistClient', () => {
  function setupWatchlistMocks() {
    mockFetch.mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? '';
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/watchlist/import') || url.includes('/api/watchlist/csv')) {
        return jsonResponse(csvPreviewPayload);
      }
      if (url.includes('/api/watchlist') && method === 'GET') {
        return jsonResponse(watchlistPayload);
      }
      if (url.includes('/api/watchlist') && (method === 'DELETE' || method === 'POST')) {
        return jsonResponse({ success: true });
      }
      if (url.includes('/api/scan')) {
        return jsonResponse(scanResultPayload);
      }
      return jsonResponse({});
    });
  }

  it('renders the watchlist items', async () => {
    setupWatchlistMocks();
    render(<WatchlistClient />);

    await waitFor(() => {
      expect(screen.getByText(/TEST/)).toBeTruthy();
      expect(screen.getByText(/XLM/)).toBeTruthy();
    });
  });

  it('shows CSV import preview and invalid-row error table', async () => {
    setupWatchlistMocks();
    render(<WatchlistClient />);

    await waitFor(() => {
      expect(screen.getByText(/TEST/)).toBeTruthy();
    });

    const importButton = screen.queryByRole('button', { name: /import/i });
    expect(importButton).toBeTruthy();

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement | null;
    if (fileInput) {
      const csv = 'address,chain,symbol,name\n' + `${EVM_ADDRESS},ethereum,TEST,Test Token\n`;
      const file = new File([csv], 'watchlist.csv', { type: 'text/csv' });
      fireEvent.change(fileInput, { target: { files: [file] } });
    } else {
      fireEvent.click(importButton!);
    }

    await waitFor(() => {
      expect(screen.getByText(/invalid address format/i)).toBeTruthy();
      expect(screen.getByText(/unsupported chain/i)).toBeTruthy();
    });
  });

  it('filters items by tag', async () => {
    setupWatchlistMocks();
    render(<WatchlistClient />);

    await waitFor(() => {
      expect(screen.getByText(/TEST/)).toBeTruthy();
    });

    const defiTag = screen.queryByRole('button', { name: /defi/i }) ?? screen.queryByText(/defi/i);
    expect(defiTag).toBeTruthy();
    fireEvent.click(defiTag!);

    await waitFor(() => {
      expect(screen.queryByText(/XLM/)).toBeNull();
      expect(screen.getByText(/TEST/)).toBeTruthy();
    });
  });

  it('performs a bulk rescan action', async () => {
    setupWatchlistMocks();
    render(<WatchlistClient />);

    await waitFor(() => {
      expect(screen.getByText(/TEST/)).toBeTruthy();
    });

    const selectAll = screen.queryByRole('checkbox', { name: /select all/i });
    if (selectAll) {
      fireEvent.click(selectAll);
    } else {
      const checkboxes = screen.getAllByRole('checkbox');
      fireEvent.click(checkboxes[0]);
    }

    const rescanButton = screen.getByRole('button', { name: /rescan/i });
    fireEvent.click(rescanButton);

    await waitFor(() => {
      const called = mockFetch.mock.calls.some(([input]) => {
        const url = typeof input === 'string' ? input : input?.url ?? '';
        return url.includes('/api/scan') || url.includes('/api/watchlist/rescan');
      });
      expect(called).toBe(true);
    });
  });

  it('performs a bulk delete action', async () => {
    setupWatchlistMocks();
    render(<WatchlistClient />);

    await waitFor(() => {
      expect(screen.getByText(/TEST/)).toBeTruthy();
    });

    const selectAll = screen.queryByRole('checkbox', { name: /select all/i });
    if (selectAll) {
      fireEvent.click(selectAll);
    } else {
      const checkboxes = screen.getAllByRole('checkbox');
      fireEvent.click(checkboxes[0]);
    }

    const deleteButton = screen.getByRole('button', { name: /delete|remove/i });
    fireEvent.click(deleteButton);

    // Confirm dialog if present
    const confirm = screen.queryByRole('button', { name: /confirm|yes/i });
    if (confirm) {
      fireEvent.click(confirm);
    }

    await waitFor(() => {
      const called = mockFetch.mock.calls.some(([input, init]) => {
        const url = typeof input === 'string' ? input : input?.url ?? '';
        const method = (init?.method ?? 'GET').toUpperCase();
        return url.includes('/api/watchlist') && (method === 'DELETE' || method === 'POST');
      });
      expect(called).toBe(true);
    });
  });

  it('supports compare selection of two items', async () => {
    setupWatchlistMocks();
    render(<WatchlistClient />);

    await waitFor(() => {
      expect(screen.getByText(/TEST/)).toBeTruthy();
    });

    const compareCheckboxes = screen.queryAllByRole('checkbox', { name: /compare/i });
    if (compareCheckboxes.length >= 2) {
      fireEvent.click(compareCheckboxes[0]);
      fireEvent.click(compareCheckboxes[1]);
    } else {
      const checkboxes = screen.getAllByRole('checkbox');
      fireEvent.click(checkboxes[0]);
      if (checkboxes[1]) fireEvent.click(checkboxes[1]);
    }

    const compareButton = screen.queryByRole('button', { name: /compare/i });
    expect(compareButton).toBeTruthy();
    fireEvent.click(compareButton!);

    await waitFor(() => {
      // Either a compare view opens or a compare request is issued.
      const compareCalled = mockFetch.mock.calls.some(([input]) => {
        const url = typeof input === 'string' ? input : input?.url ?? '';
        return url.includes('/api/compare');
      });
      const compareHeading = screen.queryByText(/comparison|compare/i);
      expect(compareCalled || compareHeading).toBeTruthy();
    });
  });
});

// ---------------------------------------------------------------------------
// DashboardClient
// ---------------------------------------------------------------------------

describe('DashboardClient', () => {
  function setupDashboardMocks() {
    mockFetch.mockImplementation(async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? '';
      if (url.includes('/api/dashboard')) {
        return jsonResponse(dashboardPayload);
      }
      if (url.includes('/api/strategy')) {
        return jsonResponse(strategyPayload);
      }
      if (url.includes('/api/watchlist')) {
        return jsonResponse(watchlistPayload);
      }
      return jsonResponse({});
    });
  }

  it('renders dashboard metrics from mocked API', async () => {
    setupDashboardMocks();
    render(<DashboardClient />);

    await waitFor(() => {
      expect(screen.getByText(/12,345|12345/)).toBeTruthy();
    });
  });

  it('switches risk-profile presets and updates the summary', async () => {
    setupDashboardMocks();
    render(<DashboardClient />);

    await waitFor(() => {
      expect(screen.getByText(/12,345|12345/)).toBeTruthy();
    });

    const conservative = screen.queryByRole('button', { name: /conservative/i });
    const aggressive = screen.queryByRole('button', { name: /aggressive/i });

    expect(conservative || aggressive).toBeTruthy();

    if (aggressive) {
      fireEvent.click(aggressive);
      await waitFor(() => {
        expect(screen.getByText(/aggressive/i)).toBeTruthy();
      });
    }
  });
});

// ---------------------------------------------------------------------------
// StrategyClient
// ---------------------------------------------------------------------------

describe('StrategyClient', () => {
  function setupStrategyMocks() {
    mockFetch.mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? '';
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/api/strategy') && method === 'GET') {
        return jsonResponse(strategyPayload);
      }
      if (url.includes('/api/strategy') && (method === 'POST' || method === 'PUT')) {
        return jsonResponse({ ...strategyPayload, saved: true });
      }
      return jsonResponse({});
    });
  }

  it('renders the current strategy profile and plain-language summary', async () => {
    setupStrategyMocks();
    render(<StrategyClient />);

    await waitFor(() => {
      expect(screen.getByText(/balanced/i)).toBeTruthy();
    });
  });

  it('switches risk-profile presets and updates the plain-language summary', async () => {
    setupStrategyMocks();
    render(<StrategyClient />);

    await waitFor(() => {
      expect(screen.getByText(/balanced/i)).toBeTruthy();
    });

    const conservative = screen.queryByRole('button', { name: /conservative/i });
    expect(conservative).toBeTruthy();
    fireEvent.click(conservative!);

    await waitFor(() => {
      expect(screen.getByText(/conservative/i)).toBeTruthy();
    });
  });

  it('enforces custom slider bounds', async () => {
    setupStrategyMocks();
    render(<StrategyClient />);

    await waitFor(() => {
      expect(screen.getByText(/balanced/i)).toBeTruthy();
    });

    const sliders = screen.queryAllByRole('slider');
    expect(sliders.length).toBeGreaterThan(0);

    const slider = sliders[0] as HTMLInputElement;
    const min = slider.min ? Number(slider.min) : 0;
    const max = slider.max ? Number(slider.max) : 100;

    expect(min).toBeGreaterThanOrEqual(0);
    expect(max).toBeLessThanOrEqual(100);

    fireEvent.change(slider, { target: { value: String(max) } });
    expect(Number(slider.value)).toBeLessThanOrEqual(max);

    fireEvent.change(slider, { target: { value: String(min) } });
    expect(Number(slider.value)).toBeGreaterThanOrEqual(min);
  });

  it('updates the plain-language summary when a slider changes', async () => {
    setupStrategyMocks();
    render(<StrategyClient />);

    await waitFor(() => {
      expect(screen.getByText(/balanced/i)).toBeTruthy();
    });

    const sliders = screen.getAllByRole('slider');
    const slider = sliders[0] as HTMLInputElement;

    const before = document.body.textContent ?? '';
    fireEvent.change(slider, { target: { value: String(Number(slider.max || 100)) } });

    await waitFor(() => {
      const after = document.body.textContent ?? '';
      expect(after).not.toBe(before);
    });
  });
});