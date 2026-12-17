import { InsightPageShell } from "@/components/insights/InsightPageShell";
import { DeployerProfile } from "@/components/research/deployer-history/DeployerProfile";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Contract deployer history",
  description: "Profile who deployed a contract, their other deployments, template reuse, and funding trail.",
};

export default function DeployerHistoryPage() {
  return (
    <InsightPageShell
      title="Contract deployer history"
      description="Profile who deployed a contract, their other deployments, template reuse, and funding trail."
      breadcrumbs={[
        { label: "Dashboard", href: "/dashboard" },
        { label: "Insights", href: "/insights" },
        { label: "Deployer history" },
      ]}
    >
      <DeployerProfile />
    </InsightPageShell>
  );
}
