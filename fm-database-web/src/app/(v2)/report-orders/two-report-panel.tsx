"use client";

/**
 * The report for an order for two: both people's own reports and the page they share, built from the order and sent
 * as ONE email to the buyer's address on the order. Nothing is sent until the coach presses Send and confirms.
 * Before the launch only a test order builds, and its email goes to the coach's own mailbox (body-age-send.ts).
 */
import { useState } from "react";
import type { BodyAgeTwoView } from "@/lib/fmdb/body-age-report-view";

function sentLine(view: BodyAgeTwoView): string {
  const d = new Date(view.sentAt ?? "");
  const when = Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return `✓ Sent ${when} to ${view.sentTo}${view.sentTest ? " (test copy to you)" : ""}`;
}

export function TwoReportPanel({ orderId, isTest, initial }: { orderId: string; isTest: boolean; initial: BodyAgeTwoView | null }) {
  const [record, setRecord] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [view, setView] = useState<BodyAgeTwoView | null>(initial);

  const build = async () => {
    setBusy(true);
    setError("");
    setView(null);
    try {
      const { buildBodyAgeReportForTwo } = await import("@/lib/server-actions/body-age-report");
      const out = await buildBodyAgeReportForTwo(orderId, record);
      if (!out.ok) throw new Error(out.error);
      setView(out);
    } catch (e) {
      setError(e instanceof Error ? e.message : "the report could not be built");
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (!view) return;
    const again = view.sentAt ? " again" : "";
    if (!window.confirm(`Send the report for two${again} by email now? All three PDFs go in one email to the buyer.`)) return;
    setSending(true);
    setError("");
    try {
      const { sendBodyAgeReportForTwo } = await import("@/lib/server-actions/body-age-report");
      const out = await sendBodyAgeReportForTwo(orderId, view.reportNo);
      if (!out.ok) throw new Error(out.error);
      setView(out.view);
    } catch (e) {
      setError(e instanceof Error ? e.message : "the email did not go");
    } finally {
      setSending(false);
    }
  };

  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--fm-line, #e6e1d6)", display: "grid", gap: 8 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <b style={{ fontSize: 14 }}>Report for two</b>
        <span style={{ fontSize: 12.5, color: "var(--fm-muted, #6f6a5d)" }}>
          Each person&apos;s own report and the page they share, in one email. Nothing is sent until you press Send.
        </span>
        <button type="button" className="fm-btn" onClick={build} disabled={busy || sending} style={{ marginLeft: "auto" }}>
          {busy ? "Building… about two minutes" : view ? "Build again" : "Build report for two"}
        </button>
      </div>
      {!isTest && (
        <label style={{ fontSize: 12, display: "flex", gap: 6, alignItems: "center", color: "var(--fm-muted, #6f6a5d)" }}>
          <input type="checkbox" checked={record} onChange={(e) => setRecord(e.target.checked)} disabled={busy} />
          Save to both records. Tick this for the one you will send: it starts each person&apos;s 14-day session price and sets up their pay links.
        </label>
      )}
      {error && (
        <p role="alert" style={{ fontSize: 13, color: "#9a3412", margin: 0 }}>{error}</p>
      )}
      {view && (
        <>
          <p style={{ fontSize: 14, fontWeight: 600, margin: 0, color: view.ready ? "#2f7a3f" : "#9a3412" }}>
            {view.ready ? "Ready to send" : "Not ready: do not send yet"}
            <span style={{ fontWeight: 400, color: "var(--fm-muted, #6f6a5d)" }}>
              {" · "}
              {view.names}
              {" · "}
              {view.offeredTo.length ? `Offers the Foundation session to ${view.offeredTo.join(" and ")}` : "No session offered"}
              {view.recorded ? " · saved to both records" : ""}
            </span>
          </p>
          {view.blockers.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "#9a3412" }}>
              {view.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
              {view.drafts.length > 0 && <li>Sentences waiting for your OK: {view.drafts.join(", ")}</li>}
            </ul>
          )}
          {view.warnings.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "var(--fm-muted, #6f6a5d)" }}>
              {view.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {view.pdfs.map((p) => (
              <a key={p.url} href={p.url} target="_blank" rel="noreferrer" className="fm-btn">
                {p.label}
              </a>
            ))}
            {view.emailUrl && (
              <a href={view.emailUrl} target="_blank" rel="noreferrer" className="fm-btn">
                Email preview
              </a>
            )}
            {view.ready && view.pdfs.length === 3 && (
              <button type="button" className="fm-btn" onClick={send} disabled={busy || sending}>
                {sending ? "Sending…" : view.sentAt ? "Send again" : "Send by email"}
              </button>
            )}
          </div>
          {view.sentAt && <p style={{ fontSize: 13, margin: 0, color: "#2f7a3f" }}>{sentLine(view)}</p>}
        </>
      )}
    </div>
  );
}
