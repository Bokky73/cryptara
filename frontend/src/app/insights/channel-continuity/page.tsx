import { InsightPageShell } from "@/components/research/shared/InsightPageShell";
import { ChannelContinuityInspector } from "@/components/research/channel-continuity/ChannelContinuityInspector";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Channel continuity inspector",
  description:
    "Inspect historical observations of project websites and social links, with redirects, domain churn and identity uncertainty preserved as evidence.",
};

export default async function ChannelContinuityPage({
  searchParams,
}: {
  searchParams: Promise<{ account?: string; network?: string }>;
}) {
  const params = await searchParams;

  return (
    <InsightPageShell
      id="channel-continuity"
      title="Channel continuity inspector"
      description="Current social links cannot tell you when an official channel redirected, changed domain, or began pointing elsewhere. This inspector compares bounded historical observations from canonical token and issuer references, records redirects, handle changes, broken links and cross-links with timestamps, and keeps ambiguous or user-supplied claims labelled. A change is evidence, not proof of takeover."
      backHref="/dashboard"
      backLabel="Back to dashboard"
    >
      <ChannelContinuityInspector account={params.account ?? null} network={params.network ?? null} />
    </InsightPageShell>
  );
}
