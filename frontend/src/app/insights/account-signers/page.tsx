import { InsightPageShell } from "@/components/research/shared/InsightPageShell";
import { AccountSignersWorkbench } from "@/components/research/account-signers/AccountSignersWorkbench";

export const metadata = { title: "Account signer thresholds | Cryptara" };

export default function Page() {
  return (
    <InsightPageShell id="account-signers">
      <AccountSignersWorkbench />
    </InsightPageShell>
  );
}
