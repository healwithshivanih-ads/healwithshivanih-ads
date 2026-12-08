"use client";

/**
 * Maintenance in the new front (coach decisions, 6 Dec 2026).
 *
 * Maintenance is LIGHT-TOUCH, not hands-free: messages to the coach, one
 * results read in each six months (the coach's note on Your results), and a
 * monthly check-in. Everything else runs by itself: the month's
 * card, the back on track plan and the test reminders.
 *
 * What this file draws:
 *   - the Home cards: the renewal card in the last two weeks, the grace line,
 *     and the rows for the month's card, the reset and the monthly check-in;
 *   - the sheets: the month's card, the back on track plan, the monthly
 *     check-in and the renewal (ONE option, six months paid once; the
 *     quarterly auto-debit was dropped the same day).
 *
 * Copy rule, as everywhere in this front: "Coach", never the coach's name.
 */

import { useEffect, useState } from "react";
import type { BackOnTrack, ClientAppData, MonthlyCard } from "@/lib/fmdb/client-app";
import type { MonthlyAnswers, Trend, YesNo } from "@/lib/fmdb/monthly-checkin";
import { loadRazorpay } from "./ochre-endgame";
import { SqCard, SqNavRow, type SqSheet } from "./sq-ui";

/** True for the app modes this file is about. */
export function isMaint(data: Pick<ClientAppData, "mode">): boolean {
  return data.mode === "MAINTENANCE" || data.mode === "GRACE";
}

/** Coach-authored text may carry the coach's name; the new front says "your coach". */
export function coachWords(s: string): string {
  return s.replace(/\bShivani\b/g, "your coach");
}

/** "Maintenance · until 4 June 2027" — the line where a programme shows its week. */
export function maintLine(data: Pick<ClientAppData, "endgame">): string {
  const until = data.endgame?.paidThroughLabel;
  return until ? `Maintenance · until ${until}` : "Maintenance";
}

const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** The coach's note on results shared during THIS six-month block, else null:
 *  a note from the programme months must not read as the block's results read. */
export function blockResultsNote(data: Pick<ClientAppData, "endgame" | "sq">): string | null {
  const r = data.sq?.results;
  const through = data.endgame?.paidThrough;
  if (!r?.note || !r.sharedOn || !through) return null;
  const start = new Date(`${through.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(start.getTime())) return null;
  start.setUTCMonth(start.getUTCMonth() - 6);
  return r.sharedOn.slice(0, 10) >= start.toISOString().slice(0, 10) ? r.note : null;
}

// ── the monthly check-in, sent once per calendar month on this phone ──────

const SENT_KEY = "sq.mcheckin";

/** "2026-12" → "December". */
export function monthName(ym: string): string {
  const d = new Date(`${ym}-01T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? "this month" : d.toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
}

/** The month the check-in was last sent from this phone, and a setter. */
export function useMonthlySent(): [string, (ym: string) => void] {
  const [sent, setSent] = useState("");
  useEffect(() => {
    try {
      setSent(localStorage.getItem(SENT_KEY) ?? "");
    } catch {
      /* private mode: the row simply shows again */
    }
  }, []);
  const mark = (ym: string) => {
    setSent(ym);
    try {
      localStorage.setItem(SENT_KEY, ym);
    } catch {
      /* private mode */
    }
  };
  return [sent, mark];
}

// ── Home ──────────────────────────────────────────────────────────────────

/** Top of Home: renewal in the last two weeks; in grace, when full access ends. */
export function SqMaintTop({ data, open }: { data: ClientAppData; open: (s: SqSheet) => void }) {
  const eg = data.endgame;
  if (!eg) return null;
  if (eg.mode === "GRACE") {
    return (
      <section className="sq-card sq-maint">
        <h3>Your maintenance has ended</h3>
        <p className="sq-sub">
          Everything stays open until {eg.graceUntilLabel ?? "the end of the grace period"}. After that, your recipes and supplement links stay.
        </p>
        <div className="sq-row-btns">
          <button type="button" className="sq-btn sq-btn-solid sq-btn-small" onClick={() => open({ k: "renew" })}>
            Renew
          </button>
        </div>
      </section>
    );
  }
  if (!eg.renewalDueLabel) return null;
  const note = blockResultsNote(data);
  return (
    <section className="sq-card sq-maint">
      <h3>Your maintenance runs to {eg.renewalDueLabel}</h3>
      {note ? (
        <p className="sq-sub">
          <b>Your coach on your latest results:</b> {note}
        </p>
      ) : (
        <p className="sq-sub">To keep your plate guide, the monthly card and your test reminders going, renew before then.</p>
      )}
      <div className="sq-row-btns">
        <button type="button" className="sq-btn sq-btn-solid sq-btn-small" onClick={() => open({ k: "renew" })}>
          See how to renew
        </button>
      </div>
    </section>
  );
}

/** Lower on Home: the month's card, the reset, and this month's check-in. */
export function SqMaintRows({
  data,
  open,
  monthYm,
  checkinSent,
}: {
  data: ClientAppData;
  open: (s: SqSheet) => void;
  monthYm: string;
  checkinSent: boolean;
}) {
  const eg = data.endgame;
  const card = eg?.monthlyCard ?? null;
  const bot = eg?.backOnTrack ?? null;
  // Maintenance has no daily menu (coach, 8 Dec 2026): Today leads with the
  // plate her plan builds, then the month's card.
  const plate = (data.planRef?.plate?.length ?? 0) > 0;
  if (!plate && !card && !bot && checkinSent) return null;
  return (
    <SqCard>
      <div className="sq-list">
        {plate && <SqNavRow title="Your plate" note="How to build each meal" onOpen={() => open({ k: "plate" })} />}
        {card && <SqNavRow title={`${monthName(card.month)}'s card`} note="What to lean into, and ease off, this month" onOpen={() => open({ k: "month" })} />}
        {bot && <SqNavRow title="Having a wobble?" note="Your back on track plan" onOpen={() => open({ k: "reset" })} />}
        {!checkinSent && monthYm && (
          <SqNavRow title={`${monthName(monthYm)} check-in`} note="Five questions, once a month, for your coach" onOpen={() => open({ k: "mcheckin" })} />
        )}
      </div>
    </SqCard>
  );
}

// ── sheets ────────────────────────────────────────────────────────────────

export function SqMonthSheet({ card }: { card: MonthlyCard | null }) {
  if (!card) {
    return (
      <SqCard>
        <p className="sq-sub">This month&apos;s card is not ready yet. It comes at the start of each month.</p>
      </SqCard>
    );
  }
  return (
    <>
      <p className="sq-sub">{card.title ? coachWords(card.title) : "For this month."} A fresh card comes at the start of each month.</p>
      {card.dos.length > 0 && (
        <SqCard title="Lean into">
          <ul className="sq-bul">
            {card.dos.map((d) => (
              <li key={d}>{coachWords(d)}</li>
            ))}
          </ul>
        </SqCard>
      )}
      {card.donts.length > 0 && (
        <SqCard title="Ease off">
          <ul className="sq-bul">
            {card.donts.map((d) => (
              <li key={d}>{coachWords(d)}</li>
            ))}
          </ul>
        </SqCard>
      )}
    </>
  );
}

export function SqResetSheet({ bot, onCoach }: { bot: BackOnTrack | null; onCoach: () => void }) {
  if (!bot) {
    return (
      <SqCard>
        <p className="sq-sub">Your coach has not written your back on track plan yet. If you are having a hard week, message your coach.</p>
        <div className="sq-row-btns">
          <button type="button" className="sq-btn sq-btn-quiet sq-btn-small" onClick={onCoach}>
            Message my coach
          </button>
        </div>
      </SqCard>
    );
  }
  return (
    <>
      {bot.intro && <p className="sq-sub">{coachWords(bot.intro)}</p>}
      <SqCard title="For the next few days">
        <ol className="sq-bul">
          {bot.steps.map((s) => (
            <li key={s}>{coachWords(s)}</li>
          ))}
        </ol>
      </SqCard>
      <section className="sq-card sq-urgent-soft">
        <h3>This is more than a wobble if</h3>
        <ul className="sq-bul">
          {bot.redFlags.map((f) => (
            <li key={f}>{coachWords(f)}</li>
          ))}
        </ul>
      </section>
      <div className="sq-row-btns">
        <button type="button" className="sq-btn sq-btn-quiet sq-btn-small" onClick={onCoach}>
          Not settling? Tell my coach
        </button>
      </div>
    </>
  );
}

const TREND_Q: { key: "energy" | "digestion" | "sleep"; q: string }[] = [
  { key: "energy", q: "Energy this month" },
  { key: "digestion", q: "Digestion" },
  { key: "sleep", q: "Sleep" },
];

type Draft = Partial<Omit<MonthlyAnswers, "changeNote">> & { changeNote: string };

export function SqMonthlyCheckinSheet({
  token,
  week,
  monthYm,
  onSent,
}: {
  token: string;
  week: number;
  monthYm: string;
  onSent: () => void;
}) {
  const [a, setA] = useState<Draft>({ changeNote: "" });
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [hint, setHint] = useState("");
  const set = (patch: Partial<Draft>) => {
    setA((prev) => ({ ...prev, ...patch }));
    setHint("");
  };

  const choice = <T extends string>(key: keyof Draft, value: T, label: string) => (
    <button key={value} type="button" className="sq-pill sq-pill-quiet" aria-pressed={a[key] === value} onClick={() => set({ [key]: value } as Partial<Draft>)}>
      {label}
    </button>
  );

  const send = async () => {
    if (!a.energy || !a.digestion || !a.sleep || !a.flare || !a.change) {
      setHint("Please answer all five questions.");
      return;
    }
    setState("sending");
    try {
      const res = await fetch("/api/app-checkin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, week, month: `${monthName(monthYm)} ${monthYm.slice(0, 4)}`, monthly: a }),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean };
      if (!res.ok || !j.ok) throw new Error("not saved");
      setState("sent");
      onSent();
    } catch {
      setState("failed");
    }
  };

  if (state === "sent") {
    return (
      <SqCard>
        <p className="sq-sub">
          <b>Sent to your coach.</b>{" "}
          {a.change === "yes"
            ? "Your coach has been told about the change. Keep your plan as it is until your coach replies."
            : "Thank you. The next one comes next month."}
        </p>
      </SqCard>
    );
  }

  return (
    <>
      <p className="sq-sub">Once a month. Your coach sees your answers.</p>
      <SqCard>
        {TREND_Q.map(({ key, q }) => (
          <fieldset key={key} className="sq-q">
            <legend>{q}</legend>
            <div className="sq-chips">
              {choice<Trend>(key, "better", "Better")}
              {choice<Trend>(key, "same", "Same")}
              {choice<Trend>(key, "worse", "Worse")}
            </div>
          </fieldset>
        ))}
        <fieldset className="sq-q">
          <legend>Has anything flared up?</legend>
          <div className="sq-chips">
            {choice<YesNo>("flare", "no", "No")}
            {choice<YesNo>("flare", "yes", "Yes")}
          </div>
        </fieldset>
        <fieldset className="sq-q">
          <legend>Any new medicine, diagnosis or pregnancy?</legend>
          <div className="sq-chips">
            {choice<YesNo>("change", "no", "No")}
            {choice<YesNo>("change", "yes", "Yes")}
          </div>
        </fieldset>
        {a.change === "yes" && (
          <>
            <label htmlFor="sq-mchange" className="sq-sub sq-small">
              What changed? (optional)
            </label>
            <textarea id="sq-mchange" className="sq-text" rows={3} maxLength={1000} value={a.changeNote} onChange={(e) => set({ changeNote: e.target.value })} />
          </>
        )}
      </SqCard>
      {a.flare === "yes" && <p className="sq-soft">Your back on track plan is on Today, under &ldquo;Having a wobble?&rdquo;.</p>}
      <p className="sq-soft">A yes to the last question goes straight to your coach. Keep your plan as it is until your coach replies.</p>
      {hint && (
        <p className="sq-hint" role="status">
          {hint}
        </p>
      )}
      {state === "failed" && (
        <p className="sq-hint" role="status">
          Not sent. Check your internet and try again.
        </p>
      )}
      <div className="sq-row-btns">
        <button type="button" className="sq-btn sq-btn-solid" disabled={state === "sending"} onClick={send}>
          {state === "sending" ? "Sending…" : "Send to my coach"}
        </button>
      </div>
    </>
  );
}

export function SqRenewSheet({ data, onCoach }: { data: ClientAppData; onCoach: () => void }) {
  const eg = data.endgame;
  // One option: the longest one-time block on offer (six months today).
  const offer = eg?.pricing?.[0] ?? null;
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">("idle");
  const [error, setError] = useState("");
  const note = blockResultsNote(data);

  const pay = async () => {
    if (!offer) return;
    setState("busy");
    setError("");
    try {
      if (!(await loadRazorpay()) || !window.Razorpay) throw new Error("Payment could not load. Check your internet and try again.");
      const res = await fetch(`/api/maintenance/${data.clientId}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ termMonths: offer.termMonths, token: data.token }),
      });
      const j = (await res.json()) as { ok: boolean; error?: string; razorpay_order_id?: string; amount_inr?: number; currency?: string; keyId?: string };
      if (!j.ok) throw new Error(j.error || "Payment could not start. Please try again.");
      new window.Razorpay({
        key: j.keyId,
        order_id: j.razorpay_order_id,
        amount: (j.amount_inr ?? offer.inr) * 100,
        currency: j.currency ?? "INR",
        name: "The Ochre Tree",
        description: `Maintenance, ${offer.termMonths} months`,
        theme: { color: "#b53d67" },
        // The verified webhook is what extends cover; this only says thank you.
        handler: () => setState("done"),
        modal: { ondismiss: () => setState("idle") },
      }).open();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Payment failed. Please try again.");
      setState("failed");
    }
  };

  if (state === "done") {
    return (
      <SqCard>
        <p className="sq-sub">
          <b>Payment received. Thank you.</b> Your new end date shows here once the payment is confirmed, usually within a few minutes.
        </p>
      </SqCard>
    );
  }

  return (
    <>
      {eg?.paidThroughLabel && (
        <p className="sq-sub">
          {eg.mode === "GRACE" ? `Your maintenance ended on ${eg.paidThroughLabel}.` : `Your maintenance runs to ${eg.paidThroughLabel}.`}
        </p>
      )}
      {note && (
        <section className="sq-soft">
          <b>Your coach on your latest results:</b> {note}
        </section>
      )}
      {offer ? (
        <SqCard>
          <p className="sq-big-num">
            {offer.termMonths} months <span className="sq-sub">· {inr(offer.inr)}</span>
          </p>
          <p className="sq-sub">Paid once. Your plate guide and recipes, the monthly card, the back on track plan, your next test and your coach&apos;s note on it, and messages to your coach.</p>
          {error && (
            <p className="sq-hint" role="status">
              {error}
            </p>
          )}
          <div className="sq-row-btns">
            <button type="button" className="sq-btn sq-btn-solid" disabled={state === "busy"} onClick={pay}>
              {state === "busy" ? "Starting payment…" : `Pay ${inr(offer.inr)}`}
            </button>
          </div>
        </SqCard>
      ) : (
        <SqCard>
          <p className="sq-sub">Renewal is not open in the app right now. Message your coach.</p>
        </SqCard>
      )}
      <div className="sq-row-btns">
        <button type="button" className="sq-btn sq-btn-quiet sq-btn-small" onClick={onCoach}>
          Talk to my coach about a new programme
        </button>
      </div>
      <p className="sq-sub sq-small">If you stop, your recipes and supplement links stay open.</p>
    </>
  );
}
