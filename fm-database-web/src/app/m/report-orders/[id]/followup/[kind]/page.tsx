/**
 * /m/report-orders/<id>/followup/<credit|retest>: the after-report reminder, drafted for her yes. The link comes on
 * her phone (body_age_coach_step_v1); this page shows the exact email and one button sends it. Behind the phone login.
 */
import { loadBodyAgeOrder } from "@/lib/fmdb/body-age-orders";
import { draftBodyAgeFollowup } from "@/lib/server-actions/body-age-followup";
import { notFound } from "next/navigation";
import { BackLink } from "../../../../ui";
import { SendFollowupButton } from "./send-button";

export const dynamic = "force-dynamic";

export default async function FollowupPage({ params }: { params: Promise<{ id: string; kind: string }> }) {
  const { id, kind } = await params;
  const o = await loadBodyAgeOrder(id);
  if (!o || (kind !== "credit" && kind !== "retest")) notFound();
  const d = await draftBodyAgeFollowup(id, kind);
  const gone = d.text.includes("(ALREADY SENT)");
  return (
    <main className="m-page" style={{ maxWidth: 480, margin: "0 auto" }}>
      <BackLink href="/m/today" label="Back" />
      <h1 className="m-pagehead" style={{ fontSize: "var(--fm-text-xl)", marginTop: 16 }}>
        {kind === "credit" ? "Foundation price reminder" : "Second reading reminder"}
      </h1>
      <p style={{ marginBottom: 16 }}>{o.people.map((p) => p.full_name).join(" and ")}</p>
      <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", marginBottom: 16 }}>{d.text.split("\nApproval code:")[0]}</pre>
      {gone ? <p>✓ Sent.</p> : d.ok && d.code ? <SendFollowupButton orderId={id} kind={kind} code={d.code} /> : null}
    </main>
  );
}
