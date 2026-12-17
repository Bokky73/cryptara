import { InsightPageShell } from "@/components/research/shared/InsightPageShell";
import { StorageLifetimeInspector } from "@/components/research/storage-lifetime/StorageLifetimeInspector";

export const metadata = { title: "Storage lifetime | Cryptara" };

export default function Page() {
  return (
    <InsightPageShell id="storage-lifetime">
      <StorageLifetimeInspector />
    </InsightPageShell>
  );
}
