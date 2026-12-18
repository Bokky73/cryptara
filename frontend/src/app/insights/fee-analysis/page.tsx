import { InsightPageShell } from "@/components/research/shared/InsightPageShell";
import { FeeAnalysisWorkspace } from "@/components/research/fee-analysis/FeeAnalysisWorkspace";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Network fee analysis",
  description: "Attribute the network fees this wallet has already paid, by payer, operation and period.",
};

export default async function FeeAnalysisPage({
  searchParams,
}: {
  searchParams: Promise<{ account?: string; stellarAccount?: string; network?: string }>;
}) {
  const params = await searchParams;

  return (
    <InsightPageShell
      id="fee-analysis"
      title="Network fee analysis"
      description="Transaction history shows what happened but not what it cost, or who paid. This attributes network fees to the account the chain actually charged, grouped by network, fee asset, operation and period. A failed transaction that was still charged stays in the totals; a transaction that was replaced is counted once, against the hash that landed. Arithmetic is exact — sums are integer base units, never floating point. A charge that could not be read is counted as unknown and never as zero, and a fiat figure appears only where there is a price and the moment it was true. It reads finalized records; it changes no lifecycle state and no fee policy."
      backHref="/history"
      backLabel="Back to transaction history"
    >
      <FeeAnalysisWorkspace
        account={params.account ?? null}
        stellarAccount={params.stellarAccount ?? null}
        network={params.network ?? null}
      />
    </InsightPageShell>
  );
}
