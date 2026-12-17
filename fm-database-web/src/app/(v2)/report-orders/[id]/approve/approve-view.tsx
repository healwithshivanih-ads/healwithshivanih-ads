/**
 * What goes, for one body age order: each PDF, the email, the WhatsApp words, and the one-tap approve.
 * Shared by the dashboard page (/report-orders/<id>/approve) and the phone page (/m/report-orders/<id>/approve),
 * the one the WhatsApp link opens. `fileBase` is where the files are served: the phone page passes the
 * /api/m/ copy, which sits behind the phone login instead of the dashboard's Basic auth.
 */
import { notFound } from "next/navigation";
import { loadBodyAgeOrder } from "@/lib/fmdb/body-age-orders";
import {
  latestBodyAgeReport,
  latestBodyAgeReportForTwo,
} from "@/lib/server-actions/body-age-report";
import { ApproveButton } from "./approve-button";

const DASHBOARD_FILES = "/api/body-age-file/";

export async function ApproveReportView({
  id,
  fileBase = DASHBOARD_FILES,
}: {
  id: string;
  fileBase?: string;
}) {
  const at = (url: string) =>
    url.startsWith(DASHBOARD_FILES)
      ? fileBase + url.slice(DASHBOARD_FILES.length)
      : url;
  const o = await loadBodyAgeOrder(id);
  if (!o) notFound();
  const ids = o.client_ids ?? [];
  const b = o.report_built;
  const two = ids.length > 1 ? await latestBodyAgeReportForTwo(id) : null;
  const one = ids.length === 1 ? await latestBodyAgeReport(ids[0]) : null;
  const view = two ?? one;
  const pdfs = two
    ? two.pdfs
    : one?.pdfUrl
      ? [{ label: one.pdfName ?? "Report", url: one.pdfUrl }]
      : [];
  const sameReport = Boolean(view && b && view.reportNo === b.report_no);
  const gone = o.status === "report_sent" || Boolean(b?.sent_at);
  const first = o.people[0]?.full_name.split(" ")[0] ?? "";
  return (
    <>
      {!b || !sameReport ? (
        <p>
          No built report for this order yet. The app builds it once both
          results are on the records.
        </p>
      ) : (
        <div className="space-y-3 text-sm">
          {b.soon.length > 0 && (
            <p className="rounded bg-amber-50 p-2">
              Send today: the report asks them to see a doctor in the next day
              or two ({b.soon.join("; ")}).
            </p>
          )}
          {!b.ready && (
            <p className="rounded bg-red-50 p-2">
              Not ready to send: {b.blockers.join("; ")}
            </p>
          )}
          <ul className="list-disc pl-5">
            {pdfs.map((p) => (
              <li key={p.url}>
                <a
                  className="underline"
                  href={at(p.url)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {p.label}
                </a>
              </li>
            ))}
            {view?.emailUrl && (
              <li>
                <a
                  className="underline"
                  href={at(view.emailUrl)}
                  target="_blank"
                  rel="noreferrer"
                >
                  The email, to {o.people[0]?.email}
                </a>
              </li>
            )}
          </ul>
          {o.report_on_whatsapp && (
            <p>
              Then on WhatsApp from the official number, with the same PDFs as
              one file: &ldquo;Hi {first}, your body age report
              {ids.length > 1 ? " for two" : ""} is attached. We have also
              emailed it to you. The Ochre Tree&rdquo;
            </p>
          )}
          {gone ? (
            <p>
              ✓ Sent
              {b.sent_at
                ? ` ${new Date(b.sent_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}`
                : ""}
              .
            </p>
          ) : (
            b.ready && <ApproveButton orderId={id} reportNo={b.report_no} />
          )}
        </div>
      )}
    </>
  );
}
