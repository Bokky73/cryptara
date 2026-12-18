import { InsightPageShell } from "@/components/research/shared/InsightPageShell";
import { ReservePlanner } from "@/components/research/reserve-planner/ReservePlanner";

export const metadata = { title: "Reserve planner | Cryptara" };

export default function ReservePlannerPage() {
  return (
    <InsightPageShell id="reserve-planner">
      <ReservePlanner />
    </InsightPageShell>
  );
}
