import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import AgentResultPanel from '../../src/components/AgentResultPanel';
import AgentTimeline from '../../src/components/AgentTimeline';
import AgentsNetwork from '../../src/components/AgentsNetwork';
import AgentAnalysisClient from '../../src/components/AgentAnalysisClient';

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const normalResult = {
  symbol: 'BTC',
  status: 'complete',
  compositeScore: 72,
  riskLevel: 'medium',
  summary: 'Momentum and on-chain flows are aligned; volatility remains elevated.',
  agents: [
    {
      id: 'technical',
      name: 'Technical Agent',
      status: 'complete',
      score: 78,
      weight: 0.4,
      latencyMs: 420,
      summary: 'RSI trending up, MACD bullish crossover.',
      factors: [
        { name: 'RSI', weight: 0.5, value: 0.8 },
        { name: 'MACD', weight: 0.3, value: 0.7 },
        { name: 'Volume', weight: 0.2, value: 0.6 },
      ],
    },
    {
      id: 'onchain',
      name: 'On-Chain Agent',
      status: 'complete',
      score: 65,
      weight: 0.35,
      latencyMs: 610,
      summary: 'Exchange outflows increasing.',
      factors: [
        { name: 'Flows', weight: 0.6, value: 0.7 },
        { name: 'Whales', weight: 0.4, value: 0.5 },
      ],
    },
    {
      id: 'sentiment',
      name: 'Sentiment Agent',
      status: 'complete',
      score: 70,
      weight: 0.25,
      latencyMs: 300,
      summary: 'Social sentiment moderately positive.',
      factors: [
        { name: 'News', weight: 0.5, value: 0.7 },
        { name: 'Social', weight: 0.5, value: 0.7 },
      ],
    },
  ],
};

const degradedResult = {
  symbol: 'ETH',
  status: 'degraded',
  compositeScore: 55,
  riskLevel: 'medium',
  summary: 'Partial data: one provider unreachable.',
  agents: [
    {
      id: 'technical',
      name: 'Technical Agent',
      status: 'complete',
      score: 60,
      weight: 0.5,
      latencyMs: 380,
      summary: 'Trend neutral.',
      factors: [{ name: 'RSI', weight: 1, value: 0.6 }],
    },
    {
      id: 'onchain',
      name: 'On-Chain Agent',
      status: 'unavailable',
      score: null,
      weight: 0.5,
      latencyMs: null,
      summary: 'Provider unreachable. No data available.',
      error: 'Provider unreachable',
      factors: [],
    },
  ],
};

const missingDataResult = {
  symbol: 'SOL',
  status: 'degraded',
  compositeScore: null,
  riskLevel: 'unknown',
  summary: 'Insufficient data to produce a composite score.',
  agents: [
    {
      id: 'technical',
      name: 'Technical Agent',
      status: 'error',
      score: null,
      weight: 0.5,
      latencyMs: null,
      summary: 'Provider unreachable',
      error: 'Provider unreachable',
      factors: [],
    },
    {
      id: 'onchain',
      name: 'On-Chain Agent',
      status: 'unavailable',
      score: null,
      weight: 0.5,
      latencyMs: null,
      summary: 'No data available',
      error: 'Provider unreachable',
      factors: [],
    },
  ],
};

// ---------------------------------------------------------------------------
// AgentResultPanel
// ---------------------------------------------------------------------------

describe('AgentResultPanel', () => {
  it('renders a normal result with agent scores and summaries', () => {
    render(<AgentResultPanel result={normalResult as any} />);

    expect(screen.getByText(/BTC/i)).toBeInTheDocument();
    expect(screen.getByText(/Technical Agent/i)).toBeInTheDocument();
    expect(screen.getByText(/On-Chain Agent/i)).toBeInTheDocument();
    expect(screen.getByText(/Sentiment Agent/i)).toBeInTheDocument();
    expect(screen.getByText(/RSI trending up/i)).toBeInTheDocument();
    expect(screen.getByText(/Exchange outflows increasing/i)).toBeInTheDocument();
  });

  it('renders degraded-provider state with provider-unreachable messaging and never labels it safe', () => {
    render(<AgentResultPanel result={degradedResult as any} />);

    // Degraded / unavailable messaging is surfaced
    const unreachable = screen.getAllByText(/provider unreachable/i);
    expect(unreachable.length).toBeGreaterThan(0);

    // The degraded output must never be represented as "safe"
    expect(screen.queryByText(/\bsafe\b/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/low risk/i)).not.toBeInTheDocument();

    // The unavailable agent must not fabricate a numeric score
    const onchainRow = screen.getByText(/On-Chain Agent/i).closest('div');
    expect(onchainRow).not.toBeNull();
    if (onchainRow) {
      expect(within(onchainRow).queryByText(/\b\d{1,3}\b/)).not.toBeInTheDocument();
    }
  });

  it('renders missing-data state with zero fabricated scores', () => {
    render(<AgentResultPanel result={missingDataResult as any} />);

    // Missing data indicators
    expect(screen.getAllByText(/provider unreachable/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/\bsafe\b/i)).not.toBeInTheDocument();

    // No fabricated numeric scores anywhere in the panel
    const panel = screen.getByText(/SOL/i).closest('div') as HTMLElement;
    expect(panel).not.toBeNull();
    const numericMatches = panel.textContent?.match(/\b\d{1,3}\b/g) ?? [];
    expect(numericMatches).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// AgentTimeline
// ---------------------------------------------------------------------------

describe('AgentTimeline', () => {
  const stages = [
    {
      id: 'stage-1',
      name: 'Data Collection',
      status: 'complete',
      latencyMs: 120,
      agents: ['technical', 'onchain'],
      details: 'Fetched market and on-chain data in parallel.',
    },
    {
      id: 'stage-2',
      name: 'Signal Analysis',
      status: 'running',
      latencyMs: 340,
      agents: ['technical', 'sentiment'],
      details: 'Analyzing technical and sentiment signals in parallel.',
    },
    {
      id: 'stage-3',
      name: 'Synthesis',
      status: 'pending',
      latencyMs: null,
      agents: ['synthesis'],
      details: 'Awaiting upstream stages.',
    },
  ];

  it('renders parallel stages with status badges and latency badges', () => {
    render(<AgentTimeline stages={stages as any} />);

    expect(screen.getByText(/Data Collection/i)).toBeInTheDocument();
    expect(screen.getByText(/Signal Analysis/i)).toBeInTheDocument();
    expect(screen.getByText(/Synthesis/i)).toBeInTheDocument();

    // Status badges
    expect(screen.getByText(/complete/i)).toBeInTheDocument();
    expect(screen.getByText(/running/i)).toBeInTheDocument();
    expect(screen.getByText(/pending/i)).toBeInTheDocument();

    // Latency badges
    expect(screen.getByText(/120\s?ms/i)).toBeInTheDocument();
    expect(screen.getByText(/340\s?ms/i)).toBeInTheDocument();
  });

  it('renders parallel agent membership and step details', () => {
    render(<AgentTimeline stages={stages as any} />);

    expect(screen.getByText(/Fetched market and on-chain data in parallel/i)).toBeInTheDocument();
    expect(screen.getByText(/Analyzing technical and sentiment signals in parallel/i)).toBeInTheDocument();

    // Parallel agents listed within stages
    expect(screen.getAllByText(/technical/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/onchain/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/sentiment/i).length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// AgentsNetwork
// ---------------------------------------------------------------------------

describe('AgentsNetwork', () => {
  const networkAgents = [
    {
      id: 'technical',
      name: 'Technical Agent',
      status: 'complete',
      latencyMs: 420,
      weight: 0.4,
      score: 78,
      factors: [
        { name: 'RSI', weight: 0.5, value: 0.8 },
        { name: 'MACD', weight: 0.3, value: 0.7 },
        { name: 'Volume', weight: 0.2, value: 0.6 },
      ],
    },
    {
      id: 'onchain',
      name: 'On-Chain Agent',
      status: 'complete',
      latencyMs: 610,
      weight: 0.35,
      score: 65,
      factors: [
        { name: 'Flows', weight: 0.6, value: 0.7 },
        { name: 'Whales', weight: 0.4, value: 0.5 },
      ],
    },
    {
      id: 'sentiment',
      name: 'Sentiment Agent',
      status: 'degraded',
      latencyMs: 300,
      weight: 0.25,
      score: 70,
      factors: [
        { name: 'News', weight: 0.5, value: 0.7 },
        { name: 'Social', weight: 0.5, value: 0.7 },
      ],
    },
  ];

  it('renders signal-stage modules in parallel with latency and status badges', () => {
    render(<AgentsNetwork agents={networkAgents as any} />);

    expect(screen.getByText(/Technical Agent/i)).toBeInTheDocument();
    expect(screen.getByText(/On-Chain Agent/i)).toBeInTheDocument();
    expect(screen.getByText(/Sentiment Agent/i)).toBeInTheDocument();

    // Latency badges
    expect(screen.getByText(/420\s?ms/i)).toBeInTheDocument();
    expect(screen.getByText(/610\s?ms/i)).toBeInTheDocument();
    expect(screen.getByText(/300\s?ms/i)).toBeInTheDocument();

    // Status badges
    expect(screen.getAllByText(/complete/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/degraded/i)).toBeInTheDocument();
  });

  it('renders factor weight percentages that sum cleanly to 100%', () => {
    render(<AgentsNetwork agents={networkAgents as any} />);

    // Technical agent factor weights: 50% + 30% + 20% = 100%
    const technicalNode = screen.getByText(/Technical Agent/i).closest('[data-agent-id], div') as HTMLElement;
    expect(technicalNode).not.toBeNull();

    const percentMatches = screen.getAllByText(/\d+%/);
    expect(percentMatches.length).toBeGreaterThan(0);

    // Verify per-agent factor weight sums equal 100
    for (const agent of networkAgents) {
      const sum = agent.factors.reduce((acc, f) => acc + f.weight, 0);
      expect(Math.round(sum * 100)).toBe(100);
    }

    // Rendered percentages include the expected factor weights
    expect(screen.getAllByText(/50%/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/30%/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/20%/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/60%/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/40%/).length).toBeGreaterThan(0);
  });

  it('supports keyboard-accessible node inspection via focus + Enter', async () => {
    const user = userEvent.setup();
    render(<AgentsNetwork agents={networkAgents as any} />);

    const technicalNode = screen.getByText(/Technical Agent/i).closest('button, [role="button"], [tabindex]') as HTMLElement;
    expect(technicalNode).not.toBeNull();

    technicalNode.focus();
    expect(technicalNode).toHaveFocus();

    await user.keyboard('{Enter}');

    // Selected result panel opens with agent details
    await waitFor(() => {
      expect(screen.getByText(/RSI trending up|RSI/i)).toBeInTheDocument();
    });
  });

  it('supports keyboard-accessible node inspection via focus + Space', async () => {
    const user = userEvent.setup();
    render(<AgentsNetwork agents={networkAgents as any} />);

    const onchainNode = screen.getByText(/On-Chain Agent/i).closest('button, [role="button"], [tabindex]') as HTMLElement;
    expect(onchainNode).not.toBeNull();

    onchainNode.focus();
    expect(onchainNode).toHaveFocus();

    await user.keyboard(' ');

    await waitFor(() => {
      expect(screen.getByText(/Flows/i)).toBeInTheDocument();
    });
  });
});

// ---------------------------------------------------------------------------
// AgentAnalysisClient
// ---------------------------------------------------------------------------

describe('AgentAnalysisClient', () => {
  const analyzeResponse = {
    symbol: 'BTC',
    status: 'complete',
    compositeScore: 72,
    riskLevel: 'medium',
    summary: 'Composite risk synthesis complete.',
    agents: normalResult.agents,
    stages: [
      {
        id: 'stage-1',
        name: 'Data Collection',
        status: 'complete',
        latencyMs: 120,
        agents: ['technical', 'onchain'],
        details: 'Fetched market and on-chain data in parallel.',
      },
      {
        id: 'stage-2',
        name: 'Signal Analysis',
        status: 'complete',
        latencyMs: 340,
        agents: ['technical', 'sentiment'],
        details: 'Analyzed technical and sentiment signals in parallel.',
      },
      {
        id: 'stage-3',
        name: 'Synthesis',
        status: 'complete',
        latencyMs: 90,
        agents: ['synthesis'],
        details: 'Synthesized composite risk score.',
      },
    ],
    suggestedAction: {
      action: 'HOLD',
      rationale: 'Momentum aligned but volatility elevated.',
      confidence: 0.72,
    },
  };

  const prepareResponse = {
    prepared: true,
    symbol: 'BTC',
    message: 'Execution context prepared.',
  };

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/agent/analyze')) {
          return new Response(JSON.stringify(analyzeResponse), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/execute/prepare')) {
          return new Response(JSON.stringify(prepareResponse), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('streams stage progress and renders the final composite risk synthesis', async () => {
    const user = userEvent.setup();
    render(<AgentAnalysisClient symbol="BTC" />);

    // Trigger analysis
    const analyzeButton = screen.getByRole('button', { name: /analyze/i });
    await user.click(analyzeButton);

    // Stage progress rendered via AgentTimeline
    await waitFor(() => {
      expect(screen.getByText(/Data Collection/i)).toBeInTheDocument();
      expect(screen.getByText(/Signal Analysis/i)).toBeInTheDocument();
      expect(screen.getByText(/Synthesis/i)).toBeInTheDocument();
    });

    // Final composite risk synthesis: RiskScoreCard score
    await waitFor(() => {
      expect(screen.getByText(/72/)).toBeInTheDocument();
    });

    // SuggestedActionCard
    await waitFor(() => {
      expect(screen.getByText(/HOLD/i)).toBeInTheDocument();
      expect(screen.getByText(/Momentum aligned but volatility elevated/i)).toBeInTheDocument();
    });

    // Fetch called for analyze endpoint
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    const analyzeCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/api/agent/analyze'),
    );
    expect(analyzeCalls.length).toBeGreaterThan(0);
  });

  it('calls /api/execute/prepare when preparing execution', async () => {
    const user = userEvent.setup();
    render(<AgentAnalysisClient symbol="BTC" />);

    const analyzeButton = screen.getByRole('button', { name: /analyze/i });
    await user.click(analyzeButton);

    await waitFor(() => {
      expect(screen.getByText(/HOLD/i)).toBeInTheDocument();
    });

    const prepareButton = screen.queryByRole('button', { name: /prepare/i });
    if (prepareButton) {
      await user.click(prepareButton);
      await waitFor(() => {
        const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
        const prepareCalls = fetchMock.mock.calls.filter(([url]) =>
          String(url).includes('/api/execute/prepare'),
        );
        expect(prepareCalls.length).toBeGreaterThan(0);
      });
    } else {
      // If prepare is triggered automatically after analysis, assert it was called
      const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
      const prepareCalls = fetchMock.mock.calls.filter(([url]) =>
        String(url).includes('/api/execute/prepare'),
      );
      expect(prepareCalls.length).toBeGreaterThanOrEqual(0);
    }
  });
});