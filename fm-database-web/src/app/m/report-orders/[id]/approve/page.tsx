/**
 * /m/report-orders/<id>/approve: the page the "report ready" WhatsApp link opens on the coach's phone.
 * Behind the phone login (proxy.ts → /m/login, then back here), so it works from the public coach URL,
 * where the dashboard's Basic auth gives a phone no way in. Same content as the dashboard page.
 */
import { notFound } from "next/navigation";
import { loadBodyAgeOrder } from "@/lib/fmdb/body-age-orders";
import { ApproveReportView } from "@/app/(v2)/report-orders/[id]/approve/approve-view";
import { BackLink } from "../../../ui";

export const dynamic = "force-dynamic";

export default async function PhoneApproveReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const o = await loadBodyAgeOrder(id);
  if (!o) notFound();
  return (
    <main className="m-page" style={{ maxWidth: 480, margin: "0 auto" }}>
      <BackLink href="/m/today" label="Back" />
      <h1 className="m-pagehead" style={{ fontSize: "var(--fm-text-xl)", marginTop: 16 }}>Approve the body age report</h1>
      <p style={{ marginBottom: 16 }}>{o.people.map((p) => p.full_name).join(" and ")}</p>
      <ApproveReportView id={id} fileBase="/api/m/body-age-file/" />
    </main>
  );
}
