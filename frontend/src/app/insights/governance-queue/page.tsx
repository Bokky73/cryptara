import { InsightPageShell } from "@/components/insights/InsightPageShell";
import { GovernanceQueueWorkspace } from "@/components/research/governance-queue/GovernanceQueueWorkspace";

export const metadata = { title: "Governance queue | Cryptara" };

export default function Page() {
  return (
    <InsightPageShell
      title="Governance queue"
      description="Review pending governance proposals and queue status."
    >
      <GovernanceQueueWorkspace />
    </InsightPageShell>
  );
}
