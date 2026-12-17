import Link from "next/link";
import { InsightPageShell } from "@/components/insights/InsightPageShell";
import { NewsLineagePanel } from "@/components/research/news-lineage/NewsLineagePanel";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Story lineage",
  description: "See which news reports are independent and which are copies of one another.",
};

export default async function NewsLineagePage({
  searchParams,
}: {
  searchParams: Promise<{ account?: string; network?: string }>;
}) {
  const params = await searchParams;

  return (
    <InsightPageShell
      eyebrow="Cryptara · Insights"
      title="Story lineage"
      description="One wire story republished across ten domains looks like ten confirmations. This view separates independent reporting from copies of it, records the reason behind every grouping decision, and keeps uncertainty where the evidence is thin. It adds structure over evidence the news agent already produced — it changes no score and offers no confirmation guarantee."
      actions={
        <Link href="/dashboard" className="text-xs text-subtle underline underline-offset-2">
          Back to dashboard
        </Link>
      }
    >
      <NewsLineagePanel account={params.account ?? null} network={params.network ?? null} />
    </InsightPageShell>
  );
}
