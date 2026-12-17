import { InsightPageShell } from "@/components/insights/InsightPageShell";
import { AlertRuleLab } from "@/components/research/alert-rule-lab/AlertRuleLab";

export const metadata = { title: "Alert rule lab | Cryptara" };

export default function Page() {
  return (
    <InsightPageShell
      title="Alert rule lab"
      description="Design and validate alert rules against historical market conditions."
    >
      <AlertRuleLab />
    </InsightPageShell>
  );
}
