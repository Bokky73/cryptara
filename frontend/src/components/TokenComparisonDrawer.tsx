'use client';

import React, { useEffect, useMemo, useRef } from 'react';

export interface ComparisonToken {
  id: string;
  symbol: string;
  name?: string;
  compositeRiskScore: number;
  agentScores: Record<string, number>;
  liquidityDepth: number;
  riskDrivers: string[];
}

export interface TokenComparisonDrawerProps {
  open: boolean;
  tokens: ComparisonToken[];
  onClose: () => void;
  onRemoveToken?: (id: string) => void;
  className?: string;
}

const MIN_TOKENS = 2;
const MAX_TOKENS = 4;

function formatScore(value: number | undefined | null): string {
  if (value === undefined || value === null || Number.isNaN(value)) return '—';
  return value.toFixed(1);
}

function formatDelta(delta: number | undefined | null): string {
  if (delta === undefined || delta === null || Number.isNaN(delta)) return '—';
  const rounded = Math.round(delta * 10) / 10;
  if (rounded === 0) return '0.0';
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}`;
}

function formatLiquidity(value: number | undefined | null): string {
  if (value === undefined || value === null || Number.isNaN(value)) return '—';
  if (Math.abs(value) >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (Math.abs(value) >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (Math.abs(value) >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
  return `$${value.toFixed(0)}`;
}

function deltaTone(delta: number | undefined | null): string {
  if (delta === undefined || delta === null || Number.isNaN(delta) || delta === 0) {
    return 'text-slate-400';
  }
  // Lower risk score is better; a negative delta means lower risk than baseline.
  return delta < 0 ? 'text-emerald-400' : 'text-rose-400';
}

export default function TokenComparisonDrawer({
  open,
  tokens,
  onClose,
  onRemoveToken,
  className = '',
}: TokenComparisonDrawerProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  const tokenCount = tokens.length;
  const canCompare = tokenCount >= MIN_TOKENS && tokenCount <= MAX_TOKENS;

  const agentKeys = useMemo(() => {
    const keys = new Set<string>();
    tokens.forEach((token) => {
      Object.keys(token.agentScores ?? {}).forEach((key) => keys.add(key));
    });
    return Array.from(keys).sort();
  }, [tokens]);

  const baseline = tokens[0];

  useEffect(() => {
    if (!open) return;

    previouslyFocusedRef.current =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key !== 'Tab' || !dialogRef.current) return;

      const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);

    const focusTimer = window.setTimeout(() => {
      closeButtonRef.current?.focus();
    }, 0);

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      window.clearTimeout(focusTimer);
      previouslyFocusedRef.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-sm"
      data-testid="token-comparison-drawer-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="token-comparison-drawer-title"
        data-testid="token-comparison-drawer"
        className={`flex h-full w-full max-w-5xl flex-col overflow-hidden border-l border-slate-800 bg-slate-950 text-slate-100 shadow-2xl ${className}`}
      >
        <header className="flex items-center justify-between gap-4 border-b border-slate-800 px-6 py-4">
          <div>
            <h2
              id="token-comparison-drawer-title"
              className="text-lg font-semibold tracking-tight text-white"
            >
              Multi-Token Comparison
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Side-by-side deterministic agent scores for {tokenCount} selected{' '}
              {tokenCount === 1 ? 'token' : 'tokens'}.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close token comparison drawer"
            className="rounded-md border border-slate-700 px-3 py-1.5 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500"
          >
            Close
          </button>
        </header>

        <div className="flex-1 overflow-auto px-6 py-5">
          {!canCompare ? (
            <div
              role="status"
              data-testid="token-comparison-guard"
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200"
            >
              {tokenCount < MIN_TOKENS
                ? `Select at least ${MIN_TOKENS} tokens to compare (currently ${tokenCount}).`
                : `You can compare at most ${MAX_TOKENS} tokens at once (currently ${tokenCount}). Remove ${
                    tokenCount - MAX_TOKENS
                  } to continue.`}
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex flex-wrap gap-2" data-testid="token-comparison-selected">
                {tokens.map((token, index) => (
                  <span
                    key={token.id}
                    className="inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-xs font-medium text-slate-200"
                  >
                    <span className="font-semibold text-white">{token.symbol}</span>
                    {index === 0 && (
                      <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-sky-300">
                        Baseline
                      </span>
                    )}
                    {onRemoveToken && (
                      <button
                        type="button"
                        onClick={() => onRemoveToken(token.id)}
                        aria-label={`Remove ${token.symbol} from comparison`}
                        className="ml-1 rounded-full text-slate-400 transition hover:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                      >
                        ×
                      </button>
                    )}
                  </span>
                ))}
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-800">
                <table className="min-w-full border-collapse text-left text-sm">
                  <caption className="sr-only">
                    Side-by-side comparison of selected tokens including composite risk, per-agent
                    scores, liquidity depth, and key risk drivers.
                  </caption>
                  <thead className="bg-slate-900/80">
                    <tr>
                      <th
                        scope="col"
                        className="sticky left-0 z-10 bg-slate-900/95 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-400"
                      >
                        Metric
                      </th>
                      {tokens.map((token, index) => (
                        <th
                          key={token.id}
                          scope="col"
                          className="px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-300"
                        >
                          <div className="flex flex-col">
                            <span className="text-sm font-semibold text-white">{token.symbol}</span>
                            {token.name && (
                              <span className="text-[11px] font-normal text-slate-400">
                                {token.name}
                              </span>
                            )}
                            {index === 0 && (
                              <span className="mt-1 w-fit rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-sky-300">
                                Baseline
                              </span>
                            )}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    <tr data-testid="comparison-row-composite">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 bg-slate-950 px-4 py-3 font-medium text-slate-300"
                      >
                        Composite Risk Score
                      </th>
                      {tokens.map((token, index) => {
                        const delta =
                          index === 0
                            ? undefined
                            : token.compositeRiskScore - baseline.compositeRiskScore;
                        return (
                          <td key={token.id} className="px-4 py-3 align-top">
                            <div className="flex items-baseline gap-2">
                              <span className="text-base font-semibold text-white">
                                {formatScore(token.compositeRiskScore)}
                              </span>
                              {index > 0 && (
                                <span
                                  className={`text-xs font-medium ${deltaTone(delta)}`}
                                  data-testid={`composite-delta-${token.id}`}
                                >
                                  {formatDelta(delta)}
                                </span>
                              )}
                            </div>
                          </td>
                        );
                      })}
                    </tr>

                    {agentKeys.map((agentKey) => (
                      <tr key={agentKey} data-testid={`comparison-row-agent-${agentKey}`}>
                        <th
                          scope="row"
                          className="sticky left-0 z-10 bg-slate-950 px-4 py-3 font-medium text-slate-300"
                        >
                          {agentKey}
                        </th>
                        {tokens.map((token, index) => {
                          const score = token.agentScores?.[agentKey];
                          const baselineScore = baseline.agentScores?.[agentKey];
                          const delta =
                            index === 0 || score === undefined || baselineScore === undefined
                              ? undefined
                              : score - baselineScore;
                          return (
                            <td key={token.id} className="px-4 py-3 align-top">
                              <div className="flex items-baseline gap-2">
                                <span className="text-sm font-medium text-slate-100">
                                  {formatScore(score)}
                                </span>
                                {index > 0 && delta !== undefined && (
                                  <span className={`text-xs font-medium ${deltaTone(delta)}`}>
                                    {formatDelta(delta)}
                                  </span>
                                )}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}

                    <tr data-testid="comparison-row-liquidity">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 bg-slate-950 px-4 py-3 font-medium text-slate-300"
                      >
                        Liquidity Depth
                      </th>
                      {tokens.map((token, index) => {
                        const delta =
                          index === 0 ? undefined : token.liquidityDepth - baseline.liquidityDepth;
                        return (
                          <td key={token.id} className="px-4 py-3 align-top">
                            <div className="flex flex-col">
                              <span className="text-sm font-medium text-slate-100">
                                {formatLiquidity(token.liquidityDepth)}
                              </span>
                              {index > 0 && delta !== undefined && (
                                <span
                                  className={`text-xs font-medium ${
                                    delta === 0
                                      ? 'text-slate-400'
                                      : delta > 0
                                        ? 'text-emerald-400'
                                        : 'text-rose-400'
                                  }`}
                                >
                                  {delta > 0 ? '+' : ''}
                                  {formatLiquidity(Math.abs(delta))}
                                </span>
                              )}
                            </div>
                          </td>
                        );
                      })}
                    </tr>

                    <tr data-testid="comparison-row-drivers">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 bg-slate-950 px-4 py-3 font-medium text-slate-300"
                      >
                        Key Risk Drivers
                      </th>
                      {tokens.map((token) => (
                        <td key={token.id} className="px-4 py-3 align-top">
                          {token.riskDrivers && token.riskDrivers.length > 0 ? (
                            <ul className="space-y-1">
                              {token.riskDrivers.map((driver, driverIndex) => (
                                <li
                                  key={`${token.id}-driver-${driverIndex}`}
                                  className="flex items-start gap-1.5 text-xs text-slate-300"
                                >
                                  <span
                                    aria-hidden="true"
                                    className="mt-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                                  />
                                  <span>{driver}</span>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <span className="text-xs text-slate-500">No drivers reported</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>

              <p className="text-xs text-slate-500">
                Deltas are computed against the baseline token ({baseline.symbol}). For risk scores,
                lower is better; for liquidity depth, higher is better.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}