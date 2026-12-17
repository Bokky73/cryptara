import { InsightPageShell } from "@/components/research/shared/InsightPageShell";
import { SpamDustPanel } from "@/components/research/spam-dust-review/SpamDustPanel";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Spam and dust review",
  description: "Isolate spam and dust assets with explainable signals and reversible local visibility.",
};

export default async function SpamDustReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ account?: string; network?: string }>;
}) {
  const params = await searchParams;

  return (
    <InsightPageShell
      id="spam-dust-review"
      title="Spam and dust review"
      description="Unexpected airdrops and dust balances can make portfolio views noisy. This workspace classifies holdings with explainable signals and local show/hide preferences. A high-value unpriced asset is never treated as dust, and hiding never mutates on-chain holdings."
      backHref="/dashboard"
      backLabel="Back to dashboard"
    >
      <SpamDustPanel account={params.account ?? null} network={params.network ?? null} />
    </InsightPageShell>
  );
}
