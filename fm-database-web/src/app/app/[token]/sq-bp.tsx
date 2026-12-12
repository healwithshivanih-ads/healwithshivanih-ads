"use client";

/**
 * BLOOD PRESSURE on Today, while the coach has asked for readings
 * (src/lib/fmdb/bp-tracking.ts). The two numbers are typed straight into the
 * card: no menu, no sheet. Morning or evening is picked from the clock and can
 * be changed with one tap.
 *
 * useSqBp is held once in sq-app, so a reading saved here or in the "Weight
 * and blood pressure" sheet shows in both at once.
 */
import { useRef, useState } from "react";
import type { ClientAppData } from "@/lib/fmdb/client-app";
import {
  BP_SLOT_LABEL,
  bpDayNumber,
  bpFor,
  bpLastDay,
  bpPhase,
  bpSlotForHour,
  foldBp,
  type BpReading,
  type BpSlot,
} from "@/lib/fmdb/bp-tracking";
import { usePush } from "@/lib/fmdb/use-push";
import { bpCard } from "./sq-ask";
import { checkVitals } from "./sq-everything";
import { SqIcon } from "./sq-ui";

export interface SqBpState {
  tracking: { start: string; days: number } | null;
  readings: BpReading[];
  add: (r: BpReading) => void;
}

export function useSqBp(data: ClientAppData): SqBpState {
  const [mine, setMine] = useState<BpReading[]>([]);
  return {
    tracking: data.bp?.tracking ?? null,
    readings: foldBp([...(data.bp?.readings ?? []), ...mine]),
    add: (r) => setMine((m) => [...m, r]),
  };
}

const SLOTS: BpSlot[] = ["am", "pm"];

/** What the card asks for next. */
export function bpHeadline(am: boolean, pm: boolean, now: BpSlot, lastDay: boolean): string {
  if (am && pm) return lastDay ? "All your readings are in. Thank you." : "Both readings done today. Thank you.";
  if (now === "am") return am ? "Morning reading done. Next one this evening." : "Take your morning reading";
  return pm ? "Evening reading done. Thank you." : "Take your evening reading";
}

export function SqBpCard({
  bp,
  token,
  today,
  hour,
  onRemind,
}: {
  bp: SqBpState;
  token: string;
  today: string;
  hour: number;
  onRemind: () => void;
}) {
  const push = usePush(token);
  const now = bpSlotForHour(hour);
  const t = bp.tracking;
  const got = { am: bpFor(bp.readings, today, "am"), pm: bpFor(bp.readings, today, "pm") };
  /** the slot the boxes are open for; null = follow the clock */
  const [picked, setPicked] = useState<BpSlot | null>(null);
  const [top, setTop] = useState("");
  const [bottom, setBottom] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<BpReading | null>(null);
  const bottomRef = useRef<HTMLInputElement | null>(null);

  if (!t || bpPhase(t, today) !== "running") return null;
  const slot: BpSlot | null = picked ?? (got[now] ? null : now);
  const fixing = slot ? got[slot] : null;

  const pick = (s: BpSlot) => {
    setErr("");
    setLast(null);
    if (slot === s && got[s]) {
      setPicked(null);
      return;
    }
    setPicked(s);
    setTop(got[s] ? String(got[s].sys) : "");
    setBottom(got[s] ? String(got[s].dia) : "");
  };

  const save = async () => {
    if (!slot) return;
    if (!top.trim() || !bottom.trim()) return setErr("Enter both numbers from the machine.");
    const c = checkVitals("", `${top.trim()}/${bottom.trim()}`);
    if (c.error) return setErr(c.error);
    setErr("");
    setBusy(true);
    try {
      const res = await fetch("/api/app-body", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, bp_systolic: c.sys, bp_diastolic: c.dia, bp_slot: slot, bp_id: fixing?.id }),
      });
      const out = (await res.json().catch(() => ({}))) as { ok?: boolean; bp?: BpReading | null };
      if (!res.ok || !out.ok || !out.bp) throw new Error();
      bp.add(out.bp);
      setLast(out.bp);
      setPicked(null);
      setTop("");
      setBottom("");
    } catch {
      setErr("That did not save. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const veryHigh = last && (last.sys >= 180 || last.dia >= 110) ? bpCard(last.sys, last.dia) : null;
  return (
    <section className="sq-card sq-diary sq-bp" aria-label="Blood pressure">
      <div className="sq-eyebrow">
        Blood pressure · Day {bpDayNumber(t, today)} of {t.days}
      </div>
      <h3>{fixing ? `Change your ${BP_SLOT_LABEL[slot!].toLowerCase()} reading` : picked && slot ? `Add your ${BP_SLOT_LABEL[slot].toLowerCase()} reading` : bpHeadline(!!got.am, !!got.pm, now, today === bpLastDay(t))}</h3>
      <div className="sq-bp-slots" role="group" aria-label="Today's readings">
        {SLOTS.map((s) => (
          <button key={s} type="button" className="sq-bp-slot" aria-pressed={slot === s} data-done={got[s] ? "1" : undefined} onClick={() => pick(s)}>
            <small>
              {got[s] && <SqIcon name="check" />} {BP_SLOT_LABEL[s]}
            </small>
            <b>{got[s] ? `${got[s].sys}/${got[s].dia}` : "Add"}</b>
          </button>
        ))}
      </div>
      {slot && (
        <form
          className="sq-bp-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label>
            <span>Top number</span>
            <input
              className="sq-dinput"
              inputMode="numeric"
              autoComplete="off"
              maxLength={3}
              placeholder="120"
              value={top}
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, "");
                setTop(v);
                if (v.length === 3) bottomRef.current?.focus(); // straight on to the second number
              }}
            />
          </label>
          <label>
            <span>Bottom number</span>
            <input
              ref={bottomRef}
              className="sq-dinput"
              inputMode="numeric"
              autoComplete="off"
              maxLength={3}
              placeholder="80"
              value={bottom}
              onChange={(e) => setBottom(e.target.value.replace(/\D/g, ""))}
            />
          </label>
          <button type="submit" className="sq-btn sq-btn-solid" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </form>
      )}
      {err && (
        <p className="sq-err" role="alert">
          {err}
        </p>
      )}
      {last && !veryHigh && (
        <p className="sq-status" role="status">
          <SqIcon name="check" /> Saved {last.sys}/{last.dia}. Your coach can see it.
        </p>
      )}
      {veryHigh && (
        <section className="sq-soft" role="alert">
          <b>{veryHigh.heading}</b>
          {veryHigh.lines?.map((l) => <p key={l}>{l}</p>)}
        </section>
      )}
      {slot && (
        <details className="sq-bp-how">
          <summary>How to take it</summary>
          <ul>
            <li>Sit quietly for five minutes first.</li>
            <li>Back supported, feet flat, arm resting at heart height.</li>
            <li>Morning: before food, tea or coffee, and your medicines.</li>
            <li>Evening: around the same time each day.</li>
          </ul>
        </details>
      )}
      {(push.state === "off" || push.state === "blocked" || push.state === "unsupported") && (
        <button type="button" className="sq-link" onClick={onRemind}>
          Remind me morning and evening
        </button>
      )}
    </section>
  );
}
