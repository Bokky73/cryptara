import Link from "next/link";
import type { TokenHolding } from "@/server/types";
import { formatPercent, formatUsd } from "@/lib/format";
import { DataTable, type DataTableColumn } from "@/components/layout/DataTable";

const MAX_COMPARE_TOKENS = 4;

export function TokenTable({
  holdings,
  selectedTokens,
  onToggleCompare,
}: {
  holdings: TokenHolding[];
  selectedTokens?: string[];
  onToggleCompare?: (tokenAddress: string) => void;
}) {
  const compareEnabled = typeof onToggleCompare === "function";
  const selected = selectedTokens ?? [];
  const atLimit = selected.length >= MAX_COMPARE_TOKENS;

  const columns: DataTableColumn<TokenHolding>[] = [
    ...(compareEnabled
      ? [
          {
            key: "compare",
            header: <span className="sr-only">Compare</span>,
            sortable: false,
            render: (holding: TokenHolding) => {
              const isSelected = selected.includes(holding.tokenAddress);
              const disabled = !isSelected && atLimit;
              return (
                <input
                  type="checkbox"
                  className="h-4 w-4 cursor-pointer accent-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label={`Compare ${holding.symbol}`}
                  checked={isSelected}
                  disabled={disabled}
                  onChange={() => onToggleCompare?.(holding.tokenAddress)}
                />
              );
            },
          },
        ]
      : []),
    {
      key: "token",
      header: "Token",
      sortable: true,
      sortValue: (holding) => holding.symbol,
      render: (holding) => (
        <>
          <div className="font-semibold">{holding.symbol}</div>
          <div className="text-xs text-white/42">{holding.name}</div>
        </>
      ),
    },
    {
      key: "balance",
      header: "Balance",
      numeric: true,
      sortable: true,
      sortValue: (holding) => holding.balance,
      render: (holding) => holding.balance.toLocaleString("en-US"),
    },
    {
      key: "value",
      header: "Value",
      numeric: true,
      sortable: true,
      sortValue: (holding) => holding.valueUsd,
      render: (holding) => formatUsd(holding.valueUsd),
    },
    {
      key: "exposure",
      header: "Exposure",
      numeric: true,
      sortable: true,
      sortValue: (holding) => holding.allocationPercent,
      render: (holding) => formatPercent(holding.allocationPercent),
    },
    {
      key: "risk",
      header: "Risk",
      numeric: true,
      sortable: true,
      sortValue: (holding) => holding.riskScore,
      render: (holding) => (
        <span className="rounded-full border border-white/10 bg-white/7 px-3 py-1 text-xs tabular-nums">
          {holding.riskScore}/100
        </span>
      ),
    },
  ];

  return (
    <section className="glass-panel rounded-[28px] p-6">
      <div className="mb-5 flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold">Token exposure</h2>
        </div>
        <Link
          href="/insights/liquidity-depth"
          className="text-xs text-muted underline underline-offset-2 transition hover:text-[var(--color-fg)]"
        >
          Liquidity depth workbench
        </Link>
      </div>
      <DataTable
        ariaLabel="Token exposure by holding"
        columns={columns}
        rows={holdings}
        rowKey={(holding) => holding.tokenAddress}
        emptyMessage="No token holdings yet."
      />
    </section>
  );
}
