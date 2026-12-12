"use client";

/**
 * Blood pressure — the coach's side (lib/fmdb/bp-tracking.ts). Choose how many
 * days, see every morning and evening reading and the averages. Starting it
 * messages nobody: the card and the two reminders are in the client's app.
 */
import { useState, useTransition } from "react";
import { FmPanel } from "@/components/fm";
import { addDays, type BpAverage, type BpReading } from "@/lib/fmdb/bp-tracking";
import {
  endBpTrackingAction,
  extendBpTrackingAction,
  loadBpTrackingAction,
  startBpTrackingAction,
  type BpPanelData,
} from "@/lib/server-actions/bp-tracking";

const fmtDay = (ymd: string) =>
  new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

const btn: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  padding: "6px 12px",
  borderRadius: "var(--fm-radius-sm)",
  border: "1px solid var(--fm-border)",
  background: "var(--fm-surface)",
  color: "var(--fm-text-primary)",
  cursor: "pointer",
};
const primary: React.CSSProperties = { ...btn, background: "var(--fm-primary)", color: "#fff", border: "none" };
const cell: React.CSSProperties = { padding: "5px 14px 5px 0", textAlign: "left" };
const note: React.CSSProperties = { fontSize: 12, color: "var(--fm-text-secondary)", margin: "6px 0 0" };

/** 135/85 is the usual home-reading line for high. */
const high = (a: { sys: number; dia: number }) => a.sys >= 135 || a.dia >= 85;
const Fig = ({ a }: { a: { sys: number; dia: number } }) => (
  <span style={{ fontWeight: high(a) ? 700 : 400 }}>
    {a.sys}/{a.dia}
    {high(a) ? " ▲" : ""}
  </span>
);

export function BpPanel({ clientId, initial }: { clientId: string; initial: BpPanelData }) {
  const [data, setData] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState(7);
  const [from, setFrom] = useState<"today" | "tomorrow">("tomorrow");
  const [pending, start] = useTransition();
  const open = data.phase === "running" || data.phase === "upcoming";
  const t = data.tracking;

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const r = await fn();
      setError(r.ok ? null : (r.error ?? "That didn't work."));
      const fresh = await loadBpTrackingAction(clientId);
      if (fresh.ok) setData(fresh);
    });

  const dates = t ? Array.from({ length: t.days }, (_, i) => addDays(t.start, i)).filter((d) => data.readings.some((r) => r.date === d)) : [];
  const of = (d: string, slot: BpReading["slot"]) => data.readings.filter((r) => r.date === d && r.slot === slot);
  const avg = (label: string, a: BpAverage | null) =>
    a && (
      <span key={label}>
        {label} <Fig a={a} /> ({a.n})
      </span>
    );

  return (
    <div id="blood-pressure" style={{ scrollMarginTop: 16 }}>
      <FmPanel style={{ marginTop: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, flex: 1 }}>🩺 Blood pressure, morning and evening</h3>
          {open ? (
            <>
              <button style={btn} disabled={pending} onClick={() => run(() => extendBpTrackingAction(clientId, 7))}>
                ＋7 days
              </button>
              <button style={btn} disabled={pending} onClick={() => run(() => endBpTrackingAction(clientId))}>
                Stop
              </button>
            </>
          ) : (
            <>
              <select aria-label="How many days" style={btn} value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {[3, 7, 14, 30].map((n) => (
                  <option key={n} value={n}>
                    {n} days
                  </option>
                ))}
              </select>
              <select aria-label="Start" style={btn} value={from} onChange={(e) => setFrom(e.target.value as "today" | "tomorrow")}>
                <option value="tomorrow">from tomorrow</option>
                <option value="today">from today</option>
              </select>
              <button style={primary} disabled={pending || !data.hasApp} onClick={() => run(() => startBpTrackingAction(clientId, days, from))}>
                Ask for readings
              </button>
            </>
          )}
        </div>
        <p style={note}>
          {t
            ? `${data.phase === "upcoming" ? "Starts" : data.phase === "running" ? "Running" : "Finished"} · ${fmtDay(t.start)} – ${fmtDay(data.lastDay ?? t.start)} · ${data.readings.length} of ${t.days * 2} readings`
            : "Puts a card on Today in the client's app, with reminders at 7 am and 8 pm, for the days you choose. Nothing is sent by message."}
        </p>
        {!data.hasApp && <p style={note}>This client has no app link yet.</p>}
        {data.hasApp && !data.newFront && <p style={note}>This client is on the old app: reminders only, no card on Today.</p>}
        {data.hasApp && !data.pushOn && (
          <p style={note}>Notifications are off on this client&rsquo;s phone, so no reminder will arrive until they turn them on. The card has a button for it.</p>
        )}
        {error && <p style={{ ...note, color: "var(--fm-danger, #b3261e)" }}>{error}</p>}
        {data.all && (
          <>
            <p style={{ fontSize: 14, margin: "10px 0 4px", display: "flex", gap: 16, flexWrap: "wrap" }}>
              {avg("Average", data.all)}
              {avg("Morning", data.am)}
              {avg("Evening", data.pm)}
            </p>
            <table style={{ fontSize: 13, borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {["Day", "Morning", "Evening"].map((h) => (
                    <th key={h} style={cell}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {dates.map((d) => (
                  <tr key={d}>
                    <td style={cell}>{fmtDay(d)}</td>
                    {(["am", "pm"] as const).map((s) => (
                      <td key={s} style={cell}>
                        {of(d, s).length
                          ? of(d, s).map((r) => (
                              <div key={r.id}>
                                <Fig a={r} /> <small style={{ color: "var(--fm-text-secondary)" }}>{r.time}</small>
                              </div>
                            ))
                          : "—"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p style={note}>▲ = 135/85 or above, the usual line for high on a home machine. The number in brackets is how many readings.</p>
          </>
        )}
      </FmPanel>
    </div>
  );
}
