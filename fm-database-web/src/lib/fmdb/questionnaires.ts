/**
 * FOLLOW-UP QUESTIONNAIRES — the pure half (no node/server imports), shared by
 * the client app, the submit route and the coach panel.
 *
 * WHAT IT IS (Shivani, 13 Dec 2026): a short, validated questionnaire the coach
 * asks ONE client to fill in when the case warrants it. The first is the PHQ-9
 * mood check. Asking sends nothing: it puts a card on Today in the client's app.
 *
 * STORAGE, the blood-pressure split (bp-tracking.ts):
 *   client.yaml#questionnaire_ask   the coach's open ask. Written on the Mac, staged to Fly.
 *   _questionnaires.<host>.jsonl    the answers, append-only, one file per writing host.
 * An ask is DONE when an answer carries its id; nothing has to switch it off.
 *
 * SCORES NEVER GO TO THE CLIENT. The app gets the open ask and nothing else.
 *
 * SAFETY. PHQ-9 question 9 asks about self-harm. Any answer above 0 shows the
 * helpline card at once, before sending, and alerts the coach the same minute.
 *
 * PHQ-9 wording is the published English text, word for word (Kroenke, Spitzer
 * and Williams 2001, doi.org/10.1046/j.1525-1497.2001.016009606.x; free to
 * reproduce and display). Never reword an item: the cut-offs belong to this text.
 */

export type QuestionnaireKind = "phq9";
export const QUESTIONNAIRE_KINDS: readonly QuestionnaireKind[] = ["phq9"];

export interface Band {
  min: number;
  label: string;
  /** what the coach does next */
  action: string;
}

export interface Questionnaire {
  kind: QuestionnaireKind;
  /** the coach's name for it */
  coachName: string;
  /** what the client sees */
  cardTitle: string;
  cardLine: string;
  stem: string;
  options: readonly string[];
  items: readonly string[];
  /** index of the item where any answer above 0 needs a person the same day */
  crisisItem: number | null;
  difficulty: { q: string; options: readonly string[] };
  bands: readonly Band[];
}

export const QUESTIONNAIRES: Record<QuestionnaireKind, Questionnaire> = {
  phq9: {
    kind: "phq9",
    coachName: "Mood check (PHQ-9)",
    cardTitle: "How have you been feeling?",
    cardLine: "Ten short questions from your coach. About two minutes.",
    stem: "Over the last 2 weeks, how often have you been bothered by any of the following problems?",
    options: ["Not at all", "Several days", "More than half the days", "Nearly every day"],
    items: [
      "Little interest or pleasure in doing things",
      "Feeling down, depressed, or hopeless",
      "Trouble falling or staying asleep, or sleeping too much",
      "Feeling tired or having little energy",
      "Poor appetite or overeating",
      "Feeling bad about yourself — or that you are a failure or have let yourself or your family down",
      "Trouble concentrating on things, such as reading the newspaper or watching television",
      "Moving or speaking so slowly that other people could have noticed? Or the opposite — being so fidgety or restless that you have been moving around a lot more than usual",
      "Thoughts that you would be better off dead or of hurting yourself in some way",
    ],
    crisisItem: 8,
    difficulty: {
      q: "If you checked off any problems, how difficult have these problems made it for you to do your work, take care of things at home, or get along with other people?",
      options: ["Not difficult at all", "Somewhat difficult", "Very difficult", "Extremely difficult"],
    },
    bands: [
      { min: 0, label: "Minimal", action: "Nothing more for now." },
      { min: 5, label: "Mild", action: "Support, and repeat in two weeks." },
      { min: 10, label: "Moderate", action: "See a doctor or psychologist." },
      { min: 15, label: "Moderately severe", action: "See a doctor within days." },
      { min: 20, label: "Severe", action: "See a doctor as soon as possible." },
    ],
  },
};

/** Shown the moment the crisis item is above 0. Tele-MANAS wording as approved
 *  for Calm Gut (22 Nov 2026), without the lines about that course. */
export const CRISIS_COPY = {
  heading: "You do not have to carry this alone",
  lines: [
    "Please call Tele-MANAS on 14416. It is free, open 24 hours, and you can talk in your own language.",
    "If you feel you might act on these thoughts, call 112 or go to the nearest hospital now.",
    "Outside India, call your local emergency number.",
  ],
} as const;

export interface QuestionnaireAsk {
  id: string;
  kind: QuestionnaireKind;
  status: "open" | "stopped";
  asked_at: string;
}

export interface QuestionnaireResult {
  id: string;
  ask_id: string;
  kind: QuestionnaireKind;
  /** the client's own calendar day */
  date: string;
  answers: number[];
  difficulty: number | null;
  /** who filled it in: the client in the app, or the coach reading it out */
  by: "client" | "coach";
  ts: string;
}

const isKind = (v: unknown): v is QuestionnaireKind => (QUESTIONNAIRE_KINDS as readonly unknown[]).includes(v);

export function parseAsk(raw: unknown): QuestionnaireAsk | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const at = r.asked_at instanceof Date ? r.asked_at.toISOString() : typeof r.asked_at === "string" ? r.asked_at : "";
  if (typeof r.id !== "string" || !r.id || !isKind(r.kind)) return null;
  return { id: r.id, kind: r.kind, status: r.status === "stopped" ? "stopped" : "open", asked_at: at };
}

/** Every item answered with a whole number in range, or null. Never fills a gap:
 *  a score from a half-filled questionnaire would read lower than it is. */
export function parseAnswers(kind: QuestionnaireKind, raw: unknown): number[] | null {
  const q = QUESTIONNAIRES[kind];
  if (!Array.isArray(raw) || raw.length !== q.items.length) return null;
  return raw.every((v) => Number.isInteger(v) && v >= 0 && v < q.options.length) ? (raw as number[]) : null;
}

export function parseDifficulty(kind: QuestionnaireKind, raw: unknown): number | null {
  return Number.isInteger(raw) && (raw as number) >= 0 && (raw as number) < QUESTIONNAIRES[kind].difficulty.options.length
    ? (raw as number)
    : null;
}

export const totalOf = (answers: readonly number[]): number => answers.reduce((s, n) => s + n, 0);

export function bandOf(kind: QuestionnaireKind, total: number): Band {
  const bands = QUESTIONNAIRES[kind].bands;
  return [...bands].reverse().find((b) => total >= b.min) ?? bands[0];
}

/** True when the self-harm item is above 0, whatever the total. Takes an
 *  unfinished set too, so the phone can react before the form is complete. */
export function isCrisis(kind: QuestionnaireKind, answers: readonly (number | null)[]): boolean {
  const i = QUESTIONNAIRES[kind].crisisItem;
  return i != null && (answers[i] ?? 0) > 0;
}

/** What the coach does next. Question 9 above 0 outranks the total: a low score
 *  must never print "nothing more for now" beside it. */
export function nextStep(kind: QuestionnaireKind, answers: readonly number[]): string {
  return isCrisis(kind, answers) ? "Speak to them today, whatever the total." : bandOf(kind, totalOf(answers)).action;
}

export function parseResultLines(text: string): QuestionnaireResult[] {
  const out: QuestionnaireResult[] = [];
  for (const ln of text.split("\n")) {
    if (!ln.trim()) continue;
    try {
      const r = JSON.parse(ln) as Record<string, unknown>;
      if (!isKind(r.kind) || typeof r.id !== "string" || typeof r.date !== "string") continue;
      const answers = parseAnswers(r.kind, r.answers);
      if (!answers) continue;
      out.push({
        id: r.id,
        ask_id: typeof r.ask_id === "string" ? r.ask_id : "",
        kind: r.kind,
        date: r.date,
        answers,
        difficulty: parseDifficulty(r.kind, r.difficulty),
        by: r.by === "coach" ? "coach" : "client",
        ts: typeof r.ts === "string" ? r.ts : "",
      });
    } catch {
      /* a torn line never hides the rest */
    }
  }
  return out;
}

/** One per id, newest first. */
export function foldResults(rows: QuestionnaireResult[]): QuestionnaireResult[] {
  return [...new Map(rows.map((r) => [r.id, r])).values()].sort((a, b) => b.ts.localeCompare(a.ts));
}

/** The ask the client still has to answer, or null. */
export function openAsk(ask: QuestionnaireAsk | null, results: readonly QuestionnaireResult[]): QuestionnaireAsk | null {
  return ask && ask.status === "open" && !results.some((r) => r.ask_id === ask.id) ? ask : null;
}
