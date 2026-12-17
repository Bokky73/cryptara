import { InsightPageShell } from "@/components/research/shared/InsightPageShell";
import { DataEntryInspector } from "@/components/research/account-data-entries/DataEntryInspector";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Account data entries",
  description: "Inspect Stellar manageData entries, their decoded values, and their change history.",
};

export default async function AccountDataEntriesPage({
  searchParams,
}: {
  searchParams: Promise<{ network?: string }>;
}) {
  const params = await searchParams;
  const initialNetwork = params.network === "stellar-pubnet" ? "stellar-pubnet" : "stellar-testnet";

  return (
    <InsightPageShell
      id="account-data-entries"
      title="Account data entries"
      description="Horizon stores manageData values as base64. This page decodes each value to hex and, only when the bytes are valid text, to UTF-8. It also lists set, change, and delete events with the ledger and source account. Binary values stay hex. Deleted keys keep the last value found in the fetched history. Nothing is written or signed."
      backHref="/dashboard"
      backLabel="Back to dashboard"
    >
      <DataEntryInspector initialNetwork={initialNetwork} />
    </InsightPageShell>
  );
}
