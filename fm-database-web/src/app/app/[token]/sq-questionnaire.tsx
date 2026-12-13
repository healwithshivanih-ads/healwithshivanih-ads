"use client";

/**
 * A FOLLOW-UP QUESTIONNAIRE the coach asked for (lib/fmdb/questionnaires.ts):
 * a card on Today, and the questions in a sheet. No score is ever shown here.
 *
 * The helpline card appears the moment the self-harm item is above 0, before
 * anything is sent, so a lost connection can never hide it; after sending it
 * stays on Today until the app is closed.
 */
import { useEffect, useRef, useState } from "react";
import type { ClientAppData } from "@/lib/fmdb/client-app";
import { CRISIS_COPY, isCrisis, QUESTIONNAIRES, type QuestionnaireKind } from "@/lib/fmdb/questionnaires";

export interface SqQuestionnaireState {
  ask: { id: string; kind: QuestionnaireKind } | null;
  sent: boolean;
  crisis: boolean;
  onSent: (crisis: boolean) => void;
}

export function useSqQuestionnaire(data: ClientAppData): SqQuestionnaireState {
  const [sent, setSent] = useState<{ id: string; crisis: boolean } | null>(null);
  const ask = data.questionnaire ?? null;
  return {
    ask,
    sent: !!sent && (!ask || sent.id === ask.id),
    crisis: !!sent?.crisis,
    onSent: (crisis) => setSent({ id: ask?.id ?? "", crisis }),
  };
}

export function SqCrisis() {
  return (
    <section className="sq-soft sq-qn-help" role="alert">
      <b>{CRISIS_COPY.heading}</b>
      {CRISIS_COPY.lines.map((l) => (
        <p key={l}>{l}</p>
      ))}
      <div className="sq-qn-calls">
        <a className="sq-btn sq-btn-solid" href="tel:14416">
          Call 14416
        </a>
        <a className="sq-btn sq-btn-ghost" href="tel:112">
          Call 112
        </a>
      </div>
    </section>
  );
}

export function SqQuestionnaireCard({ q, onOpen }: { q: SqQuestionnaireState; onOpen: () => void }) {
  if (q.sent) return q.crisis ? <SqCrisis /> : null;
  if (!q.ask) return null;
  const def = QUESTIONNAIRES[q.ask.kind];
  return (
    <section className="sq-card sq-diary" aria-label={def.cardTitle}>
      <div className="sq-eyebrow">From your coach</div>
      <h3>{def.cardTitle}</h3>
      <p>{def.cardLine}</p>
      <button type="button" className="sq-btn sq-btn-solid sq-dadd" onClick={onOpen}>
        Start
      </button>
    </section>
  );
}

function Choice({ n, q, options, value, onPick }: { n: number; q: string; options: readonly string[]; value: number | null; onPick: (v: number) => void }) {
  return (
    <fieldset className="sq-qn" id={`sq-qn-${n}`} tabIndex={-1}>
      <legend>
        {n}. {q}
      </legend>
      {options.map((o, i) => (
        <label key={o} data-on={value === i ? "1" : undefined}>
          <input type="radio" name={`sq-qn-${n}`} checked={value === i} onChange={() => onPick(i)} />
          {o}
        </label>
      ))}
    </fieldset>
  );
}

export function SqQuestionnaireSheet({ q, token, onClose }: { q: SqQuestionnaireState; token: string; onClose: () => void }) {
  const def = QUESTIONNAIRES[q.ask?.kind ?? "phq9"];
  const [answers, setAnswers] = useState<(number | null)[]>(() => def.items.map(() => null));
  const [difficulty, setDifficulty] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const doneRef = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    if (q.sent) doneRef.current?.focus();
  }, [q.sent]);

  if (q.sent) {
    return (
      <div className="sq-qn-form">
        <h3 ref={doneRef} tabIndex={-1}>
          Thank you. Your answers are with your coach.
        </h3>
        {q.crisis ? <SqCrisis /> : <p>Your coach will go through them with you.</p>}
        <button type="button" className="sq-btn sq-btn-ghost" onClick={onClose}>
          Back to today
        </button>
      </div>
    );
  }
  if (!q.ask) return <p>There is nothing to fill in right now.</p>;

  const crisis = isCrisis(def.kind, answers);
  // The last question is only asked when something was ticked.
  const asksDifficulty = answers.some((a) => (a ?? 0) > 0);
  const send = async () => {
    const all = asksDifficulty ? [...answers, difficulty] : answers;
    const gap = all.findIndex((a) => a === null);
    if (gap >= 0) {
      setErr(`Please answer question ${gap + 1}.`);
      const el = document.getElementById(`sq-qn-${gap + 1}`);
      el?.focus();
      el?.scrollIntoView({ block: "center" });
      return;
    }
    setErr("");
    setBusy(true);
    try {
      const res = await fetch("/api/app-questionnaire", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, ask_id: q.ask?.id, answers, difficulty: asksDifficulty ? difficulty : null }),
      });
      const out = (await res.json().catch(() => ({}))) as { ok?: boolean };
      if (res.status === 409) return setErr("Your coach has closed this questionnaire. Nothing more to do.");
      if (!res.ok || !out.ok) throw new Error();
      q.onSent(crisis);
    } catch {
      setErr("That did not send. Your answers are still here. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="sq-qn-form"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <p className="sq-qn-private">Only your coach sees your answers. There are no right or wrong ones.</p>
      <p>
        <b>{def.stem}</b>
      </p>
      {def.items.map((item, i) => (
        <div key={item}>
          <Choice n={i + 1} q={item} options={def.options} value={answers[i]} onPick={(v) => setAnswers((a) => a.map((x, n) => (n === i ? v : x)))} />
          {i === def.crisisItem && crisis && <SqCrisis />}
        </div>
      ))}
      {asksDifficulty && (
        <Choice n={def.items.length + 1} q={def.difficulty.q} options={def.difficulty.options} value={difficulty} onPick={setDifficulty} />
      )}
      {err && (
        <p className="sq-err" role="alert">
          {err}
        </p>
      )}
      <button type="submit" className="sq-btn sq-btn-solid" disabled={busy}>
        {busy ? "Sending…" : "Send to my coach"}
      </button>
      {!crisis && <p className="sq-qn-private">If you need to talk to someone now, Tele-MANAS is free and open 24 hours: 14416.</p>}
    </form>
  );
}
