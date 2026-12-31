/**
 * Audio courses sold or given through the client app. Calm Gut is the first.
 *
 * A course is a fixed set of audio tracks, released by week from the day the
 * listener starts (the day they pay, not the next Monday). Each track has two
 * versions, with music and voice only. Nothing here is personal: it is the
 * same course for everyone, so it lives in code, not in a client record.
 *
 * Copy rules (Calm Gut launch plan, 22 Nov 2026): "may ease", never cure /
 * heal / treat; never a supplement; no AI-voice line anywhere.
 *
 * Audio files are SWAPPABLE: every track carries a `rev`. Re-recording a
 * session means uploading the new file under a new rev and bumping it here,
 * which also invalidates any offline copy on a phone (the cache key carries
 * the rev). Object keys: `<course>/<rev>/<track>-<version>.m4a`.
 */

export type CourseSlug = "calm-gut";
import { CALM_GUT_READINGS } from "./course-readings";

/** "intro" = a week's 2-minute reading, voiced (voice only). It plays before
 *  that week's session the first time, and on its own from the card. */
export type CourseTrackKind = "session" | "practice" | "flare" | "intro";
export type CourseVersion = "music" | "voice";
/** Audio language. Only the audio changes: every screen and text stays in English
 *  (Shivani, 12 Dec 2026). A track without a Hindi recording plays in English. */
export type CourseLang = "en" | "hi";

export interface CourseTrackDef {
  /** Stable id: s1..s8, daily, night, flare. Used in keys, logs and URLs. */
  id: string;
  kind: CourseTrackKind;
  title: string;
  /** One line under the title. */
  subtitle: string;
  /** Sessions and intros: the course week it opens (1 = the day they start). */
  week?: number;
  /** Sessions: the id of the week's intro track (r1 for s1 …). */
  introId?: string;
  /** Only a voice version exists (the intros): never look for "-music". */
  voiceOnly?: boolean;
  /** Length in whole minutes, music and voice-only versions. */
  minutes: { music: number; voice: number };
  /** Bump when the audio file is replaced. */
  rev: string;
  /** The Hindi recording, when there is one: its own rev (h1, h2 …) and length.
   *  Key: `<course>/<hi.rev>/<track>-hi-<version>.m4a`. */
  hi?: { rev: string; minutes: { music: number; voice: number } };
  /** Extra on-screen safety text for this track, after the general line. */
  safetyExtra?: string;
  /** The week's 2-minute reading (sessions and intros); null for the rest. */
  reading: string | null;
  /** The reading's own title ("Your gut has a mind of its own"). */
  readingTitle?: string;
}

export interface CourseDef {
  slug: CourseSlug;
  title: string;
  /** Short line for the header of the course screen. */
  tagline: string;
  totalWeeks: number;
  /** When the 5-question score is asked, in whole weeks since the start:
   *  Calm Gut asks at 0, 4 and 8 — the start, halfway, the end (Shivani,
   *  22 Nov 2026). A check opens on day 7 × week. */
  scoreWeeks: number[];
  /** Shown on every track's screen. */
  safety: string;
  tracks: CourseTrackDef[];
  /** The one-question "what bothers you most?" choice (course focus). */
  focus?: CourseFocusDef;
}

/**
 * Course focus (Shivani, 12 Dec 2026): someone who comes to Calm Gut mainly
 * for acidity should not wait until week 7 for the session made for them.
 * The listener answers one question; an answer with `bringForward` moves that
 * session to week 2 and shifts the others down one, in the same order. Every
 * other answer keeps the standard order. The answer is saved in the
 * listener's own course record (course-store.ts, `focus`), which lives on
 * Fly beside the rest of their listening data.
 */
export type CourseFocusId = "bloating" | "acidity" | "bowel" | "stress";

export interface CourseFocusOption {
  id: CourseFocusId;
  label: string;
  /** A session id that opens second (week 2) for this answer. */
  bringForward?: string;
}

export interface CourseFocusDef {
  question: string;
  /** One line under the question, before it is answered. */
  askNote: string;
  /** One line under the question once answered (on the Help screen). */
  changeNote: string;
  options: CourseFocusOption[];
}

/** Saved with the listener's course record. `kept` is the sessions already
 *  open when the answer was last set, in the order they opened: they keep
 *  their weeks, so a change only reorders the sessions still to come. */
export interface CourseFocusState {
  answer: CourseFocusId;
  kept: string[];
  /** YYYY-MM-DD the answer was last set. */
  set_on: string;
}

/** A session's reading + its intro track. */
function weekReading(n: number): Pick<CourseTrackDef, "introId" | "reading" | "readingTitle"> {
  return { introId: `r${n}`, reading: CALM_GUT_READINGS[n].text, readingTitle: CALM_GUT_READINGS[n].title };
}

/** The safety line, word for word as on the course pages and in the emails
 *  (wording approved 22 Nov 2026, after the persona review). */
const GENERAL_SAFETY =
  "Listen only when you can safely close your eyes: never while driving, cooking or bathing, and not while you're " +
  "the only adult with a child who is awake. Listening while your baby sleeps nearby and you're lying down is fine. " +
  "This does not replace a diagnosis or your medicine. Blood in stools, weight loss without trying, symptoms that " +
  "wake you at night, or new or clearly changed symptoms after 50 mean seeing a doctor first.";

/** DRAFT wording, awaiting Shivani's approval (12 Dec 2026). Rules: say
 *  "people", never "women"; name no supplement; no buy or join link (the app
 *  is also a Google Play app). Only "acidity" changes the order. */
const CALM_GUT_FOCUS: CourseFocusDef = {
  question: "What bothers you most?",
  askNote: "Your answer sets the order of the sessions. Choose acidity and heartburn, and the session for it opens next week.",
  changeNote: "You can change this any time. Sessions already open stay open; only the order of the ones still to come changes.",
  options: [
    { id: "bloating", label: "Bloating and a tight belly" },
    { id: "acidity", label: "Acidity and heartburn", bringForward: "s7" },
    { id: "bowel", label: "Loose stools, urgency or constipation" },
    { id: "stress", label: "A gut that reacts to stress" },
  ],
};

export const CALM_GUT: CourseDef = {
  slug: "calm-gut",
  title: "Calm Gut",
  tagline: "Gut-directed hypnotherapy in eight sessions. It may ease bloating, discomfort and stress-related gut symptoms.",
  totalWeeks: 8,
  scoreWeeks: [0, 4, 8],
  safety: GENERAL_SAFETY,
  focus: CALM_GUT_FOCUS,
  // d2 (flare-up d3), 23 Nov 2026: the music 15 dB under the voice instead of
  // ~7.7 ("the music gets too overwhelming"), and session 1 without the throat
  // clear after "worth knowing". A new rev is a new folder in the bucket, so
  // phones drop their old offline copy. The intros are voice only: still d1.
  // s1 d3, 12 Dec 2026: the room noise and knocks in the pauses at 4:36 and
  // 9:28-9:35 taken out; length and timing unchanged.
  tracks: [
    { id: "s1", kind: "session", week: 1, title: "Calm belly", subtitle: "Session 1 · settling in", minutes: { music: 18, voice: 18 }, rev: "d5", hi: { rev: "h1", minutes: { music: 23, voice: 23 } }, ...weekReading(1) },
    { id: "s2", kind: "session", week: 2, title: "Turning down the volume", subtitle: "Session 2 · the volume dial", minutes: { music: 24, voice: 24 }, rev: "d3", hi: { rev: "h1", minutes: { music: 26, voice: 26 } }, ...weekReading(2) },
    { id: "s3", kind: "session", week: 3, title: "The river", subtitle: "Session 3 · an easy flow", minutes: { music: 25, voice: 25 }, rev: "d3", hi: { rev: "h1", minutes: { music: 25, voice: 25 } }, ...weekReading(3) },
    { id: "s4", kind: "session", week: 4, title: "Soft and spacious", subtitle: "Session 4 · for bloating", minutes: { music: 25, voice: 25 }, rev: "d3", hi: { rev: "h1", minutes: { music: 26, voice: 26 } }, ...weekReading(4) },
    { id: "s5", kind: "session", week: 5, title: "The stress shield", subtitle: "Session 5 · when the day gets busy", minutes: { music: 24, voice: 24 }, rev: "d3", hi: { rev: "h1", minutes: { music: 25, voice: 25 } }, ...weekReading(5) },
    { id: "s6", kind: "session", week: 6, title: "Eating with ease", subtitle: "Session 6 · meals and eating out", minutes: { music: 24, voice: 24 }, rev: "d3", hi: { rev: "h1", minutes: { music: 25, voice: 25 } }, ...weekReading(6) },
    {
      id: "s7",
      kind: "session",
      week: 7,
      title: "Cool, calm chest",
      subtitle: "Session 7 · acidity and reflux",
      minutes: { music: 24, voice: 24 },
      // d3, 12 Dec 2026: three lines re-voiced (same clone) so the session also works when it
      // plays second for an acidity focus: "Welcome back. Today, we move a little higher…",
      // "And that sensitivity can be turned down.", "Now, imagine a quiet room inside you…".
      // d4, 12 Dec 2026: the same, with time to breathe after the breathing lines.
      rev: "d4",
      hi: { rev: "h1", minutes: { music: 25, voice: 25 } },
      safetyExtra:
        "Trouble or pain swallowing, vomiting blood, black stools or chest pain need a doctor first (chest pain can be the heart). Don't stop acidity tablets on your own.",
      ...weekReading(7),
    },
    { id: "s8", kind: "session", week: 8, title: "Your calm gut, going forward", subtitle: "Session 8 · keeping it", minutes: { music: 24, voice: 24 }, rev: "d3", hi: { rev: "h1", minutes: { music: 24, voice: 24 } }, ...weekReading(8) },
    { id: "daily", kind: "practice", title: "Daily practice", subtitle: "For the days without a new session", minutes: { music: 12, voice: 12 }, rev: "d6", hi: { rev: "h1", minutes: { music: 18, voice: 18 } }, reading: null },
    // A ~5-minute version for busy days. Daily, short and night all moved to d6 on 17 Dec 2026:
    // the same recordings with shorter pauses (Shivani: "the gaps between each sentence feel too long").
    { id: "daily-short", kind: "practice", title: "Short daily practice", subtitle: "For a busy day", minutes: { music: 5, voice: 5 }, rev: "d6", hi: { rev: "h1", minutes: { music: 6, voice: 6 } }, reading: null },
    { id: "night", kind: "practice", title: "Night practice", subtitle: "For bed · ends in sleep", minutes: { music: 13, voice: 13 }, rev: "d6", hi: { rev: "h1", minutes: { music: 18, voice: 17 } }, reading: null },
    {
      id: "flare",
      kind: "flare",
      title: "Flare-up",
      subtitle: "For a bad moment",
      minutes: { music: 4, voice: 4 },
      rev: "d3",
      hi: { rev: "h1", minutes: { music: 5, voice: 5 } },
      safetyExtra: "If the pain is severe, new, or different from usual, seek medical care.",
      reading: null,
    },
    // The 8 weekly intros: voice only, rev d1 (calm-gut/d1/r2-voice.m4a …); r1 is d2.
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(
      (n): CourseTrackDef => ({
        id: `r${n}`,
        kind: "intro",
        week: n,
        title: `Week ${n} intro`,
        subtitle: CALM_GUT_READINGS[n].title,
        minutes: { music: 2, voice: 2 },
        // r1 d2, 12 Dec 2026: 3.5 s to breathe out after "take one slow breath out before the first bite".
        rev: n === 1 ? "d2" : "d1",
        // Hindi (12 Dec 2026): week 1 first, approved by Shivani after listening; weeks 2–8 the same day.
        hi: { rev: "h1", minutes: { music: 2, voice: 2 } },
        voiceOnly: true,
        reading: CALM_GUT_READINGS[n].text,
        readingTitle: CALM_GUT_READINGS[n].title,
      }),
    ),
  ],
};

/**
 * The one rule of the course (Shivani, 14 Dec 2026): the new session once a
 * week, and one practice on the other days, the listener's choice. The short,
 * full and night recordings are three ways to do the SAME daily practice, so
 * every screen shows them together as one choice, never as separate tasks.
 * Replaying a session that is already open counts as that day's practice too.
 */
export const DAILY_PRACTICE = {
  label: "On the other days",
  title: "Your daily practice",
  note: "Pick one",
  replay: "Or replay a session",
  rule: "One new session a week. One practice on the other days, your choice: short, full or at bedtime, or replay any session that's open.",
  choices: [
    { id: "daily-short", label: "Short", hint: "for a busy day" },
    { id: "daily", label: "Full", hint: "" },
    { id: "night", label: "At bedtime", hint: "ends in sleep" },
  ],
} as const;

const COURSES: Record<CourseSlug, CourseDef> = { "calm-gut": CALM_GUT };

export function getCourse(slug: string): CourseDef | null {
  return (COURSES as Record<string, CourseDef>)[slug] ?? null;
}

export function getCourseTrack(course: CourseDef, id: string): CourseTrackDef | null {
  return course.tracks.find((t) => t.id === id) ?? null;
}

/** Object key for one track version: `calm-gut/d1/s3-music.m4a`, or the Hindi
 *  recording `calm-gut/h1/r1-hi-voice.m4a`. Hindi asked for a track that has none
 *  gets the English file. */
export function courseAudioKey(course: CourseDef, track: CourseTrackDef, version: CourseVersion, lang: CourseLang = "en"): string {
  const v = track.voiceOnly ? "voice" : version;
  if (lang === "hi" && track.hi) return `${course.slug}/${track.hi.rev}/${track.id}-hi-${v}.m4a`;
  return `${course.slug}/${track.rev}/${track.id}-${v}.m4a`;
}

/** Whole days from start to today (both YYYY-MM-DD); negative before start. */
export function courseDay(startYmd: string, todayYmd: string): number {
  const s = Date.parse(`${startYmd}T00:00:00Z`);
  const t = Date.parse(`${todayYmd}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(t)) return -1;
  return Math.round((t - s) / 86_400_000);
}

/** Track id → the course week it opens, for one listener (sessions and their
 *  intros). Built by `courseSchedule`; without one, a track's own `week`. */
export type CourseSchedule = Readonly<Record<string, number>>;

/** The week a track opens for this listener. */
export function trackWeek(track: CourseTrackDef, schedule?: CourseSchedule | null): number {
  return schedule?.[track.id] ?? track.week ?? 1;
}

/** Is this track open on this day of the course? Practices and the flare-up
 *  track are open from day 0; the session of week N opens on day 7 × (N − 1).
 *  Pass the listener's schedule (courseSchedule) so their focus is honoured. */
export function isTrackUnlocked(track: CourseTrackDef, day: number, schedule?: CourseSchedule | null): boolean {
  if (day < 0) return false;
  if (track.kind !== "session" && track.kind !== "intro") return true;
  return day >= 7 * (trackWeek(track, schedule) - 1);
}

/** YYYY-MM-DD the track opens. */
export function trackUnlockYmd(track: CourseTrackDef, startYmd: string, schedule?: CourseSchedule | null): string {
  const days = track.kind === "session" || track.kind === "intro" ? 7 * (trackWeek(track, schedule) - 1) : 0;
  const d = new Date(Date.parse(`${startYmd}T00:00:00Z`) + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

// ── course focus: the order the sessions open in ────────────────────────────

/** The standard order: sessions by their own week. */
function standardOrder(course: CourseDef): string[] {
  return course.tracks
    .filter((t) => t.kind === "session")
    .sort((a, b) => (a.week ?? 1) - (b.week ?? 1))
    .map((t) => t.id);
}

/** The order an answer asks for, from the start: the standard order, with
 *  the answer's session (if it has one) moved to second place. */
export function focusOrder(course: CourseDef, answer: string | null | undefined): string[] {
  const order = standardOrder(course);
  const fwd = course.focus?.options.find((o) => o.id === answer)?.bringForward;
  const at = fwd ? order.indexOf(fwd) : -1;
  if (!fwd || at <= 1) return order;
  order.splice(at, 1);
  order.splice(1, 0, fwd);
  return order;
}

/** The order this listener's sessions open in: the ones kept open at the
 *  last change first, then the rest in the order their answer asks for. */
export function sessionOrder(course: CourseDef, focus: CourseFocusState | null | undefined): string[] {
  const wanted = focusOrder(course, focus?.answer);
  const kept = (focus?.kept ?? []).filter((id, i, a) => wanted.includes(id) && a.indexOf(id) === i);
  return [...kept, ...wanted.filter((id) => !kept.includes(id))];
}

/** Session and intro weeks for this listener. An intro opens with its session. */
export function courseSchedule(course: CourseDef, focus: CourseFocusState | null | undefined): CourseSchedule {
  const out: Record<string, number> = {};
  sessionOrder(course, focus).forEach((id, i) => {
    out[id] = i + 1;
  });
  for (const t of course.tracks) if (t.kind === "session" && t.introId && out[t.id]) out[t.introId] = out[t.id];
  return out;
}

/** How many sessions are open on this day (one a week from day 0). */
export function openSessionCount(course: CourseDef, day: number): number {
  if (day < 0) return 0;
  return Math.min(standardOrder(course).length, Math.floor(day / 7) + 1);
}

/** A focus answer, if it is one this course asks. */
export function isCourseFocus(course: CourseDef, v: unknown): v is CourseFocusId {
  return typeof v === "string" && !!course.focus?.options.some((o) => o.id === v);
}

/**
 * The focus state after the listener answers (or changes their answer) on
 * `day`. Every session open today under the current order is kept, in the
 * week it opened in: a change never locks a session again. Only the sessions
 * still to come move.
 */
export function withCourseFocus(
  course: CourseDef,
  prev: CourseFocusState | null | undefined,
  answer: CourseFocusId,
  day: number,
  todayYmd: string,
): CourseFocusState {
  const kept = sessionOrder(course, prev).slice(0, openSessionCount(course, day));
  return { answer, kept, set_on: todayYmd };
}

/** A saved focus, cleaned: an unknown answer reads as none, unknown or
 *  repeated sessions are dropped. */
export function sanitizeCourseFocus(course: CourseDef, raw: unknown): CourseFocusState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isCourseFocus(course, r.answer)) return null;
  const sessions = new Set(standardOrder(course));
  const kept = Array.isArray(r.kept)
    ? r.kept.filter((id, i, a): id is string => typeof id === "string" && sessions.has(id) && a.indexOf(id) === i)
    : [];
  const setOn = typeof r.set_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.set_on) ? r.set_on : "";
  return { answer: r.answer, kept, set_on: setOn };
}

/**
 * Which symptom check is due today, if any. A check opens on day 7 × week and
 * stays open until it is done or the next one opens (a missed week-4 check is
 * dropped once week 8 arrives, so the listener never owes two at once).
 */
export function dueScoreWeek(
  course: CourseDef,
  day: number,
  doneWeeks: number[],
): number | null {
  if (day < 0) return null;
  const done = new Set(doneWeeks);
  let open: number | null = null;
  for (const w of course.scoreWeeks) if (day >= w * 7) open = w;
  return open !== null && !done.has(open) ? open : null;
}

/** The checkpoint a score taken today belongs to: the latest one reached. */
export function scoreCheckpointFor(course: CourseDef, day: number): number {
  let cp = course.scoreWeeks[0] ?? 0;
  for (const w of course.scoreWeeks) if (day >= w * 7) cp = w;
  return cp;
}

/** The five questions, each 0–10, "over the past 7 days". */
export const COURSE_SCORE_QUESTIONS = [
  { id: "bloating", label: "Bloating" },
  { id: "pain", label: "Pain or discomfort in your belly" },
  { id: "bowel", label: "Trouble with your bowel habit" },
  { id: "worry", label: "Worry about your gut" },
  { id: "life", label: "How much it affects your daily life" },
] as const;
export type CourseScoreId = (typeof COURSE_SCORE_QUESTIONS)[number]["id"];
