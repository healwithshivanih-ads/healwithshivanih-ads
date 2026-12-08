/**
 * Lab Vault — shared, pure lab view-model logic.
 *
 * Phase 1 of docs/LAB_VAULT_SPEC.md. Single source of truth for:
 *  - the range primitives (`rangeStatus`, `findCatalogueLabTest`) — previously
 *    private inside health-trends.tsx, now ported here so the coach UI AND the
 *    client app (/app/[token]) share one implementation.
 *  - `buildLabVault()` — turns a client's `health_snapshots` + the lab catalogue
 *    + per-client overrides into grouped, client-facing `LabMarker`s.
 *
 * Deliberately PURE: no React, no "use server", no fs. Imports from
 * server-actions/clients are type-only (erased at compile time) so this module
 * carries no server runtime into the client bundle.
 *
 * Client-facing status is two-state by design (anxiety guardrail): "optimal" /
 * "explore" — never "red"/"abnormal". The richer 3-state (optimal/conventional-
 * gap/outside) stays in the coach UI.
 */

import type { Client } from "@/lib/fmdb/types";
import type { CatalogueLabRange, LabReferenceRanges, LabSexBand } from "@/lib/server-actions/clients";
import { LAB_PANELS } from "@/lib/fmdb/lab-panels";

export type LabSnapshot = NonNullable<Client["health_snapshots"]>[number];

/** Read a lab_test's `ranges_by_sex` block; undefined when it has none. */
export function parseRangesBySex(v: unknown): CatalogueLabRange["ranges_by_sex"] {
  if (!v || typeof v !== "object") return undefined;
  const n = (x: unknown): number | null =>
    typeof x === "number" && Number.isFinite(x) ? x : typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x)) ? Number(x) : null;
  const out: Partial<Record<"male" | "female", LabSexBand>> = {};
  for (const sex of ["male", "female"] as const) {
    const b = (v as Record<string, unknown>)[sex];
    if (!b || typeof b !== "object") continue;
    const r = b as Record<string, unknown>;
    out[sex] = { conventional_low: n(r.conventional_low), conventional_high: n(r.conventional_high), fm_optimal_low: n(r.fm_optimal_low), fm_optimal_high: n(r.fm_optimal_high) };
  }
  return Object.keys(out).length ? out : undefined;
}


// ── Range primitives (ported verbatim from health-trends.tsx) ─────────────────

export function rangeStatus(
  value: number,
  range?: { optimal_low?: number; optimal_high?: number },
): "optimal" | "outside" | null {
  if (!range) return null;
  const { optimal_low, optimal_high } = range;
  if (optimal_low == null && optimal_high == null) return null;
  const tooLow = optimal_low != null && value < optimal_low;
  const tooHigh = optimal_high != null && value > optimal_high;
  return tooLow || tooHigh ? "outside" : "optimal";
}

// ── Client-app sensitivity gate ───────────────────────────────────────────
// Markers too alarming/sensitive to surface in the self-serve client Lab Vault.
// Primary mechanism is the catalogue `client_visible: false` flag (precise,
// coach-editable). This regex list is a SAFETY NET that also hides sensitive
// markers whose raw name never resolved to a catalogue entry (variant spellings
// / new labs), so a stray "CA 27.29" or "Body Fat %" can't leak through the
// "Other" bucket. Coach-side surfaces never call buildLabVault, so nothing here
// affects what the coach sees. Keep patterns specific to avoid false hides.
const CLIENT_HIDDEN_MARKER_PATTERNS: RegExp[] = [
  // Tumour / cancer markers
  /\bpsa\b/, /\bcea\b/, /\bca[\s-]?125\b/, /\bca[\s-]?15[\s.-]?3\b/,
  /\bca[\s-]?19[\s.-]?9\b/, /\bca[\s-]?27\b/, /cancer antigen/, /tumou?r marker/,
  /alpha[\s-]?feto/, /\bafp\b/, /\bpsa[\s-]?(total|free)\b/,
  // Algorithmic disease-risk / propensity scores
  /disease propensity/, /disease risk score/,
  // Body-composition fat metrics (body-image sensitive)
  /body[\s-]?fat/, /fat[\s-]?mass/, /android[\s-]?fat/, /gynoid[\s-]?fat/,
  /android[\s/]?gynoid/, /adiposity/,
  // Cardiac-injury, infectious-disease, psych-drug levels
  /troponin/, /\bhcv\b/, /hepatitis/, /\bhbsag\b/, /\bhiv\b/, /lithium/,
];

/** True if a marker name should be hidden from the client Lab Vault by the
 *  safety-net patterns above (independent of the catalogue flag). */
export function isClientHiddenMarkerName(testName: string): boolean {
  const n = testName.trim().toLowerCase();
  if (!n) return false;
  return CLIENT_HIDDEN_MARKER_PATTERNS.some((re) => re.test(n));
}

const _escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** True when `sub` occurs in `hay` as WHOLE token(s) (word-boundary), not as a
 *  substring inside a word. Guards against a short catalogue alias ("se", "k",
 *  "na", "ca", "pt") matching inside an unrelated word ("serum", "leukocyte",
 *  "hexokinase", "calculated", "sgpt") — the class of bug that made the client
 *  Lab Vault show Magnesium as "Selenium", glucose as "Sodium", eGFR as
 *  "Potassium". Min 3 chars: 1–2 char aliases never fuzzy-match. */
function tokenIncludes(hay: string, sub: string): boolean {
  if (sub.length < 3) return false;
  // One compiled pattern per key (speed only — a non-global RegExp keeps no
  // state between .test calls). Every marker is tried against every catalogue
  // key, so compiling afresh each time dominated the vault build.
  let re = _tokenRe.get(sub);
  if (!re) {
    re = new RegExp(`(?:^|[^a-z0-9])${_escRe(sub)}(?:[^a-z0-9]|$)`, "i");
    _tokenRe.set(sub, re);
  }
  return re.test(hay);
}
const _tokenRe = new Map<string, RegExp>();
/** Ratio / compound test names — a marker like "Creatinine" or "Albumin" must
 *  not fuzzy-match a compound entry ("spot urine calcium/creatinine ratio",
 *  "albumin/globulin ratio") just because its name is a token inside it. */
const isCompoundName = (s: string) => /\bratio\b|\/|-to-|\bindex\b/i.test(s);
/** A RATIO is never one of its parts. cl-911's report printed "Trig/HDL Ratio"
 *  (1.45); the whole-token match found "trig", an alias of Triglycerides, and
 *  the client app listed a second "Triglycerides" at 1.45 against the 0-150
 *  mg/dL range. A ratio marker only fuzzy-matches an entry that is itself a
 *  ratio (any of its keys is compound), by any of that entry's keys ("NLR"). */
const isRatioName = (s: string) => /\bratio\b|-to-/i.test(s);

/**
 * Find the catalogue LabTest record matching a free-form test name.
 * Exact match-key first; then WHOLE-TOKEN (word-boundary) fuzzy matching with
 * three guards so a marker never lands on an unrelated test:
 *  - min 3-char keys, matched only at word boundaries (kills "se"⊂"serum");
 *  - the "marker name inside a longer key" direction is refused when either
 *    side is a ratio/compound (kills "Creatinine"→"…/creatinine ratio");
 *  - when a value is supplied, a fuzzy candidate whose value is grossly outside
 *    its own conventional range is rejected (kills a ratio 0.68 landing on ApoB
 *    50–130). Exact matches are always trusted.
 */
export function findCatalogueLabTest(
  testName: string,
  catalogue: CatalogueLabRange[],
  opts?: { value?: number; unit?: string },
): CatalogueLabRange | null {
  const raw = testName.trim().toLowerCase();
  if (!raw) return null;
  // Report spellings put dashes and colons between words ("Eosinophils -
  // Absolute Count"); fold them to spaces so the catalogue's own spelling can
  // match exactly instead of falling to a shorter fuzzy key (cl-911).
  const needle = raw.replace(/\s*[-–—:,]\s*/g, " ").replace(/\s+/g, " ").trim();
  // 1. Exact match-key — trustworthy, always wins.
  for (const t of catalogue) {
    if (t.match_keys.includes(raw) || t.match_keys.includes(needle)) return t;
  }
  // 2. Whole-token fuzzy match with the guards above. Pick the MOST-SPECIFIC
  //    candidate (longest matched key) so "Non-HDL Cholesterol (Calculated)"
  //    lands on "Non-HDL Cholesterol", not "HDL".
  const needleCompound = isCompoundName(needle);
  const val = opts?.value;
  let best: { t: CatalogueLabRange; score: number } | null = null;
  for (const t of catalogue) {
    for (const key of t.match_keys) {
      if (key.length < 3) continue;
      if (isRatioName(needle) && !t.match_keys.some(isCompoundName)) continue;
      const hit =
        tokenIncludes(needle, key) ||
        (!needleCompound && !isCompoundName(key) && tokenIncludes(key, needle));
      if (!hit) continue;
      // Compare in the catalogue's unit: 1 ×10³/µL is 1000 cells/µL, not 1.
      const f = opts?.unit && t.units ? unitScale(opts.unit, t.units) : 1;
      const v = val != null && f ? val / f : val;
      if (
        v != null &&
        t.conventional_high != null &&
        t.conventional_low != null &&
        (v > t.conventional_high * 5 || (t.conventional_low > 0 && v < t.conventional_low / 5))
      ) {
        continue; // value grossly outside this test's range → wrong match
      }
      if (!best || key.length > best.score) best = { t, score: key.length };
    }
  }
  return best?.t ?? null;
}

// ── System grouping (keyed off LAB_PANELS — the catalogue has no category) ────

const _lc = (s: string) => s.trim().toLowerCase();
const PANEL_INDEX = LAB_PANELS.flatMap((p) =>
  // Bundle groups (items carry `components` + their own `system`) index each
  // bundle's component markers to that bundle's system, so a result like
  // "Serum Creatinine" classifies as Kidney instead of falling through to
  // "Other" now that it lives inside the KFT bundle rather than as its own lab.
  p.labs.some((l) => l.components && l.components.length)
    ? p.labs.map((l) => ({
        system: l.system ?? p.group,
        icon: l.icon ?? p.icon,
        keys: [l.name, ...(l.components ?? [])].map(_lc).filter(Boolean),
      }))
    : [
        {
          system: p.group,
          icon: p.icon,
          keys: p.labs.map((l) => _lc(l.name)).filter(Boolean),
        },
      ],
);

/** Urine and stool panels list blood-sounding words too ("Bilirubin", "WBC",
 *  "Glucose"): a marker files there only when its own name says urine/stool. */
const isUrineName = (c: string) => /urine|urinary|\bacr\b|microalb|\buacr\b/.test(c);
const isStoolName = (c: string) => /stool|f(a)?ecal|occult/.test(c);
const panelAllowed = (system: string, c: string) =>
  !(/urine/i.test(system) && !isUrineName(c)) && !(/stool/i.test(system) && !isStoolName(c));

/** Map a marker name → its FM lab-panel system (Thyroid / Iron / …) or "Other". */
export function markerSystem(
  testName: string,
  catalogueDisplay?: string,
): { system: string; icon: string } {
  const cands = [testName, catalogueDisplay]
    .filter((s): s is string => !!s)
    .map((s) => s.trim().toLowerCase());
  // Exact key — with the same urine/stool guard as the fuzzy pass (cl-911:
  // a blood "Bilirubin" filed under Urine through the exact loop).
  for (const c of cands) {
    for (const p of PANEL_INDEX) {
      if (p.keys.includes(c) && panelAllowed(p.system, c)) return { system: p.system, icon: p.icon };
    }
  }
  // Fuzzy, two tiers:
  //  A. a panel key INSIDE the name — the LONGEST key wins ("thyroglobulin"
  //     beats the liver panel's "globulin"; round 7, 21 Nov 2026);
  //  B. only when A finds nothing: the name inside a key, as WHOLE words — the
  //     SHORTEST such key wins, so "Urea" lands on "Blood Urea" (Kidney), not
  //     "H. pylori Urea Breath Test" (Gut), and "AST" on "SGOT (AST)" (Liver),
  //     never inside "fasting" (Adrenal) (cl-911, 8 Dec 2026).
  const sing = (x: string) => x.replace(/ies\b/g, "y").replace(/(\w{3})s\b/g, "$1");
  let bestA: { system: string; icon: string; len: number } | null = null;
  let bestB: { system: string; icon: string; len: number } | null = null;
  for (const c of cands) {
    const cs = sing(c);
    for (const p of PANEL_INDEX) {
      if (!panelAllowed(p.system, c)) continue;
      for (const k of p.keys) {
        const ks = sing(k);
        if (k.length >= 4 && cs.includes(ks)) {
          if (!bestA || k.length > bestA.len) bestA = { system: p.system, icon: p.icon, len: k.length };
        } else if (cs.length >= 3 && tokenIncludes(ks, cs)) {
          if (!bestB || k.length < bestB.len) bestB = { system: p.system, icon: p.icon, len: k.length };
        }
      }
    }
  }
  const best = bestA ?? bestB;
  return best ? { system: best.system, icon: best.icon } : { system: "Other", icon: "🧪" };
}

// ── View-model ────────────────────────────────────────────────────────────────

export type LabClientStatus = "optimal" | "explore" | "no_reference";
export type LabVaultMode = "plan" | "discovery";

export interface LabRangeBand {
  low?: number;
  high?: number;
  unit?: string;
}

export interface LabMarker {
  /** stable key — catalogue slug when matched, else slugified name */
  key: string;
  /** raw name as recorded on the snapshot */
  testName: string;
  /** catalogue display_name when matched, else the raw name */
  displayName: string;
  unit: string;
  latestValue: number;
  latestDate: string;
  prevValue: number | null;
  /** latest − previous, rounded to 2dp; null with a single point */
  delta: number | null;
  status: LabClientStatus;
  /** FM-optimal band: per-client override wins, else catalogue */
  fmOptimal: (LabRangeBand & { source: "client" | "catalogue" }) | null;
  /** standard "normal" band — catalogue only */
  conventional: LabRangeBand | null;
  system: string;
  systemIcon: string;
  /** true when the plan is actively targeting this marker (plan tier) */
  targetedByPlan: boolean;
  /** coach-authored catalogue note for the side it's out on — plan-tier context */
  interpretation?: string;
  /** value unit and reference-range unit disagree → don't assert a status */
  unitMismatch: boolean;
  /** time series, oldest → newest */
  trend: { date: string; value: number }[];
  /** ≥2 points → render a sparkline */
  hasTrend: boolean;
}

export interface LabGroup {
  system: string;
  icon: string;
  markers: LabMarker[];
}

export interface LabVault {
  groups: LabGroup[];
  /** plan mode → plan-targeted markers; discovery mode → status==="explore" */
  pinned: LabMarker[];
  summary: { total: number; optimal: number; explore: number; noReference: number };
  /** latest snapshot date across all markers, null when empty */
  asOf: string | null;
  /** which tier this vault was built for — drives client-facing vocabulary */
  mode: LabVaultMode;
}

export interface LabVaultOptions {
  mode: "plan" | "discovery";
  /** marker names/slugs the plan is actively targeting (plan-mode pin source) */
  targetedMarkers?: string[];
  /** the client's concern areas (conditions + goals) — used to order the system
   *  groups so the most relevant panels surface first (after the pinned set). */
  concernTerms?: string[];
  /** client.sex as written ("M", "Male", "female", …). Picks the band of a
   *  catalogue entry whose usual range differs by sex. */
  sex?: string;
}

/** "male" | "female" | null from a client.sex value. */
export function sexKey(sex?: string): "male" | "female" | null {
  const s = (sex ?? "").trim().toLowerCase();
  if (/^(m|male|man)$/.test(s)) return "male";
  if (/^(f|female|woman)$/.test(s)) return "female";
  return null;
}

/** The catalogue bands that apply to THIS client. An entry with sex-specific
 *  bands gives the client's own band; when the client's sex is unknown or the
 *  entry has no band for it, there is NO band — never the other sex's (cl-911,
 *  8 Dec 2026: a man's haematocrit 47.3% read "above 36-46", the female band). */
export function catalogueBands(
  t: Pick<CatalogueLabRange, "conventional_low" | "conventional_high" | "fm_optimal_low" | "fm_optimal_high" | "ranges_by_sex">,
  sex?: string,
): { conventional_low: number | null; conventional_high: number | null; fm_optimal_low: number | null; fm_optimal_high: number | null; bySex: boolean } {
  const by = t.ranges_by_sex;
  if (by && Object.keys(by).length) {
    const k = sexKey(sex);
    const b = k ? by[k] : undefined;
    return {
      conventional_low: b?.conventional_low ?? null,
      conventional_high: b?.conventional_high ?? null,
      fm_optimal_low: b?.fm_optimal_low ?? null,
      fm_optimal_high: b?.fm_optimal_high ?? null,
      bySex: true,
    };
  }
  return {
    conventional_low: t.conventional_low ?? null,
    conventional_high: t.conventional_high ?? null,
    fm_optimal_low: t.fm_optimal_low ?? null,
    fm_optimal_high: t.fm_optimal_high ?? null,
    bySex: false,
  };
}

const STATUS_ORDER: Record<LabClientStatus, number> = {
  explore: 0,
  optimal: 1,
  no_reference: 2,
};

function normUnit(u?: string): string {
  let s = (u ?? "").trim().toLowerCase().replace(/\s+/g, "").replace(/μ|µ/g, "u");
  // Known equivalences — same numeric scale, different notation. Without these,
  // a textual difference would wrongly suppress a valid range comparison.
  if (s === "uiu/ml") s = "miu/l"; // 1 µIU/mL ≡ 1 mIU/L (thyroid, insulin)
  if (s === "meq/l") s = "mmol/l"; // monovalent ions Na/K/Cl: 1 mEq/L ≡ 1 mmol/L
  if (s === "ug/mg" || s === "mg/gcreatinine" || s === "mg/gcr") s = "mg/g"; // UACR: 1 µg/mg ≡ 1 mg/g (cl-911)
  // Cell counts: "X 10³/µL", "10^3/uL", "thou/uL", "k/uL" are one unit;
  // "cells/µL", "/cumm", "cells/cu.mm" another (1000× smaller).
  if (/^(x)?10(\^|\*)?(3|³)\/(ul|cumm|cu\.mm|mm3)$|^(thou|k)\/ul$/.test(s)) s = "10^3/ul";
  if (/^(cells)?\/(ul|cumm|cu\.mm|mm3)$/.test(s)) s = "/ul";
  return s;
}

/** Factor that turns a band in `refUnit` into `valueUnit` (1 = same unit),
 *  or null when the two cannot be compared. Only cell counts convert:
 *  a band of 30–350 cells/µL is 0.03–0.35 ×10³/µL. */
export function unitScale(valueUnit?: string, refUnit?: string): number | null {
  const a = normUnit(valueUnit), b = normUnit(refUnit);
  if (!a || !b || a === b) return 1;
  if (a === "10^3/ul" && b === "/ul") return 1 / 1000;
  if (a === "/ul" && b === "10^3/ul") return 1000;
  return null;
}

// Concern keywords (matched against the client's conditions + goals) that make a
// given lab-panel system relevant — drives group ordering. Keyed by LAB_PANELS
// group name. Soft signal only; non-matches just keep their default order.
const SYSTEM_CONCERN_HINTS: Record<string, string[]> = {
  "Thyroid Function": ["thyroid", "hashimoto", "hypothyroid", "hyperthyroid", "graves", "goit", "tsh", "tpo"],
  "Blood Sugar & Insulin": ["diabet", "insulin", "blood sugar", "glucose", "hba1c", "prediab", "pcos", "metabolic syndrome", "weight"],
  "Inflammation": ["inflamm", "crp", "autoimmun", "arthrit", "pain", "fatigue", "long covid", "histamine", "mcas"],
  "Lipids": ["cholesterol", "lipid", "ldl", "hdl", "triglycer", "dyslipid", "statin"],
  "Blood Count": ["anaem", "anemia", "iron", "fatigue", "blood count", "cbc", "platelet"],
  "Kidney": ["kidney", "renal", "egfr", "creatinine", "urea", "uric acid", "kft"],
  "Liver": ["liver", "fatty liver", "hepatic", "sgot", "sgpt", "bilirubin", "lft"],
  "Advanced Kidney & Metabolic": ["kidney", "renal", "egfr", "creatinine", "metabolic", "cystatin"],
  "Nutrients": ["vitamin", "deficien", "b12", "vit d", "magnesium", "zinc", "iron", "ferritin", "fatigue", "hair"],
  "Sex Hormones — Female": ["perimenopaus", "menopaus", "estrogen", "oestrogen", "progesterone", "pcos", "fertil", "period", "cycle", "amenorr", "pms", "hormone", "fibroid", "endometrios"],
  "Sex Hormones — Common": ["testosterone", "shbg", "dhea", "prolactin", "pcos", "hormone", "libido", "androgen", "acne"],
  "Adrenal & Stress": ["adrenal", "cortisol", "stress", "burnout", "fatigue", "hpa", "sleep", "anxiety"],
  "Cardiovascular Risk": ["cardiovascular", "heart", "apob", "lp(a)", "lipoprotein", "cardiac", "cholesterol"],
  "Methylation & Genetics": ["methylat", "mthfr", "comt", "homocysteine", "genetic"],
  "Autoimmune Screening": ["autoimmun", "ana", "lupus", "rheumatoid", "celiac", "coeliac", "gluten", "hashimoto", "arthrit"],
  "Cancer Screening": ["cancer", "oncolog", "tumor", "tumour", "malignan"],
  "Gut Health": ["gut", "ibs", "sibo", "bloat", "h. pylori", "h pylori", "reflux", "gerd", "constipat", "diarrh", "leaky gut", "digest", "gastro"],
};

/**
 * Build the client-facing lab vault from a client's snapshots.
 *
 * @param snapshots  client.health_snapshots (any order)
 * @param catalogue  loadLabTestsCatalogueAction() output
 * @param refRanges  client.lab_reference_ranges (per-client FM-optimal overrides)
 * @param options    mode + plan-targeted marker names (Phase 2 wires these from
 *                   plan.lab_followups / monitoring markers)
 */
export function buildLabVault(
  snapshots: LabSnapshot[],
  catalogue: CatalogueLabRange[],
  refRanges: LabReferenceRanges,
  options: LabVaultOptions,
): LabVault {
  const sorted = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));

  // Time series per test_name (latest non-empty unit wins).
  const series = new Map<string, { points: { date: string; value: number }[]; unit: string }>();
  for (const snap of sorted) {
    for (const lv of snap.lab_values ?? []) {
      const num = parseFloat(lv.value);
      if (isNaN(num)) continue;
      const name = lv.test_name.trim();
      if (!name) continue;
      const entry = series.get(name) ?? { points: [], unit: lv.unit ?? "" };
      entry.points.push({ date: snap.date, value: num });
      if (lv.unit) entry.unit = lv.unit;
      series.set(name, entry);
    }
  }

  const targeted = (options.targetedMarkers ?? [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const markers: LabMarker[] = [];
  for (const [testName, { points, unit }] of Array.from(series.entries())) {
    points.sort((a, b) => a.date.localeCompare(b.date));
    const latest = points[points.length - 1];
    const prev = points.length > 1 ? points[points.length - 2] : null;

    const match = findCatalogueLabTest(testName, catalogue, { value: latest.value, unit });

    // Client-app sensitivity gate: drop markers the catalogue flags coach-only
    // (client_visible === false), or that match the sensitive-name safety net
    // even when unresolved. These never enter any group, the pinned set, or the
    // summary count — the client simply never sees them. Coach surfaces don't
    // use buildLabVault, so their view is unaffected.
    if (match?.client_visible === false || isClientHiddenMarkerName(testName)) {
      continue;
    }

    const override = refRanges[testName];
    const cat = match ? catalogueBands(match, options.sex) : null;

    let fmOptimal: (LabRangeBand & { source: "client" | "catalogue" }) | null =
      override && (override.optimal_low != null || override.optimal_high != null)
        ? { low: override.optimal_low, high: override.optimal_high, unit: override.unit, source: "client" as const }
        : match && cat && (cat.fm_optimal_low != null || cat.fm_optimal_high != null)
        ? { low: cat.fm_optimal_low ?? undefined, high: cat.fm_optimal_high ?? undefined, unit: match.units, source: "catalogue" as const }
        : null;

    let conventional: LabRangeBand | null =
      match && cat && (cat.conventional_low != null || cat.conventional_high != null)
        ? { low: cat.conventional_low ?? undefined, high: cat.conventional_high ?? undefined, unit: match.units }
        : null;

    // If the value's unit and the reference band's unit disagree, the numeric
    // comparison is invalid — don't assert optimal/explore. A cell count in
    // ×10³/µL against a cells/µL band is the same measure: rescale the band.
    const refUnit = fmOptimal?.unit ?? conventional?.unit;
    const scale = unitScale(unit, refUnit);
    const unitMismatch = scale === null;
    const rescale = <B extends LabRangeBand>(b: B | null): B | null => {
      if (!b || scale === null || scale === 1) return b;
      const r = (x?: number) => (x === undefined ? undefined : Math.round(x * scale * 1000) / 1000);
      return { ...b, low: r(b.low), high: r(b.high), unit };
    };
    if (scale !== null && scale !== 1) {
      fmOptimal = rescale(fmOptimal);
      conventional = rescale(conventional);
    }

    const rs = rangeStatus(
      latest.value,
      fmOptimal ? { optimal_low: fmOptimal.low, optimal_high: fmOptimal.high } : undefined,
    );
    const status: LabClientStatus = unitMismatch
      ? "no_reference"
      : rs === "optimal"
      ? "optimal"
      : rs === "outside"
      ? "explore"
      : "no_reference";

    const { system, icon } = markerSystem(testName, match?.display_name);

    const keyset = [testName.toLowerCase(), match?.slug?.toLowerCase(), match?.display_name?.toLowerCase()]
      .filter((s): s is string => !!s);
    const targetedByPlan =
      targeted.length > 0 &&
      targeted.some((t) => keyset.some((k) => k === t || k.includes(t) || t.includes(k)));

    let interpretation: string | undefined;
    if (match && !unitMismatch) {
      if (fmOptimal?.low != null && latest.value < fmOptimal.low) interpretation = match.interpretation_low;
      else if (fmOptimal?.high != null && latest.value > fmOptimal.high) interpretation = match.interpretation_high;
    }

    markers.push({
      key: match?.slug ?? testName.toLowerCase().replace(/\s+/g, "-"),
      testName,
      displayName: match?.display_name ?? testName,
      unit,
      latestValue: latest.value,
      latestDate: latest.date,
      prevValue: prev?.value ?? null,
      delta: prev ? Math.round((latest.value - prev.value) * 100) / 100 : null,
      status,
      fmOptimal,
      conventional,
      system,
      systemIcon: icon,
      targetedByPlan,
      interpretation,
      unitMismatch,
      trend: points,
      hasTrend: points.length >= 2,
    });
  }

  // ── Collapse name-variants of the SAME test ────────────────────────────────
  // The series above is keyed by raw test_name, so two names that resolve to
  // the same catalogue marker (e.g. "CRP" + "hsCRP" → hs-crp) render as two
  // look-alike cards. Group by catalogue key and keep one card per test:
  //   - keep the most recent (latestDate, tie → more points → longer name);
  //   - merge trend points from SAME-unit siblings (dedupe by date, latest wins)
  //     so a marker recorded under different names across reports shows one
  //     continuous trend;
  //   - a sibling with a DIFFERENT unit is a genuinely different measurement
  //     (e.g. total vs active B12) — keep it separate but fall back to its raw
  //     name so the two don't look identical.
  const byKey = new Map<string, LabMarker[]>();
  for (const m of markers) {
    const arr = byKey.get(m.key);
    if (arr) arr.push(m);
    else byKey.set(m.key, [m]);
  }
  const deduped: LabMarker[] = [];
  for (const group of Array.from(byKey.values())) {
    if (group.length === 1) {
      deduped.push(group[0]);
      continue;
    }
    const keep = [...group].sort(
      (a, b) =>
        b.latestDate.localeCompare(a.latestDate) ||
        b.trend.length - a.trend.length ||
        b.testName.length - a.testName.length,
    )[0];
    const byDate = new Map<string, number>();
    for (const m of group) {
      if (normUnit(m.unit) !== normUnit(keep.unit)) continue;
      for (const p of m.trend) byDate.set(p.date, p.value); // latest write wins
    }
    // ensure the kept card's own latest value wins for its date
    byDate.set(keep.latestDate, keep.latestValue);
    const mergedTrend = Array.from(byDate.entries())
      .map(([date, value]) => ({ date, value }))
      .sort((a, b) => a.date.localeCompare(b.date));
    keep.trend = mergedTrend;
    keep.hasTrend = mergedTrend.length >= 2;
    if (mergedTrend.length > 1) {
      keep.prevValue = mergedTrend[mergedTrend.length - 2].value;
      keep.delta =
        Math.round((keep.latestValue - keep.prevValue) * 100) / 100;
    } else {
      keep.prevValue = null;
      keep.delta = null;
    }
    deduped.push(keep);
    for (const m of group) {
      if (m === keep) continue;
      if (normUnit(m.unit) !== normUnit(keep.unit)) {
        deduped.push({ ...m, displayName: m.testName });
      }
    }
  }
  markers.length = 0;
  markers.push(...deduped);

  // Group by system.
  const groupMap = new Map<string, LabGroup>();
  for (const m of markers) {
    let g = groupMap.get(m.system);
    if (!g) {
      g = { system: m.system, icon: m.systemIcon, markers: [] };
      groupMap.set(m.system, g);
    }
    g.markers.push(m);
  }
  const groups = Array.from(groupMap.values());
  for (const g of groups) {
    g.markers.sort(
      (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.displayName.localeCompare(b.displayName),
    );
  }
  // Order: "Other" always last; otherwise concern-relevant systems first, then
  // systems with more flagged markers, then alphabetical.
  const concernBlob = (options.concernTerms ?? []).join(" | ").toLowerCase();
  const relevance = (system: string): number => {
    const hints = SYSTEM_CONCERN_HINTS[system];
    if (!hints || !concernBlob) return 0;
    let s = 0;
    for (const h of hints) if (concernBlob.includes(h)) s++;
    return s;
  };
  const exploreCount = (g: LabGroup): number => g.markers.filter((m) => m.status === "explore").length;
  groups.sort((a, b) => {
    const ao = a.system === "Other" ? 1 : 0;
    const bo = b.system === "Other" ? 1 : 0;
    if (ao !== bo) return ao - bo;
    const dr = relevance(b.system) - relevance(a.system);
    if (dr !== 0) return dr;
    const de = exploreCount(b) - exploreCount(a);
    if (de !== 0) return de;
    return a.system.localeCompare(b.system);
  });

  const pinned =
    options.mode === "plan"
      ? markers.filter((m) => m.targetedByPlan)
      : markers.filter((m) => m.status === "explore");

  const summary = {
    total: markers.length,
    optimal: markers.filter((m) => m.status === "optimal").length,
    explore: markers.filter((m) => m.status === "explore").length,
    noReference: markers.filter((m) => m.status === "no_reference").length,
  };

  return {
    groups,
    pinned,
    summary,
    asOf: sorted.length ? sorted[sorted.length - 1].date : null,
    mode: options.mode,
  };
}

// ── Display-string helpers (scope-safe, shared by both tiers' UI) ─────────────

/** Umbrella noun for out-of-optimal markers, tier-aware. Active/plan clients must
 *  NOT see "worth exploring" (that's the discovery conversion framing). */
export function exploreNoun(mode: LabVaultMode = "discovery"): string {
  return mode === "plan" ? "we’re working on" : "worth exploring";
}

export function clientStatusLabel(s: LabClientStatus, mode: LabVaultMode = "discovery"): string {
  if (s === "optimal") return "In optimal range";
  if (s === "explore") return mode === "plan" ? "Working on it" : "Worth exploring";
  return "No reference on file";
}

/** Lead-with-positive summary line. */
export function vaultSummaryLine(summary: LabVault["summary"], mode: LabVaultMode = "discovery"): string {
  const parts: string[] = [];
  if (summary.optimal) parts.push(`${summary.optimal} in optimal range`);
  if (summary.explore) parts.push(`${summary.explore} ${exploreNoun(mode)}`);
  return parts.join(" · ") || "No markers on file yet";
}
