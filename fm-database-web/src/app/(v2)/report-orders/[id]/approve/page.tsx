/**
 * /report-orders/<id>/approve on the dashboard. The phone link opens /m/report-orders/<id>/approve instead,
 * behind the phone login; both show the same ApproveReportView.
 */
import { FmAppShell, FmPageHeader, FmPanel } from "@/components/fm";
import { loadBodyAgeOrder } from "@/lib/fmdb/body-age-orders";
import { notFound } from "next/navigation";
import { ApproveReportView } from "./approve-view";

export const dynamic = "force-dynamic";

export default async function ApproveReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const o = await loadBodyAgeOrder(id);
  if (!o) notFound();
  return (
    <FmAppShell activeNavId="report-orders" crumbs={[{ label: "Report orders", href: "/report-orders" }, { label: "Approve" }]}>
      <FmPageHeader title="Approve the body age report" subtitle={o.people.map((p) => p.full_name).join(" and ")} />
      <FmPanel title="What goes">
        <ApproveReportView id={id} />
      </FmPanel>
    </FmAppShell>
  );
}
