import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const EVM_INSIGHT_ROUTES = [
  'allowance-inventory',
  'audit-coverage',
  'deployer-history',
  'disclosure-programs',
  'domain-lookalike',
  'execution-preflight',
  'exposure-map',
  'proxy-inspector',
  'provider-schema-drift',
  'vesting-unlock',
  'holder-dynamics',
  'liquidity-depth',
  'peg-observations',
  'circulating-supply',
  'contract-lineage',
  'bridge-exposure',
] as const;

const mockPush = vi.fn();
const mockReplace = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, prefetch: vi.fn() }),
  usePathname: () => '/insights/allowance-inventory',
  useSearchParams: () => new URLSearchParams('chain=ethereum&asset=0xabc&window=7d'),
}));

vi.mock('@/components/insights/InsightPageShell', () => ({
  InsightPageShell: ({
    title,
    children,
    breadcrumbs,
  }: {
    title?: string;
    children?: React.ReactNode;
    breadcrumbs?: Array<{ label: string; href?: string }>;
  }) => (
    <div data-testid="insight-page-shell">
      <h1>{title}</h1>
      <nav aria-label="breadcrumbs">
        {(breadcrumbs ?? []).map((crumb, idx) =>
          crumb.href ? (
            <a key={idx} href={crumb.href}>
              {crumb.label}
            </a>
          ) : (
            <span key={idx}>{crumb.label}</span>
          ),
        )}
      </nav>
      {children}
    </div>
  ),
}));

vi.mock('@/hooks/useInsightQueryState', () => ({
  useInsightQueryState: () => ({
    chain: 'ethereum',
    asset: '0xabc',
    window: '7d',
    setChain: vi.fn(),
    setAsset: vi.fn(),
    setWindow: vi.fn(),
  }),
}));

describe('EVM & Smart-Contract Insights pages shell migration', () => {
  const uncaughtErrors: unknown[] = [];
  const originalError = console.error;

  beforeEach(() => {
    uncaughtErrors.length = 0;
    console.error = (...args: unknown[]) => {
      uncaughtErrors.push(args);
      originalError(...args);
    };
  });

  afterEach(() => {
    console.error = originalError;
  });

  it.each(EVM_INSIGHT_ROUTES)(
    'renders %s inside InsightPageShell with valid breadcrumb links',
    async (route) => {
      const mod = await import(`@/app/insights/${route}/page`);
      const Page = mod.default;

      expect(Page).toBeDefined();

      render(<Page />);

      await waitFor(() => {
        expect(screen.getByTestId('insight-page-shell')).toBeInTheDocument();
      });

      const breadcrumbLinks = screen
        .getAllByRole('link')
        .filter((el) => el.closest('nav[aria-label="breadcrumbs"]'));

      for (const link of breadcrumbLinks) {
        const href = link.getAttribute('href');
        expect(href).toBeTruthy();
        expect(href).toMatch(/^\//);
      }

      expect(uncaughtErrors).toHaveLength(0);
    },
  );
});
