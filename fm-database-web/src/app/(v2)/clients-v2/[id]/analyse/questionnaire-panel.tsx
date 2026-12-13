"use client";

/**
 * Follow-up questionnaires — the coach's side (lib/fmdb/questionnaires.ts).
 * Ask in the client's app, or fill it in together; see every result.
 */
import { useState, useTransition } from "react";
import { FmPanel } from "@/components/fm";
import { bandOf, isCrisis, nextStep, QUESTIONNAIRES, totalOf, type QuestionnaireResult } from "@/lib/fmdb/questionnaires";
import {
  askQuestionnaireAction,
  fillQuestionnaireAction,
  loadQuestionnairesAction,
  stopQuestionnaireAction,
  type QuestionnairePanelData,
} from "@/lib/server-actions/questionnaires";

const fmtDay = (ymd: string) =>
  new Date(`${ymd.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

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
const note: React.CSSProperties = { fontSize: 12, color: "var(--fm-text-secondary)", margin: "6px 0 0" };
const alarm: React.CSSProperties = {
  margin: "12px 0 0",
  padding: "10px 14px",
  borderRadius: "var(--fm-radius-sm)",
  border: "1.5px solid var(--fm-danger, #b3261e)",
  fontSize: 13,
  lineHeight: 1.5,
};

const Alarm = () => (
  <p role="alert" style={alarm}>
    <b>Question 9 is above 0. Speak to them today, whatever the total.</b> If they seem at risk, do not leave them alone: 112 or the nearest hospital.
    Tele-MANAS, 14416, is free and open 24 hours.
  </p>
);

function Result({ r, latest }: { r: QuestionnaireResult; latest: boolean }) {
  const q = QUESTIONNAIRES[r.kind];
  const total = totalOf(r.answers);
  const band = bandOf(r.kind, total);
  return (
    <details open={latest} style={{ marginTop: 10, fontSize: 13 }}>
      <summary style={{ cursor: "pointer" }}>
        {fmtDay(r.date)} · <b>{total}</b> of {q.items.length * (q.options.length - 1)} · <b>{band.label}</b>
        {isCrisis(r.kind, r.answers) ? " · question 9 above 0" : ""}
        {r.by === "coach" ? " · filled in together" : ""}
      </summary>
      <p style={{ ...note, color: "var(--fm-text-primary)" }}>{nextStep(r.kind, r.answers)}</p>
      <ol style={{ margin: "6px 0 0", paddingLeft: 20, lineHeight: 1.6 }}>
        {q.items.map((item, i) => (
          <li key={item} style={{ fontWeight: r.answers[i] >= 2 ? 600 : 400 }}>
            {item}: {q.options[r.answers[i]]} ({r.answers[i]})
          </li>
        ))}
      </ol>
      {r.difficulty != null && <p style={note}>Effect on daily life: {q.difficulty.options[r.difficulty].toLowerCase()}.</p>}
    </details>
  );
}

export function QuestionnairePanel({ clientId, initial }: { clientId: string; initial: QuestionnairePanelData }) {
  const q = QUESTIONNAIRES.phq9;
  const blank = (): (number | null)[] => q.items.map(() => null);
  const [data, setData] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [filling, setFilling] = useState(false);
  const [answers, setAnswers] = useState<(number | null)[]>(blank);
  const [difficulty, setDifficulty] = useState<number | null>(null);
  const [pending, start] = useTransition();
  const canAsk = data.hasApp && data.newFront;
  const latest = data.results[0];

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      setError(r.ok ? null : (r.error ?? "That didn't work."));
      if (r.ok) after?.();
      const fresh = await loadQuestionnairesAction(clientId);
      if (fresh.ok) setData(fresh);
    });
  const pick = (label: string, options: readonly string[], value: number | null, onPick: (v: number | null) => void) => (
    <select aria-label={label} style={btn} value={value ?? ""} onChange={(e) => onPick(e.target.value === "" ? null : Number(e.target.value))}>
      <option value="">Choose…</option>
      {options.map((o, n) => (
        <option key={o} value={n}>
          {n} · {o}
        </option>
      ))}
    </select>
  );

  return (
    <div id="questionnaires" style={{ scrollMarginTop: 16 }}>
      <FmPanel style={{ marginTop: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, flex: 1 }}>{q.coachName}</h3>
          <button style={btn} disabled={pending} onClick={() => setFilling((f) => !f)}>
            {filling ? "Close" : "Fill in together"}
          </button>
          {data.open ? (
            <button style={btn} disabled={pending} onClick={() => run(() => stopQuestionnaireAction(clientId))}>
              Take it back
            </button>
          ) : (
            <button style={primary} disabled={pending || !canAsk} onClick={() => run(() => askQuestionnaireAction(clientId, "phq9"))}>
              {latest ? "Ask again in the app" : "Ask in the app"}
            </button>
          )}
        </div>
        <p style={note}>
          {data.open
            ? `Waiting for an answer. The card has been on Today since ${fmtDay(data.open.asked_at)}. No message was sent, so let them know it is there.`
            : canAsk
              ? "Puts a card on Today in the client's app. No message is sent, so let them know. The client never sees a score."
              : "This client's app cannot show it. Fill it in together on a call instead."}
        </p>
        {error && <p style={{ ...note, color: "var(--fm-danger, #b3261e)" }}>{error}</p>}
        {latest && isCrisis(latest.kind, latest.answers) && <Alarm />}
        {filling && (
          <div style={{ marginTop: 12, fontSize: 13 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{q.stem}</p>
            <ol style={{ margin: "8px 0 0", paddingLeft: 20 }}>
              {q.items.map((item, i) => (
                <li key={item} style={{ marginBottom: 8 }}>
                  <span style={{ display: "block", marginBottom: 4 }}>{item}</span>
                  {pick(item, q.options, answers[i], (v) => setAnswers((a) => a.map((x, n) => (n === i ? v : x))))}
                </li>
              ))}
            </ol>
            {isCrisis("phq9", answers) && <Alarm />}
            <p style={{ margin: "10px 0 4px" }}>{q.difficulty.q}</p>
            {pick("Effect on daily life", q.difficulty.options, difficulty, setDifficulty)}
            <div style={{ marginTop: 12 }}>
              <button
                style={primary}
                disabled={pending || answers.includes(null)}
                onClick={() =>
                  run(
                    () => fillQuestionnaireAction(clientId, "phq9", answers, difficulty),
                    () => {
                      setFilling(false);
                      setAnswers(blank());
                      setDifficulty(null);
                    },
                  )
                }
              >
                Save
              </button>
            </div>
          </div>
        )}
        {data.results.map((r, i) => (
          <Result key={r.id} r={r} latest={i === 0} />
        ))}
        {latest && <p style={note}>A screen, not a diagnosis. Sleep, energy and concentration answers can also rise with thyroid trouble, anaemia or pain.</p>}
      </FmPanel>
    </div>
  );
}
