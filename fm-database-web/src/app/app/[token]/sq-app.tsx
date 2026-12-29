"use client";

/**
 * The NEW front of the client app — the Sequoya shell (look D of the
 * prototype in docs/client-app-redesign/).
 *
 * The frame: a top bar (ring mark, wordmark, "Week N"), a scrolling main
 * area, four bottom tabs and a full-screen sheet host. Built so far: Home
 * (sq-home.tsx), Your whole day, Your record, recipes, and the start card.
 * The ask box, the practice player and most of Everything arrive in later
 * build steps; until then those screens say plainly that they are not built.
 *
 * Who sees this is decided in exactly one place: ochre-app.tsx calls
 * `pickAppShell` (src/lib/fmdb/app-shell.ts) and renders this component
 * instead of today's app. This file never decides that for itself.
 *
 * Ticks are NOT kept here. ochre-app.tsx owns the on-device store
 * (`ochre.app.<clientId>`) and the day's ticks and lends them in as `state`,
 * so both fronts read and write the same data. Only two per-device settings
 * live here: "track every item" and whether the return card was put away.
 *
 * Copy rule: the app says "Coach", never the coach's first name.
 */

import { dayMacros } from "@/lib/fmdb/meal-macros";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
// The context, not useRouter(): it is null instead of throwing where no app
// router is mounted (the static render tests).
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ClientAppData } from "@/lib/fmdb/client-app";
import { SequoyaFonts, SequoyaRingMark } from "@/components/sequoya/sequoya-brand";
import { bandForHour } from "./day-plan";
import { buildMoments, isTicked, rankFloorAt, type SqKind, type SqMoment, type SqTicks } from "./sq-day";
import { NO_ANSWER_CARD, type AskButton } from "@/lib/fmdb/ask-card";
import { askChips, looksLikeDishQuestion, notOnListCard, routeAsk, type AskContext } from "./sq-ask";
import { fetchModelCard, handoffText, SqAskView, type AskTurn } from "./sq-ask-ui";
import { SqCoach, useCoachThread } from "./sq-coach";
import { HOSTED_TITLES, hostedAvailable, SqHost } from "./sq-host";
import { shows, type Surface } from "@/lib/fmdb/app-surfaces";
import { SqDayGroceries, SqDayRecipeSheet, SqDayRow, SqDayView, SqPrepLine } from "./sq-dayrow";
import { upcomingDays } from "./sq-days";
import { SqResultsSheet } from "./sq-results";
import { DEFAULT_PREFS, findPractice, parsePrefs, practiceList, type PracticePrefs } from "./sq-practice-data";
import { SqGoodnight, SqPracticePlayer, type PracticeResult } from "./sq-practice";
import { SqPractices, SqScenesSheet } from "./sq-practices";
import { sqSound } from "./sq-sound";
import { SqHome } from "./sq-home";
import { SqDiarySheet, useSqDiary } from "./sq-diary";
import { useSqBp } from "./sq-bp";
import { SqQuestionnaireSheet, useSqQuestionnaire } from "./sq-questionnaire";
import {
  hasPlanRules,
  recipeTitle,
  recordDayTitle,
  SQ_MENU_CHANGED,
  SqDaySheet,
  SqEatingOutSheet,
  SqLibRecipeSheet,
  SqPlateSheet,
  SqRecipeListSheet,
  SqRecipeSheet,
  SqRecordDaySheet,
  SqRecordSheet,
  SqRulesSheet,
} from "./sq-sheets";
import { SqStartSheet, SqReadyCard } from "./sq-start";
import { orderRows, SqOrderSheet, SqSuppsSheet, SqTripSheet, SqVitalsSheet } from "./sq-everything";
import { SqRemindSheet } from "./sq-remind";
import { SqCourseCard, SqCourseLayer, SqCourseWeeksSheet } from "./sq-course";
import { SqProgressSheet } from "./sq-progress";
import { SqCard, SqIcon, SqNavRow, SqSwitchRow, type SqIconName, type SqSheet, type SqShellState } from "./sq-ui";
import { sessionWhen } from "./ochre-exercise";
import "./sq.css";
import { SqOfflineNote } from "./sq-offline";
import { maintLine, monthName, SqMaintRows, SqMaintTop, SqMonthlyCheckinSheet, SqMonthSheet, SqRenewSheet, SqResetSheet, useMonthlySent } from "./sq-maint";

export type { SqShellState } from "./sq-ui";

export type SqTabId = "today" | "practices" | "coach" | "all";

export const SQ_TABS: { id: SqTabId; label: string; icon: SqIconName }[] = [
  { id: "today", label: "Today", icon: "home" },
  { id: "practices", label: "Practices", icon: "leaf" },
  { id: "coach", label: "Coach", icon: "chat" },
  { id: "all", label: "Everything", icon: "grid" },
];

/** The one plain line every unbuilt screen shows. */
const NOT_BUILT = "This screen is not built yet.";
/** Practice settings and saved places, on this phone only. */
const PRACTICE_KEY = "sq.practice";

/** Per-device settings. Device-level like today's larger-text setting: they
 *  describe how this phone's owner likes the app, not a client's data. */
const TRACK_KEY = "sq.track";
const RETURN_KEY = "sq.return.dismissed";

/** Radii of the small week ring's circles, outermost first. Exported for the
 *  test only.
 *
 *  The outermost ring sits where this week falls between the centre (r 3) and
 *  the rim (r 15), so the ring grows outwards across the programme. Inside
 *  it, one ring per week lived — on a 12-week programme, exactly the
 *  prototype. On a longer one (26 weeks) a ring per week would sit under half
 *  a pixel apart and smudge into a solid disc, so the rings are thinned to
 *  stay at least MIN_GAP apart; the exact week is always in the button's
 *  label, never left to counting rings. */
const MIN_GAP = 1;
export function weekRingRadii(week: number, total: number): number[] {
  const n = Math.max(1, Math.floor(total) || 1);
  const lived = Math.min(Math.max(0, Math.floor(week) || 0), n);
  if (lived === 0) return [];
  const outer = n > 1 ? 3 + (12 * (lived - 1)) / (n - 1) : 3;
  const count = Math.min(lived, Math.floor((outer - 3) / MIN_GAP) + 1);
  const gap = count > 1 ? (outer - 3) / (count - 1) : 0;
  return Array.from({ length: count }, (_, k) => Number((outer - k * gap).toFixed(1)));
}

/**
 * The small tree-ring beside "Week N": rings for the weeks lived, the current
 * week drawn heavier, inside a faint outer circle. Weeks still to come are
 * not drawn at this size.
 */
function WeekRings({ week, total }: { week: number; total: number }) {
  const rings = weekRingRadii(week, total).map((r, k) => (
    <circle key={r} cx={17} cy={17} r={r} fill="none" stroke="var(--sq-fire)" strokeWidth={k === 0 ? 2 : 1} />
  ));
  return (
    <svg viewBox="0 0 34 34" aria-hidden="true">
      <circle cx={17} cy={17} r={15.5} fill="none" stroke="var(--sq-line-strong)" strokeWidth={1} />
      {rings}
    </svg>
  );
}

/** The sky behind the top bar follows the client's own clock. */
type SkyTime = "morning" | "midday" | "evening";
function skyForHour(hour: number): SkyTime {
  const band = bandForHour(hour);
  if (band === "waking" || band === "morning") return "morning";
  if (band === "midday") return "midday";
  return "evening";
}

function readFlag(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // private mode — the setting simply does not stick
  }
}
function writeFlag(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

export default function SqApp({ data, state }: { data: ClientAppData; state: SqShellState }) {
  const [tab, setTab] = useState<SqTabId>("today");
  /** Open sheets, the top one last. Closing takes off one. */
  const [stack, setStack] = useState<SqSheet[]>([]);
  const sheet = stack[stack.length - 1] ?? null;

  // The phone's own clock. Null on the server and on first paint: reading it
  // during render would differ between the server (its timezone) and the
  // phone, and React would flag the mismatch. Refreshed when she comes back
  // to the app, so "next" follows the real time of day.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const onShow = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, []);
  const hour = now ? now.getHours() : null;
  // Hour AND minute: the windows of the day turn on the half hour.
  const nowRank = now ? rankFloorAt(now.getHours(), now.getMinutes()) : rankFloorAt(12);
  const todayYmd = now ? now.toLocaleDateString("en-CA") : "";

  // Per-device settings, read after mount for the same reason as the clock.
  const [track, setTrackState] = useState(false);
  const [returnDismissed, setReturnDismissed] = useState(false);
  useEffect(() => {
    setTrackState(readFlag(TRACK_KEY) === "on");
    setReturnDismissed(readFlag(RETURN_KEY) === new Date().toLocaleDateString("en-CA"));
  }, []);
  const setTrack = (on: boolean) => {
    setTrackState(on);
    writeFlag(TRACK_KEY, on ? "on" : null);
  };
  const dismissReturn = () => {
    setReturnDismissed(true);
    writeFlag(RETURN_KEY, new Date().toLocaleDateString("en-CA"));
  };

  // ── the day ────────────────────────────────────────────────────────────
  const moments = useMemo(
    () => buildMoments({ meals: data.meals, supplements: data.supplements, remedies: data.remedies, practices: data.practices }),
    [data.meals, data.supplements, data.remedies, data.practices],
  );
  const ticks: SqTicks = useMemo(
    () => ({ logged: state.logged, practicesDone: state.practicesDone, practiceAt: state.practiceAt }),
    [state.logged, state.practicesDone, state.practiceAt],
  );
  const toggle = (id: string, kind: SqKind) => (kind === "practice" ? state.togglePractice(id) : state.toggleTick(id));
  /** The moment ticked most recently with Done — what "Undo" takes back. */
  const [lastId, setLastId] = useState<string | null>(null);
  const done = (m: SqMoment) => {
    if (!isTicked(m.id, m.kind, ticks)) toggle(m.id, m.kind);
    setLastId(m.id);
  };
  // Undo reverses exactly one action: the tick Done made. Anything ticked
  // with it (a supplement tapped on the card) stays as she left it.
  const undo = (m: SqMoment) => {
    if (isTicked(m.id, m.kind, ticks)) toggle(m.id, m.kind);
    setLastId(null);
  };

  // ── tabs and sheets ────────────────────────────────────────────────────
  const scrollRef = useRef<HTMLElement | null>(null);
  // The day row on Today: 0 is today, then the next days; THREE (-1) lists
  // the next three days together.
  const days = useMemo(
    () => upcomingDays(data.weekMenus ?? [], 14, data.client.notStarted, data.menuDays),
    [data.weekMenus, data.client.notStarted, data.menuDays],
  );
  // A saved swap changes the menu, the day's "You need" and the shopping
  // list: fetch the app's data again so every screen follows it.
  const router = useContext(AppRouterContext);
  useEffect(() => {
    if (!router) return;
    const f = () => router.refresh();
    window.addEventListener(SQ_MENU_CHANGED, f);
    return () => window.removeEventListener(SQ_MENU_CHANGED, f);
  }, [router]);
  const [dayAt, setDayAt] = useState(0);
  const swipeX = useRef<number | null>(null);
  const go = (next: SqTabId) => {
    setTab(next);
    if (next === "today") setDayAt(0);
    // A tab tap leaves whatever was open on top: one tap, one place.
    setStack([]);
    // The Today tab always lands on Home; the question thread is one tap in.
    if (next === "today") setView("home");
    setHint("");
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  // A sheet covers the whole app, so it behaves as a dialog: Escape closes it
  // and, when the last one closes, focus returns to whatever opened the first.
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const open = (s: SqSheet) => {
    if (stack.length === 0) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    setStack((prev) => [...prev, s]);
  };
  // The food diary's state lives here so Home and its sheet show the same
  // photos. A photo picked from Home opens the diary sheet to be saved.
  const diary = useSqDiary(data, () => {
    if (stack[stack.length - 1]?.k !== "diary") open({ k: "diary" });
  });
  const bp = useSqBp(data);
  const questionnaire = useSqQuestionnaire(data);
  const close = () => {
    if (stack.length <= 1) {
      openerRef.current?.focus();
      openerRef.current = null;
    }
    setStack((prev) => prev.slice(0, -1));
  };
  const depth = stack.length;
  useEffect(() => {
    if (depth === 0) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (depth === 1) {
        openerRef.current?.focus();
        openerRef.current = null;
      }
      setStack((prev) => prev.slice(0, -1));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [depth]);

  const { week, totalWeeks } = data.client;

  // ── maintenance (sq-maint.tsx) ─────────────────────────────────────────
  // What this stage shows: ONE table (app-surfaces.ts). `maint` = the
  // maintenance pieces (top cards, monthly check-in) are on for this stage.
  const on = (x: Surface) => shows(data.mode, x);
  const maint = on("monthlyCheckin");
  const monthYm = todayYmd.slice(0, 7);
  const [monthSent, markMonthSent] = useMonthlySent();
  const checkinDue = maint && !!monthYm && monthSent !== monthYm;

  // ── practices ────────────────────────────────────────────────────────────
  const practices = useMemo(
    () => practiceList({ eft: data.eft, sleep: data.sleep, breathwork: data.breathwork, somatic: data.somatic }),
    [data.eft, data.sleep, data.breathwork, data.somatic],
  );
  // Per-device settings and saved places, read after mount like the others.
  const [prefs, setPrefsState] = useState<PracticePrefs>(DEFAULT_PREFS);
  useEffect(() => {
    const t = setTimeout(() => setPrefsState(parsePrefs(readFlag(PRACTICE_KEY))), 0);
    return () => clearTimeout(t);
  }, []);
  const setPrefs = (next: PracticePrefs) => {
    setPrefsState(next);
    writeFlag(PRACTICE_KEY, JSON.stringify(next));
  };
  /** Open a practice. Called straight from a tap: a phone only lets sound
   *  start inside one, so the audio is woken here, before the screen draws. */
  const beginPractice = (id: string) => {
    if (!findPractice(practices, id)) return go("practices");
    sqSound().unlock();
    open({ k: "practice", id });
  };
  const finishPractice = (r: PracticeResult) => {
    const { practice } = r;
    // Finishing a practice ticks it for today, exactly as tapping its tick would.
    if (practice.practiceId && !state.practicesDone[practice.practiceId]) state.togglePractice(practice.practiceId);
    const { [practice.id]: _done, ...resume } = prefs.resume;
    void _done;
    setPrefs({ ...prefs, resume, last: { id: practice.id === "one" ? "breath" : practice.id, ymd: todayYmd } });
    // The coach's log of practices, as today's app writes it. Best effort.
    const kind = practice.kind === "tap" ? "eft" : practice.kind === "reset" ? "somatic" : practice.kind;
    void fetch("/api/app-practice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        token: data.token,
        kind,
        practice_id: practice.practiceId,
        name: practice.title,
        theme: r.theme ?? null,
        suds_before: r.sudsBefore ?? null,
        suds_after: r.sudsAfter ?? null,
        seconds: r.seconds,
        slug: practice.kind === "reset" ? practice.id.slice("reset:".length) : null,
      }),
    }).catch(() => {});
    // The wind-down ends on the goodnight screen; the rest simply close.
    setStack((prev) => [...prev.slice(0, -1), ...(practice.kind === "sleep" ? [{ k: "night" } as SqSheet] : [])]);
  };
  /** Bedtime supplements still open, for the goodnight screen's one tick. */
  const bedtimeOpen = moments.flatMap((m) =>
    m.band === "bedtime" && m.kind === "supp" && !isTicked(m.id, m.kind, ticks) ? [{ id: m.id, name: m.title }] : [],
  );

  // ── the ask box and the coach ──────────────────────────────────────────
  /** Today shows Home or the thread of questions. */
  const [view, setView] = useState<"home" | "ask">("home");
  const [turns, setTurns] = useState<AskTurn[]>([]);
  const [input, setInput] = useState("");
  const [hint, setHint] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const turnSeq = useRef(0);
  const coach = useCoachThread(data.token, tab === "coach");
  const askCtx: AskContext = { data, moments, ticks, nowRank, todayYmd };

  const toCoach = (draft?: string) => {
    go("coach");
    if (draft !== undefined) setInput(draft);
    // After the tab has drawn its own placeholder.
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const ask = (q: string) => {
    if (!now) return; // the phone's clock is not known yet
    const r = routeAsk(q, askCtx);
    if (r.type === "empty") {
      setHint("Type a question, or tap one of the questions on Today.");
      return;
    }
    setHint("");
    if (r.type === "open") return r.sheet.k === "practice" ? beginPractice(r.sheet.id) : open(r.sheet);
    if (r.type === "tab") return r.tab === "coach" ? toCoach(r.draft) : go(r.tab);
    const id = ++turnSeq.current;
    setTab("today");
    setView("ask");
    if (r.type === "card") {
      setTurns((t) => [...t, { id, q, card: r.card, send: "idle" }]);
      return;
    }
    setTurns((t) => [...t, { id, q, card: null, send: "idle" }]);
    void fetchModelCard(data.token, q).then((got) => {
      // No answer to a food question: the guide's own line for a food the
      // plan does not mention, so she has something to act on now.
      const guide = data.planRef?.eatingOut;
      const card = got === NO_ANSWER_CARD && guide && looksLikeDishQuestion(q) ? notOnListCard(guide, q) : got;
      setTurns((t) => t.map((x) => (x.id === id ? { ...x, card } : x)));
    });
  };

  const onCardButton = (b: AskButton) => {
    if (b.to === "day" || b.to === "record" || b.to === "start" || b.to === "eatout" || b.to === "remind" || b.to === "vitals") open({ k: b.to });
    else if (b.to === "recipe" && b.ref) open({ k: "recipe", slot: b.ref });
    else if (b.to === "soon" && b.ref === "results") open({ k: "results" });
    else if (b.to === "soon") open({ k: "soon", title: b.ref ?? b.label });
    else if (b.to === "practice" && b.ref) beginPractice(b.ref);
    else if (b.to === "practices") go("practices");
    else if (b.to === "coach") toCoach(b.draft);
  };

  /** Hand a question to the coach: it goes into the same thread as a message. */
  const sendToCoach = (turn: AskTurn) => {
    const mark = (send: AskTurn["send"]) => setTurns((t) => t.map((x) => (x.id === turn.id ? { ...x, send } : x)));
    mark("sending");
    void coach.send(handoffText(turn.q, week, totalWeeks), false).then((ok) => mark(ok ? "sent" : "failed"));
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (tab === "coach") {
      if (!text) return setHint("Type a message first.");
      setHint("");
      setInput("");
      void coach.send(text);
      return;
    }
    if (text) setInput("");
    ask(text);
  };

  const active = SQ_TABS.find((t) => t.id === tab) ?? SQ_TABS[0];
  const ready = state.hydrated && now !== null;

  let sheetTitle = "";
  let sheetBody: React.ReactNode = null;
  if (sheet) {
    if (sheet.k === "day") {
      sheetTitle = "Your whole day";
      sheetBody = <SqDaySheet menu={dayMacros(data.meals)} target={data.dayTargets} moments={moments} ticks={ticks} track={track} onToggle={toggle} open={open} />;
    } else if (sheet.k === "record") {
      sheetTitle = "Your record";
      sheetBody = <SqRecordSheet data={data} moments={moments} ticks={ticks} todayYmd={todayYmd} open={open} />;
    } else if (sheet.k === "recday") {
      sheetTitle = recordDayTitle(sheet.date);
      sheetBody = <SqRecordDaySheet data={data} date={sheet.date} />;
    } else if (sheet.k === "dayrecipe") {
      const slot = days[sheet.d]?.slots[sheet.s];
      sheetTitle = slot?.recipe?.title ?? slot?.slot ?? "Recipe";
      const dd = days[sheet.d];
      sheetBody = <SqDayRecipeSheet slot={slot} day={dd ? { week: dd.week, dow: dd.dow } : undefined} data={data} />;
    } else if (sheet.k === "recipe") {
      sheetTitle = recipeTitle(data, sheet.slot);
      sheetBody = <SqRecipeSheet data={data} slot={sheet.slot} />;
    } else if (sheet.k === "rules") {
      sheetTitle = "Your plan's rules";
      sheetBody = <SqRulesSheet data={data} />;
    } else if (sheet.k === "eatout" && data.planRef?.eatingOut) {
      sheetTitle = sheet.where ?? "Eating out";
      sheetBody = <SqEatingOutSheet guide={data.planRef.eatingOut} where={sheet.where} open={open} />;
    } else if (sheet.k === "results") {
      sheetTitle = "Your results";
      sheetBody = <SqResultsSheet results={data.sq?.results ?? null} onAsk={() => toCoach("Could you walk me through my results?")} />;
    } else if (sheet.k === "progress") {
      sheetTitle = "Your progress";
      sheetBody = <SqProgressSheet data={data} open={open} />;
    } else if (sheet.k === "scenes") {
      sheetTitle = "Backgrounds";
      sheetBody = <SqScenesSheet prefs={prefs} setPrefs={setPrefs} />;
    } else if (sheet.k === "diary") {
      sheetTitle = "Food diary";
      sheetBody = <SqDiarySheet d={diary} data={data} />;
    } else if (sheet.k === "supps") {
      sheetTitle = "Your supplements";
      sheetBody = <SqSuppsSheet data={data} />;
    } else if (sheet.k === "order") {
      sheetTitle = "Order supplements";
      sheetBody = <SqOrderSheet data={data} todayYmd={todayYmd} onAsk={() => toCoach("Where do I get the supplements that have no shop link?")} />;
    } else if (sheet.k === "vitals") {
      sheetTitle = "Weight and blood pressure";
      sheetBody = <SqVitalsSheet data={data} todayYmd={todayYmd} bp={bp} />;
    } else if (sheet.k === "questionnaire") {
      sheetTitle = "How have you been feeling?";
      sheetBody = <SqQuestionnaireSheet q={questionnaire} token={data.token} onClose={close} />;
    } else if (sheet.k === "trip") {
      sheetTitle = "Your trip";
      sheetBody = (
        <SqTripSheet data={data} todayYmd={todayYmd} onEatOut={data.planRef?.eatingOut ? () => open({ k: "eatout" }) : undefined} />
      );
    } else if (sheet.k === "course-weeks") {
      sheetTitle = data.course?.title ?? "Course";
      sheetBody = <SqCourseWeeksSheet onPlay={(id) => open({ k: "course-play", id })} />;
    } else if (sheet.k === "remind") {
      sheetTitle = "Reminders";
      sheetBody = <SqRemindSheet data={data} />;
    } else if (sheet.k === "month") {
      sheetTitle = data.endgame?.monthlyCard ? monthName(data.endgame.monthlyCard.month) : "This month";
      sheetBody = <SqMonthSheet card={data.endgame?.monthlyCard ?? null} />;
    } else if (sheet.k === "reset") {
      sheetTitle = "Your back on track plan";
      sheetBody = <SqResetSheet bot={data.endgame?.backOnTrack ?? null} onCoach={() => toCoach()} />;
    } else if (sheet.k === "mcheckin") {
      sheetTitle = `${monthName(monthYm)} check-in`;
      sheetBody = <SqMonthlyCheckinSheet token={data.token} week={week} monthYm={monthYm} onSent={() => markMonthSent(monthYm)} />;
    } else if (sheet.k === "renew") {
      sheetTitle = "Renew your maintenance";
      sheetBody = <SqRenewSheet data={data} onCoach={() => toCoach("I would like to talk about a new programme.")} />;
    } else if (sheet.k === "plate") {
      sheetTitle = "Your plate";
      sheetBody = <SqPlateSheet data={data} open={open} />;
    } else if (sheet.k === "recipes") {
      sheetTitle = "Your recipes";
      sheetBody = <SqRecipeListSheet data={data} open={open} />;
    } else if (sheet.k === "librecipe") {
      sheetTitle = sheet.title;
      sheetBody = <SqLibRecipeSheet data={data} title={sheet.title} />;
    } else if (sheet.k === "start") {
      sheetTitle = "How this app works";
      sheetBody = <SqStartSheet data={data} />;
    } else {
      sheetTitle = sheet.k === "soon" ? sheet.title : "Eating out";
      sheetBody = (
        <SqCard>
          <p className="sq-sub">{NOT_BUILT}</p>
        </SqCard>
      );
    }
  }

  return (
    <div className={"sq-app" + (state.textLarge ? " sq-big" : "")} data-time={hour === null ? "midday" : skyForHour(hour)}>
      <SequoyaFonts />

      <header className="sq-bar">
        <span className="sq-mark">
          <SequoyaRingMark size={30} />
        </span>
        <span className="sq-word">Sequoya</span>
        <button
          type="button"
          className="sq-ringbtn"
          aria-label={on("weekCount") ? `Your progress, week ${week} of ${totalWeeks}` : `Your progress, ${maintLine(data).toLowerCase()}`}
          onClick={() => open({ k: "progress" })}
        >
          <span>{on("weekCount") ? `Week ${week}` : "Maintenance"}</span>
          <WeekRings week={week} total={totalWeeks} />
        </button>
      </header>
      <SqOfflineNote />

      {/* aria-busy until the phone's own ticks and clock are known: before
          that, what is "next" cannot be known either. */}
      <main className="sq-scroll" ref={scrollRef} aria-busy={!ready} inert={sheet ? true : undefined}>
        {tab === "today" && view === "ask" ? (
          <SqAskView turns={turns} onBack={() => setView("home")} onButton={onCardButton} onSend={sendToCoach} onAsk={ask} />
        ) : tab === "today" && data.client.notStarted && view !== "ask" ? (
          <div
            onTouchStart={(e) => (swipeX.current = e.touches[0].clientX)}
            onTouchEnd={(e) => {
              const x0 = swipeX.current;
              swipeX.current = null;
              if (x0 === null || dayAt < 0) return;
              const dx = e.changedTouches[0].clientX - x0;
              if (Math.abs(dx) > 60) setDayAt(Math.max(0, Math.min(days.length - 1, dayAt + (dx < 0 ? 1 : -1))));
            }}
          >
            <SqReadyCard
              startLabel={data.client.startDateLabel}
              inDays={data.client.startsInDays}
              onShop={data.grocery?.weeks.some((w) => w.items.length > 0) ? () => open({ k: "hosted", id: "grocery" }) : undefined}
              onPrint={() => window.location.assign(`/app/${data.token}/print`)}
              onHow={() => open({ k: "start" })}
            />
            <SqDayRow days={days} at={Math.max(0, dayAt)} pick={setDayAt} />
            <SqDayView
              days={days}
              at={Math.max(0, dayAt)}
              open={open}
              morning={moments.filter((m) => m.band === "waking" && m.counted).map((m) => ({ name: m.title, note: m.sub }))}
            />
          </div>
        ) : tab === "today" && dayAt !== 0 ? (
          <div
            onTouchStart={(e) => (swipeX.current = e.touches[0].clientX)}
            onTouchEnd={(e) => {
              const x0 = swipeX.current;
              swipeX.current = null;
              if (x0 === null || dayAt < 0) return;
              const dx = e.changedTouches[0].clientX - x0;
              if (Math.abs(dx) > 60) setDayAt(Math.max(0, Math.min(days.length - 1, dayAt + (dx < 0 ? 1 : -1))));
            }}
          >
            <SqDayRow days={days} at={dayAt} pick={setDayAt} />
            <SqDayView
              days={days}
              at={dayAt}
              open={open}
              morning={moments.filter((m) => m.band === "waking" && m.counted).map((m) => ({ name: m.title, note: m.sub }))}
            />
          </div>
        ) : tab === "today" ? (
          <div
            onTouchStart={(e) => (swipeX.current = e.touches[0].clientX)}
            onTouchEnd={(e) => {
              const x0 = swipeX.current;
              swipeX.current = null;
              if (on("dayRow") && x0 !== null && x0 - e.changedTouches[0].clientX > 60 && days.length > 1) setDayAt(1);
            }}
          >
          <SqHome
            dayRow={
              // The stage decides (app-surfaces.ts): maintenance is "a shorter
              // day", with no day row and no cook-ahead line.
              on("dayRow") || on("cookAhead") ? (
                <>
                  {on("dayRow") && <SqDayRow days={days} at={dayAt} pick={setDayAt} />}
                  {on("cookAhead") && <SqPrepLine next={days[1]} />}
                </>
              ) : undefined
            }
            data={data}
            moments={moments}
            ticks={ticks}
            ready={ready}
            hour={hour}
            nowRank={nowRank}
            checkinSentWeek={state.checkinSentWeek}
            maint={
              maint
                ? {
                    line: maintLine(data),
                    top: <SqMaintTop data={data} open={open} />,
                    rows: <SqMaintRows data={data} open={open} monthYm={monthYm} checkinSent={!checkinDue} />,
                  }
                : undefined
            }
            track={track}
            lastId={lastId}
            onDone={done}
            onUndo={undo}
            onToggle={toggle}
            open={open}
            returnDismissed={returnDismissed}
            onDismissReturn={dismissReturn}
            chips={ready ? askChips(askCtx) : []}
            onAsk={ask}
            diary={diary}
            bp={on("vitals") ? bp : undefined}
            questionnaire={on("questionnaire") ? questionnaire : undefined}
          />
          {days[0] && <SqDayGroceries day={days[0]} />}
          </div>
        ) : tab === "coach" ? (
          <SqCoach data={data} thread={coach} maint={maint ? { checkinDue, onCheckin: () => open({ k: "mcheckin" }) } : undefined} />
        ) : tab === "practices" ? (
          <SqPractices
            list={practices}
            prefs={prefs}
            todayYmd={todayYmd}
            next={data.mindBody}
            onBegin={beginPractice}
            open={open}
            movement={
              on("movement") && data.exerciseSessions.length > 0 ? (
                <SqCard title="Movement">
                  <div className="sq-list">
                    <SqNavRow
                      title={data.exerciseSessions.length === 1 ? data.exerciseSessions[0].name : "Your movement sessions"}
                      note={
                        data.exerciseSessions.length === 1
                          ? [
                              `${data.exerciseSessions[0].items.length} ${data.exerciseSessions[0].items.length === 1 ? "exercise" : "exercises"}`,
                              sessionWhen(data.exerciseSessions[0]),
                            ]
                              .filter(Boolean)
                              .join(" · ")
                          : data.exerciseSessions.map((s) => s.name).join(" · ")
                      }
                      onOpen={() => open({ k: "hosted", id: "move" })}
                    />
                  </div>
                </SqCard>
              ) : null
            }
            course={
              data.course ? (
                <SqCourseCard
                  onPlay={(id) => open({ k: "course-play", id })}
                  onWeeks={() => open({ k: "course-weeks" })}
                  onScore={() => open({ k: "course-score" })}
                />
              ) : null
            }
          />
        ) : (
          <>
            <div className="sq-greet">
              <h1>{active.label}</h1>
            </div>
            {tab === "all" ? (
              <>
                {/* Every row: the STAGE decides whether it exists (on(),
                    app-surfaces.ts); the client's DATA decides whether it has
                    anything to show. Never a check on the mode here. */}
                {(on("howItWorks") || on("largerText")) && (
                  <SqCard title="Start here">
                    <div className="sq-list">
                      {on("howItWorks") && <SqNavRow title="How this app works" note="One minute, whenever you need it" onOpen={() => open({ k: "start" })} />}
                      {on("largerText") && (
                        <SqSwitchRow
                          title="Larger text"
                          on={state.textLarge}
                          onNote="On · tap to go back to normal"
                          offNote="Off · tap to make everything bigger"
                          onChange={state.setTextLarge}
                        />
                      )}
                    </div>
                  </SqCard>
                )}
                {((on("planRules") && hasPlanRules(data)) || (on("eatingOut") && data.planRef?.eatingOut)) && (
                  <SqCard title="Your plan">
                    <div className="sq-list">
                      {on("planRules") && hasPlanRules(data) && (
                        <SqNavRow title="Your plan's rules" note="What to have more of, less of, and what to avoid" onOpen={() => open({ k: "rules" })} />
                      )}
                      {on("eatingOut") && data.planRef?.eatingOut && (
                        <SqNavRow title="Eating out" note="What to choose and what to skip, away from home" onOpen={() => open({ k: "eatout" })} />
                      )}
                    </div>
                  </SqCard>
                )}
                {(() => {
                  const have = hostedAvailable(data);
                  const row = (id: "menu" | "grocery" | "checkin" | "labs" | "move", note: string) =>
                    have.has(id) ? <SqNavRow key={id} title={HOSTED_TITLES[id]} note={note} onOpen={() => open({ k: "hosted", id })} /> : null;
                  const menuRow = on("menu") ? row("menu", "Every meal, day by day") : null;
                  const listRow = on("shoppingList") ? row("grocery", "What to buy, ticked off as you go") : null;
                  const printRow = on("printWeek") && have.has("menu") ? (
                    <SqNavRow
                      title="Print your week"
                      note="Menu, recipes and shopping list, on paper or as a PDF"
                      onOpen={() => window.location.assign(`/app/${data.token}/print`)}
                    />
                  ) : null;
                  const plateRow = on("plateGuide") && (data.planRef?.plate?.length ?? 0) > 0 ? (
                    <SqNavRow title="Your plate" note="How to build each meal" onOpen={() => open({ k: "plate" })} />
                  ) : null;
                  const recipesRow = on("recipeLibrary") && data.recipePack.length > 0 ? (
                    <SqNavRow title="Your recipes" note="From your own menus" onOpen={() => open({ k: "recipes" })} />
                  ) : null;
                  return (
                    <>
                      {(menuRow || listRow || printRow || plateRow || recipesRow) && (
                        <SqCard title="Food">
                          <div className="sq-list">
                            {plateRow}
                            {menuRow}
                            {listRow}
                            {printRow}
                            {recipesRow}
                          </div>
                        </SqCard>
                      )}
                      <SqCard title={on("monthlyCheckin") ? "Each month" : "Each week"}>
                        <div className="sq-list">
                          {on("monthlyCheckin") && (
                            <SqNavRow
                              title="Monthly check-in"
                              note={checkinDue ? "Five questions, once a month, for your coach" : `${monthName(monthYm)} sent`}
                              onOpen={() => open({ k: "mcheckin" })}
                            />
                          )}
                          {on("weeklyCheckin") &&
                            row("checkin", state.checkinSentWeek >= data.client.week ? `Week ${data.client.week} sent` : "A minute, once a week, for your coach")}
                          {on("monthCard") && data.endgame?.monthlyCard && (
                            <SqNavRow title={`${monthName(data.endgame.monthlyCard.month)}'s card`} note="What to lean into, and ease off" onOpen={() => open({ k: "month" })} />
                          )}
                          {on("backOnTrack") && data.endgame?.backOnTrack && <SqNavRow title="Back on track plan" note="For a flare or a wobble" onOpen={() => open({ k: "reset" })} />}
                          {on("renew") && <SqNavRow title="Renew" note={maintLine(data)} onOpen={() => open({ k: "renew" })} />}
                          {on("results") && (
                            <SqNavRow
                              title="Your results"
                              note={data.sq?.results ? "Body age and your numbers, shared by your coach" : "Your coach shares these with you first"}
                              onOpen={() => open({ k: "results" })}
                            />
                          )}
                          {on("labs") && row("labs", "Book a test, and the reports you have")}
                          {on("movement") && row("move", "Your strength session")}
                        </div>
                      </SqCard>
                    </>
                  );
                })()}
                {(on("supplements") || on("orderSupplements")) && (data.supplements.length > 0 || (data.upcomingSupplements ?? []).length > 0) && (
                  <SqCard title="Supplements">
                    <div className="sq-list">
                      {on("supplements") && <SqNavRow title="Your supplements" note="What each one is for and when" onOpen={() => open({ k: "supps" })} />}
                      {on("orderSupplements") && (
                        <SqNavRow title="Order supplements" note={`${orderRows(data).length} to order, each with its own shop page`} onOpen={() => open({ k: "order" })} />
                      )}
                    </div>
                  </SqCard>
                )}
                <SqCard title="You">
                  <div className="sq-list">
                    {on("vitals") && <SqNavRow title="Log weight or blood pressure" note="Takes ten seconds" onOpen={() => open({ k: "vitals" })} />}
                    {on("travel") && (
                      <SqNavRow
                        title={data.travel ? "Your trip" : "Going away?"}
                        note={data.travel ? "Your coach has your dates" : "Tell your coach your dates"}
                        onOpen={() => open({ k: "trip" })}
                      />
                    )}
                    {on("progress") && (
                      <SqNavRow
                        title="Your progress"
                        note={on("weekCount") ? "How you feel, your readings and your tests, week by week" : "How you feel, your readings and your tests"}
                        onOpen={() => open({ k: "progress" })}
                      />
                    )}
                    {on("record") && <SqNavRow title="Your record" note="Everything you have ticked, day by day" onOpen={() => open({ k: "record" })} />}
                    {on("reminders") && <SqNavRow title="Reminders" note="Your phone reminds you at each supplement time" onOpen={() => open({ k: "remind" })} />}
                    {on("homeScreen") && (
                      <SqNavRow title="Keep the app on your phone" note="Add it to your Home Screen, and what to do if you lose the link" onOpen={() => open({ k: "start" })} />
                    )}
                    {on("trackToggle") && (
                      <SqSwitchRow
                        title="Track every item on Home"
                        on={track}
                        onNote="On · ticks and your daily count show on Home"
                        offNote="Off · Home stays simple"
                        onChange={setTrack}
                      />
                    )}
                  </div>
                </SqCard>
              </>
            ) : (
              <SqCard>
                <p className="sq-sub">{NOT_BUILT}</p>
              </SqCard>
            )}
          </>
        )}
      </main>

      {/* One box, two jobs: a question about the plan on Today, a message to
          the coach on the Coach tab. The placeholder says which. */}
      {(tab === "today" || tab === "coach") && (
        <form className="sq-composer" onSubmit={submit} inert={sheet ? true : undefined} autoComplete="off">
          {hint && (
            <p className="sq-hint" role="status">
              {hint}
            </p>
          )}
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              if (hint) setHint("");
            }}
            placeholder={tab === "coach" ? "Message your coach" : "Ask about your plan"}
            aria-label={tab === "coach" ? "Message your coach" : "Ask about your plan"}
            enterKeyHint="send"
            maxLength={tab === "coach" ? 4000 : 500}
          />
          <button className="sq-send" type="submit" aria-label="Send">
            <SqIcon name="up" />
          </button>
        </form>
      )}

      <nav className="sq-tabs" aria-label="Main" inert={sheet ? true : undefined}>
        {SQ_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className="sq-tab"
            aria-current={t.id === tab ? "page" : undefined}
            onClick={() => go(t.id)}
          >
            <SqIcon name={t.icon} />
            {t.label}
            {t.id === "coach" && coach.unread && tab !== "coach" && <span className="sq-tabdot" role="img" aria-label="New message" />}
          </button>
        ))}
      </nav>

      {/* The diary's photo picker sits outside everything a sheet makes inert,
          so "Add a photo" works from Home and from the diary sheet alike. */}
      {diary.input}
      {sheet?.k === "practice" && findPractice(practices, sheet.id) && (
        <SqPracticePlayer
          key={sheet.id}
          data={data}
          practice={findPractice(practices, sheet.id)!}
          hour={hour ?? 12}
          prefs={prefs}
          setPrefs={setPrefs}
          onFinish={finishPractice}
          onClose={close}
        />
      )}
      {sheet?.k === "hosted" && (
        <SqHost
          id={sheet.id}
          data={data}
          checkinSent={state.checkinSentWeek >= data.client.week}
          onCheckinSent={() => state.markCheckinSent?.()}
          openHosted={(id) => setStack((prev) => [...prev.slice(0, -1), { k: "hosted", id }])}
          openResults={() => setStack((prev) => [...prev.slice(0, -1), { k: "results" }])}
          onClose={close}
        />
      )}
      {sheet?.k === "night" && <SqGoodnight pending={bedtimeOpen} onTick={(id) => state.toggleTick(id)} onClose={close} />}
      {data.course && (sheet?.k === "course-play" || sheet?.k === "course-score") && (
        <SqCourseLayer
          view={sheet.k === "course-play" ? { k: "play", id: sheet.id } : { k: "score" }}
          onClose={close}
          // The session's intro opens in place of the session, so Back
          // returns to wherever the session was opened from.
          onOpenTrack={(id) => setStack((prev) => [...prev.slice(0, -1), { k: "course-play", id }])}
        />
      )}
      {sheet && sheet.k !== "practice" && sheet.k !== "night" && sheet.k !== "hosted" && sheet.k !== "course-play" && sheet.k !== "course-score" && (
        // key: each sheet is its own element, so opening one from another
        // starts at the top and plays its own entrance.
        <div key={depth} className="sq-sheet" role="dialog" aria-modal="true" aria-labelledby="sq-sheet-title">
          <div className="sq-sheet-h">
            <h2 id="sq-sheet-title">{sheetTitle}</h2>
            <button type="button" className="sq-x" aria-label={depth > 1 ? "Back" : "Close"} onClick={close} ref={closeRef}>
              <SqIcon name="x" />
            </button>
          </div>
          <div className="sq-sheet-b">{sheetBody}</div>
        </div>
      )}
    </div>
  );
}
