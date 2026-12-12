/**
 * Blood-pressure tracking — the pure half (no node/server imports), shared by
 * the client app, the reminder cron and the coach panel.
 *
 * WHAT IT IS (Shivani, 12 Dec 2026): the coach asks one client for a morning
 * and an evening reading for a set number of days. While it runs, the client
 * gets a card on Today where the two numbers are typed straight in, and two
 * reminders. Off again by itself after the last day.
 *
 * STORAGE, the food diary's split:
 *   client.yaml#bp_tracking   the coach's switch. Written on the Mac, staged to Fly.
 *   _bp.<host>.jsonl          the readings, append-only, one file per writing
 *                             host. A line with an id seen before replaces that
 *                             reading (the client fixed a typo).
 * health_snapshots still carries ONE figure per day (every chart reads it);
 * app-staging-action.py sets it to the day's average.
 */

export type BpSlot = "am" | "pm";
export const BP_SLOT_LABEL: Record<BpSlot, string> = { am: "Morning", pm: "Evening" };
export const BP_DEFAULT_DAYS = 7;
export const BP_MAX_DAYS = 60;

export interface BpTracking {
  id: string;
  /** YYYY-MM-DD, first day (client's calendar) */
  start: string;
  days: number;
  status: "active" | "ended";
  started_at?: string;
  ended_at?: string;
}

export interface BpReading {
  id: string;
  /** client's own day and clock */
  date: string;
  time: string;
  slot: BpSlot;
  sys: number;
  dia: number;
  ts: string;
}

/** What the client's app receives. `tracking` is null when nothing is asked for. */
export interface ClientBpView {
  tracking: { start: string; days: number } | null;
  readings: BpReading[];
}

/** On by default: the coach starts this with the client, and it stops by itself. */
export const BP_REMINDERS: readonly { id: string; slot: BpSlot; label: string; time: string }[] = [
  { id: "bp-am", slot: "am", label: "Time for your morning blood pressure reading", time: "07:00" },
  { id: "bp-pm", slot: "pm", label: "Time for your evening blood pressure reading", time: "20:00" },
];

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function parseBpTracking(raw: unknown): BpTracking | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (v instanceof Date ? (Number.isNaN(v.getTime()) ? "" : v.toISOString()) : typeof v === "string" ? v : "");
  const start = str(r.start).slice(0, 10);
  const days = Number(r.days);
  const id = str(r.id);
  if (!id || !YMD.test(start) || !Number.isInteger(days) || days < 1 || days > BP_MAX_DAYS) return null;
  return {
    id,
    start,
    days,
    status: r.status === "ended" ? "ended" : "active",
    ...(str(r.started_at) ? { started_at: str(r.started_at) } : {}),
    ...(str(r.ended_at) ? { ended_at: str(r.ended_at) } : {}),
  };
}

export const bpLastDay = (t: Pick<BpTracking, "start" | "days">) => addDays(t.start, t.days - 1);

export function bpPhase(t: Pick<BpTracking, "start" | "days"> & { status?: string }, today: string): "upcoming" | "running" | "finished" {
  if (t.status === "ended" || today > bpLastDay(t)) return "finished";
  return today < t.start ? "upcoming" : "running";
}

/** 1-based day number, only meaningful while running. */
export function bpDayNumber(t: Pick<BpTracking, "start" | "days">, today: string): number {
  const n = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${t.start}T00:00:00Z`)) / 86_400_000) + 1;
  return Math.min(t.days, Math.max(1, n));
}

/** Before 2 pm a reading is the morning one, unless the client says otherwise. */
export const bpSlotForHour = (hour: number): BpSlot => (hour < 14 ? "am" : "pm");

/** Same bounds as save-app-body.py. */
export function bpPlausible(sys: number, dia: number): boolean {
  return sys >= 70 && sys <= 260 && dia >= 40 && dia <= 180 && sys > dia;
}

export function parseBpLines(text: string): BpReading[] {
  const out: BpReading[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as BpReading;
      if (r && typeof r.id === "string" && YMD.test(r.date) && (r.slot === "am" || r.slot === "pm") && bpPlausible(r.sys, r.dia)) out.push(r);
    } catch {
      /* a torn line is skipped, the rest still read */
    }
  }
  return out;
}

/** Newest line per id wins; oldest reading first. */
export function foldBp(lines: BpReading[]): BpReading[] {
  const byId = new Map<string, BpReading>();
  for (const r of [...lines].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))) byId.set(r.id, r);
  return [...byId.values()].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
}

/** The last reading for a part of a day. */
export function bpFor(readings: BpReading[], date: string, slot: BpSlot): BpReading | null {
  return readings.filter((r) => r.date === date && r.slot === slot).pop() ?? null;
}

export interface BpAverage {
  n: number;
  sys: number;
  dia: number;
}

export function bpAverage(readings: BpReading[]): BpAverage | null {
  const n = readings.length;
  if (!n) return null;
  const mean = (k: "sys" | "dia") => Math.round(readings.reduce((s, r) => s + r[k], 0) / n);
  return { n, sys: mean("sys"), dia: mean("dia") };
}

export function bpSummary(t: Pick<BpTracking, "start" | "days">, readings: BpReading[]) {
  const inside = readings.filter((r) => r.date >= t.start && r.date <= bpLastDay(t));
  return {
    readings: inside,
    all: bpAverage(inside),
    am: bpAverage(inside.filter((r) => r.slot === "am")),
    pm: bpAverage(inside.filter((r) => r.slot === "pm")),
  };
}
