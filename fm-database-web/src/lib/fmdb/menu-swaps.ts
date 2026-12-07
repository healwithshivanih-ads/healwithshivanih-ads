/**
 * Menu swaps the client makes in the app — the pure half (no node imports).
 *
 * WHAT IT IS: on any day's meal, the client can pick another meal their plan
 * already serves at that time of day. The swap STICKS for that day: the menu,
 * that day's "You need", the week's shopping list and the printed pack all
 * follow it, so a client can plan next week's meals and shop for them (coach,
 * 7 Dec 2026). The published plan itself is never rewritten; the coach also
 * gets a note per swap (save-app-swap.py).
 *
 * STORAGE: `_menu_swaps.<host>.jsonl` in the client's folder, one JSON line per
 * pick, append-only, one file per writing host (the supply-log trick), so the
 * Fly copy (client taps) and the Mac copy never conflict. The newest pick for a
 * plan + week + day + meal wins; `to: null` puts the plan's own meal back.
 */

export interface MenuSwapLine {
  ts: string;
  plan: string;
  week: number;
  /** "Mon" … "Sun", as the week menus label their days */
  dow: string;
  slot: string;
  to: string | null;
}

export const DOWS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export function swapKey(week: number, dow: string, slot: string): string {
  return `${week}|${dow}|${slot.trim().toLowerCase()}`;
}

export function parseMenuSwapLines(raw: string): MenuSwapLine[] {
  const out: MenuSwapLine[] = [];
  for (const l of raw.split("\n")) {
    const t = l.trim();
    if (!t) continue;
    try {
      const o = JSON.parse(t) as Partial<MenuSwapLine>;
      if (
        typeof o.ts === "string" &&
        typeof o.plan === "string" &&
        typeof o.week === "number" &&
        typeof o.dow === "string" &&
        (DOWS as readonly string[]).includes(o.dow) &&
        typeof o.slot === "string" &&
        (typeof o.to === "string" || o.to === null)
      )
        out.push({ ts: o.ts, plan: o.plan, week: o.week, dow: o.dow, slot: o.slot, to: o.to });
    } catch {
      /* torn line */
    }
  }
  return out;
}

/** This plan's standing swaps, key → the dish swapped in. Newest pick wins;
 *  a pick back to the plan's own meal (`to: null`) clears the day. */
export function foldMenuSwaps(lines: readonly MenuSwapLine[], plan: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of [...lines].filter((x) => x.plan === plan).sort((a, b) => a.ts.localeCompare(b.ts))) {
    const k = swapKey(l.week, l.dow, l.slot);
    if (l.to && l.to.trim()) out.set(k, l.to.trim());
    else out.delete(k);
  }
  return out;
}
