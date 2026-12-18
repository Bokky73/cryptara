import { InsightPageShell } from "@/components/research/shared/InsightPageShell";
import { ClaimableExplorer } from "@/components/research/claimable-balances/ClaimableExplorer";

export const metadata = { title: "Claimable balances | Cryptara" };

export default function Page() {
  return (
    <InsightPageShell id="claimable-balances">
      <ClaimableExplorer />
    </InsightPageShell>
  );
}
