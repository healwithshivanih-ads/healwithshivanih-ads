/**
 * Sending the daily checklist to the coach — quietly, and without ever
 * getting in the client's way.
 *
 * Ticking a box is the smallest, most frequent thing a client does, so this
 * has to be invisible: a POST per tap would spam the endpoint, and a failed
 * POST must never surface. Three rules follow from that.
 *
 *  1. DEBOUNCE. A client ticking her way down the list produces one write,
 *     not eight. The whole of today's checklist goes each time (not a delta),
 *     so a dropped post costs nothing — the next one carries the full truth,
 *     and the server upserts by date.
 *  2. FLUSH ON LEAVE. The app is a phone PWA; it gets backgrounded mid-list.
 *     `visibilitychange` and `pagehide` flush the pending payload with
 *     `keepalive` so the last tick before she switches away still lands.
 *  3. SWALLOW EVERYTHING. Offline, expired token, rate-limited — all silent.
 *     Her ticks are already saved locally; a network error tells her nothing
 *     she can act on and would only make a good habit feel broken.
 *  4. RESEND AFTER OFFLINE. A day whose post could not leave the phone (no
 *     connection) is kept, one per date, and sent again when the phone
 *     reports it is back online. Without this, ticks made on a train and never
 *     followed by another tick that day never reached the coach, while the
 *     new app's offline line says they are sent when back online.
 */

/** "meal" is ticked only in the new front (sq-home.tsx); today's app never
 *  sends one, so a day logged there carries no meal rows — by design, not a gap. */
export type TickKind = "supplement" | "remedy" | "practice" | "meal";

export interface TickItem {
  kind: TickKind;
  id: string;
  name: string;
  done: boolean;
  /** display time the client ticked it ("8:30 am"); absent when it was not recorded */
  at?: string | null;
}

export interface TickPayload {
  token: string;
  /** the DEVICE's local calendar day — not UTC */
  date: string;
  planSlug?: string;
  week?: number;
  items: TickItem[];
}

/** Long enough to coalesce a run down the list, short enough that a client who
 *  ticks one box and pockets the phone is captured by the flush, not lost. */
const DEBOUNCE_MS = 3500;

let timer: ReturnType<typeof setTimeout> | null = null;
let pending: TickPayload | null = null;
let listening = false;
/** Days whose post never left the phone, newest payload per date. */
const unsent = new Map<string, TickPayload>();

function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function send(p: TickPayload): void {
  if (!p.token || p.items.length === 0) return;
  if (isOffline()) {
    unsent.set(p.date, p);
    return;
  }
  try {
    void fetch("/api/app-ticks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        token: p.token,
        date: p.date,
        plan_slug: p.planSlug ?? null,
        week: p.week ?? null,
        items: p.items.map((i) => ({
          kind: i.kind,
          id: i.id,
          name: i.name,
          done: i.done,
          at: i.at ?? null,
        })),
      }),
    })
      .then(() => {
        // Any answer means the post left the phone; a refusal (expired link,
        // rate limit) is not retried. Only drop the kept copy if it is this one.
        if (unsent.get(p.date) === p) unsent.delete(p.date);
      })
      .catch(() => {
        // Network failure: keep the newest payload for the day for the resend.
        const kept = unsent.get(p.date);
        if (!kept || kept === p) unsent.set(p.date, p);
      });
  } catch {
    /* storage-partitioned or similar — the ticks stay local, which is fine */
  }
}

/** Send every day kept while offline. Called when the phone is back online. */
export function resendUnsent(): void {
  if (isOffline()) return;
  for (const p of [...unsent.values()]) {
    // A newer snapshot of the same day may be waiting in the debounce; it
    // carries the full truth, so let it go instead.
    if (pending && pending.date === p.date) {
      unsent.delete(p.date);
      continue;
    }
    send(p);
  }
}

/** Send whatever is queued right now. Safe to call when nothing is queued. */
export function flushTicks(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const p = pending;
  pending = null;
  if (p) send(p);
}

function ensureListeners(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  // Both, deliberately: iOS Safari fires `pagehide` on a home-screen swipe and
  // may never fire `visibilitychange`; Android Chrome is the other way round.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushTicks();
  });
  window.addEventListener("pagehide", flushTicks);
  window.addEventListener("online", resendUnsent);
}

/**
 * Queue today's checklist. Replaces anything already queued — the payload is a
 * full snapshot, so only the newest matters.
 */
export function queueTicks(p: TickPayload): void {
  if (!p.token || p.items.length === 0) return;
  ensureListeners();
  pending = p;
  // This snapshot supersedes a kept copy of the same day.
  unsent.delete(p.date);
  if (timer) clearTimeout(timer);
  timer = setTimeout(flushTicks, DEBOUNCE_MS);
}
