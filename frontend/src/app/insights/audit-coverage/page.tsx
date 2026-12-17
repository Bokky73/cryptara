import { AuditCoverageWorkspace } from "@/components/research/audit-coverage/AuditCoverageWorkspace";
import { InsightPageShell } from "@/components/insights/InsightPageShell";
import { useInsightQueryState } from "@/hooks/useInsightQueryState";

export const dynamic = "force-dynamic";
export const metadata = { title: "Audit coverage", description: "Which deployed contracts an audit actually covered." };

export default function AuditCoveragePage() {
  const { chain, asset, window, setChain, setAsset, setWindow } = useInsightQueryState();

  return (
    <InsightPageShell
      title="Audit coverage"
      description="Published audit scope matched to deployed code hashes and commits."
      chain={chain}
      asset={asset}
      window={window}
      onChainChange={setChain}
      onAssetChange={setAsset}
      onWindowChange={setWindow}
    >
      <AuditCoverageWorkspace />
    </InsightPageShell>
  );
}
