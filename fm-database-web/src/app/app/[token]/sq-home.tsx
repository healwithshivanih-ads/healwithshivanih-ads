"use client";

/**
 * Home — the new front's Today tab.
 *
 * One card says what is next. Done moves it on; Undo takes back that one
 * action. A supplement taken with a meal is its own tap. Everything else is
 * a line away: "Later today", "Your whole day", and one "This week" line.
 *
 * This file only draws. What is next, what is later and how the day is
 * counted are decided in sq-day.ts.
 */

import { macroLine } from "@/lib/fmdb/meal-macros";
import { useState, type ReactNode } from "react";
import type { ClientAppData } from "@/lib/fmdb/client-app";
import {
  anytimeMoments,
  dayCount,
  greeting,
  isTicked,
  laterSummary,
  showReturnCard,
  showStartCard,
  thisWeekLine,
  tickedAt,
  upcomingMoments,
  type SqKind,
  type SqMoment,
  type SqTicks,
  type SqWith,
} from "./sq-day";
import { SqAskBox } from "./sq-ask-ui";
import { SqDiaryCard, type SqDiaryState } from "./sq-diary";
import { SqBpCard, type SqBpState } from "./sq-bp";
import { SqQuestionnaireCard, type SqQuestionnaireState } from "./sq-questionnaire";
import { SqStartCard } from "./sq-start";
import { leftWords, lowRows, travellingNow, tripDates } from "./sq-everything";
import { SqIcon, type SqSheet } from "./sq-ui";

export interface SqHomeProps {
  data: ClientAppData;
  moments: SqMoment[];
  ticks: SqTicks;
  /** true once the phone's own ticks and clock are known */
  ready: boolean;
  /** the tappable questions under the day, and what a tap does */
  chips: string[];
  onAsk: (q: string) => void;
  /** the device's hour (null before the page is live) */
  hour: number | null;
  /** where the phone's clock puts her in the day (sq-day.ts rankFloorAt) */
  nowRank: number;
  /** the last week whose check-in was sent from this phone */
  checkinSentWeek: number;
  /** Maintenance (sq-maint.tsx): the line in place of "week N of M", the
   *  cards at the top (renewal, grace) and the rows above the ask box. The
   *  weekly check-in line is not shown; the monthly one sits in `maintRows`. */
  maint?: { line: string; top: ReactNode; rows: ReactNode };
  /** "track every item": ticks and the count show on Home */
  track: boolean;
  /** the moment ticked most recently with Done, for the Undo line */
  lastId: string | null;
  onDone: (m: SqMoment) => void;
  onUndo: (m: SqMoment) => void;
  onToggle: (id: string, kind: SqKind) => void;
  open: (s: SqSheet) => void;
  /** the food diary, while the coach has one running (sq-diary.tsx) */
  diary?: SqDiaryState;
  /** blood pressure, while the coach has asked for readings (sq-bp.tsx) */
  bp?: SqBpState;
  /** a questionnaire the coach asked for (sq-questionnaire.tsx) */
  questionnaire?: SqQuestionnaireState;
  /** the day row and tomorrow's prep line, drawn under the greeting */
  dayRow?: ReactNode;
  /** the return card has been put away today */
  returnDismissed: boolean;
  onDismissReturn: () => void;
}

/** A supplement taken with a meal: its own tap, on the card or under "ticked". */
function Pill({ w, on, quiet, onToggle }: { w: SqWith; on: boolean; quiet?: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={"sq-pill" + (quiet ? " sq-pill-quiet" : "")} aria-pressed={on} onClick={onToggle}>
      {on && <SqIcon name="check" />}
      {w.name}
    </button>
  );
}

function Hero({ m, p }: { m: SqMoment; p: SqHomeProps }) {
  const [showHow, setShowHow] = useState(false);
  const extra = m.slot ? p.data.mealExtra[m.slot] : undefined;
  const heroMacros = m.slot ? p.data.meals.find((x) => x.slot === m.slot)?.macros : undefined;
  const hasRecipe = !!extra && (extra.recipe.length > 0 || extra.ingredients.length > 0);
  const hasSwaps = (extra?.swaps ?? []).length > 0;
  return (
    <section className="sq-hero" aria-label="Next">
      <div className="sq-eyebrow">
        Next · {m.part}
        {m.time && m.time !== m.part ? ` · ${m.time}` : ""}
      </div>
      <div className="sq-hero-row">
        <div>
          <h2>{m.title}</h2>
          {m.sub && <p className="sq-hero-sub">{m.sub}</p>}
          {heroMacros && <p className="sq-macros">{macroLine(heroMacros)}</p>}
        </div>
        {/* A photograph of the dish, decorative: the title already names it. */}
        {extra?.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- recipe photos are remote catalogue URLs, not local assets
          <img className="sq-hphoto" src={extra.imageUrl} alt="" />
        )}
      </div>
      {m.with.length > 0 && (
        <div className="sq-with">
          <span className="sq-with-lbl">Take with it</span>
          {m.with.map((w) => (
            <Pill key={w.id} w={w} on={isTicked(w.id, "supp", p.ticks)} onToggle={() => p.onToggle(w.id, "supp")} />
          ))}
        </div>
      )}
      {m.how && showHow && <p className="sq-how">{m.how}</p>}
      <div className="sq-hero-actions">
        {(hasRecipe || hasSwaps) && m.slot && (
          <button type="button" className="sq-btn sq-btn-primary" onClick={() => p.open({ k: "recipe", slot: m.slot! })}>
            {hasRecipe ? "See recipe" : "Swap this meal"}
          </button>
        )}
        <button type="button" className={"sq-btn " + (hasRecipe || hasSwaps ? "sq-btn-ghost" : "sq-btn-primary")} onClick={() => p.onDone(m)}>
          <SqIcon name="check" /> Done
        </button>
        {m.how && (
          <button type="button" className="sq-btn sq-btn-ghost" aria-expanded={showHow} onClick={() => setShowHow((v) => !v)}>
            {showHow ? "Hide how" : "How to do it"}
          </button>
        )}
      </div>
    </section>
  );
}

/** A row of "Later today". Tickable only when she has asked to track every item. */
function LaterRow({ m, p }: { m: SqMoment; p: SqHomeProps }) {
  // The narrow first column takes a clock time ("1:00 pm"). A plan's time hint
  // can also be a phrase ("Finish by 7–8 pm"); that reads better as the part
  // of the day here, and the phrase is still on the card when it is next.
  const clock = /^\d/.test(m.time) && m.time.length <= 9;
  const when = m.band === "anytime" ? "Any time" : clock ? m.time : m.part;
  const line = m.with.length > 0 ? `Take with it: ${m.with.map((w) => w.name).join(", ")}` : m.sub;
  const inner = (
    <>
      <time>{when}</time>
      <span className="sq-tl-body">
        <b>{m.title}</b>
        {line && <span>{line}</span>}
      </span>
    </>
  );
  // A meal opens its recipe, the same as the Next card's button does.
  const openRecipe = m.slot ? () => p.open({ k: "recipe", slot: m.slot! }) : null;
  if (!p.track) {
    if (!openRecipe) return <div className="sq-tl-row">{inner}</div>;
    return (
      <button type="button" className="sq-tl-row" onClick={openRecipe} aria-label={`${m.title}: open the recipe`}>
        {inner}
        <SqIcon name="chev" />
      </button>
    );
  }
  if (openRecipe) {
    const on = isTicked(m.id, m.kind, p.ticks);
    return (
      <div className="sq-tl-row sq-tl-split">
        <button type="button" className="sq-tl-open" onClick={openRecipe} aria-label={`${m.title}: open the recipe`}>
          {inner}
        </button>
        <button
          type="button"
          className="sq-tick"
          aria-pressed={on}
          aria-label={on ? `Untick ${m.title}` : `Tick ${m.title}`}
          onClick={() => p.onToggle(m.id, m.kind)}
        >
          <SqIcon name="check" />
        </button>
      </div>
    );
  }
  return (
    <button
      type="button"
      className="sq-tl-row sq-tl-tick"
      aria-pressed={isTicked(m.id, m.kind, p.ticks)}
      onClick={() => p.onToggle(m.id, m.kind)}
    >
      {inner}
      <span className="sq-tick">
        <SqIcon name="check" />
      </span>
    </button>
  );
}

export function SqHome(p: SqHomeProps) {
  const { data, moments, ticks } = p;
  const [laterOpen, setLaterOpen] = useState(false);
  const sq = data.sq ?? null;
  const firstDay = showStartCard(data.client.notStarted, sq?.planDay ?? 0);

  const greet = (
    <div className="sq-greet">
      <h1>
        {/* The hour is the phone's, so it is known only after the page is live. */}
        {p.hour === null ? "Hello" : greeting(p.hour)}
        {data.client.firstName ? <>, {data.client.firstName}</> : null}
      </h1>
      <p>
        {data.today.dow} {data.today.dateLabel} · {p.maint ? p.maint.line.replace(/^M/, "m") : `week ${data.client.week} of ${data.client.totalWeeks}`}
      </p>
    </div>
  );
  const head = (
    <>
      {greet}
      {p.dayRow}
    </>
  );

  // Until the phone's own ticks and clock are known, "next" cannot be known
  // either. Showing a card and then swapping it would be worse than a beat of
  // nothing.
  if (!p.ready)
    return (
      <>
        {head}
        {/* A quiet stand-in while the phone finishes loading (slow internet
            can make this several seconds): never a blank Home. */}
        <div className="sq-skel" aria-hidden="true">
          <div className="sq-skel-b sq-skel-hero" />
          <div className="sq-skel-b" />
          <div className="sq-skel-b" />
        </div>
        <p className="sq-skel-note" role="status">
          Getting your day ready…
          <span className="sq-skel-slow"> Slow internet can make this take a little longer.</span>
        </p>
      </>
    );

  const upcoming = upcomingMoments(moments, ticks, p.nowRank);
  const next = upcoming[0] ?? null;
  const later = [...upcoming.slice(1), ...anytimeMoments(moments, ticks)];
  const count = dayCount(moments, ticks);
  const last = p.lastId ? moments.find((m) => m.id === p.lastId) ?? null : null;
  const lastAt = last ? tickedAt(last.id, last.kind, ticks) : null;
  const week = p.maint ? null : thisWeekLine({
    week: data.client.week,
    firstDay,
    checkinSent: p.checkinSentWeek >= data.client.week,
  });

  return (
    <>
      {head}
      {p.maint?.top}

      {/* first on the screen: the reminder opens here, and it is one minute */}
      {p.ready && p.bp?.tracking && (
        <SqBpCard
          bp={p.bp}
          token={p.data.token}
          today={new Date().toLocaleDateString("en-CA")}
          hour={new Date().getHours()}
          onRemind={() => p.open({ k: "remind" })}
        />
      )}

      {p.questionnaire && <SqQuestionnaireCard q={p.questionnaire} onOpen={() => p.open({ k: "questionnaire" })} />}

      {showReturnCard(sq?.daysSinceLastOpen) && !p.returnDismissed && (
        <section className="sq-card sq-welcome">
          <h3>Good to see you again</h3>
          <p>Your plan is right where you left it. Today is all that matters.</p>
          <button type="button" className="sq-btn sq-btn-solid sq-btn-small" onClick={p.onDismissReturn}>
            Carry on
          </button>
        </section>
      )}

      {firstDay && <SqStartCard onOpen={() => p.open({ k: "start" })} />}

      {p.ready && travellingNow(p.data, new Date().toLocaleDateString("en-CA")) && p.data.travel && (
        <button type="button" className="sq-card sq-trip" onClick={() => p.open({ k: "trip" })}>
          <span className="sq-eyebrow">Travelling</span>
          <b>{tripDates(p.data.travel.from, p.data.travel.to)}</b>
          <small>Your coach knows. Tap for the eating-out guide or to end the trip.</small>
        </button>
      )}

      {p.ready && <SqLowCard data={p.data} onOpen={() => p.open({ k: "order" })} />}

      {p.diary?.view && <SqDiaryCard d={p.diary} onOpen={() => p.open({ k: "diary" })} />}

      {last && isTicked(last.id, last.kind, ticks) && (
        <section className="sq-soft sq-donebar" role="status">
          <div className="sq-db-row">
            <span className="sq-status">
              <SqIcon name="check" /> {last.part} ticked{lastAt ? ` · ${lastAt}` : ""}
            </span>
            <button type="button" className="sq-link" onClick={() => p.onUndo(last)}>
              Undo
            </button>
          </div>
          {last.with.length > 0 && (
            <div className="sq-with">
              <span className="sq-with-lbl">Took these with it?</span>
              {last.with.map((w) => (
                <Pill key={w.id} w={w} quiet on={isTicked(w.id, "supp", ticks)} onToggle={() => p.onToggle(w.id, "supp")} />
              ))}
            </div>
          )}
        </section>
      )}

      {moments.length === 0 ? (
        <section className="sq-soft">Your day will show here once your plan has meals, supplements or practices in it.</section>
      ) : next ? (
        // key: a new card for a new moment, so "How to do it" never stays open
        // across two different things.
        <Hero key={next.id} m={next} p={p} />
      ) : (
        <section className="sq-hero" aria-label="Today">
          <div className="sq-eyebrow">Today</div>
          <div className="sq-hero-row">
            <div>
              <h2>That&rsquo;s today. Rest well.</h2>
            </div>
          </div>
        </section>
      )}

      {moments.length > 0 && (
        <section className="sq-card">
          {later.length > 0 && (
            <button type="button" className="sq-fold" aria-expanded={laterOpen} onClick={() => setLaterOpen((v) => !v)}>
              <span>
                Later today <small>· {laterSummary(later)}</small>
              </span>
              <SqIcon name="chev" />
            </button>
          )}
          {later.length > 0 && laterOpen && (
            <div className="sq-tl">
              {later.map((m) => (
                <LaterRow key={m.id} m={m} p={p} />
              ))}
            </div>
          )}
          <button type="button" className="sq-link" onClick={() => p.open({ k: "day" })}>
            <SqIcon name="check" /> Your whole day
            {p.track ? ` · ${count.ticked} of ${count.total} ticked` : ""}
          </button>
        </section>
      )}

      {week && (
        <button
          type="button"
          className="sq-card sq-week"
          onClick={() => p.open({ k: "hosted", id: "checkin" })}
        >
          <span className="sq-badge">
            <SqIcon name="pen" />
          </span>
          <span className="sq-week-body">
            <span className="sq-eyebrow">This week</span>
            <b>{week.title}</b>
            <span className="sq-week-sub">{week.sub}</span>
          </span>
          <SqIcon name="right" />
        </button>
      )}
      {p.maint?.rows}
      {p.chips.length > 0 && <SqAskBox chips={p.chips} onAsk={p.onAsk} />}
    </>
  );
}

/** "Running low": one card for every supplement within a week of running out,
 *  from the client's own "It's arrived" tap and the pack size. Buy goes
 *  straight to the shop when there is one; the card opens the order sheet. */
function SqLowCard({ data, onOpen }: { data: ClientAppData; onOpen: () => void }) {
  const low = lowRows(data, new Date().toLocaleDateString("en-CA"));
  if (low.length === 0) return null;
  const first = low[0];
  return (
    <section className="sq-card sq-trip">
      <span className="sq-eyebrow">Running low</span>
      <b>{low.length === 1 ? first.row.name : `${first.row.name} and ${low.length - 1} more`}</b>
      <small>
        {low.length === 1 ? `${leftWords(first.st)[0].toUpperCase()}${leftWords(first.st).slice(1)}.` : `${first.row.name}: ${leftWords(first.st)}.`}{" "}
        Order now so it arrives in time.
      </small>
      <div className="sq-prow">
        {low.length === 1 && first.row.buyUrl ? (
          <a className="sq-btn sq-btn-solid sq-btn-small" href={first.row.buyUrl} target="_blank" rel="noopener noreferrer" onClick={onOpen}>
            Buy
          </a>
        ) : null}
        <button type="button" className="sq-btn sq-btn-quiet sq-btn-small" onClick={onOpen}>
          {low.length === 1 ? "Order list" : "See them"}
        </button>
      </div>
    </section>
  );
}
