import { InsightPageShell } from "@/components/research/shared/InsightPageShell";
import { AccountLineageWorkspace } from "@/components/research/account-lineage/AccountLineageWorkspace";

export const dynamic = "force-dynamic";
export const metadata = { title: "Account lineage", description: "Who created a Stellar account and which accounts funded it." };

export default function AccountLineagePage() {
  return (
    <InsightPageShell
      id="account-lineage"
      title="Account lineage"
      description="Creation hops and early funding. This does not identify people."
    >
      <AccountLineageWorkspace />
    </InsightPageShell>
  );
}
