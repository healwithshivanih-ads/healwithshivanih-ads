"use client";

/**
 * The sheets Home opens: Your whole day, Your record (and one earlier day),
 * and a recipe. Each returns the BODY of a sheet; the shell (sq-app.tsx)
 * draws the title bar and the close button around it.
 */

import { useState, type ReactNode } from "react";
import { swapDeltaLabel } from "@/lib/fmdb/swap-ranking";
import { gramsLine, macroLine, type MealMacros } from "@/lib/fmdb/meal-macros";
import { targetLine, type DayTargets } from "@/lib/fmdb/day-targets";
import type { AppSwap, ClientAppData, SlotRecipe } from "@/lib/fmdb/client-app";
import type { AppEatingOut } from "@/lib/fmdb/eating-out";
import {
  buildRecord,
  dayCount,
  dayLabel,
  dayRows,
  isTicked,
  mealTitle,
  mealsNotTracked,
  recordSummary,
  tickedAt,
  type SqKind,
  type SqMoment,
  type SqTicks,
} from "./sq-day";
import { SqCard, SqIcon, SqNavRow, SqTickRow, type SqSheet } from "./sq-ui";

// ── Your whole day ─────────────────────────────────────────────────────────

export function SqDaySheet({
  moments,
  ticks,
  track,
  onToggle,
  open,
  menu,
  target,
}: {
  /** the day's menu total (meal-macros.ts); absent when switched off */
  menu?: MealMacros | null;
  /** the day's target (day-targets.ts); absent when none is set */
  target?: DayTargets | null;
  moments: SqMoment[];
  ticks: SqTicks;
  track: boolean;
  onToggle: (id: string, kind: SqKind) => void;
  open: (s: SqSheet) => void;
}) {
  const count = dayCount(moments, ticks);
  return (
    <>
      <p className="sq-sub">
        {track ? `${count.ticked} of ${count.total} ticked. ` : ""}
        Each meal and each supplement has its own tick. Tap a tick again to clear it.
      </p>
      {menu && (
        <p className="sq-macros">
          {menu.complete ? "Today\u2019s menu adds up to" : "Today\u2019s menu adds up to about"}: {gramsLine(menu)}
        </p>
      )}
      {target && targetLine(target) && <p className="sq-macros">Your day&rsquo;s target: {targetLine(target)}</p>}
      {target?.line && <p className="sq-macros">{target.line}</p>}
      <SqCard>
        <div className="sq-list">
          {dayRows(moments).map((r) => {
            const at = tickedAt(r.id, r.kind, ticks);
            return (
              <SqTickRow
                key={r.id}
                on={isTicked(r.id, r.kind, ticks)}
                name={r.name}
                note={[r.note, !r.counted && !at ? "not every day, so not in the count" : "", at ? `ticked ${at}` : ""].filter(Boolean).join(" · ")}
                under={r.under}
                onToggle={() => onToggle(r.id, r.kind)}
              />
            );
          })}
        </div>
      </SqCard>
      <button type="button" className="sq-btn sq-btn-quiet" onClick={() => open({ k: "record" })}>
        Earlier days
      </button>
    </>
  );
}

// ── Your record ────────────────────────────────────────────────────────────

export function SqRecordSheet({
  data,
  moments,
  ticks,
  todayYmd,
  open,
}: {
  data: ClientAppData;
  moments: SqMoment[];
  ticks: SqTicks;
  todayYmd: string;
  open: (s: SqSheet) => void;
}) {
  const count = dayCount(moments, ticks);
  const sections = buildRecord(data.sq?.tickHistory ?? [], todayYmd, `${count.ticked} of ${count.total} so far`);
  return (
    <>
      <p className="sq-sub">Everything you have ticked, kept for you and your coach.</p>
      {sections.map((sec) => (
        <SqCard key={sec.title} title={sec.title}>
          <div className="sq-list">
            {sec.days.map((d) => (
              <SqNavRow
                key={d.date}
                title={d.label}
                note={d.summary}
                onOpen={() => open(d.today ? { k: "day" } : { k: "recday", date: d.date })}
              />
            ))}
          </div>
        </SqCard>
      ))}
      <p className="sq-sub sq-small">A supplement that is not due every day is counted only on the days you tick it.</p>
    </>
  );
}

/** The title of an earlier day's sheet. */
export const recordDayTitle = (date: string) => dayLabel(date);

export function SqRecordDaySheet({ data, date }: { data: ClientAppData; date: string }) {
  const row = (data.sq?.tickHistory ?? []).find((d) => d.date === date);
  if (!row || row.items.length === 0) {
    return <section className="sq-soft">Nothing was ticked on this day.</section>;
  }
  return (
    <>
      <p className="sq-sub">{recordSummary(row.items)}</p>
      {mealsNotTracked(row.items) && <p className="sq-sub sq-small">Meals were not tracked on this day.</p>}
      <SqCard>
        <div className="sq-list">
          {row.items.map((it, i) => (
            <div key={`${it.kind}:${it.name}:${i}`} className="sq-li sq-li-static" data-on={it.done}>
              <span className="sq-tick">
                <SqIcon name="check" />
              </span>
              <span className="sq-li-body">
                <b>{it.name}</b>
                <small>{it.done ? it.at ?? "Ticked" : "Not ticked"}</small>
              </span>
            </div>
          ))}
        </div>
      </SqCard>
    </>
  );
}

// ── A recipe ───────────────────────────────────────────────────────────────

/** The title of a meal's recipe sheet. */
export function recipeTitle(data: ClientAppData, slot: string): string {
  const meal = data.meals.find((m) => m.slot === slot);
  return meal ? mealTitle(meal) : "Recipe";
}

const listOf = (xs: string[]) => (xs.length <= 1 ? xs[0] ?? "" : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Fired after a swap is saved, so the app reloads its data. */
export const SQ_MENU_CHANGED = "sq-menu-changed";

/**
 * "Swap this meal": the other dishes this plan serves in the same slot, which
 * the coach has already approved. Today's app had it on the meal page; the
 * Sequoya sheet lost it (coach, 7 Dec 2026). It sits at the TOP of the sheet,
 * closed, so it is seen without scrolling past the recipe. A pick is sent to
 * the coach the same way (/api/app-swap) and shown here at once.
 *
 * `slot` is the meal's slot name; on another day of the week the sheet passes
 * that day's dish as `fromDish`, and the list leaves that dish out.
 */
export function SqMealSwaps({
  data,
  slot,
  fromDish,
  day,
  onPick,
}: {
  data: ClientAppData;
  slot: string;
  fromDish?: string;
  /** which menu day this is, so the swap sticks for that day (menu-swaps.ts);
   *  `planDish` is the plan's own meal there, so picking it puts the day back. */
  day?: { week: number; dow: string; planDish: string };
  /** the sheet switches to the meal picked (its photo, ingredients, method). */
  onPick?: (swap: AppSwap) => void;
}) {
  const key = Object.keys(data.mealExtra).find((k) => k.toLowerCase() === slot.trim().toLowerCase()) ?? slot;
  const ex = data.mealExtra[key];
  const meal = data.meals.find((m) => m.slot === key);
  const [open, setOpen] = useState(false);
  // by name, not list position: the list changes once the swap is saved
  const [chosenName, setChosenName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const from = (fromDish ?? meal?.pills.join(" + ") ?? "").trim();
  const swaps = (ex?.swaps ?? []).filter((s) => s.name.trim().toLowerCase() !== from.toLowerCase());
  if (swaps.length === 0) return null;
  const chosen = chosenName ? swaps.findIndex((x) => x.name === chosenName) : -1;
  const backToPlan = (name: string) => !!day && name.trim() === day.planDish.trim() && (fromDish ?? "").trim() !== day.planDish.trim();
  const pick = async (i: number) => {
    const to = swaps[i];
    setChosenName(to.name);
    onPick?.(to);
    setSaving(true);
    try {
      await fetch("/api/app-swap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: data.token,
          slot: key,
          from_dish: from,
          to_dish: to.name,
          from_kcal: fromDish ? null : meal?.kcal ?? null,
          to_kcal: to.kcal ?? null,
          ...(day ? { plan: data.planSlug, week: day.week, dow: day.dow, plan_dish: day.planDish } : {}),
        }),
      });
      // The day's menu, "You need" and the shopping list now follow the swap.
      // (sq-app.tsx refreshes the app's data when it hears this.)
      if (day) window.dispatchEvent(new Event(SQ_MENU_CHANGED));
    } catch {
      /* the swap still shows here even if the note did not save */
    }
    setSaving(false);
  };
  return (
    <SqCard>
      <div className="sq-list">
        <button type="button" className="sq-li" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <span className="sq-li-body">
            <b>Swap this meal</b>
            <small>
              {saving
                ? "Saving your swap…"
                : chosenName
                  ? `Swapped to ${chosenName.toLowerCase()}. Your coach will see it.`
                  : `${swaps.length} other ${swaps.length === 1 ? "meal" : "meals"} from your plan for this time of day`}
            </small>
          </span>
          <SqIcon name={open ? "up" : "right"} />
        </button>
        {open &&
          swaps.map((s, i) => {
            const delta = swapDeltaLabel(s.kcalDelta);
            return (
              <button key={i} type="button" className="sq-li" onClick={() => void pick(i)} aria-pressed={chosen === i}>
                <span className="sq-li-body">
                  <b>{s.name}</b>
                  <small>{[backToPlan(s.name) ? "Your plan's meal for this day" : s.note, delta].filter(Boolean).join(" · ")}</small>
                </span>
                {chosen === i ? <SqIcon name="check" /> : null}
              </button>
            );
          })}
      </div>
    </SqCard>
  );
}

/**
 * One meal's recipe: photo, timing, the swap card, then what you need and how
 * to make it. Today's sheet and another day's sheet both draw it, and both
 * switch it to the swapped-in meal when the client picks one, so "You need"
 * lists what that meal needs, not the one they swapped away from.
 */
export function SqRecipeView({
  r,
  dish,
  macros,
  swap,
}: {
  r: SlotRecipe | undefined;
  dish: string;
  /** shown under the meta line; omitted after a swap (it was the old meal's). */
  macros?: string;
  swap: ReactNode;
}) {
  if (!r || (r.method.length === 0 && r.ingredients.length === 0)) {
    return (
      <>
        {swap}
        <section className="sq-soft">There is no written recipe for {dish || "this meal"} yet.</section>
      </>
    );
  }
  const meta = [r.mins, r.serves ? `serves ${r.serves}` : ""].filter(Boolean).join(" · ");
  return (
    <>
      {r.imageUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- recipe photos are remote catalogue URLs, not local assets
        <img className="sq-rphoto" src={r.imageUrl} alt="" />
      )}
      {dish && <p className="sq-sub">{dish}</p>}
      {meta && <p className="sq-sub">{meta}</p>}
      {r.yourPortion && (
        <p className="sq-sub">
          <strong>Your portion:</strong> {r.yourPortion}
        </p>
      )}
      {macros && <p className="sq-macros">{macros}</p>}
      {swap}
      {/* A food left out of this recipe FOR THIS CLIENT (an allergy, a food she
          avoids). It must be said before the method, in the same words today's
          app uses, because the steps may still name it. */}
      {r.omits && r.omits.length > 0 && (
        <section className="sq-soft">
          Made without <strong>{listOf(r.omits)}</strong> for you
          {r.omitsInSteps ? ". Leave it out wherever the steps below mention it." : "."}
        </section>
      )}
      {r.ingredients.length > 0 && (
        <SqCard title="You need">
          <ul className="sq-ing">
            {r.ingredients.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </SqCard>
      )}
      {r.method.length > 0 && (
        <SqCard title="Method">
          <ol className="sq-steps">
            {r.method.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ol>
        </SqCard>
      )}
      {/* The rest of a compound meal. The method above is the main dish only;
          each other dish is named, so nothing reads as the whole meal. */}
      {(r.more ?? []).map((c) => (
        <SqCard key={c.title} title={c.title}>
          {c.ingredients.length > 0 && (
            <ul className="sq-ing">
              {c.ingredients.map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
          )}
          {c.method.length > 0 && (
            <ol className="sq-steps">
              {c.method.map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ol>
          )}
        </SqCard>
      ))}
    </>
  );
}

export function SqRecipeSheet({ data, slot }: { data: ClientAppData; slot: string }) {
  const [swapped, setSwapped] = useState<AppSwap | null>(null);
  const ex = data.mealExtra[slot];
  const wk = (data.weekMenus ?? []).find((w) => w.current);
  const td = wk?.days.find((d) => d.today);
  const ts = td?.slots.find((x) => x.slot.toLowerCase() === slot.trim().toLowerCase());
  const day = wk && td && ts ? { week: wk.week, dow: td.dow, planDish: ts.planDish ?? ts.dish } : undefined;
  const swap = <SqMealSwaps data={data} slot={slot} fromDish={ts?.dish} day={day} onPick={setSwapped} />;
  if (swapped) return <SqRecipeView r={swapped.recipe} dish={swapped.name} swap={swap} />;
  const mm = data.meals.find((m) => m.slot === slot)?.macros;
  const r: SlotRecipe | undefined = ex && {
    title: slot,
    imageUrl: ex.imageUrl,
    mins: ex.mins,
    serves: ex.serves,
    yourPortion: ex.yourPortion,
    ingredients: ex.ingredients,
    method: ex.recipe,
    omits: ex.omits,
    omitsInSteps: ex.omitsInSteps,
    more: ex.componentRecipes,
  };
  return <SqRecipeView r={r} dish="" macros={mm ? macroLine(mm) : undefined} swap={swap} />;
}

/**
 * The eating-out guide. Opens on the rules that hold anywhere and a list of
 * places and cuisines; a tap opens one card. A dozen cards on one long screen
 * is a wall nobody reads at a table. Every line is the coach's, as written.
 */
// ── Your plan's rules ──────────────────────────────────────────────────────

/** True when the plan has standing rules the rules sheet would show. */
export function hasPlanRules(data: ClientAppData): boolean {
  const r = data.planRef?.foodRules;
  return (data.guidelines ?? []).length > 0 || !!(r && (r.eat.length || r.avoid.length));
}

/** The plan's standing guidance, as the coach wrote it: the guideline
 *  practices first (they carry the safety lines), then the food lines. */
export function SqRulesSheet({ data }: { data: ClientAppData }) {
  const rules = data.planRef?.foodRules;
  const list = (items: string[]) => (
    <ul className="sq-yn">
      {items.map((t, i) => (
        <li key={i} className="sq-yn-dot">
          <span className="sq-dot" aria-hidden="true" />
          <span>{t}</span>
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {(data.guidelines ?? []).map((g) => (
        <SqCard key={g.id} title={g.name}>
          {g.details
            ?.split("\n")
            .filter((l) => l.trim())
            .map((l, i) => (
              <p key={i} className="sq-sub">
                {l}
              </p>
            ))}
        </SqCard>
      ))}
      {rules && rules.eat.length > 0 && <SqCard title="Have more of">{list(rules.eat)}</SqCard>}
      {rules && rules.avoid.length > 0 && <SqCard title="Have less of">{list(rules.avoid)}</SqCard>}
    </>
  );
}

export function SqEatingOutSheet({ guide, where, open }: { guide: AppEatingOut; where?: string; open: (s: SqSheet) => void }) {
  const one = where ? guide.situations.find((s) => s.where === where) : undefined;
  if (one) {
    return (
      <SqCard>
        <ul className="sq-yn">
          {one.choose.map((t, i) => (
            <li key={"c" + i} className="sq-yn-yes">
              <SqIcon name="check" />
              <span>{t}</span>
            </li>
          ))}
          {one.skip.map((t, i) => (
            <li key={"s" + i} className="sq-yn-no">
              <SqIcon name="x" />
              <span>{t}</span>
            </li>
          ))}
        </ul>
        {one.note && <p className="sq-note">{one.note}</p>}
      </SqCard>
    );
  }
  return (
    <>
      {guide.label && <p className="sq-sub">For this part of your plan: {guide.label}</p>}
      {guide.rules.length > 0 && (
        <SqCard title="Wherever you are">
          <ul className="sq-yn">
            {guide.rules.map((r, i) => (
              <li key={i} className="sq-yn-dot">
                <span className="sq-dot" aria-hidden="true" />
                <span>{r}</span>
              </li>
            ))}
          </ul>
        </SqCard>
      )}
      <SqCard title="Where are you eating?">
        <div className="sq-list">
          {guide.situations.map((s) => (
            <SqNavRow key={s.where} title={s.where} onOpen={() => open({ k: "eatout", where: s.where })} />
          ))}
        </div>
      </SqCard>
      {guide.notOnList && (
        <SqCard title="If it is not on your list">
          <p className="sq-sub">{guide.notOnList}</p>
        </SqCard>
      )}
    </>
  );
}

// ── Maintenance food: the plate guide and her recipes (coach, 8 Dec 2026) ──
//
// Maintenance has no daily menu: it must not look like the full plan. In its
// place, the plate her plan builds (planRef.plate, the same data the classic
// app draws) and the recipes from her own menus as a list she can open.

export function SqPlateSheet({ data, open }: { data: ClientAppData; open: (s: SqSheet) => void }) {
  const ref = data.planRef;
  const plate = ref?.plate ?? [];
  return (
    <>
      {ref?.pattern && ref.pattern !== "your plan" && (
        <SqCard>
          <p className="sq-sub">{ref.pattern}</p>
        </SqCard>
      )}
      {plate.map((p) => (
        <SqCard key={p.key} title={`${p.label} · ${p.portion}`}>
          {p.note && <p className="sq-sub">{p.note}</p>}
          {p.examples.length > 0 && <p className="sq-sub">{p.examples.join(", ")}</p>}
        </SqCard>
      ))}
      {data.recipePack.length > 0 && (
        <SqCard>
          <div className="sq-list">
            <SqNavRow title="Your recipes" note="From your own menus" onOpen={() => open({ k: "recipes" })} />
          </div>
        </SqCard>
      )}
    </>
  );
}

/** Her recipes, one row each, A to Z; duplicates by title shown once. */
export function recipeTitles(data: Pick<ClientAppData, "recipePack">): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of data.recipePack) {
    const t = r.title.trim();
    const k = t.toLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

export function SqRecipeListSheet({ data, open }: { data: ClientAppData; open: (s: SqSheet) => void }) {
  const titles = recipeTitles(data);
  if (titles.length === 0) return <section className="sq-soft">No recipes here yet.</section>;
  return (
    <SqCard>
      <div className="sq-list">
        {titles.map((t) => (
          <SqNavRow key={t} title={t} onOpen={() => open({ k: "librecipe", title: t })} />
        ))}
      </div>
    </SqCard>
  );
}

export function SqLibRecipeSheet({ data, title }: { data: ClientAppData; title: string }) {
  const r = data.recipePack.find((x) => x.title.trim().toLowerCase() === title.trim().toLowerCase());
  const slot: SlotRecipe | undefined = r
    ? { title: r.title, imageUrl: r.imageUrl, mins: r.time, serves: r.serves, ingredients: r.ingredients, method: r.method }
    : undefined;
  return <SqRecipeView r={slot} dish={title} swap={null} />;
}
