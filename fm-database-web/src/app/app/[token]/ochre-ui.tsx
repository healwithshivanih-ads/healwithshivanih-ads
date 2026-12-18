"use client";

/**
 * Shared UI pieces: header, bottom nav, meal rows, supplement logging,
 * week strip, rings, plate diagram, food tiers, remedy cards & library.
 * Faithful port of components.jsx / components2.jsx from the design.
 */

import { useEffect, useState } from "react";
import type { AppRemedy, PlateItem } from "@/lib/fmdb/client-app";
import { Icon, Mark, useOchre, REMEDY_CAT, DOSHA_LABEL } from "./ochre-context";
import { SequoyaRingMark } from "@/components/sequoya/sequoya-brand";

// ── avatar (photo with initials fallback) ────────────────────────────────────

/** Renders the client's photo when one exists, falling back to initials on a
 *  null URL or a load error. Shared by the header button and the account card. */
export function AppAvatar({
  photoUrl,
  initials,
  imgClass,
  phClass,
}: {
  photoUrl: string | null;
  initials: string;
  imgClass: string;
  phClass: string;
}) {
  const [failed, setFailed] = useState(false);
  if (photoUrl && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img className={imgClass} src={photoUrl} alt="" onError={() => setFailed(true)} />
    );
  }
  return <span className={phClass}>{initials}</span>;
}

// ── header + nav ─────────────────────────────────────────────────────────────

export function Header({ alert, onAccount }: { alert: boolean; onAccount: () => void }) {
  const { account, tier, course } = useOchre();
  // Sequoya Lite is the guided protocol tier's name. A Calm Gut course buyer
  // is tier "guided" underneath but bought from The Ochre Tree, and sees it
  // (Shivani, 22 Nov 2026: the course is Ochre, not Sequoya).
  const sequoya = tier === "guided" && !course?.only;
  if (course?.only) {
    // Course buyers (Shivani, 22 Nov 2026): the tree-ring mark beside the
    // name set plainly. The ring is the one designed mark she owns; the word
    // Sequoya stays off until it launches. No italic accent word.
    return (
      <header className="appbar">
        <div className="masthead">
          <span className="mark">
            <SequoyaRingMark size={28} />
          </span>
          <span className="wordmark cg-wordmark">The Ochre Tree</span>
        </div>
        <button className="avatar-btn" onClick={onAccount} aria-label="Your account">
          <AppAvatar photoUrl={account.photoUrl} initials={account.avatar} imgClass="ph-img" phClass="ph" />
          {alert && <span className="badge" />}
        </button>
      </header>
    );
  }
  return (
    <header className="appbar">
      <div className="masthead">
        <span className="mark">
          {sequoya ? <SequoyaRingMark size={26} /> : <Mark />}
        </span>
        <span className="wordmark">
          {sequoya ? (
            <>
              Sequoya <em>Lite</em>
            </>
          ) : (
            <>
              The <em>Ochre</em> Tree
            </>
          )}
        </span>
      </div>
      <button className="avatar-btn" onClick={onAccount} aria-label="Your account">
        <AppAvatar photoUrl={account.photoUrl} initials={account.avatar} imgClass="ph-img" phClass="ph" />
        {alert && <span className="badge" />}
      </button>
    </header>
  );
}

const TABS = [
  { id: "today", label: "Today", icon: "today" },
  { id: "plan", label: "Plan", icon: "plan" },
  { id: "progress", label: "Progress", icon: "progress" },
  { id: "labs", label: "Labs", icon: "flask" },
  { id: "coach", label: "Coach", icon: "coach" },
];

/**
 * Practices sits immediately after Today for every non-discovery tier.
 *
 * Slot order is what gets used: Today is where a client lands, and the tab
 * beside it is the one they open next. Practices — movement, breathing, the
 * somatic resets — is the thing they are meant to DO, and it was sitting in
 * slot four behind two reference tabs. Plan and Progress are read, not done.
 *
 * Discovery keeps the original order because its slot four is genuinely Labs,
 * and lab booking IS that tier's flow.
 */
const TAB_ORDER = ["today", "labs", "plan", "progress", "coach"];
const NAV_TABS = TAB_ORDER.map((id) => TABS.find((t) => t.id === id)!);
const COURSE_TABS = [
  { id: "today", label: "Today" },
  { id: "labs", label: "Sessions" },
  { id: "progress", label: "Progress" },
  { id: "coach", label: "Help" },
];

export function BottomNav({
  active,
  onChange,
  coachAlert,
  coachUnread = 0,
  discovery,
  course,
}: {
  active: string;
  onChange: (tab: string) => void;
  coachAlert: boolean;
  /** Unread messages from the coach. Shown as a COUNT, not a dot: a client
   *  whose phone never shows notifications — which is the situation for at
   *  least one of them — has nothing else telling him a reply is waiting,
   *  and "2" answers "is it worth opening?" in a way a dot cannot. */
  coachUnread?: number;
  /** Consult tier — relabels the "today" slot as "Summary" (the Starting Map). */
  discovery?: boolean;
  /** Course-only buyer: Today · Sessions · Progress · Help (no Plan). The ids
   *  stay the app's own ("labs" = Sessions, "coach" = Help). */
  course?: boolean;
}) {
  if (course) {
    // Text only, like the coach app's phone tab bar.
    return (
      <nav className="cg-tabs" aria-label="Main">
        {COURSE_TABS.map((t) => (
          <button
            key={t.id}
            className={active === t.id ? "on" : ""}
            aria-current={active === t.id ? "page" : undefined}
            onClick={() => onChange(t.id)}
          >
            <span className="tl-label">{t.label}</span>
          </button>
        ))}
      </nav>
    );
  }
  return (
    <nav className="bottomnav">
      {(discovery ? TABS : NAV_TABS).map((t) => (
        <button key={t.id} className={"tab" + (active === t.id ? " active" : "")} onClick={() => onChange(t.id)}>
          <span className="ic">
            {/* Slot 4 is Practices for everyone except discovery, whose flow IS
                lab booking (2026-08-05 audit — 4 lab orders ever, roster-wide).
                The id stays "labs" so routing/state/deep-links are untouched. */}
            <Icon name={!discovery && t.id === "labs" ? "sprout" : t.icon} size={23} />
          </span>
          <span className="tl-label">
            {discovery && t.id === "today" ? "Summary" : !discovery && t.id === "labs" ? "Practices" : t.label}
          </span>
          {t.id === "coach" && coachUnread > 0 ? (
            <span className="num-badge" aria-label={`${coachUnread} unread messages`}>
              {coachUnread > 9 ? "9+" : coachUnread}
            </span>
          ) : t.id === "coach" && coachAlert ? (
            <span className="dot-badge" />
          ) : null}
        </button>
      ))}
    </nav>
  );
}

// ── generic bits ─────────────────────────────────────────────────────────────

export function Section({
  title,
  children,
  action,
  onAction,
}: {
  title: string;
  children: React.ReactNode;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        {action && (
          <button className="link" onClick={onAction}>
            {action}
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

export function Tile({
  icon,
  t1,
  t2,
  onClick,
  accent,
}: {
  icon: string;
  t1: string;
  t2: string;
  onClick?: () => void;
  accent?: boolean;
}) {
  return (
    <button
      className="tile"
      onClick={onClick}
      style={{ width: "100%", textAlign: "left", border: "none", cursor: onClick ? "pointer" : "default", font: "inherit" }}
    >
      <span className="ico" style={accent ? { background: "var(--ochre-tint)", color: "var(--ochre)" } : undefined}>
        <Icon name={icon} size={21} />
      </span>
      <span className="info" style={{ flex: 1 }}>
        <span className="t1" style={{ display: "block" }}>{t1}</span>
        <span className="t2" style={{ display: "block" }}>{t2}</span>
      </span>
      {onClick && (
        <span className="chev">
          <Icon name="chev" size={18} />
        </span>
      )}
    </button>
  );
}

export function Accordion({
  items,
}: {
  items: { t?: string; q?: string; b?: string; a?: string; links?: { label: string; url: string }[] }[];
}) {
  const [open, setOpen] = useState(-1);
  return (
    <div className="card" style={{ overflow: "hidden" }}>
      {items.map((it, i) => (
        <div className="acc" key={i}>
          <button className="acc-head" aria-expanded={open === i} onClick={() => setOpen(open === i ? -1 : i)}>
            {it.t ?? it.q}
            <span className="chev">
              <Icon name="chev" size={18} />
            </span>
          </button>
          <div className={"acc-body" + (open === i ? " open" : "")}>
            <div>
              <p>{it.b ?? it.a}</p>
              {it.links && it.links.length > 0 && (
                <p>
                  {it.links.map((l, j) => (
                    <a key={j} href={l.url} target="_blank" rel="noopener noreferrer" style={{ display: "block" }}>
                      Where to buy: {l.label} ↗
                    </a>
                  ))}
                </p>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function MiniRating({ value, max = 5 }: { value: number; max?: number }) {
  return (
    <div className="mini-rating">
      {Array.from({ length: max }).map((_, i) => (
        <i key={i} className={i < value ? "" : "off"} />
      ))}
    </div>
  );
}

// ── meal thumbnail + week strip ──────────────────────────────────────────────

export type MealThumbKind = "drink" | "snack" | "meal";

const THUMB_GLYPH: Record<MealThumbKind, string> = { drink: "water", snack: "sprout", meal: "forkKnife" };
const THUMB_TAG: Record<MealThumbKind, string> = { drink: "Drink", snack: "Snack", meal: "" };

/**
 * Classify a dish so its no-photo tile looks intentional — a cup glyph +
 * "Drink" for buttermilk/tea/juice, a sprout + "Snack" for nuts/fruit/seeds,
 * a fork-knife for everything cooked. Most menu slots that lack a photo are
 * simple snacks/drinks (not catalogue recipes), so this turns the bare
 * fork-knife placeholder into a labelled, on-brand tile. Drinks are checked
 * first so a "buttermilk + orange" snack-drink reads as a drink.
 */
export function mealThumbKind(text: string): MealThumbKind {
  const t = text.toLowerCase();
  if (/\b(tea|chaas|buttermilk|lassi|coconut water|jeera water|methi water|ccf|kokum|aam panna|sherbet|juice|smoothie|shake|kadha|panna|tonic|infusion|latte|coffee|milk)\b/.test(t)) return "drink";
  if (/\b(almonds?|walnuts?|cashews?|pistachios?|brazil|peanuts?|seeds?|makhana|fox.?nut|dates?|raisins?|fruit|apple|banana|pear|guava|papaya|orange|kiwi|berr|melon|pomegranate|nuts?|curd|yogurt|yoghurt|chivda|hummus|trail mix)\b/.test(t)) return "snack";
  return "meal";
}

export function MealThumb({
  slot,
  size = 56,
  radius = 14,
  kind = "meal",
}: {
  slot: string;
  size?: number;
  radius?: number;
  kind?: MealThumbKind;
}) {
  const { mealExtra } = useOchre();
  const img = mealExtra[slot]?.imageUrl;
  const grad = mealExtra[slot]?.grad ?? "linear-gradient(140deg,#e3cf9a,#9a8a4f)";
  const tag = THUMB_TAG[kind];
  return (
    <span
      className="meal-thumb"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: img ? `center / cover no-repeat url(${img})` : grad,
      }}
    >
      {!img && (
        <>
          <span className="mt-cam">
            <Icon name={THUMB_GLYPH[kind]} size={size > 90 ? 18 : 14} style={{ color: "rgba(255,255,255,.92)" }} />
          </span>
          {tag && size >= 44 && <span className="mt-tag">{tag}</span>}
        </>
      )}
    </span>
  );
}

export function WeekStrip({ selected, onSelect }: { selected: number; onSelect: (i: number) => void }) {
  const { weekStrip } = useOchre();
  return (
    <div className="weekstrip">
      {weekStrip.map((d, i) => (
        <button
          key={i}
          className={"daytile" + (d.today ? " today" : "") + (selected === i && !d.today ? " sel" : "")}
          onClick={() => onSelect(i)}
        >
          <span className="dow">{d.dow}</span>
          <span className="num">{d.num}</span>
          <span className="dot" />
        </button>
      ))}
    </div>
  );
}

// ── daily ring + progress arc ────────────────────────────────────────────────

export function DailyRing({ done, total, size = 64 }: { done: number; total: number; size?: number }) {
  const r = (size - 8) / 2;
  const c = size / 2;
  const circ = 2 * Math.PI * r;
  const pct = total ? done / total : 0;
  const [dash, setDash] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setDash(circ * pct), 140);
    return () => clearTimeout(t);
  }, [pct, circ]);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="daily-ring">
      <circle cx={c} cy={c} r={r} fill="none" stroke="var(--line)" strokeWidth="6" />
      <circle
        cx={c}
        cy={c}
        r={r}
        fill="none"
        stroke="var(--forest)"
        strokeWidth="6"
        strokeLinecap="round"
        strokeDasharray={circ}
        strokeDashoffset={circ - dash}
        transform={`rotate(-90 ${c} ${c})`}
        style={{ transition: "stroke-dashoffset .9s cubic-bezier(.2,.7,.3,1)" }}
      />
      <text x={c} y={c + 1} textAnchor="middle" dominantBaseline="middle" fontFamily="Georgia, serif" fontSize={size * 0.3} fill="var(--ink)">
        {done}
      </text>
      <text x={c} y={c + size * 0.2} textAnchor="middle" dominantBaseline="middle" fontSize={size * 0.13} fill="var(--muted)">
        of {total}
      </text>
    </svg>
  );
}

export function ProgressArc({ week, total }: { week: number; total: number }) {
  const r = 52,
    cx = 64,
    cy = 64;
  const circ = Math.PI * r;
  const pct = Math.min(week / total, 1);
  const [dash, setDash] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setDash(circ * pct), 120);
    return () => clearTimeout(t);
  }, [pct, circ]);
  return (
    <div className="arc-wrap">
      <svg width="128" height="78" viewBox="0 0 128 78">
        <path d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`} fill="none" stroke="var(--line)" strokeWidth="9" strokeLinecap="round" />
        <path
          d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
          fill="none"
          stroke="var(--forest)"
          strokeWidth="9"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={circ - dash}
          style={{ transition: "stroke-dashoffset 1s cubic-bezier(.2,.7,.3,1)" }}
        />
        <text x="64" y="56" textAnchor="middle" fontFamily="Georgia, serif" fontSize="30" fill="var(--ink)">
          {week}
        </text>
      </svg>
      <div className="arc-cap">
        Week {week} of {total}
      </div>
      <div className="arc-sub">{Math.round(pct * 100)}% through your plan</div>
    </div>
  );
}

// ── supplement logging ───────────────────────────────────────────────────────

interface SuppLike {
  id: string;
  name: string;
  dose: string;
  slot: string;
  timing: string;
  /** "What is this one for?" — the coach's client_note, else the scrubbed
   *  rationale. Computed in client-app.ts and shipped in the payload since
   *  the feature landed, but nothing rendered it until 2026-08-19. */
  why?: string;
}

export function SuppRow({
  supp,
  logged,
  takenAt,
  onToggle,
  isRemedy,
  onOpen,
}: {
  supp: SuppLike;
  logged: boolean;
  takenAt?: string;
  onToggle: (id: string) => void;
  isRemedy?: boolean;
  onOpen?: () => void;
}) {
  const [pop, setPop] = useState(false);
  const [showWhy, setShowWhy] = useState(false);
  const why = (supp.why || "").trim();
  const handle = () => {
    if (!logged) {
      setPop(true);
      setTimeout(() => setPop(false), 420);
    }
    onToggle(supp.id);
  };
  // Short, canonical timing labels ("With lunch", "Bedtime", "Empty stomach")
  // read cleanly as a right-side pill. Long free-text timing — especially raw
  // remedy instructions like "Once daily in plain water at 4pm & clear" that
  // never went through displayTiming — would force the nowrap pill to steal the
  // row's width and crush a multi-word name ("Partially Hydrolyzed Guar Gum")
  // into one word per line (mobile format audit 2026-07-04). Fold long timing
  // into the muted sub-line under the name instead, so the pill stays a pill.
  const timing = (supp.timing || "").trim();
  const pillTiming = timing.length > 0 && timing.length <= 22 ? timing : "";
  const subline = [supp.dose, pillTiming ? "" : timing].filter(Boolean).join("  ·  ");
  return (
    <div className="supp">
      <button
        className={"tick" + (logged ? " on" : "") + (pop ? " pop" : "")}
        onClick={handle}
        aria-pressed={logged}
        aria-label={logged ? `${supp.name} taken` : `Mark ${supp.name} as taken`}
      >
        <Icon name="checkBold" size={17} style={{ color: "#fff" }} />
      </button>
      <span className="info" onClick={isRemedy && onOpen ? onOpen : undefined} style={isRemedy && onOpen ? { cursor: "pointer" } : undefined}>
        <span className={"name" + (logged ? " done" : "")}>
          {supp.name}
          {isRemedy && <span className="supp-remedy-tag">Remedy</span>}
        </span>
        {logged ? (
          <span className="taken-at">Taken · {takenAt}</span>
        ) : subline ? (
          <span className="dose">{subline}</span>
        ) : null}
        {/* "What is this one for?" is the question clients ask most, and the
            answer was being computed and shipped in the payload but never
            rendered — the row showed only a name and a dose. Behind a toggle
            rather than always-on so the schedule still scans as a checklist. */}
        {why && (
          <button
            className="supp-why-toggle"
            onClick={(e) => {
              e.stopPropagation();
              setShowWhy((v) => !v);
            }}
            aria-expanded={showWhy}
          >
            {showWhy ? "Why ▴" : "Why ▾"}
          </button>
        )}
        {why && showWhy && <span className="supp-why">{why}</span>}
      </span>
      {pillTiming && <span className={"badge" + (supp.slot === "Bedtime" ? " forest" : "")}>{pillTiming}</span>}
    </div>
  );
}

// ── phase ribbon ─────────────────────────────────────────────────────────────

export function PhaseRibbon() {
  const { planRef } = useOchre();
  const ph = planRef.phase;
  const cur = ph.list[ph.currentIdx];
  return (
    <div className="phase-card">
      <div className="phase-ribbon">
        {ph.list.map((p, i) => {
          const state = i < ph.currentIdx ? "done" : i === ph.currentIdx ? "now" : "next";
          return (
            <div key={i} className={"phase-step " + state}>
              <div className="ph-dot">{i < ph.currentIdx ? <Icon name="check" size={13} style={{ color: "#fff" }} /> : i + 1}</div>
              <div className="ph-name">{p.name}</div>
              <div className="ph-weeks">{p.weeks}</div>
            </div>
          );
        })}
      </div>
      {cur && (
        <div className="phase-now">
          <span className="pn-tag">You’re here · {cur.name}</span>
          <span className="pn-note">{cur.note}</span>
        </div>
      )}
    </div>
  );
}

// ── the plate ────────────────────────────────────────────────────────────────

const PLATE_FILL: Record<string, string> = {
  forest: "var(--forest)",
  ochre: "var(--ochre)",
  sand: "#c4ad77",
  gold: "#d3a24f",
  clay: "#b5746a",
};

function platePath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const p0 = ((a0 - 90) * Math.PI) / 180;
  const p1 = ((a1 - 90) * Math.PI) / 180;
  const x0 = cx + r * Math.cos(p0);
  const y0 = cy + r * Math.sin(p0);
  const x1 = cx + r * Math.cos(p1);
  const y1 = cy + r * Math.sin(p1);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M ${cx} ${cy} L ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(1)} ${y1.toFixed(1)} Z`;
}

export function PlateDiagram() {
  const { planRef } = useOchre();
  const wedges = planRef.plate;
  const accents = planRef.accents;
  const items: PlateItem[] = [...wedges, ...accents];
  const [sel, setSel] = useState(0);
  const cx = 100,
    cy = 100,
    R = 92;
  let acc = 0;
  const arcs = wedges.map((s) => {
    const a0 = acc;
    acc += (s.pct / 100) * 360;
    return { s, a0, a1: acc };
  });
  const cur = items[sel];
  return (
    <div className="plate-card">
      <div className="plate-stage">
        <svg width="200" height="200" viewBox="0 0 200 200" className="plate-svg">
          <circle cx={cx} cy={cy} r={R + 5} fill="none" stroke="var(--line)" strokeWidth="2" />
          {arcs.map(({ s, a0, a1 }, i) => (
            <path
              key={i}
              d={platePath(cx, cy, R, a0, a1)}
              fill={PLATE_FILL[s.tone]}
              stroke="var(--paper)"
              strokeWidth="2.5"
              opacity={sel === i ? 1 : 0.82}
              onClick={() => setSel(i)}
              style={{ cursor: "pointer" }}
            />
          ))}
          {arcs.map(({ s, a0, a1 }, i) => {
            const mid = (a0 + a1) / 2;
            const rr = R * 0.6;
            const x = cx + rr * Math.cos(((mid - 90) * Math.PI) / 180);
            const y = cy + rr * Math.sin(((mid - 90) * Math.PI) / 180);
            return (
              <text key={i} x={x} y={y + 4} textAnchor="middle" fontFamily="Georgia, serif" fontSize={s.pct >= 50 ? 19 : 14} fill="#fff" style={{ pointerEvents: "none" }}>
                {s.pct === 50 ? "½" : "¼"}
              </text>
            );
          })}
        </svg>
        {accents.map((a, i) => {
          const idx = wedges.length + i;
          return (
            <button
              key={a.key}
              className={"plate-accent " + a.key + (sel === idx ? " on" : "")}
              style={{ ["--ac" as string]: PLATE_FILL[a.tone] }}
              onClick={() => setSel(idx)}
              aria-label={a.label}
            >
              <Icon name={a.icon ?? "leaf"} size={17} style={{ color: "#fff" }} />
            </button>
          );
        })}
      </div>

      <div className="plate-legend">
        {items.map((s, i) => (
          <button key={i} className={"pl-chip" + (sel === i ? " on" : "")} onClick={() => setSel(i)}>
            <span className="pl-dot" style={{ background: PLATE_FILL[s.tone] }} />
            {s.label}
          </button>
        ))}
      </div>

      {cur && (
        <div className="plate-detail">
          <div className="pd-top">
            <span className="pd-label">{cur.label}</span>
            <span className="pd-portion">{cur.portion}</span>
          </div>
          <div className="pd-note">{cur.note}</div>
          <div className="pill-list" style={{ marginTop: 10 }}>
            {cur.examples.map((e, i) => (
              <span className="food-pill" key={i}>
                {e}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── oils + food tiers ────────────────────────────────────────────────────────

export function OilGuide() {
  const { planRef } = useOchre();
  const o = planRef.oils;
  return (
    <div className="oil-card">
      <div className="oil-cols">
        <div className="oil-col use">
          <div className="oil-head">
            <Icon name="check" size={14} /> Cook with these
          </div>
          {o.use.map((x, i) => (
            <div className="oil-item" key={i}>
              {x}
            </div>
          ))}
        </div>
        <div className="oil-col avoid">
          <div className="oil-head">
            <Icon name="moon" size={13} /> Leave these out
          </div>
          {o.avoid.map((x, i) => (
            <div className="oil-item" key={i}>
              {x}
            </div>
          ))}
        </div>
      </div>
      <div className="oil-note">{o.note}</div>
    </div>
  );
}

const TIER_META = {
  eat: { label: "Eat freely", tone: "forest", icon: "check", verdict: "Yes — eat freely." },
  sometimes: { label: "Sometimes", tone: "sand", icon: "clock", verdict: "In small amounts is fine." },
  avoid: { label: "Leave out for now", tone: "ochre", icon: "moon", verdict: "Best left out for now." },
} as const;

export function FoodTiers() {
  const { planRef } = useOchre();
  const foods = planRef.foods;
  const lf = planRef.letterFoods;
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const match = (s: string) => s.toLowerCase().includes(query);

  // ── letter-parity mode: the issued letter spells out its own food groups —
  // render them verbatim so the app and the letter can never disagree.
  if (lf) {
    let hit: "enjoy" | "easy" | null = null;
    if (query) {
      if (lf.enjoy.some((g) => g.items.some(match) || match(g.label))) hit = "enjoy";
      else if (lf.easy.some(match)) hit = "easy";
    }
    // The search answers the everyday question; the full lists are reference,
    // so they stay folded until asked for. A live query shows them directly —
    // the filtered lists ARE the search results.
    const lists = (
      <>
        <div className="tier forest">
          <div className="tier-head">
            <span className="tier-bar" /> {lf.enjoyTitle}
          </div>
          {lf.enjoy
            .filter((g) => !query || g.items.some(match) || match(g.label))
            .map((g, gi) => (
              <div key={gi} style={{ marginTop: gi ? 10 : 0 }}>
                {g.label && (
                  <div style={{ fontSize: 12, fontWeight: 600, color: "var(--forest-deep)", margin: "0 2px 6px" }}>{g.label}</div>
                )}
                <div className="pill-list">
                  {(query ? g.items.filter(match) : g.items).map((f, i) => (
                    <span className="food-pill tier-pill forest" key={i}>
                      {f}
                    </span>
                  ))}
                </div>
              </div>
            ))}
        </div>
        {(!query || lf.easy.some(match)) && (
          <div className="tier ochre">
            <div className="tier-head">
              <span className="tier-bar" /> {lf.easyTitle}
            </div>
            <div className="pill-list">
              {(query ? lf.easy.filter(match) : lf.easy).map((f, i) => (
                <span className="food-pill tier-pill ochre" key={i} style={{ textDecoration: "none" }}>
                  {f}
                </span>
              ))}
            </div>
          </div>
        )}
      </>
    );
    return (
      <div>
        <div className="food-search">
          <Icon name="search" size={17} style={{ color: "var(--muted)" }} />
          <input className="journal" placeholder="Is this okay to eat?" value={q} onChange={(e) => setQ(e.target.value)} />
          {q && (
            <button className="fs-clear" onClick={() => setQ("")}>
              ✕
            </button>
          )}
        </div>
        {query && (
          <div className={"food-verdict " + (hit === "enjoy" ? "forest" : hit === "easy" ? "ochre" : "none")}>
            {hit === "enjoy" ? (
              <span>
                <Icon name="check" size={15} /> <strong>Yes — build your meals around it.</strong>
              </span>
            ) : hit === "easy" ? (
              <span>
                <Icon name="moon" size={15} /> <strong>Go easy on this for now.</strong>
              </span>
            ) : (
              <span>
                <Icon name="sparkle" size={15} /> Not on your list — keep the shape of the plate, or ask the co-pilot.
              </span>
            )}
          </div>
        )}
        {query ? (
          lists
        ) : (
          <details className="list-fold">
            <summary>
              Browse your full lists
              <span className="lf-chev">
                <Icon name="chev" size={15} />
              </span>
            </summary>
            {lists}
          </details>
        )}
      </div>
    );
  }

  // ── fallback: 3-tier view assembled from the plan's nutrition fields ──
  let hit: keyof typeof TIER_META | null = null;
  if (query) {
    for (const tier of ["eat", "sometimes", "avoid"] as const) {
      if (foods[tier].some(match)) {
        hit = tier;
        break;
      }
    }
  }
  return (
    <div>
      <div className="food-search">
        <Icon name="search" size={17} style={{ color: "var(--muted)" }} />
        <input className="journal" placeholder="Is this okay to eat?" value={q} onChange={(e) => setQ(e.target.value)} />
        {q && (
          <button className="fs-clear" onClick={() => setQ("")}>
            ✕
          </button>
        )}
      </div>
      {query && (
        <div className={"food-verdict " + (hit ? TIER_META[hit].tone : "none")}>
          {hit ? (
            <span>
              <Icon name={TIER_META[hit].icon} size={15} /> <strong>{TIER_META[hit].verdict}</strong>
            </span>
          ) : (
            <span>
              <Icon name="sparkle" size={15} /> Not on your list — build it on the plate, or ask the co-pilot.
            </span>
          )}
        </div>
      )}
      {(() => {
        const lists = (
          <>
            {(["eat", "sometimes", "avoid"] as const).map((tier) => {
              const items = query ? foods[tier].filter(match) : foods[tier];
              if (query && !items.length) return null;
              const m = TIER_META[tier];
              return (
                <div className={"tier " + m.tone} key={tier}>
                  <div className="tier-head">
                    <span className="tier-bar" /> {m.label}
                  </div>
                  <div className="pill-list">
                    {items.map((f, i) => (
                      <span className={"food-pill tier-pill " + m.tone} key={i}>
                        {f}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
            <div className="tier-why">{planRef.avoidWhy}</div>
          </>
        );
        return query ? (
          lists
        ) : (
          <details className="list-fold">
            <summary>
              Browse your full lists
              <span className="lf-chev">
                <Icon name="chev" size={15} />
              </span>
            </summary>
            {lists}
          </details>
        );
      })()}
    </div>
  );
}

// ── remedies ─────────────────────────────────────────────────────────────────

export function RemedyCard({ remedy, onOpen }: { remedy: AppRemedy; onOpen: (r: AppRemedy) => void }) {
  const cat = REMEDY_CAT[remedy.category] ?? REMEDY_CAT.other;
  const ext = remedy.route === "external";
  const icon = remedy.icon || cat.icon;
  const bal = remedy.bal ?? [];
  return (
    <button className="remedy-card" onClick={() => onOpen(remedy)}>
      <span className={"rc-ico" + (ext ? " ext" : "")}>
        <Icon name={icon} size={20} />
      </span>
      <div className="rc-body">
        <div className="rc-name">
          {remedy.name}
          {remedy.assigned && !remedy.alternative && <span className="rc-pick">Picked for you</span>}
          {remedy.alternative && <span className="rc-soon">Swap option</span>}
          {remedy.stub && <span className="rc-soon">Coming soon</span>}
        </div>
        <div className="rc-also">
          {cat.label}
          {remedy.also ? " · " + remedy.also : ""}
        </div>
        <div className="rc-line">
          {remedy.assigned && remedy.why
            ? remedy.why
            : remedy.whyFor || remedy.summary.split(". ")[0] + "."}
        </div>
        <div className="rc-foot">
          <span className={"rc-badge " + (ext ? "route-ext" : "route-int")}>
            <Icon name={ext ? "hand" : "bowl"} size={11} /> {ext ? "Apply / inhale" : "By mouth"}
          </span>
          {bal.length > 0 && (
            <span className="rc-badge dosha">
              <Icon name="sparkle" size={11} /> Balances {bal.map((d) => DOSHA_LABEL[d] ?? d).join(" · ")}
            </span>
          )}
          {remedy.when && (
            <span className="rc-when">
              <Icon name="clock" size={11} /> {remedy.when}
            </span>
          )}
        </div>
      </div>
      <span className="rc-chev">
        <Icon name="chev" size={18} />
      </span>
    </button>
  );
}
