/**
 * The monthly check-in for maintenance clients (coach decision 6 Dec 2026).
 *
 * Five tap answers, once a month, in place of the weekly check-in. The fifth
 * asks about a new medicine, diagnosis or pregnancy: a "yes" is never answered
 * by the app. It always pushes to the coach's phone, whatever else was said,
 * because six months of supplements with no one watching is only safe if a
 * change like that reaches her.
 *
 * Pure: the route (/api/app-checkin) validates with `parseMonthly` and saves
 * `monthlyText` through the same session file a weekly check-in uses, so the
 * coach reads it where she reads every check-in.
 */

export type Trend = "better" | "same" | "worse";
export type YesNo = "yes" | "no";

export interface MonthlyAnswers {
  energy: Trend;
  digestion: Trend;
  sleep: Trend;
  flare: YesNo;
  /** a new medicine, diagnosis or pregnancy */
  change: YesNo;
  /** what changed, in her words; only kept when `change` is yes */
  changeNote: string;
}

const TRENDS: readonly Trend[] = ["better", "same", "worse"];
const YN: readonly YesNo[] = ["yes", "no"];

function pick<T extends string>(v: unknown, from: readonly T[]): T | null {
  return typeof v === "string" && (from as readonly string[]).includes(v) ? (v as T) : null;
}

/** Validate a posted check-in. Null when any answer is missing or unknown. */
export function parseMonthly(raw: unknown): MonthlyAnswers | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const energy = pick(r.energy, TRENDS);
  const digestion = pick(r.digestion, TRENDS);
  const sleep = pick(r.sleep, TRENDS);
  const flare = pick(r.flare, YN);
  const change = pick(r.change, YN);
  if (!energy || !digestion || !sleep || !flare || !change) return null;
  const note = typeof r.changeNote === "string" ? r.changeNote.trim().slice(0, 1000) : "";
  return { energy, digestion, sleep, flare, change, changeNote: change === "yes" ? note : "" };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The lines the coach reads in the session, one answer per line. */
export function monthlyText(m: MonthlyAnswers, monthLabel: string): string {
  return [
    `Monthly check-in (${monthLabel})`,
    `Energy: ${cap(m.energy)}`,
    `Digestion: ${cap(m.digestion)}`,
    `Sleep: ${cap(m.sleep)}`,
    `Anything flared up: ${cap(m.flare)}`,
    `New medicine, diagnosis or pregnancy: ${m.change === "yes" ? "YES" : "No"}`,
    ...(m.change === "yes" && m.changeNote ? [`What changed: ${m.changeNote}`] : []),
  ].join("\n");
}

/** What the coach's phone shows when the fifth answer is yes. */
export function changePushPreview(m: MonthlyAnswers): string | null {
  if (m.change !== "yes") return null;
  return `⚠ Monthly check-in: new medicine, diagnosis or pregnancy${m.changeNote ? ` — ${m.changeNote}` : ""}`;
}
