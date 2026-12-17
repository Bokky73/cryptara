import { InsightPageShell } from "@/components/research/shared/InsightPageShell";
import { PathPaymentInspector } from "@/components/research/path-payment/PathPaymentInspector";

export const metadata = { title: "Path-payment inspector | Cryptara" };

export default function Page() {
  return (
    <InsightPageShell id="path-payment">
      <PathPaymentInspector />
    </InsightPageShell>
  );
}
