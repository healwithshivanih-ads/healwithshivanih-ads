"use client";

/**
 * App root — tab state, overlay routing, local persistence.
 *
 * Daily ticks (supplements, practices, feeling, movement) persist in
 * localStorage per client + per day, so the rhythm survives reloads
 * but resets each morning. The weekly check-in posts back to the coach.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { isGrowingTreeEnabled } from "./growing-tree-flag";
import { queueTicks, type TickItem } from "./daily-ticks";
import { buildDay, dayTotals } from "./day-plan";
import { TodayDaySections } from "./ochre-day";
import type { AppRemedy, ClientAppData } from "@/lib/fmdb/client-app";
import { Icon, Mark, OchreContext } from "./ochre-context";
import { BottomNav, Header } from "./ochre-ui";
import { PlanScreen, TodayScreen, PlanHoldScreen } from "./ochre-screens";
import {
  DiscoverySummaryScreen,
  DiscoveryLockedScreen,
  DiscoveryCoachScreen,
  DiscoveryOnboardingScreen,
} from "./ochre-discovery";
import { GuidedCoachScreen } from "./ochre-guided";
import {
  CourseProvider,
  CourseTodayScreen,
  CourseSessionsScreen,
  CourseProgressScreen,
  CourseHelpScreen,
  CoursePlayerOverlay,
  CourseLogOverlay,
  CourseScoreOverlay,
  CourseNowPlaying,
  CourseAccountOverlay,
  CourseRefundOverlay,
} from "./ochre-course";
import { PracticesScreen } from "./ochre-practices";
import { EndgameBanner, LibraryFloorScreen, GraduationReport, MaintenanceHome, MaintenanceCheckout } from "./ochre-endgame";
import { CheckinScreen, DailyFeelingSheet, MoveSheet, type MoveEntry } from "./ochre-checkin";
import { ProgressScreen, type FeelMap } from "./ochre-progress";
import { LabsScreen, LabsOverlay } from "./ochre-labs";
import { CoachScreen } from "./ochre-coach";
import { TourOverlay } from "./ochre-tour";
import InstallPrompt from "./ochre-install";
import { ChatAnnounce } from "./ochre-chat-announce";
import { AccountOverlay, DocOverlay, MealOverlay, PortionsOverlay, RemedyOverlay } from "./ochre-overlays";
import { BreathOverlay } from "./ochre-breath";
import { CourseBreatheOverlay } from "./course-breathe";
import { EftOverlay } from "./ochre-eft";
import { SleepOverlay } from "./ochre-sleep";
import { SomaticOverlay } from "./ochre-somatic";
import { ExerciseOverlay } from "./ochre-exercise";
import { GroceryOverlay } from "./ochre-week-menu";
import { MsqOverlay } from "./ochre-msq";
import { FeedbackBanner, FeedbackOverlay } from "./ochre-feedback";
import { OrderOverlay } from "./ochre-order";
import { SequoyaFonts, SequoyaRingMark } from "@/components/sequoya/sequoya-brand";
import { isPlanSetupHold, pickAppShell } from "@/lib/fmdb/app-shell";
import SqApp from "./sq-app";
import { registerAppOffline } from "./app-offline-sw";
import { mealTickItems } from "./sq-day";

interface Stored {
  day?: string;
  logged?: Record<string, string>;
  practicesDone?: Record<string, boolean>;
  /** When each practice was ticked today ("9:40 pm"). Added with the new front
   *  so its record can show a time for every tick; a practice ticked before
   *  this existed simply has none. */
  practiceAt?: Record<string, string>;
  submittedWeek?: number;
  feel?: FeelMap;
  moves?: MoveEntry[];
  lastSeenPlanSlug?: string;
  lastSeenUpdatedAt?: string;
  /** Rolling list of ISO days the client logged something — survives the daily
   *  reset (unlike `logged`) so a consecutive-day streak can be computed. */
  loggedDays?: string[];
  /** Tree state at the last visit — drives the "while you were away" reveal. */
  lastSeenWeek?: number;
  lastSeenDay?: string;
}

function nowTime(): string {
  const d = new Date();
  let h = d.getHours();
  const m = d.getMinutes();
  const ap = h >= 12 ? "pm" : "am";
  h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, "0")} ${ap}`;
}

function todayIso(): string {
  // The device's LOCAL calendar day — not toISOString() (UTC), which flips a
  // US client's daily ticks/streak at an arbitrary afternoon hour.
  return new Date().toLocaleDateString("en-CA");
}

/** Consecutive-day logging streak from a set of ISO days. Counts back from today;
 *  if today isn't logged yet the streak is still "alive" from yesterday (grace day),
 *  and resets on any gap. Local-day to match `todayIso`. */
function computeStreak(days: string[]): number {
  if (!days || days.length === 0) return 0;
  const set = new Set(days);
  const cur = new Date();
  const iso = () => cur.toLocaleDateString("en-CA");
  if (!set.has(iso())) cur.setDate(cur.getDate() - 1); // grace: count up to yesterday
  let n = 0;
  while (set.has(iso())) {
    n++;
    cur.setDate(cur.getDate() - 1);
  }
  return n;
}

/** Device-level display preference (shared across clients on this phone). */
const TEXT_SIZE_KEY = "ochre.textsize";

/** Movement entries from the trailing 7 days only. */
function thisWeeksMoves(moves: MoveEntry[]): MoveEntry[] {
  const cutoff = Date.now() - 7 * 86_400_000;
  return moves.filter((m) => {
    const ts = parseInt(m.id.replace(/^mv/, ""), 10);
    return Number.isFinite(ts) ? ts >= cutoff : true;
  });
}

type Overlay =
  | { type: "meal"; slot: string }
  | { type: "doc"; doc: { kind: string; id: string } }
  | { type: "remedy"; remedy: AppRemedy }
  | { type: "breath" }
  | { type: "eft" }
  | { type: "sleep" }
  | { type: "somatic"; practiceId: string }
  | { type: "exercise"; practiceId: string }
  | { type: "grocery" }
  | { type: "msq" }
  | { type: "feedback" }
  | { type: "order" }
  | { type: "portions" }
  | { type: "account" }
  | { type: "labs" }
  | { type: "course-player"; trackId: string }
  | { type: "course-log" }
  | { type: "course-score" }
  | { type: "course-refund" }
  | { type: "course-breathe" };

export default function OchreApp({ data }: { data: ClientAppData }) {
  const STORE = `ochre.app.${data.clientId}`;
  // Which front this client gets. Decided ONCE, here (rule + tests:
  // src/lib/fmdb/app-shell.ts); the branch that acts on it is further down,
  // after the hooks both fronts share.
  const shell = pickAppShell(data);

  // Timezone self-correction: the server rendered "today" in data.timezone
  // (ochre_tz cookie → client.yaml → IST). If this device disagrees (US client,
  // or travelling), pin the device tz in the cookie and re-render once — the
  // sessionStorage guard stops any reload loop if the server can't honour it.
  useEffect(() => {
    try {
      const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (!deviceTz || !data.timezone || deviceTz === data.timezone) return;
      if (sessionStorage.getItem("ochre.tz.corrected") === deviceTz) return;
      document.cookie = `ochre_tz=${encodeURIComponent(deviceTz)}; path=/; max-age=31536000; SameSite=Lax`;
      sessionStorage.setItem("ochre.tz.corrected", deviceTz);
      window.location.reload();
    } catch {
      /* Intl/storage unavailable — render as served */
    }
  }, [data.timezone]);

  const [hydrated, setHydrated] = useState(false);
  const [booting, setBooting] = useState(true);
  const [fading, setFading] = useState(false);
  const [tab, setTab] = useState("today");
  /**
   * Unread messages from the coach.
   *
   * Polled rather than pushed on purpose. Push is the right mechanism and we
   * send it, but at least one client's phone accepts every push and displays
   * none of them — an Android battery setting we cannot reach from here. A
   * client who cannot be notified must still be able to SEE that a reply is
   * waiting, so the app asks while it is open, and the count sits on the
   * Coach tab where they would go anyway.
   */
  const [coachUnread, setCoachUnread] = useState(0);
  const [hasChatted, setHasChatted] = useState(true); // assume yes until told
  const [pushSilent, setPushSilent] = useState(false);
  const [logged, setLogged] = useState<Record<string, string>>({});
  const [practicesDone, setPracticesDone] = useState<Record<string, boolean>>({});
  const [practiceAt, setPracticeAt] = useState<Record<string, string>>({});
  const [submittedWeek, setSubmittedWeek] = useState<number>(0);
  const [feel, setFeel] = useState<FeelMap>({});
  const [moves, setMoves] = useState<MoveEntry[]>([]);
  const [loggedDays, setLoggedDays] = useState<string[]>([]);

  const [inCheckin, setInCheckin] = useState(false);
  const [maintOpen, setMaintOpen] = useState(false); // maintenance/renewal checkout overlay
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [feelSheet, setFeelSheet] = useState(false);
  const [moveSheet, setMoveSheet] = useState(false);
  const [planUpdateDismissed, setPlanUpdateDismissed] = useState(false);

  // Larger-text preference — a per-device display setting (NOT part of the
  // daily Stored blob, so it never resets at midnight). Applied as a class on
  // the root `.app` element; the CSS lives under `.app.text-lg` in app.css.
  const [textLarge, setTextLarge] = useState(false);
  useEffect(() => {
    try {
      setTextLarge(localStorage.getItem(TEXT_SIZE_KEY) === "lg");
    } catch {
      /* private mode */
    }
  }, []);
  function changeTextLarge(v: boolean) {
    setTextLarge(v);
    try {
      localStorage.setItem(TEXT_SIZE_KEY, v ? "lg" : "std");
    } catch {
      /* private mode */
    }
  }

  // hydrate persisted state (per client; daily ticks reset each day)
  const [lastSeenPlanSlug, setLastSeenPlanSlug] = useState<string | null>(null);
  const [lastSeenUpdatedAt, setLastSeenUpdatedAt] = useState<string | null>(null);
  const [lastSeenWeek, setLastSeenWeek] = useState<number | null>(null);
  const [lastSeenDay, setLastSeenDay] = useState<string | null>(null);
  const [welcomeBack, setWelcomeBack] = useState<{ toWeek: number } | null>(null);
  useEffect(() => {
    try {
      let raw = localStorage.getItem(STORE);
      // Guided→1:1 upgrade: same token, new record id — carry the tree over.
      // One-time: only when THIS id has no history yet and the old one does.
      if (!raw && data.priorLocalStoreId) {
        const prior = localStorage.getItem(`ochre.app.${data.priorLocalStoreId}`);
        if (prior) {
          localStorage.setItem(STORE, prior);
          raw = prior;
        }
      }
      const s: Stored = raw ? JSON.parse(raw) : {};
      const day = todayIso();
      if (s.day === day) {
        setLogged(s.logged ?? {});
        setPracticesDone(s.practicesDone ?? {});
        setPracticeAt(s.practiceAt ?? {});
      }
      setSubmittedWeek(s.submittedWeek ?? 0);
      // Energy history: server first, this phone's map on top. The chart used
      // to read localStorage alone, so a new phone showed an empty trend the
      // server already had (every tap also POSTs to /api/app-body). Local wins
      // per-date — today's tap must never be overwritten by a stale sync.
      const serverFeel: FeelMap = {};
      for (const h of data.body.history) {
        if (h.moodScore != null) serverFeel[h.date] = h.moodScore;
      }
      setFeel({ ...serverFeel, ...(s.feel ?? {}) });
      setMoves(thisWeeksMoves(s.moves ?? []));
      setLastSeenPlanSlug(s.lastSeenPlanSlug ?? null);
      setLastSeenUpdatedAt(s.lastSeenUpdatedAt ?? null);
      setLoggedDays(s.loggedDays ?? []);
      setLastSeenWeek(typeof s.lastSeenWeek === "number" ? s.lastSeenWeek : null);
      setLastSeenDay(s.lastSeenDay ?? null);
    } catch {
      /* fresh start */
    }
    setHydrated(true);
  }, [STORE, data.priorLocalStoreId, data.body.history]);

  // `/app/<token>?feedback=1` — the coach's feedback link (sent over WhatsApp,
  // e.g. to a client whose plan has already ended) opens the form directly.
  // The param is stripped so a reload doesn't reopen it.
  useEffect(() => {
    if (!hydrated) return;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get("feedback") !== "1") return;
      url.searchParams.delete("feedback");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      if (data.tier === "package") setOverlay({ type: "feedback" });
    } catch {
      /* no URL API — the Today banner still asks */
    }
  }, [hydrated, data.tier]);

  useEffect(() => {
    if (!hydrated) return;
    const s: Stored = { day: todayIso(), logged, practicesDone, practiceAt, submittedWeek, feel, moves, lastSeenPlanSlug: lastSeenPlanSlug ?? undefined, lastSeenUpdatedAt: lastSeenUpdatedAt ?? undefined, loggedDays, lastSeenWeek: lastSeenWeek ?? undefined, lastSeenDay: lastSeenDay ?? undefined };
    try {
      localStorage.setItem(STORE, JSON.stringify(s));
    } catch {
      /* storage full / private mode */
    }
  }, [hydrated, logged, practicesDone, practiceAt, submittedWeek, feel, moves, lastSeenPlanSlug, lastSeenUpdatedAt, loggedDays, lastSeenWeek, lastSeenDay, STORE]);

  // The splash covers the page only until hydration (local state restored) —
  // it used to hold for a fixed 1.3 s on EVERY open, on top of the server
  // render. Now it fades the moment the app is ready; the 400 ms is the CSS
  // fade-out itself (.fade-out in app.css), not a wait.
  useEffect(() => {
    if (!hydrated) return;
    setFading(true);
    const t = setTimeout(() => setBooting(false), 400);
    return () => clearTimeout(t);
  }, [hydrated]);

  // Adoption: report when the app is running INSTALLED (home-screen /
  // standalone) or an install completes — a truer signal than an "open".
  // The standalone check means a normal browser tab (incl. coach previews)
  // never reports. iOS only ever reports via standalone (no `appinstalled`).
  // Fire-and-forget; server preserves first_installed_at, bumps last_confirmed.
  useEffect(() => {
    const token = data.token;
    if (!token || typeof window === "undefined") return;
    const ua = navigator.userAgent;
    const platform =
      /iphone|ipad|ipod/i.test(ua) ||
      (navigator.platform === "MacIntel" &&
        (navigator as unknown as { maxTouchPoints?: number }).maxTouchPoints! > 1)
        ? "ios"
        : /android/i.test(ua)
          ? "android"
          : "desktop";
    const report = (source: string) => {
      try {
        void fetch("/api/app-installed", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, source, platform }),
          keepalive: true,
        }).catch(() => {});
      } catch {
        /* ignore */
      }
    };
    const standalone =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    if (standalone) report("standalone");
    const onInstalled = () => report("appinstalled");
    window.addEventListener("appinstalled", onInstalled);
    return () => window.removeEventListener("appinstalled", onInstalled);
  }, [data.token]);

  /**
   * Re-register the push subscription on every app open, when permission is
   * already granted.
   *
   * Push endpoints expire. A browser update, a long gap, a reinstall — and
   * the stored endpoint quietly becomes a corpse that accepts nothing, with
   * no event to tell us. Two of the three clients with notifications on have
   * subscriptions from June and July that have never been re-confirmed, and
   * nobody would learn they are dead until a message failed to arrive.
   * Re-subscribing is idempotent (the store dedupes by endpoint), costs one
   * request, and self-heals the whole roster as people open their app.
   */
  useEffect(() => {
    const token = data.token;
    if (!token || typeof window === "undefined") return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    if (!("serviceWorker" in navigator)) return;
    let stop = false;
    void (async () => {
      try {
        const reg = await navigator.serviceWorker.getRegistration("/ochre-app/sw.js");
        const sub = await reg?.pushManager.getSubscription();
        if (!sub || stop) return;
        // A course-only listener's subscription lives with their course
        // record (guided/<id>), not under clients/ — /api/app-push refuses them.
        await fetch(data.course?.only ? "/api/app-course" : "/api/app-push", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            data.course?.only
              ? { token, action: "push", op: "subscribe", subscription: sub.toJSON(), quiet: true }
              : { token, action: "subscribe", subscription: sub.toJSON() },
          ),
        });
      } catch {
        // Nothing to do and nothing to say — they already have notifications
        // on, and a failed refresh leaves them exactly where they were.
      }
    })();
    return () => {
      stop = true;
    };
  }, [data.token, data.course?.only]);

  // Someone with a course can save tracks for offline; this lets the app
  // itself open with no signal so those tracks can be played (app-offline-sw.ts).
  useEffect(() => {
    if (data.course) registerAppOffline();
  }, [data.course]);

  useEffect(() => {
    const token = data.token;
    if (!token) return;
    let stop = false;
    const check = async () => {
      // Only while the app is actually on screen: polling a backgrounded tab
      // spends the client's battery to learn something they cannot see.
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      try {
      if (data.tier === "guided") return; // no chat on the guided tier — skip the poll
        const res = await fetch("/api/app-chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, action: "unread" }),
        });
        const j = await res.json();
        if (!stop && j?.ok) {
          setCoachUnread(j.unread ?? 0);
          setHasChatted(!!j.hasChatted);
          setPushSilent(!!j.pushSilent);
        }
      } catch {
        // Offline: keep the last known count rather than clearing it, so a
        // dropped connection cannot make a waiting message look answered.
      }
    };
    void check();
    const id = setInterval(check, 60_000);
    const onShow = () => void check();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      stop = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [data.token, data.tier]);

  // Opening the Coach tab IS reading them — the chat marks them read server
  // side, so clear immediately rather than leaving a stale count for a minute.
  useEffect(() => {
    if (tab === "coach") setCoachUnread(0);
  }, [tab]);

  // Show the banner when the plan changed since the client last saw it —
  // either a new published version (slug changed) OR an in-place edit such as
  // the coach's quick remedy toggle (planUpdatedAt advanced past last seen).
  const showPlanUpdatedBanner =
    hydrated &&
    !planUpdateDismissed &&
    !!data.planUpdatedAt &&
    ((!!lastSeenPlanSlug && lastSeenPlanSlug !== data.planSlug) ||
      (!!lastSeenUpdatedAt && data.planUpdatedAt > lastSeenUpdatedAt));

  const dismissPlanUpdate = () => {
    setPlanUpdateDismissed(true);
    setLastSeenPlanSlug(data.planSlug);
    if (data.planUpdatedAt) setLastSeenUpdatedAt(data.planUpdatedAt);
  };

  // On first load (no baseline recorded), silently record the current plan
  // slug + content timestamp so only FUTURE changes surface the banner.
  useEffect(() => {
    if (hydrated && lastSeenPlanSlug === null) {
      setLastSeenPlanSlug(data.planSlug);
    }
    if (hydrated && lastSeenUpdatedAt === null && data.planUpdatedAt) {
      setLastSeenUpdatedAt(data.planUpdatedAt);
    }
  }, [hydrated, lastSeenPlanSlug, lastSeenUpdatedAt, data.planSlug, data.planUpdatedAt]);

  const toggleSupp = (id: string) =>
    setLogged((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id];
      else next[id] = nowTime();
      return next;
    });
  // "Done with the morning — tick all": marks only what is still open, and
  // never UN-ticks anything (the old "Log everything" overwrote the whole map,
  // so a time taken earlier was replaced by the time of the button press).
  const markDone = ({ logIds, practiceIds }: { logIds: string[]; practiceIds: string[] }) => {
    const tt = nowTime();
    if (logIds.length)
      setLogged((prev) => {
        const next = { ...prev };
        for (const id of logIds) if (!next[id]) next[id] = tt;
        return next;
      });
    if (practiceIds.length) {
      // Time only the ones this press actually ticks — an earlier tick keeps
      // the time it was made.
      const fresh = practiceIds.filter((id) => !practicesDone[id]);
      setPracticesDone((prev) => {
        const next = { ...prev };
        for (const id of practiceIds) next[id] = true;
        return next;
      });
      if (fresh.length)
        setPracticeAt((prev) => {
          const next = { ...prev };
          for (const id of fresh) next[id] = tt;
          return next;
        });
    }
  };
  const togglePractice = (id: string) => {
    const on = !practicesDone[id];
    setPracticesDone((prev) => ({ ...prev, [id]: on }));
    setPracticeAt((prev) => {
      const next = { ...prev };
      if (on) next[id] = nowTime();
      else delete next[id];
      return next;
    });
  };
  const addMove = (m: { label: string; kind: string; mins: number; day: string }) =>
    setMoves((prev) => [{ ...m, id: "mv" + Date.now(), source: "Logged" }, ...prev]);
  const logFeeling = (v: number) => setFeel((prev) => ({ ...prev, [todayIso()]: v }));

  const scrollTop = () => {
    const sc = document.querySelector(".ochre-app .screen-scroll");
    if (sc) sc.scrollTop = 0;
  };
  const go = (tb: string) => {
    setInCheckin(false);
    setTab(tb);
    scrollTop();
  };

  const openMeal = (slot: string) => setOverlay({ type: "meal", slot });
  const openDoc = (doc: { kind: string; id: string }) => setOverlay({ type: "doc", doc });
  const openRemedy = (remedy: AppRemedy) => setOverlay({ type: "remedy", remedy });
  const openBreath = () => setOverlay({ type: "breath" });
  const openEft = () => setOverlay({ type: "eft" });
  const openSleep = () => setOverlay({ type: "sleep" });
  const openSomatic = (practiceId: string) => setOverlay({ type: "somatic", practiceId });
  const openExercise = (practiceId: string) =>
    setOverlay({ type: "exercise", practiceId });
  const openGrocery = () => setOverlay({ type: "grocery" });
  const openMsq = () => setOverlay({ type: "msq" });
  const openFeedback = () => setOverlay({ type: "feedback" });
  const openOrder = () => setOverlay({ type: "order" });
  const openPortions = () => setOverlay({ type: "portions" });
  const openLabs = () => setOverlay({ type: "labs" });
  const closeOverlay = () => setOverlay(null);

  // A plan can prescribe several somatic practices, so the overlay resolves the
  // one that was actually tapped rather than assuming there is only ever one.
  //
  // It must search the READS too, not just the plan. A practice opened from a
  // mind-body card that the coach has not also prescribed carries a `read-`
  // id and lives only on that read — searching `data.somatic` alone found
  // nothing and rendered nothing, so the button did visibly nothing at all.
  // Caught on "simple singing"; the earlier check confirmed the button
  // APPEARED and never that it opened.
  const somaticOpen =
    overlay?.type === "somatic"
      ? data.somatic.find((s) => s.practiceId === overlay.practiceId) ??
        data.mindBodyReads.find((r) => r.practice?.practiceId === overlay.practiceId)?.practice ??
        null
      : null;

  // Resolved by practiceId like somatic, and for the same reason: a plan can
  // carry more than one session (a morning mobility set and an evening strength
  // set), so the overlay must open the one that was tapped.
  const exerciseOpen =
    overlay?.type === "exercise"
      ? data.exerciseSessions.find((s) => s.practiceId === overlay.practiceId) ?? null
      : null;

  const dailyRemedies = useMemo(
    () => data.remedies.filter((r) => r.assigned && r.daily),
    [data.remedies],
  );
  // The daily energy tap counts as a leaf like everything else — it is the one
  // item EVERY client has (a zero-supplement guided client still grows her tree
  // with a single ten-second tap), and it is what makes "log today" a
  // one-action habit rather than a checklist-only one.
  const feelToday = feel[todayIso()] != null;
  // The ring counts what is due EVERY day (day-plan.ts): standing rules,
  // weekly items and as-needed supplements are not owed by any one day. The
  // old sum counted all of them, so a day could not be completed — one
  // client's best days read about a third.
  const dayBands = useMemo(
    () => buildDay({ meals: data.meals, supplements: data.supplements, remedies: data.remedies, practices: data.practices }),
    [data.meals, data.supplements, data.remedies, data.practices],
  );
  const dayCount = dayTotals(dayBands, logged, practicesDone);
  const dailyTotal = dayCount.total + 1;
  const dailyDone = dayCount.done + (feelToday ? 1 : 0);

  // Send today's checklist to the coach. These ticks are the richest adherence
  // signal the app has — per supplement, per practice, every day — and they
  // used to live in localStorage and die there, so the coach could not tell
  // whether a client was actually taking what was prescribed.
  //
  // The whole checklist goes each time, ticked AND unticked, with the names as
  // she saw them: plans change and practice ids are positional, so a row read
  // three weeks later has to carry its own denominator. Server upserts by date.
  const ticksBaselineRef = useRef(false);
  useEffect(() => {
    if (!hydrated) return;
    // Items that are not owed every day (weekly practices, once-a-week
    // supplements) are reported only on the days they ARE done — sent unticked
    // every day, they would read as six skipped days a week in the coach's
    // adherence view.
    const owed = (done: boolean, everyDay: boolean) => everyDay || done;
    const items: TickItem[] = [
      ...data.supplements.filter((s) => !s.asNeeded && owed(!!logged[s.id], !s.notDaily)).map((s) => ({
        kind: "supplement" as const,
        id: s.id,
        name: s.name,
        done: !!logged[s.id],
        at: logged[s.id] ?? null,
      })),
      ...dailyRemedies.map((r) => ({
        kind: "remedy" as const,
        id: "rx-" + r.slug,
        name: r.name,
        done: !!logged["rx-" + r.slug],
        at: logged["rx-" + r.slug] ?? null,
      })),
      // Only practices due today — a weekly one on a day it was not due would
      // read as "skipped" in the coach's adherence view.
      ...data.practices
        .filter((p) => p.dueToday !== false && owed(!!practicesDone[p.id], p.kind !== "weekly"))
        .map((p) => ({
        kind: "practice" as const,
        id: p.id,
        name: p.name,
        done: !!practicesDone[p.id],
        at: practicesDone[p.id] ? practiceAt[p.id] ?? null : null,
      })),
      // Meals are ticked only in the new front. Today's app has no meal tick,
      // so sending its meals would report every one as "not done" each day.
      ...(shell === "sq" ? mealTickItems(data.meals, logged) : []),
    ];
    // First pass after hydration is the state restored from this phone. Send it
    // only if something is already ticked — that's a day whose ticks may never
    // have reached the server (she ticked, then closed the app before the
    // debounce fired). An untouched restore has nothing to say.
    if (!ticksBaselineRef.current) {
      ticksBaselineRef.current = true;
      if (!items.some((i) => i.done)) return;
    }
    queueTicks({
      token: data.token,
      date: todayIso(),
      planSlug: data.planSlug,
      week: data.client.week,
      items,
    });
  }, [
    hydrated,
    logged,
    practicesDone,
    practiceAt,
    shell,
    data.meals,
    dailyRemedies,
    data.supplements,
    data.practices,
    data.token,
    data.planSlug,
    data.client.week,
  ]);

  // Record today as a "logged day" once anything is logged today. This rolling
  // history survives the midnight reset (unlike `logged`), so the streak persists.
  useEffect(() => {
    if (!hydrated || dailyDone <= 0) return;
    const t = todayIso();
    setLoggedDays((prev) => (prev.includes(t) ? prev : [...prev, t].slice(-120)));
  }, [hydrated, dailyDone]);

  // Consecutive-day logging streak → feeds the growing tree's birds/chicks.
  const streak = computeStreak(loggedDays);

  // Milestones → blossoms (each symptom-score improvement) + fruit (each
  // completed weekly check-in). Both add to the tree on top of its stage.
  const msqWins = useMemo(() => {
    const e = data.msqEntries ?? [];
    let n = 0;
    for (let i = 1; i < e.length; i++) if (e[i].total < e[i - 1].total) n++;
    return n;
  }, [data.msqEntries]);
  const checkinCount = useMemo(
    () => (data.journey ?? []).filter((j) => j.kind === "checkin").length,
    [data.journey]
  );

  // Log-complete celebration — fires once when today's log first hits 100%.
  const [celebrating, setCelebrating] = useState(false);
  const prevCompleteRef = useRef<boolean | null>(null);
  const celebTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!hydrated) return;
    const complete = dailyTotal > 0 && dailyDone >= dailyTotal;
    // First pass after hydration records the baseline only — never celebrate a
    // day that was already complete when the app opened.
    if (prevCompleteRef.current === null) {
      prevCompleteRef.current = complete;
      return;
    }
    if (complete && !prevCompleteRef.current) {
      setCelebrating(true);
      if (celebTimer.current) clearTimeout(celebTimer.current);
      celebTimer.current = setTimeout(() => setCelebrating(false), 3200);
    }
    prevCompleteRef.current = complete;
  }, [hydrated, dailyDone, dailyTotal]);
  useEffect(() => () => { if (celebTimer.current) clearTimeout(celebTimer.current); }, []);

  // "While you were away" — once per open, if the tree advanced a week since the
  // last visit, greet the client with the growth. Then record this visit.
  const revealDoneRef = useRef(false);
  useEffect(() => {
    if (!hydrated || revealDoneRef.current) return;
    revealDoneRef.current = true;
    const cur = data.client.week;
    if (isGrowingTreeEnabled(data.clientId) && lastSeenWeek != null && cur > lastSeenWeek) {
      setWelcomeBack({ toWeek: cur });
    }
    setLastSeenWeek(cur);
    setLastSeenDay(todayIso());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  const submitted = submittedWeek >= data.client.week;
  const goCheckin = () => {
    if (data.tier === "guided") {
      // No weekly check-in on the guided tier — nobody would read it. The
      // Coach tab explains what IS included and where the 1:1 path starts.
      setTab("coach");
      scrollTop();
      return;
    }
    setInCheckin(true);
    scrollTop();
  };

  // ── Getting-Started tour ────────────────────────────────────────────
  // Auto-opens ONCE for new users (first two weeks, plan mode only — not
  // discovery/onboarding/setup-hold/endgame). The seen flag is per-client
  // localStorage so a re-install shows it again — harmless for a new client,
  // NOT harmless for a returning one: the gate below also requires
  // `!client.continued`, because week 1 of phase 3 is still "week ≤ 2" and a
  // twelve-week client who reinstalls the app was being greeted with
  // "Welcome, Nidhi — everything we've mapped out lives here". Caught in the
  // sandbox on a fresh browser profile, which is exactly what a reinstall is.
  const TOUR_KEY = `ochre.tour.seen.${data.clientId}`;
  const [tourOpen, setTourOpen] = useState(false);
  const tourAutoRef = useRef(false);
  const closeTour = () => {
    setTourOpen(false);
    try {
      localStorage.setItem(TOUR_KEY, new Date().toISOString());
    } catch {
      /* private mode — tour just re-offers next open */
    }
  };

  // Plan hasn't started yet (coach set a future start date) — show the
  // pre-start "on hold" screen for every plan-content tab. Coach + Labs
  // stay reachable so the client can still message / view past results.
  const onHold = data.client.notStarted;
  // With a committed future Day-1, show the plan FROZEN at its Day-1 state (a
  // live preview) instead of a countdown — client-app clamps the effective
  // date to the start date so every screen renders exactly as it will on the
  // start morning, then advances daily once the plan begins. With NO date set
  // yet, keep the "being set up" hold screen (nothing to preview).
  const previewing = onHold && data.client.startsInDays > 0;
  const setupHold = isPlanSetupHold(data.client);

  // REVIEW opens REVIEW_LEAD_DAYS (14, or 7 for short plans) BEFORE the
  // effective recheck, so the Continue/Maintain decision gets made before the
  // protocol lapses. Through that lead-in the client is still mid-protocol —
  // Today must stay her daily home (supplements, meals, streak); the
  // EndgameBanner carries the decision prompt instead. The graduation report
  // takes the Today tab only once the recheck is actually reached, which is
  // exactly what `endgame.approaching` distinguishes.
  const graduationTakeover = data.mode === "REVIEW" && !data.endgame?.approaching;

  // Consult-tier (no published plan): a read-only Summary + Lab Vault, with
  // Plan/Progress locked and the Coach tab as an upgrade CTA. Resolved upstream
  // in client-app.ts; package clients are never "discovery".
  // Both pre-plan tiers render through the discovery surface: "discovery" (paid
  // the consult, deciding) and "enrolled" (signed up, plan not written yet).
  // They differ only in copy + the upgrade CTA, which UpgradeCta suppresses for
  // enrolled — everything structural (onboarding stepper, Lab Vault, locked
  // Plan/Progress tabs, lab ordering + payment) is identical.
  const discovery = data.tier === "discovery" || data.tier === "enrolled";
  // Guided tier (self-serve subscriber): package rendering for everything
  // plan-shaped, but NO live-coach surfaces — no chat, no check-in review,
  // no labs. Coach + Labs tabs swap to guided screens; check-in routes to
  // the Coach tab, which explains the 1:1 boundary honestly.
  const guided = data.tier === "guided";
  // A course-only buyer (Calm Gut): the app is the course — its own Today,
  // Sessions, Progress and Help, the Ochre wordmark, no plan surfaces.
  const courseOnly = !!data.course?.only;
  const openCoursePlayer = (trackId: string) => setOverlay({ type: "course-player", trackId });
  // Pre-call onboarding: a discovery client whose labs aren't in / call isn't
  // done yet. The whole app is the guided onboarding flow (no tabs) — the
  // Starting Map + upgrade countdown stay hidden until post_call.
  const onboarding = discovery && data.discoveryStage != null && data.discoveryStage !== "post_call";

  // Auto-open the Getting-Started tour once, after hydration, for new
  // plan-mode clients only. Effect lives BELOW the gating consts it reads.
  useEffect(() => {
    if (!hydrated || tourAutoRef.current) return;
    tourAutoRef.current = true;
    try {
      if (localStorage.getItem(TOUR_KEY)) return;
    } catch {
      return; // storage unavailable — never auto-loop the tour
    }
    const normalMode = data.mode !== "REVIEW" && data.mode !== "MAINTENANCE" && data.mode !== "LIBRARY";
    if (
      !discovery &&
      !guided && // the tour narrates meals + supplements — package copy; guided gets none
      !onboarding &&
      !setupHold &&
      normalMode &&
      !data.client.continued &&
      data.client.week <= 2
    ) {
      setTourOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  // ── Which front? The ONE branch (`shell` is decided at the top) ──────────
  // The new Sequoya shell renders only for a client switched on with
  // `app_shell: v2` who is in programme (ACTIVE, package tier, plan not on
  // setup hold). Everyone else falls through to today's app below, untouched.
  // It sits here, after every hook, on purpose: the new front is handed the
  // SAME on-device store and tick state this component owns (and keeps the
  // tick sync to the coach, the timezone fix and the push refresh running),
  // so both fronts read and write the same data and switching back loses
  // nothing.
  if (shell === "sq") {
    const sq = (
      <OchreContext.Provider value={data}>
        <SqApp
          data={data}
          state={{
            hydrated,
            logged,
            practicesDone,
            practiceAt,
            toggleTick: toggleSupp,
            togglePractice,
            checkinSentWeek: submittedWeek,
            markCheckinSent: () => setSubmittedWeek(data.client.week),
            textLarge,
            setTextLarge: changeTextLarge,
          }}
        />
      </OchreContext.Provider>
    );
    // A course the coach gave this client (client.yaml#courses) plays
    // through the same provider a course buyer's app uses.
    return data.course ? (
      <CourseProvider course={data.course} token={data.token} clientId={data.clientId}>
        {sq}
      </CourseProvider>
    ) : (
      sq
    );
  }

  let screen: React.ReactNode = null;
  if (courseOnly) {
    if (tab === "labs") screen = <CourseSessionsScreen openPlayer={openCoursePlayer} openBreathe={() => setOverlay({ type: "course-breathe" })} />;
    else if (tab === "progress") screen = <CourseProgressScreen openScore={() => setOverlay({ type: "course-score" })} />;
    else if (tab === "coach") screen = <CourseHelpScreen openRefund={() => setOverlay({ type: "course-refund" })} />;
    else
      screen = (
        <CourseTodayScreen
          openPlayer={openCoursePlayer}
          openLog={() => setOverlay({ type: "course-log" })}
          openScore={() => setOverlay({ type: "course-score" })}
          openBreathe={() => setOverlay({ type: "course-breathe" })}
          goTab={go}
        />
      );
  } else if (onboarding) {
    screen = <DiscoveryOnboardingScreen />;
  } else if (discovery) {
    if (tab === "plan") screen = <DiscoveryLockedScreen feature="plan" />;
    else if (tab === "progress") screen = <DiscoveryLockedScreen feature="progress" />;
    else if (tab === "labs") screen = <LabsScreen />;
    else if (tab === "coach") screen = <DiscoveryCoachScreen />;
    else screen = <DiscoverySummaryScreen />; // the "today" slot → Starting Map
  } else if (guided && tab === "coach") {
    screen = <GuidedCoachScreen />;
  } else if (setupHold && tab !== "coach" && tab !== "labs") {
    screen = <PlanHoldScreen goCoach={() => go("coach")} openOrder={openOrder} />;
  } else if (inCheckin) {
    screen = (
      <CheckinScreen
        submitted={submitted}
        onSubmit={() => {
          setSubmittedWeek(data.client.week);
          scrollTop();
        }}
        onClose={() => {
          setInCheckin(false);
          setTab("progress");
          scrollTop();
        }}
      />
    );
  } else if (graduationTakeover && tab === "today") {
    // Recheck reached — the home becomes the graduation report (real progress
    // deltas + the Continue/Maintain decision). Other tabs stay normal. Before
    // the recheck (the 14-day lead-in) Today stays the protocol home and the
    // banner does the asking — see `graduationTakeover`.
    screen = <GraduationReport onContinue={() => go("coach")} onMaintain={() => setMaintOpen(true)} />;
  } else if (data.mode === "MAINTENANCE" && tab === "today") {
    // Hands-free maintenance — the home surfaces the month's card + back-on-track;
    // menus / recipes / tracking stay open via the other tabs.
    screen = (
      <MaintenanceHome goTab={go} onRenew={() => setMaintOpen(true)}>
        {/* No meals: the maintenance menu is a seasonal SAMPLE, not a daily
            plan (coach decision 2026-10-23). It stays in the menu section. */}
        <TodayDaySections
          withMeals={false}
          logged={logged}
          practicesDone={practicesDone}
          onToggleSupp={toggleSupp}
          onTogglePractice={togglePractice}
          onMarkDone={markDone}
          openMeal={openMeal}
          openRemedy={openRemedy}
          openBreath={openBreath}
          openSomatic={openSomatic}
          openExercise={openExercise}
        />
      </MaintenanceHome>
    );
  } else if (data.mode === "LIBRARY" && tab === "today") {
    // Programme complete with no continuation — the home becomes the frozen
    // library floor. Plan / Progress / Labs / Coach stay reachable as-is.
    screen = <LibraryFloorScreen goCoach={() => go("coach")} goTab={go} />;
  } else if (tab === "today") {
    screen = (
      <>
        {!guided && (
          <ChatAnnounce
            firstName={data.coach.name.split(" ")[0]}
            hasChatted={hasChatted}
            onOpen={() => go("coach")}
          />
        )}
      <TodayScreen
        logged={logged}
        practicesDone={practicesDone}
        onToggleSupp={toggleSupp}
        onMarkDone={markDone}
        dailyDone={dailyDone}
        dailyTotal={dailyTotal}
        streak={streak}
        bonusBlossoms={msqWins}
        bonusFruit={checkinCount}
        openMeal={openMeal}
        openRemedy={openRemedy}
        goTab={go}
        goCheckin={goCheckin}
        goCoach={() => go("coach")}
        openBreath={openBreath}
        openEft={openEft}
        openSleep={openSleep}
        openSomatic={openSomatic}
        openExercise={openExercise}
        onTogglePractice={togglePractice}
        openGrocery={openGrocery}
        feelToday={feelToday}
        onLogFeeling={() => setFeelSheet(true)}
        openLabs={openLabs}
      />
      </>
    );
  } else if (tab === "plan") {
    screen = (
      <PlanScreen
        openDoc={openDoc}
        openRemedy={openRemedy}
        openGrocery={openGrocery}
        openOrder={openOrder}
        openPortions={openPortions}
      />
    );
  } else if (tab === "progress") {
    screen = (
      <ProgressScreen goCheckin={goCheckin} feel={feel} onLogFeeling={() => setFeelSheet(true)} moves={moves} onLogMove={() => setMoveSheet(true)} openMsq={openMsq} dailyDone={dailyDone} dailyTotal={dailyTotal} streak={streak} bonusBlossoms={msqWins} bonusFruit={checkinCount} />
    );
  } else if (tab === "labs") {
    // The slot is Practices for every non-discovery tier (2026-08-05 audit) —
    // guided included, whose old screen was a "no lab work needed" stub. The
    // vault + order flow moved to the labs overlay (Account / Today tile).
    screen = (
      <PracticesScreen
        openBreath={openBreath}
        openEft={openEft}
        openSleep={openSleep}
        openSomatic={openSomatic}
        openExercise={openExercise}
      />
    );
  } else if (tab === "coach") {
    screen = (
      <CoachScreen
        coachAlert={!submitted && !onHold}
        openTour={() => setTourOpen(true)}
        pushSilent={pushSilent}
      />
    );
  }

  const body = (
    <OchreContext.Provider value={data}>
      {/* The Sequoya palette (ash / charcoal / fireweed, Fraunces + Instrument
          Sans) for every client since 2026-10-22 — it began as the guided
          tier's theme and is now the app's look. Colours and type only: the
          wordmark still follows the tier (ochre-ui Header), so no client sees
          the Sequoya NAME before its launch. */}
      <div className="ochre-app sequoya">
        <SequoyaFonts />
        <div className={"app" + (textLarge ? " text-lg" : "")}>
          <Header alert={!courseOnly && !submitted && !onHold} onAccount={() => setOverlay({ type: "account" })} />
          {showPlanUpdatedBanner && (
            <div
              style={{
                background: "var(--sage, #7c9070)",
                color: "#fff",
                fontSize: 13,
                lineHeight: 1.5,
                padding: "10px 14px",
                display: "flex",
                alignItems: "flex-start",
                gap: 10,
              }}
            >
              <span style={{ flex: 1 }}>
                <strong>Plan updated</strong>
                {data.planUpdatedAt
                  ? ` · ${new Date(data.planUpdatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`
                  : ""}
                {data.clientUpdateNote ? ` — ${data.clientUpdateNote}` : ""}
              </span>
              <button
                onClick={dismissPlanUpdate}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "#fff",
                  fontSize: 18,
                  lineHeight: 1,
                  padding: "0 2px",
                  cursor: "pointer",
                  flexShrink: 0,
                  opacity: 0.85,
                }}
                aria-label="Dismiss"
              >
                ×
              </button>
            </div>
          )}
          {welcomeBack && !courseOnly && (
            <div className="ot-welcome-back">
              <span style={{ flex: 1 }}>
                🌿 <strong>Welcome back{data.client.firstName ? `, ${data.client.firstName}` : ""}.</strong> While you were away, your tree grew — you&rsquo;re in Week {welcomeBack.toWeek} now.
              </span>
              <button className="ot-wb-see" onClick={() => { setWelcomeBack(null); go("progress"); }}>See it</button>
              <button className="ot-wb-x" onClick={() => setWelcomeBack(null)} aria-label="Dismiss">×</button>
            </div>
          )}
          {previewing && (
            <div
              style={{
                margin: "8px 12px 0",
                padding: "9px 13px",
                borderRadius: 12,
                background: "rgba(45,90,61,0.10)",
                border: "1px solid rgba(45,90,61,0.22)",
                color: "var(--forest, #2d5a3d)",
                fontSize: 12.5,
                lineHeight: 1.4,
                textAlign: "center",
              }}
            >
              ✦ Preview — this is your plan, ready for <strong>{data.client.startDateLabel}</strong>. It goes
              live and starts moving on its own that day.
            </div>
          )}
          {!courseOnly && !inCheckin && !((graduationTakeover || data.mode === "MAINTENANCE") && tab === "today") && <EndgameBanner goCoach={() => go("coach")} onRenew={() => setMaintOpen(true)} />}
          {!courseOnly && !inCheckin && !onboarding && !discovery && tab === "today" && <FeedbackBanner onOpen={openFeedback} />}
          <main className="screen-scroll" key={onboarding ? "onboarding" : inCheckin ? "checkin" : tab}>
            {screen}
          </main>
          {!onboarding && (
            <BottomNav active={inCheckin ? "" : tab} onChange={go} coachAlert={!guided && !submitted && !onHold} coachUnread={guided ? 0 : coachUnread} discovery={discovery} course={courseOnly} />
          )}

          {courseOnly && !overlay && <CourseNowPlaying onOpen={openCoursePlayer} />}

          {!booting && <InstallPrompt />}

          {overlay && (
            <div className="overlay show">
              {overlay.type === "meal" && <MealOverlay slot={overlay.slot} onClose={closeOverlay} />}
              {overlay.type === "doc" && <DocOverlay doc={overlay.doc} onClose={closeOverlay} />}
              {overlay.type === "remedy" && <RemedyOverlay remedy={overlay.remedy} onClose={closeOverlay} />}
              {overlay.type === "breath" && data.breathwork && <BreathOverlay bw={data.breathwork} onClose={closeOverlay} />}
              {overlay.type === "eft" && data.eft && <EftOverlay eft={data.eft} onClose={closeOverlay} />}
              {overlay.type === "sleep" && data.sleep && <SleepOverlay sleep={data.sleep} onClose={closeOverlay} />}
              {overlay.type === "somatic" && somaticOpen && <SomaticOverlay somatic={somaticOpen} onClose={closeOverlay} />}
              {overlay.type === "exercise" && exerciseOpen && (
                <ExerciseOverlay session={exerciseOpen} token={data.token} onClose={closeOverlay} />
              )}
              {overlay.type === "grocery" && <GroceryOverlay onClose={closeOverlay} />}
              {overlay.type === "msq" && <MsqOverlay onClose={closeOverlay} />}
              {overlay.type === "feedback" && <FeedbackOverlay onClose={closeOverlay} />}
              {overlay.type === "order" && <OrderOverlay onClose={closeOverlay} />}
              {overlay.type === "portions" && <PortionsOverlay onClose={closeOverlay} />}
              {overlay.type === "account" && courseOnly && (
                <CourseAccountOverlay
                  name={data.account.name}
                  contact={data.account.contact}
                  textLarge={textLarge}
                  onTextLarge={changeTextLarge}
                  onClose={closeOverlay}
                  goHelp={() => {
                    closeOverlay();
                    go("coach");
                  }}
                />
              )}
              {overlay.type === "account" && !courseOnly && (
                <AccountOverlay
                  onClose={closeOverlay}
                  textLarge={textLarge}
                  onTextLarge={changeTextLarge}
                  openLabs={openLabs}
                />
              )}
              {overlay.type === "labs" && <LabsOverlay onClose={closeOverlay} />}
              {overlay.type === "course-player" && data.course && (
                <CoursePlayerOverlay trackId={overlay.trackId} onClose={closeOverlay} onOpenTrack={openCoursePlayer} />
              )}
              {overlay.type === "course-log" && data.course && <CourseLogOverlay onClose={closeOverlay} />}
              {overlay.type === "course-score" && data.course && <CourseScoreOverlay onClose={closeOverlay} />}
              {overlay.type === "course-refund" && data.course && <CourseRefundOverlay onClose={closeOverlay} />}
              {overlay.type === "course-breathe" && data.course && <CourseBreatheOverlay onClose={closeOverlay} />}
            </div>
          )}

          {maintOpen && <MaintenanceCheckout onClose={() => setMaintOpen(false)} />}

          {tourOpen && !booting && <TourOverlay onClose={closeTour} />}

          <DailyFeelingSheet show={feelSheet} onClose={() => setFeelSheet(false)} onSave={logFeeling} />
          <MoveSheet show={moveSheet} onClose={() => setMoveSheet(false)} onSave={addMove} />

          {celebrating && (
            <div className="ot-celebrate" role="status" aria-live="polite">
              {["🍃", "🌿", "🍃", "🌿", "🍃", "🌿"].map((lf, i) => (
                <span key={i} className="ot-celebrate-leaf" style={{ left: `${8 + i * 15}%`, animationDelay: `${i * 0.18}s` }}>
                  {lf}
                </span>
              ))}
              <div className="ot-celebrate-card">
                <div className="ot-celebrate-emoji">🌿</div>
                <div className="ot-celebrate-title">Your tree grew today</div>
                <div className="ot-celebrate-sub">Everything logged — lovely work.</div>
              </div>
            </div>
          )}

          {booting && (
            <div className={"token-screen" + (fading ? " fade-out" : "")}>
              <span className="big-mark">{courseOnly ? <SequoyaRingMark size={64} /> : <Mark size={64} />}</span>
              <div className={"t" + (courseOnly ? " cg-wordmark" : "")}>The Ochre Tree</div>
              <div className="spinner" />
              <div className="s">{courseOnly ? "Opening your course…" : "Opening your plan…"}</div>
            </div>
          )}
        </div>
      </div>
    </OchreContext.Provider>
  );
  return data.course ? (
    <CourseProvider course={data.course} token={data.token} clientId={data.clientId}>
      {body}
    </CourseProvider>
  ) : (
    body
  );
}

/** Friendly error state for invalid / expired links. */
export function OchreAppError() {
  return (
    <div className="ochre-app sequoya">
      <SequoyaFonts />
      <div className="app">
        <div className="token-screen" style={{ position: "relative", height: "100dvh" }}>
          <span className="big-mark">
            <Mark size={64} />
          </span>
          <div className="t">The Ochre Tree</div>
          <div className="s" style={{ maxWidth: 260, textAlign: "center", lineHeight: 1.6 }}>
            This link isn’t active any more. Message us on WhatsApp and we’ll send you a fresh one.
          </div>
          <a
            className="wa-btn"
            style={{ width: "auto", padding: "13px 22px", marginTop: 8 }}
            href="https://wa.me/918976563971?text=Hi%2C%20my%20app%20link%20isn%27t%20working%20%E2%80%94%20could%20you%20send%20me%20a%20fresh%20one%3F"
          >
            <Icon name="whatsapp" size={18} /> Message us
          </a>
        </div>
      </div>
    </div>
  );
}
