"""Launch quality check: nothing reaches a client's phone until it passes.

Run before an app link is shared, when a client moves to maintenance, and when a
programme reaches its end. CLI: ``fm-database-web/scripts/launch-check.py``.
The checklist this implements, item by item: ``docs/claude/launch-checklist.md``.

Why it exists. Sanjay (cl-911) went live on 5 Dec 2026 and took three days of
fixes after the link was shared: no menu, an exercise written as prose, a lab
order stuck at "paid", a fortnightly vitamin D ticked daily, a "3-egg" recipe on
a 2-egg breakfast. ``check_plan`` said "0 findings — clean" through all of it,
because it reads the plan YAML and none of those were in the plan. This module
reads the plan AND what the client actually sees.

Three kinds of line:
  PASS  checked, fine.
  FAIL  checked, wrong. The link is not shared until it is fixed.
  LOOK  a person must look (a coach decision, or something a program cannot
        judge). The skill ``/launch-check`` walks these.
plus N/A for items that do not apply at this moment (maintenance, expiry).

Rules this module keeps:
  - $0. No Anthropic call, no paid import. Network only to our own app servers
    (the local coach server, and Fly's print page), and ``--offline`` skips it.
  - Read-only. It never writes client data or plans: it reports, the coach decides.
  - Never on a lapsed, archived or prospect client (``refuse``); the lifecycle
    comes from the one resolver, ``lifecycle.py::resolve_lifecycle``.
  - Reuse, never re-implement: plan-check (``check_plan``), the condition
    concepts (``supplement_clash``), ``drug_match``, ``dairy``, ``allergies``,
    ``exercise_screen``, ``exercise_links``, ``menu_vs_plan``, the food cautions
    and ``refuse_if_expired``'s own test.
  - The client app must NOT be opened on Fly to check it: every ``/app/<token>``
    render there is logged as a client open (``app-opens.ts``) and would fake
    adoption and dormancy. App data is read from the LOCAL coach server, which
    renders the same ``loadClientAppData`` without logging; Fly is checked
    through the print page, which logs nothing.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import sys
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable, Optional

import yaml

FMDB_ROOT = Path(__file__).resolve().parents[2]  # fm-database/
REPO_ROOT = FMDB_ROOT.parent
WEB_SCRIPTS = REPO_ROOT / "fm-database-web" / "scripts"
DATA_DIR = FMDB_ROOT / "data"

PASS, FAIL, LOOK, NA = "PASS", "FAIL", "LOOK", "N/A"
MOMENTS = ("launch", "maintenance", "expiry")

DEFAULT_BASE_URL = "http://localhost:3002"
DEFAULT_FLY_URL = "https://theochretree-coach.fly.dev"

MAINTENANCE_MAX_SUPPLEMENTS = 3
RENEWAL_LEAD_DAYS = 2           # renewal letter goes 2 days before the end (renewal-offer.ts)
ENDED_GRACE_DAYS = 14           # lifecycle.py: lapsed 14 days after the end


# ── results ──────────────────────────────────────────────────────────────────


@dataclass
class Result:
    status: str      # PASS | FAIL | LOOK | N/A
    id: str          # group.item, e.g. "menu.weeks"
    message: str
    how: str = ""    # where to look / how to fix

    @property
    def group(self) -> str:
        return self.id.split(".", 1)[0]

    def as_dict(self) -> dict:
        return {"status": self.status, "id": self.id, "group": self.group,
                "message": self.message, "how": self.how}


def ok(id_: str, msg: str, how: str = "") -> Result:
    return Result(PASS, id_, msg, how)


def fail(id_: str, msg: str, how: str = "") -> Result:
    return Result(FAIL, id_, msg, how)


def look(id_: str, msg: str, how: str = "") -> Result:
    return Result(LOOK, id_, msg, how)


def na(id_: str, msg: str) -> Result:
    return Result(NA, id_, msg)


# ── context ──────────────────────────────────────────────────────────────────


def _http_get(url: str, timeout: float = 60.0) -> tuple[int, str]:
    req = urllib.request.Request(url, headers={"User-Agent": "launch-check"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 — our own servers
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception as e:  # noqa: BLE001 — a dead server is a result, not a crash
        return 0, f"{type(e).__name__}: {e}"


@dataclass
class Ctx:
    root: Path
    client_id: str
    client: dict
    plan: Optional[dict]
    plan_slug: Optional[str]
    lifecycle: dict
    moment: str
    today: dt.date
    staging: Optional[Path] = None
    app: Optional[dict] = None
    app_error: Optional[str] = None
    base_url: Optional[str] = DEFAULT_BASE_URL
    fly_url: Optional[str] = DEFAULT_FLY_URL
    offline: bool = False
    data_dir: Path = DATA_DIR
    fetch: Callable[[str], tuple[int, str]] = _http_get
    _cache: dict = field(default_factory=dict)

    # lazy, shared between checks ------------------------------------------
    def catalogue(self) -> Any:
        if "cat" not in self._cache:
            from fmdb.validator import load_all
            self._cache["cat"] = load_all(self.data_dir)
        return self._cache["cat"]

    def raw_dir(self, sub: str) -> dict[str, dict]:
        """Catalogue entries of one kind as plain dicts, keyed by slug AND alias."""
        key = f"raw:{sub}"
        if key not in self._cache:
            idx: dict[str, dict] = {}
            d = self.data_dir / sub
            for p in sorted(d.glob("*.yaml")) if d.exists() else []:
                if p.name.startswith("_"):
                    continue
                try:
                    doc = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
                except Exception:  # noqa: BLE001
                    continue
                if not isinstance(doc, dict) or not doc.get("slug"):
                    continue
                idx.setdefault(str(doc["slug"]), doc)
                for a in doc.get("aliases") or []:
                    idx.setdefault(str(a), doc)
            self._cache[key] = idx
        return self._cache[key]

    def drug_records(self) -> list[dict]:
        if "drugs" not in self._cache:
            out = []
            for slug, d in self.raw_dir("drug_depletions").items():
                if slug == d.get("slug"):
                    out.append({"slug": d["slug"], "drug_name": d.get("drug_name", ""),
                                "drug_aliases": list(d.get("drug_aliases") or [])})
            self._cache["drugs"] = out
        return self._cache["drugs"]

    @property
    def nutrition(self) -> dict:
        return (self.plan or {}).get("nutrition") or {}

    @property
    def is_maintenance(self) -> bool:
        return bool((self.plan or {}).get("is_maintenance")) or self.moment == "maintenance"


# ── small helpers ────────────────────────────────────────────────────────────


def _fold(text: Any) -> str:
    from fmdb.plan.supplement_clash import fold
    return fold(str(text or ""))


def _has_term(text: str, term: str) -> bool:
    from fmdb.plan.supplement_clash import has_term
    return has_term(text, term)


def _ymd(v: Any) -> Optional[dt.date]:
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    if isinstance(v, str) and len(v) >= 10:
        try:
            return dt.date.fromisoformat(v[:10])
        except ValueError:
            return None
    return None


def _as_list(v: Any) -> list:
    if v is None or v == "":
        return []
    return list(v) if isinstance(v, (list, tuple)) else [v]


def _load_yaml(path: Path) -> Any:
    try:
        return yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError):
        return None


def _scripts_on_path() -> None:
    if str(WEB_SCRIPTS) not in sys.path:
        sys.path.insert(0, str(WEB_SCRIPTS))


def _short(text: Any, n: int = 90) -> str:
    s = " ".join(str(text or "").split())
    return s if len(s) <= n else s[: n - 1] + "…"


# ── reading the app data out of the rendered page ────────────────────────────
#
# /app/<token> passes ClientAppData to a client component, so the whole object
# rides in the page's React flight payload (self.__next_f.push chunks). Rows are
# `id:JSON\n` or `id:T<hexlen>,<text>`; a string "$<id>:<path>" points into an
# earlier row (dedup), "$undefined" is undefined.


_FLIGHT_CHUNK = re.compile(r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)')


def _flight_rows(html: str) -> dict[str, tuple[str, str]]:
    flight = "".join(json.loads(c) for c in _FLIGHT_CHUNK.findall(html)).encode("utf-8")
    rows: dict[str, tuple[str, str]] = {}
    i, n = 0, len(flight)
    while i < n:
        j = flight.find(b":", i)
        if j < 0:
            break
        rid = flight[i:j].decode("utf-8", "replace")
        i = j + 1
        if flight[i:i + 1] == b"T":
            k = flight.index(b",", i)
            ln = int(flight[i + 1:k], 16)
            i = k + 1
            rows[rid] = ("T", flight[i:i + ln].decode("utf-8", "replace"))
            i += ln
        else:
            k = flight.find(b"\n", i)
            k = n if k < 0 else k
            rows[rid] = ("J", flight[i:k].decode("utf-8", "replace"))
            i = k + 1
    return rows


def _find_app_obj(o: Any) -> Optional[dict]:
    if isinstance(o, dict):
        if "weekMenus" in o and "clientId" in o:
            return o
        vals: Iterable = o.values()
    elif isinstance(o, list):
        vals = o
    else:
        return None
    for v in vals:
        r = _find_app_obj(v)
        if r is not None:
            return r
    return None


def parse_app_html(html: str) -> Optional[dict]:
    """ClientAppData from a rendered /app/<token> page, references resolved."""
    rows = _flight_rows(html)
    parsed: dict[str, Any] = {}

    def row(rid: str) -> Any:
        if rid not in parsed:
            kind, raw = rows.get(rid, ("J", "null"))
            if kind == "T":
                parsed[rid] = raw
            else:
                try:
                    parsed[rid] = json.loads(raw)
                except ValueError:
                    parsed[rid] = None
        return parsed[rid]

    def walk(node: Any, path: list[str]) -> Any:
        for key in path:
            # A React element row is ["$", type, key, props] in production and
            # carries extra debug fields (owner, stack, …) under `next dev`.
            if isinstance(node, list) and key == "props" and len(node) >= 4 and node[0] == "$":
                node = node[3]
            elif isinstance(node, list):
                try:
                    node = node[int(key)]
                except (ValueError, IndexError):
                    return None
            elif isinstance(node, dict):
                node = node.get(key)
            else:
                return None
        return node

    def resolve(v: Any, depth: int = 0) -> Any:
        if depth > 60:
            return v
        if isinstance(v, str) and v.startswith("$") and len(v) > 1:
            if v == "$undefined":
                return None
            if v.startswith("$$"):
                return v[1:]
            if v[1] in "DS":       # date / symbol
                return v[2:]
            m = re.match(r"^\$([0-9a-f]+)(?::(.*))?$", v)
            if m and m.group(1) in rows:
                target = walk(row(m.group(1)), (m.group(2) or "").split(":") if m.group(2) else [])
                return resolve(target, depth + 1)
            return v
        if isinstance(v, list):
            return [resolve(x, depth + 1) for x in v]
        if isinstance(v, dict):
            return {k: resolve(x, depth + 1) for k, x in v.items()}
        return v

    for rid, (kind, raw) in rows.items():
        if kind == "J" and '"weekMenus"' in raw and '"clientId"' in raw:
            found = _find_app_obj(row(rid))
            if found is not None:
                return resolve(found)
    return None


def load_app(ctx: Ctx) -> None:
    """Fill ctx.app from the local coach server (never Fly: see module doc)."""
    if ctx.app is not None or ctx.offline or not ctx.base_url:
        return
    token = str(ctx.client.get("app_token") or "")
    if len(token) < 16:
        ctx.app_error = "no app_token"
        return
    status, body = ctx.fetch(f"{ctx.base_url.rstrip('/')}/app/{token}")
    if status != 200:
        ctx.app_error = f"GET {ctx.base_url}/app/<token> → {status or body}"
        return
    try:
        ctx.app = parse_app_html(body)
    except Exception as e:  # noqa: BLE001
        ctx.app_error = f"could not read the app data from the page: {type(e).__name__}: {e}"
        return
    if ctx.app is None:
        ctx.app_error = "the page rendered but carried no app data (error screen?)"


# ── implied conditions: what the record says that active_conditions does not ──

# Drug class → the condition it is prescribed for. Soft where the class has
# other common uses (beta-blockers for anxiety, spironolactone for PCOS/acne,
# metformin for PCOS, PPIs for a one-off course).
_DRUG_CONDITION = {
    "ace-inhibitors-arbs": ("hypertension", True),
    "calcium-channel-blockers": ("hypertension", True),
    "thiazide-diuretics": ("hypertension", True),
    "beta-blockers": ("hypertension", False),
    "potassium-sparing-diuretics": ("hypertension", False),
    "metformin": ("diabetes", False),
    "glp1-agonists": ("diabetes", False),
    "statins": ("raised-lipids", True),
    "levothyroxine": ("hypothyroidism", True),
    "proton-pump-inhibitors": ("reflux", False),
}

# Phrases a coach or client writes in notes for a condition, beyond the concept
# file's own client terms.
_EXTRA_TERMS = {
    "hypertension": ["raised blood pressure", "raised bp", "high bp", "bp spike", "elevated bp",
                     "elevated blood pressure", "bp is high", "bp was high", "blood pressure spike"],
    "raised-lipids": ["high ldl", "high triglycerides", "hypertriglyceridemia"],
    "diabetes": ["type 2 diabetes", "t2dm", "diabetic"],
    "liver-disease": ["fatty liver", "grade 1 fatty", "grade 2 fatty"],
}


_NOTE_FIELDS = ("notes", "chief_complaint", "top_symptoms")
_NOTE_CONCEPTS = {"hypertension", "diabetes", "raised-lipids", "liver-disease", "hypothyroidism", "heart-disease",
                  "kidney-disease", "gout-urate"}
_NEGATED_BEFORE = re.compile(r"\b(?:no|not|never|without|denies|rule out|ruled out|risk of|family|father|mother"
                             r"|brother|sister|definition of|history of)\b[^.;|]*$")


def _marker_value(markers: list, *names: str) -> Optional[tuple[float, str]]:
    want = [n.lower() for n in names]
    for m in markers or []:
        if not isinstance(m, dict):
            continue
        name = str(m.get("marker_name") or m.get("name") or "").lower().strip()
        if name in want:
            try:
                return float(m.get("value")), str(m.get("marker_name") or name)
            except (TypeError, ValueError):
                continue
    return None


# (concept, marker names, threshold test, firm?)
_LAB_RULES: list[tuple[str, tuple[str, ...], Callable[[float], bool], bool, str]] = [
    ("diabetes", ("hba1c",), lambda v: v >= 6.5, True, "≥ 6.5 %"),
    ("diabetes", ("fasting glucose", "fasting blood sugar", "glucose fasting"), lambda v: v >= 126, True, "≥ 126 mg/dL"),
    ("raised-lipids", ("ldl", "ldl cholesterol", "ldl-c", "ldl cholesterol - direct"), lambda v: v >= 160, False, "≥ 160 mg/dL"),
    ("raised-lipids", ("triglycerides",), lambda v: v >= 200, False, "≥ 200 mg/dL"),
    ("kidney-disease", ("egfr",), lambda v: v < 60, False, "< 60"),
    ("hypothyroidism", ("tsh", "tsh - ultrasensitive"), lambda v: v > 10, True, "> 10"),
    ("gout-urate", ("uric acid",), lambda v: v > 7.0, False, "> 7 mg/dL"),
    ("elevated-homocysteine", ("homocysteine",), lambda v: v > 15, False, "> 15 µmol/L"),
]


def _concepts() -> tuple:
    from fmdb.plan.supplement_clash import load_concepts
    return load_concepts()


def _concept_terms(concept: dict) -> list[str]:
    return list(concept.get("client") or concept.get("contra") or []) + _EXTRA_TERMS.get(concept["id"], [])


def recorded_concepts(client: dict) -> set[str]:
    """Concept ids the record already lists (active_conditions + medical_history)."""
    text = " | ".join(_fold(x) for x in _as_list(client.get("active_conditions")) + _as_list(client.get("medical_history")))
    out = set()
    for c in _concepts():
        if any(_has_term(text, t) for t in _concept_terms(c)) and not any(_has_term(text, t) for t in c.get("client_not") or []):
            out.add(c["id"])
    return out


def implied_conditions(client: dict, plan: Optional[dict], drugs: list[dict]) -> list[dict]:
    """Conditions the record, the labs, the medications or the plan imply.

    One dict per concept: {concept, firm, evidence}. Firm = the plan itself is
    about it, a medication is for it, a lab is past a diagnostic cut-off or a
    BP reading is ≥ 140/90. Soft = it is only in notes or a softer lab.
    """
    found: dict[str, dict] = {}

    def add(cid: str, firm: bool, evidence: str) -> None:
        cur = found.get(cid)
        seen = (cur or {}).get("all", []) + [evidence]
        if cur is None or (firm and not cur["firm"]):
            found[cid] = {"concept": cid, "firm": firm, "evidence": evidence}
        found[cid]["all"] = seen

    concepts = _concepts()
    plan = plan or {}
    # 1. the plan's own topics and presenting symptoms (firm: the plan treats it)
    topics = [str(t) for t in _as_list(plan.get("primary_topics")) + _as_list(plan.get("contributing_topics"))
              + _as_list(plan.get("presenting_symptoms"))]
    for t in topics:
        ft = _fold(t)
        for c in concepts:
            if any(_has_term(ft, term) for term in _concept_terms(c)):
                add(c["id"], True, f"plan topic {t!r}")
        if re.search(r"(?<![a-z])(elevated|raised|high) blood pressure", ft):
            add("hypertension", True, f"plan symptom {t!r}")
    # 2. medications through drug_match (never a hand-rolled matcher)
    from fmdb.drug_match import match_drugs
    for line in _as_list(client.get("current_medications")):
        for d in match_drugs(str(line), drugs):
            if d["slug"] in _DRUG_CONDITION:
                cid, firm = _DRUG_CONDITION[d["slug"]]
                add(cid, firm, f"medication {_short(line, 40)!r} ({d['slug']})")
    # 3. labs
    markers = _as_list(client.get("lab_markers"))
    for cid, names, test, firm, cut in _LAB_RULES:
        hit = _marker_value(markers, *names)
        if hit and test(hit[0]):
            add(cid, firm, f"{hit[1]} {hit[0]:g} ({cut})")
    # Every place a reading can sit (intake fields, the measurements snapshot,
    # the log, lab-report snapshots): cl-912's 140/90 was in `measurements`,
    # which this used to skip.
    from fmdb.plan.blood_pressure import high_bp_reading
    bp_hit = high_bp_reading(client)
    if bp_hit:
        add("hypertension", True, f"{bp_hit} on the record")
    # 4. the client's own notes (soft: words, not a diagnosis). Only the few
    # conditions the screens turn on, and never a negated mention: coach notes
    # are full of "no insomnia" and "does not meet the definition of kidney
    # disease", and an allergy concept is read from known_allergies, not prose.
    blob = " | ".join(_fold(client.get(k)) for k in _NOTE_FIELDS if client.get(k))
    for c in concepts:
        if c["id"] not in _NOTE_CONCEPTS:
            continue
        for term in _concept_terms(c):
            ft = _fold(term)
            for m in re.finditer(rf"(?<![a-z]){re.escape(ft)}(?![a-z])", blob):
                if not _NEGATED_BEFORE.search(blob[max(0, m.start() - 45):m.start()]):
                    add(c["id"], False, f"notes mention {term!r}")
                    break
            if c["id"] in found:
                break
    return sorted(found.values(), key=lambda d: d["concept"])


def augmented_client(ctx: Ctx) -> dict:
    """The client record with implied-but-unlisted conditions added, so the
    exercise / ritual screens are not blind to what the record already says.
    Used only to SCREEN; nothing is written back."""
    if "aug" not in ctx._cache:
        c = dict(ctx.client)
        extra = [d["concept"].replace("-", " ") for d in ctx_implied(ctx)
                 if d["concept"] not in recorded_concepts(ctx.client)]
        c["active_conditions"] = _as_list(ctx.client.get("active_conditions")) + extra
        ctx._cache["aug"] = c
    return ctx._cache["aug"]


def ctx_implied(ctx: Ctx) -> list[dict]:
    if "implied" not in ctx._cache:
        ctx._cache["implied"] = implied_conditions(ctx.client, ctx.plan, ctx.drug_records())
    return ctx._cache["implied"]


def has_concept(ctx: Ctx, concept: str) -> bool:
    return concept in recorded_concepts(ctx.client) or any(d["concept"] == concept for d in ctx_implied(ctx))


def has_record_concept(ctx: Ctx, concept: str) -> bool:
    """The client has it by their own record (conditions, labs, medicines, BP,
    notes), not only because the plan's topics say so: a plan written for
    someone else must not make a 112/72 client "high-BP"."""
    if concept in recorded_concepts(ctx.client):
        return True
    return any(d["concept"] == concept and not all(str(e).startswith(("plan topic", "plan symptom"))
                                                   for e in d.get("all") or [d["evidence"]])
               for d in ctx_implied(ctx))


def diet_flags(client: dict) -> tuple[str, bool, bool, bool]:
    """(label, vegetarian, egg-free, Jain). Eggetarian = vegetarian WITH eggs;
    Jain counts when the client wrote it anywhere (7 Dec: a Jain profile with
    'Vegetarian' + 'Jain - no onion…' in foods_to_avoid passed every Jain gate)."""
    pref = str(client.get("dietary_preference") or "").lower()
    own = " ".join(str(client.get(k) or "") for k in ("foods_to_avoid", "non_negotiables", "notes")).lower()
    jain = "jain" in pref or bool(re.search(r"\bjain\b", own))
    egg_ok = "eggetarian" in pref or "ovo" in pref or ("egg" in pref and "eggless" not in pref)
    veg = jain or "vegan" in pref or "eggetarian" in pref or ("veg" in pref and "non" not in pref)
    label = pref or "?"
    if jain and "jain" not in label:
        label += " (Jain)"
    return label, veg, veg and not egg_ok, jain


def client_recipes(ctx: Ctx) -> list[dict]:
    """Every recipe card the client can open, once each (by title): menu slots
    and their "more" alternates, the recipe pack, and the meal-extra cards with
    their swaps and component recipes."""
    if ctx.app is None:
        return []
    found: list = []

    def add(rec) -> None:
        if isinstance(rec, dict):
            found.append(rec)
            for alt in rec.get("more") or []:
                add(alt)

    for w in ctx.app.get("weekMenus") or []:
        for d in w.get("days") or []:
            for s in d.get("slots") or []:
                add(s.get("recipe"))
    for rec in ctx.app.get("recipePack") or []:
        add(rec)
    for extra in (ctx.app.get("mealExtra") or {}).values():
        if not isinstance(extra, dict):
            continue
        add(extra.get("recipe"))
        for c in extra.get("componentRecipes") or []:
            add(c)
        for sw in extra.get("swaps") or []:
            if isinstance(sw, dict):
                add(sw.get("recipe"))
    # One card per title; a later copy fills what the first lacks (the menu
    # slot's copy has no Hindi method, the recipe pack's does).
    by_title: dict[str, dict] = {}
    for rec in found:
        title = rec.get("title")
        if not title:
            continue
        if title not in by_title:
            by_title[title] = dict(rec)
            continue
        kept = by_title[title]
        for k in ("translations", "tip", "method", "ingredients"):
            if not kept.get(k) and rec.get(k):
                kept[k] = rec[k]
    return list(by_title.values())


def recipe_ingredient_strings(ctx: Ctx) -> list[tuple[str, str]]:
    """(where, text) for every ingredient line of every recipe the client can open."""
    out: list[tuple[str, str]] = []
    for rec in client_recipes(ctx):
        for ing in rec.get("ingredients") or []:
            txt = ing if isinstance(ing, str) else " ".join(str(v) for v in (ing or {}).values() if isinstance(v, str))
            if txt.strip():
                out.append((f"recipe {_short(rec['title'], 40)!r}", txt))
    return out


def recipe_method_strings(ctx: Ctx) -> list[tuple[str, str]]:
    """(where, text) for every method step and tip of every recipe the client
    can open, the Hindi method included: "Serve hot with curd or pickle" sat in
    four paratha methods and no check read it (cl-911, 11 Dec 2026)."""
    out: list[tuple[str, str]] = []
    for rec in client_recipes(ctx):
        where = f"recipe {_short(rec['title'], 40)!r} method"
        steps = list(rec.get("method") or [])
        for tr in (rec.get("translations") or {}).values():
            if isinstance(tr, dict):
                steps += list(tr.get("method") or [])
        if rec.get("tip"):
            steps.append(rec["tip"])
        for st in steps:
            if isinstance(st, str) and st.strip():
                out.append((where, st))
    return out


# ── text gathered from the plan and the app ──────────────────────────────────


def menu_days(ctx: Ctx) -> list[dict]:
    """Every menu day the client can see: [{week, slot, dish, recipe}]."""
    out: list[dict] = []
    if ctx.app is not None:
        for w in ctx.app.get("weekMenus") or []:
            for d in w.get("days") or []:
                for s in d.get("slots") or []:
                    out.append({"week": w.get("week"), "slot": s.get("slot"), "dish": str(s.get("dish") or ""),
                                "recipe": (s.get("recipe") or {}).get("title") if isinstance(s.get("recipe"), dict) else None,
                                "today": bool(d.get("today"))})
        return out
    menu = (ctx.plan or {}).get("app_menu") or {}
    for w in menu.get("weeks") or []:
        for d in w.get("days") or []:
            for s in d.get("slots") or []:
                out.append({"week": w.get("week"), "slot": s.get("slot"), "dish": str(s.get("dish") or ""),
                            "recipe": None, "today": False})
    return out


def menu_strings(ctx: Ctx) -> list[tuple[str, str]]:
    """(where, text) for every dish, swap and recipe title the client sees."""
    out = [(f"week {d['week']} {d['slot']}", d["dish"]) for d in menu_days(ctx)]
    if ctx.app is not None:
        for slot, ex in (ctx.app.get("mealExtra") or {}).items():
            for s in (ex or {}).get("swaps") or []:
                out.append((f"swap {slot}", str(s.get("name") or "")))
        for r in ctx.app.get("recipePack") or []:
            out.append(("recipe", str(r.get("title") or "")))
    return [(w, t) for w, t in out if t.strip()]


def grocery_items(ctx: Ctx) -> list[str]:
    g = (ctx.app or {}).get("grocery") if ctx.app is not None else None
    if not g:
        files = sorted((ctx.root / "clients" / ctx.client_id / "meal-plans").glob(f"{ctx.plan_slug}*-grocery.yaml")) if ctx.plan_slug else []
        g = _load_yaml(files[-1]) if files else None
    out = []
    for w in (g or {}).get("weeks") or []:
        for it in w.get("items") or []:
            out.append(str(it.get("item") if isinstance(it, dict) else it))
    return out


def plan_client_text(ctx: Ctx) -> list[tuple[str, str]]:
    """(where, text) of every plan field that reaches the client."""
    p = ctx.plan or {}
    out: list[tuple[str, str]] = []
    for i, pr in enumerate(p.get("lifestyle_practices") or []):
        for k in ("name", "cadence", "details", "client_note"):
            out.append((f"practice[{i}].{k}", pr.get(k)))
    for i, s in enumerate(p.get("supplement_protocol") or []):
        for k in ("dose", "timing", "client_note", "display_name"):
            out.append((f"supplement[{i}].{k}", s.get(k)))
    for i, e in enumerate(p.get("education") or []):
        out.append((f"education[{i}]", e.get("client_facing_summary")))
    n = p.get("nutrition") or {}
    for k in ("pattern", "meal_timing"):
        out.append((f"nutrition.{k}", n.get(k)))
    for k in ("add", "reduce"):
        for i, x in enumerate(n.get(k) or []):
            out.append((f"nutrition.{k}[{i}]", x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)))
    for i, r in enumerate(n.get("custom_remedies") or []):
        out.append((f"custom_remedies[{i}]", json.dumps(r, ensure_ascii=False)))
    for i, h in enumerate(p.get("status_history") or []):
        out.append((f"status_history[{i}].reason", h.get("reason")))
    return [(w, str(t)) for w, t in out if t]


# Keys in ClientAppData that are not shown as text, or are the coach's own card.
_APP_SKIP_KEYS = {"coach", "account", "token", "clientId", "planSlug", "recommended_by", "who",
                  "imageUrl", "buyUrl", "url", "href", "whatsappPrefill", "razorpay_order_id",
                  "razorpay_payment_id", "invoice_number", "labVault", "sq", "msqEntries",
                  "labOrders", "planRef", "aiSuggested"}


# Keys the v2 (Sequoya) front never renders: words in them do not reach a v2
# client, so they are not FAILed for one (7 Dec agent run: four NO-GO FAILs on
# FAQ / remedy-library copy a v2 client never sees).
_V2_HIDDEN_KEYS = {"faq", "resources", "remedyLib", "remedyShelf", "lessons", "principles"}  # v2 has no screen for these (8 Dec 2026)


def app_strings(app: Optional[dict]) -> list[tuple[str, str]]:
    """(where, text) for every string the app carries, `where` naming the
    nearest titled item ("remedyLib 'Neem leaf paste'.summary")."""
    out: list[tuple[str, str]] = []
    skip = _APP_SKIP_KEYS | (_V2_HIDDEN_KEYS if str((app or {}).get("appShell") or "") == "v2" else set())

    def walk(o: Any, path: str) -> None:
        if isinstance(o, dict):
            label = o.get("name") or o.get("title") or o.get("q")
            for k, v in o.items():
                if k in skip:
                    continue
                here = re.sub(r"\[\d+\]$", "", path) + (f" {_short(label, 40)!r}" if isinstance(label, str) else "")
                walk(v, f"{here}.{k}" if path else k)
        elif isinstance(o, list):
            for i, v in enumerate(o):
                walk(v, f"{path}[{i}]")
        elif isinstance(o, str) and len(o) > 3:
            out.append((path, o))

    walk(app or {}, "")
    return out


# ── the checks ───────────────────────────────────────────────────────────────
# Each takes the context and returns Result lines. Registered in CHECKS below
# with the moments it applies to.


def check_lifecycle(ctx: Ctx) -> list[Result]:
    lc = ctx.lifecycle
    r = [ok("lifecycle.state", f"{lc.get('state')} — {lc.get('reason')}", "fmdb/plan/lifecycle.py::resolve_lifecycle")]
    r.append(ok("lifecycle.moment", f"checking for: {ctx.moment}"
                + (f" · plan {ctx.plan_slug}" if ctx.plan_slug else "")))
    if not ctx.plan:
        r.append(fail("lifecycle.plan", "no plan found for this client", "author one first (/write-plan)"))
        return r
    status = str(ctx.plan.get("status") or "")
    if status == "published":
        r.append(ok("lifecycle.plan_status", "plan is published (activated)"))
    else:
        r.append(look("lifecycle.plan_status", f"plan is {status!r}, not published: the app shows the live "
                      "published plan, so activate this one before sharing", "plan editor → Activate plan"))
    return r


def check_record(ctx: Ctx) -> list[Result]:
    c = ctx.client
    r: list[Result] = []
    tok = str(c.get("app_token") or "")
    r.append(ok("record.app_token", "app token exists") if len(tok) >= 16
             else fail("record.app_token", "client has no app_token: there is no app link to share",
                       "client page → App → create link"))
    if c.get("intake_submitted_at"):
        r.append(ok("record.intake", "intake submitted" + (" and finalised" if c.get("intake_finalised_at") else "")))
        if c.get("intake_reminder_enabled") is True:
            r.append(fail("record.intake_reminders", "intake reminders still switched on after the intake was "
                          "submitted: that is a nudge to a client who has already answered", "client.yaml#intake_reminder_enabled"))
    else:
        r.append(fail("record.intake", "no submitted intake on the record", "client.yaml#intake_submitted_at"))
    ins = c.get("intake_insights")
    r.append(ok("record.intake_insights", "intake insights present") if ins
             else look("record.intake_insights", "no intake insights (they fire once, on first submit): "
                       "check the intake view before relying on it", "client.yaml#intake_insights"))
    if not str(c.get("dietary_preference") or "").strip():
        r.append(fail("record.diet", "dietary_preference is empty: the menu cannot be screened veg / Jain",
                      "client.yaml#dietary_preference"))
    else:
        r.append(ok("record.diet", f"diet: {c.get('dietary_preference')}"))
    from fmdb.plan.allergies import resolve_allergies
    status, items = resolve_allergies(c)
    if status == "unknown":
        r.append(look("record.allergies", "allergies were never asked or answered (known_allergies empty): "
                      "confirm 'none' with the client", "client.yaml#known_allergies"))
    else:
        r.append(ok("record.allergies", "allergies: " + (", ".join(items) if items else "none")))
    from fmdb.plan.dairy import resolve_dairy
    dairy = resolve_dairy(c)
    if dairy and dairy["kind"] == "unsure":
        r.append(look("record.dairy", "a dairy word is on the record but the type is not confirmed, so every "
                      "surface treats dairy as excluded. Confirm lactose intolerance vs milk-protein allergy",
                      "intake view → 🥛 Dairy → Confirmed on the call (plan/dairy.py)"))
    else:
        r.append(ok("record.dairy", "dairy: " + (dairy["kind"] if dairy else "no issue on the record")))
    # conditions the record implies but does not list
    listed = recorded_concepts(c)
    missing = [d for d in ctx_implied(ctx) if d["concept"] not in listed]
    if not missing:
        r.append(ok("record.conditions", "active_conditions covers what the plan, labs, medications and notes imply"))
    # A plan topic often names several concepts at once ('anxiety-palpitations-panic'
    # implies anxiety AND arrhythmia). When the record already lists one of a topic's
    # concepts, the topic is for this client; the others are a LOOK, not a FAIL
    # (Naz, 11 Dec 2026: anxiety on the record, no palpitations).
    by_topic: dict[str, set[str]] = {}
    for d in ctx_implied(ctx):
        for e in d.get("all") or [d["evidence"]]:
            if str(e).startswith("plan topic"):
                by_topic.setdefault(str(e), set()).add(d["concept"])
    for d in missing:
        name = d['concept'].replace('-', ' ')
        evidence = [str(e) for e in d.get("all") or [d["evidence"]]]
        sibling = [e for e in evidence if e.startswith("plan topic") and by_topic.get(e, set()) & listed]
        if evidence and len(sibling) == len(evidence):
            shown = sorted({c for e in sibling for c in by_topic[e] & listed})
            r.append(look("record.conditions",
                          f"the plan's {d['evidence']} also covers {name}, which is not on the record; the topic "
                          f"fits through {', '.join(c.replace('-', ' ') for c in shown)}, which is",
                          "if the client has it too: add it to active_conditions (coach decision)"))
            continue
        if all(e.startswith(("plan topic", "plan symptom")) for e in evidence):
            # Only the plan says so. Either the record is missing it, or the plan
            # (or a protocol) was written for someone else: the fix differs, so
            # say both rather than send the coach to add a condition the client
            # does not have (7 Dec sandbox run: a healthy profile told to add
            # hypertension because the copied plan was about BP).
            msg = (f"the plan treats {name} ({d['evidence']}) but this client's record has no sign of it "
                   "(conditions, labs, medicines, notes): either the record is missing it, or the plan was "
                   "written for someone else")
            how = ("if the client has it: add it to active_conditions (coach decision), then re-run; "
                   "if not: re-author the plan for this client")
        else:
            msg = (f"record implies {name} ({d['evidence']}) but active_conditions / "
                   "medical_history do not list it: the exercise, supplement and ritual screens read those lists "
                   "and are blind to it")
            how = "add it to active_conditions (coach decision), then re-run"
        r.append(fail("record.conditions", msg, how) if d["firm"] else look("record.conditions", msg, how))
    return r


def check_plan_gate(ctx: Ctx) -> list[Result]:
    """plan-check (check_plan): client_fit, contraindications by concept, drug
    interactions and depletions, exercise links, menu vs plan, potassium,
    maintenance shape, orderable products. CRITICAL → FAIL, WARNING → LOOK."""
    if not ctx.plan_slug:
        return [na("plan.check", "no plan")]
    from fmdb.plan import storage as plan_storage
    from fmdb.plan.checker import check_plan
    plan = plan_storage.load_plan(ctx.root, ctx.plan_slug)
    try:
        client = plan_storage.load_client(ctx.root, ctx.client_id)
    except FileNotFoundError:
        client = None
    findings = check_plan(plan, client, ctx.catalogue())
    r: list[Result] = []
    for f in findings:
        where = f"{f.section}.{f.field}"
        if f.severity == "CRITICAL":
            r.append(fail("plan.check", f"{where}: {_short(f.detail, 220)}", "fmdb plan-check " + ctx.plan_slug))
        elif f.severity == "WARNING":
            r.append(look("plan.check", f"{where}: {_short(f.detail, 220)}", "fmdb plan-check " + ctx.plan_slug))
    if not r:
        info = sum(1 for f in findings if f.severity == "INFO")
        r.append(ok("plan.check", f"plan-check: no CRITICAL or WARNING ({info} info)"))
    # Published plans are not re-gated on client_fit by check_plan, so say it here.
    protos = _as_list(ctx.plan.get("attached_protocols"))
    if protos:
        rows = {str(x.get("item")) for x in _as_list(ctx.plan.get("client_fit")) if isinstance(x, dict)}
        supps = [str(s.get("supplement_slug") or s.get("slug") or "") for s in ctx.plan.get("supplement_protocol") or []]
        missing = [s for s in supps if s and s not in rows]
        if missing:
            r.append(fail("plan.client_fit", "a protocol is attached but these supplements have no client_fit row: "
                          + ", ".join(missing), "plan → Client fit panel (plan/client_fit.py)"))
        else:
            r.append(ok("plan.client_fit", "client_fit row for every protocol supplement"))
    return r


def check_plan_shape(ctx: Ctx) -> list[Result]:
    p = ctx.plan or {}
    r: list[Result] = []
    # start dates
    start, meals, supps = _ymd(p.get("plan_period_start")), _ymd(p.get("meal_plan_started_on")), _ymd(p.get("supplements_started_on"))
    if not ctx.is_maintenance:
        if not meals or not supps:
            r.append(fail("plan.start_dates", "meal_plan_started_on / supplements_started_on not set: the 12-week "
                          "clock has no Day 1", "plan → start dates (updatePlanStartDates only)"))
        else:
            if start and meals < start:
                r.append(fail("plan.start_dates", f"meals start {meals} before the plan period {start}"))
            r.append(look("plan.start_dates", f"plan {start}, meals {meals}, supplements {supps}: confirm these are "
                          "the dates the client agreed (change only through updatePlanStartDates)"))
    # plan weeks vs tier
    weeks = int(p.get("plan_period_weeks") or 0)
    late = [str(s.get("display_name") or s.get("supplement_slug")) for s in p.get("supplement_protocol") or []
            if int(s.get("start_week") or 1) > max(weeks, 1)]
    if late:
        r.append(fail("plan.weeks", f"supplements start after the plan's {weeks} weeks and would never show: "
                      + ", ".join(late)))
    if not ctx.is_maintenance:
        r.append(look("plan.weeks", f"plan runs {weeks} weeks: confirm that is the tier the client paid for "
                      "(Sequoya 3 months = 12, Sequoya+ 6 months = 24; a shorter paid term gets a shorter plan)",
                      "plan_period_weeks"))
    # full plan
    style = str(ctx.client.get("meal_plan_style") or "detailed")
    if ctx.is_maintenance:
        r.append(na("plan.full_plan", "maintenance: no weekly menu by design"))
    elif style == "detailed" and not p.get("no_weekly_menu"):
        r.append(ok("plan.full_plan", "client is on the full (detailed) plan"))
    else:
        r.append(look("plan.full_plan", f"meal_plan_style={style!r}, no_weekly_menu={p.get('no_weekly_menu')!r}: "
                      "every client is on the full plan unless the coach said otherwise. Did she?",
                      "client.yaml#meal_plan_style"))
    return r


_HEDGE = re.compile(
    r"evidence (?:is |base |for this )?(?:still )?(?:thin|limited|weak|emerging|preliminary|mixed)"
    r"|thin on evidence|limited evidence|weak evidence|evidence tier|plausible_emerging|fm_specific_thin"
    r"|confirm_with_clinician|not (?:yet )?(?:well )?proven", re.I)
_TITRATE = re.compile(r"\btitrat", re.I)
_COACH_NAME = re.compile(r"\bShivani\b")
_FREE_CALL = re.compile(r"\bfree (?:discovery |seed )?call\b", re.I)


def check_client_text(ctx: Ctx) -> list[Result]:
    """No evidence hedging, no 'titrate', no coach name, no 'free call' on any
    client screen. Plan fields always; the app's own strings when loaded."""
    r: list[Result] = []
    sources = plan_client_text(ctx) + [("app." + w, t) for w, t in app_strings(ctx.app)]
    seen: set[tuple[str, str]] = set()
    hits: dict[str, list[str]] = {}
    rules = (("text.hedging", _HEDGE, "evidence-quality caveat"),
             ("text.titrate", _TITRATE, "'titrate' (say pill counts)"),
             ("text.coach_name", _COACH_NAME, "coach's name (say 'Coach' or the brand)"),
             ("text.free_call", _FREE_CALL, "'free call' (say 'book a call')"))
    for where, text in sources:
        for rid, rx, _why in rules:
            m = rx.search(text)
            if m and (rid, text) not in seen:
                seen.add((rid, text))
                hits.setdefault(rid, []).append(
                    f"{where}: …{_short(text[max(0, m.start() - 40):m.end() + 40], 100)}…")
    for rid, _rx, why in rules:
        found = hits.get(rid) or []
        if len(found) <= 2:
            r.extend(fail(rid, f"{why} in {h}") for h in found)
        else:  # app-wide copy: one line, every place listed
            r.append(fail(rid, f"{why} in {len(found)} places: " + " | ".join(found),
                          "app copy in client-app.ts / the catalogue, not this client's plan"))
    if not r:
        r.append(ok("text.client_voice", "no hedging, 'titrate', coach name or 'free call' in client text"))
    # status_history reasons render verbatim to the client as "Plan updated"
    for h in (ctx.plan or {}).get("status_history") or []:
        reason = str(h.get("reason") or "").strip()
        if not reason or reason.lower().startswith("activated"):
            continue
        shown = re.sub(r"^quick edit\s*[—-]\s*", "", reason, flags=re.I)
        bad = re.search(r"\d+(?:\.\d+)?\s*(?:mg/dl|ng/ml|pg/ml|µmol|umol|iu/l|u/l|%)|\b[a-z]+-[a-z]+-[a-z]+\b"
                        r"|out of stock|discontinued|client_fit|plan-check|\back\b|critical", shown, re.I)
        if bad:
            r.append(fail("text.status_history", f"status_history reason shows the client coach shorthand "
                          f"({bad.group(0)!r}): {_short(shown, 120)}", "rewrite in client voice (it renders verbatim)"))
        else:
            r.append(look("text.status_history", f"the client reads this as a 'Plan updated' note — still true and "
                          f"in client voice? {_short(shown, 120)}", "plan.status_history[].reason"))
    return r


def check_menu(ctx: Ctx) -> list[Result]:
    r: list[Result] = []
    style = str(ctx.client.get("meal_plan_style") or "detailed")
    if ctx.is_maintenance or style == "principles" or (ctx.plan or {}).get("no_weekly_menu"):
        return [na("menu.weeks", "no weekly menu for this client (maintenance / principles / no_weekly_menu)")]
    menu = (ctx.plan or {}).get("app_menu") or {}
    if not menu.get("weeks"):
        r.append(fail("menu.weeks", "plan has no app_menu: the client sees no food at all",
                      "Activate builds it; else client page → Menu → Detailed (ensureDetailedMenuAction)"))
    elif menu.get("is_sample"):
        r.append(fail("menu.weeks", "the menu is a sample, not this client's menu", "plan.app_menu.is_sample"))
    else:
        r.append(ok("menu.weeks", f"menu weeks on the plan: {[w.get('week') for w in menu['weeks']]}"))
    if ctx.app is not None:
        wm = ctx.app.get("weekMenus") or []
        if not wm:
            r.append(fail("menu.app_weeks", "the app shows no menu weeks (weekMenus empty)", "loadClientAppData"))
        if ctx.app.get("menuIsSample"):
            r.append(fail("menu.app_weeks", "the app is showing a SAMPLE menu"))
        # recipes on the next 7 days. The app's own dated list (menuDays,
        # menu-dates.ts) says which menu cell each real date shows. Stored weeks
        # run Mon..Sun but a plan week runs from the start day, so walking the
        # grid in storage order reads past days as upcoming for a Friday start
        # (cl-911, 30 Dec 2026: Fri-Sun of week 1 had no recipe because they
        # were already gone). The grid walk stays as the fallback for old pages.
        nxt = []
        for md in ctx.app.get("menuDays") or []:
            if len(nxt) == 7:
                break
            w = next((w for w in wm if w.get("week") == md.get("week")), None)
            wdays = (w or {}).get("days") or []
            di = md.get("di")
            if isinstance(di, int) and 0 <= di < len(wdays):
                nxt.append(wdays[di])
        if not nxt:
            days = []
            for w in wm:
                for d in w.get("days") or []:
                    days.append(d)
            idx = next((i for i, d in enumerate(days) if d.get("today")), 0)
            nxt = days[idx:idx + 7]
        slots = [s for d in nxt for s in d.get("slots") or []]
        with_recipe = [s for s in slots if isinstance(s.get("recipe"), dict) and s["recipe"].get("title")]
        if not slots:
            r.append(fail("menu.next7", "no menu days from today on"))
        elif not with_recipe:
            r.append(fail("menu.next7", "no recipes on the next 7 days", "07:45 grocery-backfill writes the pack"))
        else:
            main = [s for s in slots if s.get("slot") in ("Breakfast", "Lunch", "Dinner")]
            bare = [f"{s.get('slot')}: {_short(s.get('dish'), 50)}" for s in main if not isinstance(s.get("recipe"), dict)]
            r.append(ok("menu.next7", f"{len(with_recipe)}/{len(slots)} slots in the next 7 days carry a recipe"))
            if bare:
                r.append(look("menu.next7", f"{len(bare)} main meals with no recipe, e.g. " + "; ".join(bare[:3])))
        if not ctx.app.get("recipePack"):
            r.append(fail("menu.recipes", "recipe pack is empty"))
    # grocery list
    items = grocery_items(ctx)
    r.append(ok("menu.grocery", f"grocery list: {len(items)} items") if items
             else fail("menu.grocery", "no grocery list", "07:45 grocery-backfill / client page → Grocery"))
    return r


# Salt hidden in Indian food. Every item is sodium the plan's "eat less salt"
# never names dish by dish (cl-911: kala namak on the list, masala chana, an
# aloe drink with baking soda).
_SALTY = re.compile(
    r"kala namak|black salt|chaat masala|\bpickle|\bachar\b|\bpapad|namkeen|bhujia|baking soda|soda bicarb"
    r"|sodium bicarbonate|\beno\b|soy sauce|instant noodle|maggi|masala (?:roasted )?chana|(?<!un)salted (?:peanuts|nuts|cashews)|\btamari\b"
    r"|processed cheese|stock cube|bouillon"
    # Hindi recipe text (translations.hi.method)
    r"|अचार|पापड़|काला नमक|चाट मसाला|सोया सॉस", re.I)
_SALT_NEGATED = re.compile(r"\b(?:no|without|skip|minus|omit)\b[^+,;()]{0,30}$", re.I)
# Hindi puts the negation after the food: "अचार के बिना", "अचार न डालें", "अचार नहीं".
_HINDI_NEGATED = re.compile(r"[^।,;.]{0,12}(?:बिना|नहीं|न डाल|मत )")
# Herbs and medicinal preparations do not belong in a meal slot.
_HERB_IN_MEAL = re.compile(
    r"ashwagandha|brahmi|shatavari|triphala|giloy|guduchi|aloe(?: vera)? (?:gel|juice|drink)|mulethi|licorice|liquorice"
    r"|arjuna|chyawanprash|\bchurna\b|isabgol|psyllium", re.I)
# A dish name that names a condition reads as medicine and outs the client.
_CONDITION_DISH = re.compile(
    r"\bfor (?:diarrh\w*|loose motions?|constipation|acidity|acid reflux|reflux|bloating|gas|diabet\w*|pcos|pcod|thyroid"
    r"|bp|blood pressure|hypertension|cholesterol|weight loss|ibs|arthritis|gout|an(?:a)?emia|fatty liver|insomnia|sleep"
    r"|stress|anxiety|immunity|piles|h(?:a)?emorrhoids|ulcers?|colds?|cough|fever|nausea|period pain|cramps|pms"
    r"|menopause|acne|hair ?fall|detox|kidneys?|liver|heart|gut health|inflammation|migraine)\b"
    r"|\bdiabetic\b|\banti-inflammatory\b|\bdetox\b|\b(?:bp|pcos|thyroid|diabetes|heart)[- ]friendly\b", re.I)
_MEAT = re.compile(r"\b(?:chicken|mutton|lamb|goat|pork|beef|fish|prawns?|shrimp|crab|keema|tuna|salmon|bacon|ham"
                   r"|mackerel|bangda|surmai|kingfish|seer|pomfret|paplet|rawas|rohu|katla|hilsa|ilish|bombil|sardines?"
                   r"|tilapia|basa|anchov\w*|squid|calamari|lobster|oysters?|mussels?|clams?|meen|machh?(?:i|er)"
                   r"|anchov\w*|sardines?|bone broth|chicken (?:stock|broth)|meat (?:stock|broth)|fish sauce|gelatin)\b", re.I)
_EGG = re.compile(r"\beggs?\b|\bomelet+e?\b|\bbhurji\b", re.I)
_JAIN = re.compile(r"\b(?:onions?|garlic|potato(?:es)?|aloo|carrots?|beetroot|radish|mooli|ginger|sweet potato|yam"
                   r"|shallots?|leeks?)\b", re.I)


def _not_negated(text: str, start: int) -> bool:
    return _SALT_NEGATED.search(text[:start]) is None


def check_menu_safety(ctx: Ctx) -> list[Result]:
    # A maintenance client with a seasonal menu is screened too (cl-014,
    # 8 Dec 2026: her seasonal menu served biscuits and wheat roti during a
    # gluten-free trial, and this check skipped her).
    if not menu_strings(ctx):
        return [na("food.safety", "no menu to screen")]
    r: list[Result] = []
    strings = menu_strings(ctx)
    groc = [("grocery", g) for g in grocery_items(ctx)]
    # menu vs the plan's own eat-less list (menu_vs_plan.py)
    from fmdb.plan.menu_vs_plan import menu_clashes, reduced_items, scrub_grocery_items
    reduced = reduced_items(ctx.nutrition, (ctx.plan or {}).get("lifestyle_practices"))
    weeks = [{"week": None, "days": [{"slots": [{"slot": w, "dish": t}]}]} for w, t in strings]
    for c in menu_clashes(weeks, reduced, ctx.data_dir):
        r.append(fail("food.vs_plan", f"menu goes against the plan's eat-less list: {json.dumps(c, ensure_ascii=False)[:200]}",
                      "fmdb/plan/menu_vs_plan.py"))
    groc_items = [{"item": g} for _, g in groc]
    removed = scrub_grocery_items([dict(x) for x in groc_items], reduced)  # works on a copy
    for it in removed:
        r.append(fail("food.vs_plan", f"grocery list stocks something the plan cuts: {it}", "generate-grocery-list.py"))
    # foods to avoid (the client's own words)
    avoid = [w.strip().lower() for w in re.split(r"[,;/\n]| and ", str(ctx.client.get("foods_to_avoid") or "")) if len(w.strip()) > 3]
    # high blood pressure: salt
    high_bp = has_record_concept(ctx, "hypertension")
    groc_heads = [(w, re.split(r"\(", t, 1)[0]) for w, t in groc]  # as menu_vs_plan: the item's own name
    seen_txt: set = set()
    for where, text in strings + groc_heads:
        if text in seen_txt:
            continue
        seen_txt.add(text)
        for m in _SALTY.finditer(text):
            if high_bp and _not_negated(text, m.start()):
                r.append(fail("food.salt", f"high-BP client, salty item in {where}: {_short(text, 100)}",
                              "High-BP food rule (invariants 7 Dec)"))
                break
        m = _HERB_IN_MEAL.search(text)
        if m and where != "grocery":
            r.append(fail("food.herb_in_meal", f"{m.group(0)!r} served as food in {where}: {_short(text, 100)} — "
                          "herbs and remedies are prescribed, not menu items", "meal_foods.py gate"))
        m = _CONDITION_DISH.search(text)
        if m:
            r.append(fail("food.condition_name", f"dish name names a condition in {where}: {_short(text, 100)}"))
    # diet: veg / egg / Jain
    pref, veg, eggless, jain = diet_flags(ctx.client)
    for where, text in strings + groc + recipe_ingredient_strings(ctx):
        if veg:
            m = _MEAT.search(text)
            if m:
                r.append(fail("food.diet", f"{pref} client, {m.group(0)!r} in {where}: {_short(text, 90)}", "SAFETY"))
            elif eggless and _EGG.search(text):
                r.append(fail("food.diet", f"{pref} client, egg in {where}: {_short(text, 90)}"))
        if jain:
            m = _JAIN.search(text)
            if m:
                r.append(fail("food.diet", f"Jain client, {m.group(0)!r} in {where}: {_short(text, 90)}"))
    # allergies
    from fmdb.plan.allergies import resolve_allergies
    from fmdb.plan.dairy import allergen_items_for_matching, resolve_dairy
    _st, items = resolve_allergies(ctx.client)
    items = allergen_items_for_matching(items, resolve_dairy(ctx.client))
    for a in items:
        term = str(a).split("(")[0].strip().lower()
        if len(term) < 3:
            continue
        for where, text in strings + groc:
            if _has_term(_fold(text), _fold(term)):
                r.append(fail("food.allergy", f"allergen {term!r} in {where}: {_short(text, 90)}"))
                break
    # dairy: one resolver (plan/dairy.py). Milk-protein allergy = no dairy at all;
    # lactose intolerance = no milk / cream / malai, curd-paneer-ghee per the record.
    dairy = resolve_dairy(ctx.client)
    if dairy and dairy.get("kind") in ("milk_protein_allergy", "lactose_intolerance", "unsure"):
        from fmdb.plan.dairy import text_is_dairy_safe
        hits = 0
        seen_dairy: set[str] = set()
        for where, text in strings + groc_heads + recipe_ingredient_strings(ctx):
            if text in seen_dairy:
                continue
            seen_dairy.add(text)
            if not text_is_dairy_safe(text, dairy):
                hits += 1
                if hits <= 6:
                    r.append((look if dairy["kind"] == "unsure" else fail)("food.dairy", f"{dairy['kind'].replace('_', ' ')}: dairy in {where}: {_short(text, 90)}",
                                  "plan/dairy.py::text_is_dairy_safe — swap the dish or the recipe"))
        if hits > 6:
            r.append((look if dairy["kind"] == "unsure" else fail)("food.dairy", f"… and {hits - 6} more dairy items for a {dairy['kind'].replace('_', ' ')} client"))
    if high_bp:
        for where, text in recipe_ingredient_strings(ctx):
            m = _SALTY.search(text)
            if m and _not_negated(text, m.start()):
                r.append(fail("food.salt", f"high-BP client, {m.group(0)!r} in {where}: {_short(text, 90)}",
                              "High-BP food rule (invariants 7 Dec)"))
        # The method too: "serve with pickle", "sprinkle chaat masala" are
        # salt the client is told to add, even when no ingredient names it.
        seen_method: set[str] = set()
        for where, text in recipe_method_strings(ctx):
            m = _SALTY.search(text)
            if (m and _not_negated(text, m.start()) and not _HINDI_NEGATED.match(text[m.end():])
                    and where not in seen_method):
                seen_method.add(where)
                r.append(fail("food.salt", f"high-BP client, {m.group(0)!r} in {where}: {_short(text, 90)}",
                              "High-BP food rule — edit the recipe's method (catalogue) or swap the dish"))
    for a in avoid:
        for where, text in strings:
            if _has_term(_fold(text), _fold(a)) and not re.search(r"\bno\b|without", text, re.I):
                r.append(look("food.avoid", f"client wrote they avoid {a!r}; {where}: {_short(text, 90)}"))
                break
    # food cautions (the client's conditions) — down-rank, never filter, so LOOK
    try:
        _scripts_on_path()
        import food_cautions as fc
        live = fc.live_cautions(augmented_client(ctx), ctx.plan)
        for flag in fc.screen_menu([t for w, t in strings if w.startswith("week")], live):
            r.append(look("food.cautions", _short(flag.line(), 220), "scripts/food_cautions.py"))
    except Exception as e:  # noqa: BLE001 — cautions are advisory
        r.append(look("food.cautions", f"food cautions could not run: {type(e).__name__}: {e}"))
    if not any(x.status == FAIL for x in r):
        r.insert(0, ok("food.safety", f"menu + grocery screened: plan eat-less list, salt{' (high BP)' if high_bp else ''}, "
                       f"herbs, condition names, diet ({pref or '?'}), allergies"))
    return r


_NUM_NOUN = re.compile(r"(\d+)\s*[- ]?\s*(eggs?|rotis?|idlis?|dosas?|parathas?|chillas?|cheelas?)\b", re.I)
_NOUN_NUM = re.compile(r"\b(eggs?|rotis?|idlis?|dosas?|parathas?|chillas?|cheelas?)\b[^()]{0,4}\((\d+)", re.I)
_GENERIC_WORDS = {"recipe", "style", "with", "and", "easy", "quick", "healthy", "indian", "homemade", "simple",
                  "classic", "spicy", "light", "made", "fresh", "plain", "small", "bowl", "medium", "cup"}


def _counts(text: str) -> dict[str, str]:
    out = {}
    for n, noun in _NUM_NOUN.findall(text):
        out[noun.lower().rstrip("s")] = n
    for noun, n in _NOUN_NUM.findall(text):
        out.setdefault(noun.lower().rstrip("s"), n)
    return out


def check_recipes_match(ctx: Ctx) -> list[Result]:
    if ctx.app is None:
        return [look("food.recipe_match", "app not loaded: open a few recipes and check each matches its dish")]
    r: list[Result] = []
    seen = set()
    for w in ctx.app.get("weekMenus") or []:
        for d in w.get("days") or []:
            for s in d.get("slots") or []:
                rec = s.get("recipe") if isinstance(s.get("recipe"), dict) else None
                if not rec or not rec.get("title"):
                    continue
                dish, title = str(s.get("dish") or ""), str(rec["title"])
                key = (dish, title)
                if key in seen:
                    continue
                seen.add(key)
                comps = " ".join(str(c.get("title") or "") for c in s.get("components") or []) or dish
                dc, tc = _counts(dish), _counts(title)
                clash = [f"{k}: dish {dc[k]} vs recipe {tc[k]}" for k in dc if k in tc and dc[k] != tc[k]]
                if clash:
                    rx = look if re.search(r"made with \d", dish, re.I) else fail
                    r.append(rx("food.recipe_match", f"recipe {title!r} on dish {_short(dish, 70)!r} ({'; '.join(clash)})"))
                    continue
                words = {x for x in re.findall(r"[a-z]{4,}", title.lower()) if x not in _GENERIC_WORDS}
                if words and not any(x in comps.lower() for x in words):
                    r.append(fail("food.recipe_match", f"recipe {title!r} shares no word with its dish {_short(dish, 70)!r}"))
    if not r:
        r.append(ok("food.recipe_match", f"{len(seen)} dish/recipe pairs: titles match the dishes"))
    return r


# A remedy card's own lines ("When:", "How long:", "How much:", "Take care")
# must never show as a meal's recipe sheet. Found 7 Dec on cl-911: the evening
# "Coconut water" resolved to the catalogue remedy "Coconut Water with Lemon
# for Morning Sickness" and his meal sheet said "How long: ... first trimester".
_REMEDY_LINE = re.compile(r"^\s*(when|how long|how much|duration|dose)\s*:|take care\s*[\u2014-]\s*skip this", re.I)
_STAGE_WORDS = {
    "pregnancy": re.compile(r"\b(pregnan\w*|trimester|morning sickness|antenatal|prenatal|gestation\w*)\b", re.I),
    "lactation": re.compile(r"\b(breast ?feeding|lactation|nursing mothers?|postpartum)\b", re.I),
    "menstruating": re.compile(r"\b(period pain|menstrual cramps?|dysmenorrh\w*|pms)\b", re.I),
    "perimenopausal": re.compile(r"\b(hot flush\w*|hot flash\w*|perimenopaus\w*)\b", re.I),
    "postmenopausal": re.compile(r"\b(postmenopaus\w*)\b", re.I),
}


def client_stages(client: dict) -> set[str]:
    """The client's life stages in the catalogue's vocabulary (LifeStage)."""
    out: set[str] = set()
    if str(client.get("pregnancy_status") or "").strip().lower() in ("pregnant", "pregnancy", "yes", "trying", "expecting"):
        out.add("pregnancy")
    if client.get("lactation_started") or str(client.get("pregnancy_status") or "").lower() in ("lactating", "breastfeeding"):
        out.add("lactation")
    cyc = str(client.get("cycle_status") or "").strip().lower()
    if str(client.get("sex") or "").upper() in ("F", "FEMALE") and cyc in ("menstruating", "perimenopausal", "postmenopausal"):
        out.add(cyc)
    return out


def check_meal_sheets(ctx: Ctx) -> list[Result]:
    """No meal's recipe sheet reads like a remedy card or names a life stage or
    condition the client does not have."""
    if ctx.is_maintenance:
        return [na("food.meal_sheet", "maintenance: no menu")]
    if ctx.app is None:
        return [look("food.meal_sheet", "app not loaded: open each snack/drink recipe and check it reads as food, "
                     "with no 'When:' / 'How long:' remedy lines and no stage (pregnancy, periods) the client is not in")]
    stages = client_stages(ctx.client)
    rem = ctx.raw_dir("home_remedies")
    by_title: dict[str, dict] = {}
    for d in rem.values():
        for t in [d.get("display_name"), d.get("name"), d.get("title"), *(d.get("aliases") or [])]:
            if t:
                by_title.setdefault(_fold_title(str(t)), d)
    r: list[Result] = []
    seen: set[str] = set()
    for w in ctx.app.get("weekMenus") or []:
        for d in w.get("days") or []:
            for s in d.get("slots") or []:
                rec = s.get("recipe") if isinstance(s.get("recipe"), dict) else None
                if not rec or not rec.get("title"):
                    continue
                title = str(rec["title"])
                if title in seen:
                    continue
                seen.add(title)
                lines = [str(x) for x in (rec.get("method") or []) + (rec.get("ingredients") or []) if isinstance(x, str)]
                where = f"{_short(str(s.get('dish') or ''), 50)!r} → recipe {title!r}"
                dosing = [x for x in lines if _REMEDY_LINE.search(x)]
                if dosing:
                    r.append(fail("food.meal_sheet", f"{where} shows a remedy's dosing text as a meal recipe: "
                                  f"{_short(dosing[0], 90)!r}", "client-app.ts meal recipe resolution (remedy fallback)"))
                text = " ".join([title] + lines)
                wrong = sorted(st for st, rx in _STAGE_WORDS.items() if rx.search(text) and st not in stages)
                ft = _fold_title(title)
                src = by_title.get(ft) or next((v for k, v in by_title.items() if len(ft) >= 12 and k.startswith(ft + " ")), None)
                suit = [str(x) for x in (src or {}).get("suitable_stages") or []]
                if suit and not (set(suit) & stages):
                    wrong = sorted(set(wrong) | {f"remedy only for {'/'.join(suit)}"})
                sex = str((src or {}).get("suitable_sex") or "").lower()
                if sex in ("female", "male") and sex[0] != str(ctx.client.get("sex") or "").lower()[:1]:
                    wrong = sorted(set(wrong) | {f"a {sex}-only remedy"})
                if wrong:
                    r.append(fail("food.meal_sheet", f"{where} speaks to {', '.join(wrong)}, which this client is not in",
                                  "client-app.ts meal recipe resolution"))
    return r or [ok("food.meal_sheet", f"{len(seen)} meal recipe sheets read as food, none for another life stage")]


def _fold_title(t: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", t.lower()).strip()


def check_swaps(ctx: Ctx) -> list[Result]:
    if ctx.is_maintenance:
        return [na("food.swap", "maintenance: no menu")]
    if ctx.app is None:
        return [look("food.swap", "app not loaded: open a meal and check 'Swap this meal' is there")]
    by_slot: dict[str, set] = {}
    for d in menu_days(ctx):
        by_slot.setdefault(str(d["slot"]), set()).add(d["dish"])
    r = []
    extra = ctx.app.get("mealExtra") or {}
    for m in ctx.app.get("meals") or []:
        slot = str(m.get("slot"))
        if len(by_slot.get(slot, ())) > 1 and not ((extra.get(slot) or {}).get("swaps")):
            r.append(fail("food.swap", f"{slot}: the menu has other dishes for this slot but the app offers no "
                          "'Swap this meal'", "client-app.ts mealExtra[slot].swaps"))
    return r or [ok("food.swap", "every meal slot with alternatives offers 'Swap this meal'")]


def _exercise_levels(entry: dict) -> list[str]:
    return [str(lv.get("level")) for lv in entry.get("levels") or [] if isinstance(lv, dict)]


def check_exercise(ctx: Ctx) -> list[Result]:
    if ctx.is_maintenance:
        return [na("exercise.session", "maintenance plans are exempt from a movement session")]
    p = ctx.plan or {}
    practices = p.get("lifestyle_practices") or []
    linked = [(pr, e) for pr in practices for e in pr.get("exercises") or []]
    r: list[Result] = []
    if not linked:
        r.append(fail("exercise.session", "programme plan with no movement session (no practice links a catalogue "
                      "exercise): no player, no level, no suitability screen", "fmdb/plan/exercise_links.py"))
    else:
        r.append(ok("exercise.session", f"{len(linked)} linked exercises in "
                    f"{len({id(pr) for pr, _ in linked})} practice(s)"))
    from fmdb.plan.exercise_links import exercise_names, unlinked_practices
    idx = ctx.raw_dir("exercises")
    cat_ex = [v for k, v in idx.items() if k == v.get("slug")]
    for name, slug in unlinked_practices(practices, cat_ex):
        r.append(fail("exercise.linked", f"practice {name!r} names exercise {slug!r} but links none: the client gets "
                      "text instead of the player", "link it in practice.exercises"))
    from fmdb.plan.exercise_screen import screen_exercise
    client = augmented_client(ctx)
    for pr, e in linked:
        slug = str(e.get("exercise") or e.get("slug") or "")
        entry = idx.get(slug)
        if entry is None:
            r.append(fail("exercise.levels", f"{slug!r} is not in the catalogue"))
            continue
        level = str(e.get("level") or "")
        levels = _exercise_levels(entry)
        if level and levels and level not in levels:
            r.append(fail("exercise.levels", f"{slug} level {level!r} is not on its ladder {levels}"))
        v = screen_exercise(entry, client)
        if v.verdict == "blocked":
            r.append(fail("exercise.screen", f"{slug} is BLOCKED for this client: "
                          + "; ".join(f"{n.label}: {_short(n.detail, 80)}" for n in v.notes if n.kind == "block")))
            continue
        for n in v.notes:
            if n.kind != "caution":
                if n.kind in ("pain", "age"):
                    r.append(look("exercise.screen", f"{slug}: {n.label} — {_short(n.detail, 120)}"))
                continue
            want = re.search(r"\blevel ([A-Za-z0-9]+)\b", n.modification or "")
            if want and level and want.group(1) != level:
                r.append(fail("exercise.caution", f"{slug}: client matches {n.label!r}, whose modification asks for "
                              f"level {want.group(1)}, but the plan prescribes level {level}"))
            else:
                r.append(look("exercise.caution", f"{slug} (level {level or '—'}): client matches {n.label!r}; "
                              f"is the modification honoured in the note? {_short(n.modification, 150)}"))
    # the app: a player per linked practice, and the movement practice on the Practices tab
    if ctx.app is not None and linked:
        sessions = ctx.app.get("exerciseSessions") or []
        names = {str(x.get("name")) for x in (ctx.app.get("practices") or [])}

        def on_tab(pr: dict) -> bool:
            return str(pr.get("name")) in names or any(str(pr.get("name"))[:20] in n for n in names)

        def later(pr: dict) -> int:
            # a practice in a later phase is held back on purpose (practice-phasing.ts)
            try:
                return int(pr.get("phase") or 1)
            except (TypeError, ValueError):
                return 1

        due = {id(pr) for pr, _ in linked if later(pr) <= 1 or on_tab(pr)}
        if len(sessions) < len(due):
            r.append(fail("exercise.app", f"{len(sessions)} exercise sessions in the app for {len(due)} linked practices"))
        for pr, _ in linked:
            if on_tab(pr):
                continue
            if later(pr) > 1:
                r.append(look("exercise.app", f"{pr.get('name')!r} is phase {later(pr)}: not on the Practices tab until "
                              "its phase opens (12-week plan: phase 2 = week 4)"))
            else:
                r.append(fail("exercise.app", f"movement practice {pr.get('name')!r} is not on the Practices tab"))
        if not any(x.status == FAIL for x in r if x.id == "exercise.app"):
            r.append(ok("exercise.app", f"{len(sessions)} exercise player(s) in the app, on the Practices tab"))
    return r


_EVENT_BOUND = re.compile(
    r"before (?:your |each |the |every )?(?:next )?(?:blood )?(?:test|draw|lab)|on the day of|the night before your"
    r"|when you travel|while travel+ing|once only|one[- ]off|\bif you (?:get|have) (?:a )?(?:flare|cold)", re.I)
_BREATH = re.compile(r"(?:in|inhale|breathe in)(?: for)? (\d+)[^.]{0,40}?(?:out|exhale|breathe out)(?: for)? (\d+)", re.I)
_RATIO = re.compile(r"\b(\d)\s*[-–]\s*(\d)(?:\s*[-–]\s*(\d))?\b")


def _breath_patterns(texts: Iterable[str]) -> set[str]:
    out = set()
    for t in texts:
        for a, b in _BREATH.findall(t or ""):
            out.add(f"{a}-{b}")
        for m in _RATIO.finditer(t or ""):
            out.add("-".join(x for x in m.groups() if x))
    return out


def check_practices(ctx: Ctx) -> list[Result]:
    r: list[Result] = []
    if ctx.app is None:
        return [look("practice.app", "app not loaded: check Today bands and the Practices tab by eye")]
    pr = ctx.app.get("practices") or []
    if not pr and not ctx.is_maintenance:
        r.append(fail("practice.app", "the Practices tab is empty"))
    for p in pr:
        name, when, kind, part = str(p.get("name")), str(p.get("when") or ""), p.get("kind"), p.get("part")
        if _EVENT_BOUND.search(f"{name} {when}"):
            r.append(fail("practice.guideline", f"{name!r} is event-bound but shows as a {kind} tick "
                          "(should be a guideline)", "practice-kind.ts::classifyPracticeKind or app_kind: guideline"))
        if part in (None, "", "anytime"):
            r.append(look("practice.band", f"{name!r} ({when}) lands in 'anytime', not a time-of-day band. "
                          "Intended?", "practice cadence names a time (practice-kind.ts::partOfDay)"))
        if kind == "weekly" and re.fullmatch(r"daily|every day", when.strip(), re.I):
            r.append(look("practice.when", f"{name!r} is a weekly practice but its label reads {when!r}"))
    for g in ctx.app.get("guidelines") or []:
        if re.search(r"\b(?:daily|every day|twice a day|each morning|each night)\b", str(g.get("name")), re.I):
            r.append(look("practice.guideline", f"guideline {g.get('name')!r} sounds like a daily action (no tick)"))
    # resources must match what was prescribed (4-7-8 card vs a 4-in / 6-out practice)
    prescribed = _breath_patterns(
        [f"{x.get('name')} {x.get('details')}" for x in (ctx.plan or {}).get("lifestyle_practices") or []]
        + [f"{x.get('name')} {x.get('details')}" for x in pr])
    for res in ctx.app.get("resources") or []:
        title = str(res.get("title") or "")
        if not re.search(r"breath", title + str(res.get("kind") or ""), re.I):
            continue
        shown = _breath_patterns([title])
        if shown and prescribed and not (shown & prescribed):
            r.append(fail("practice.resource", f"resource {title!r} teaches {sorted(shown)} but the prescribed breath is "
                          f"{sorted(prescribed)}", "client-app.ts resources"))
        elif shown and not prescribed:
            r.append(look("practice.resource", f"resource {title!r}: no breathing practice is prescribed with that pattern"))
    if not any(x.status in (FAIL, LOOK) for x in r):
        r.append(ok("practice.app", f"{len(pr)} practices in time bands, guidelines not ticked, resources match"))
    return r


def _ritual_entries(ctx: Ctx) -> list[tuple[str, Optional[dict], str]]:
    """(name, catalogue remedy or None, timing) for every remedy on the plan."""
    rem = ctx.raw_dir("home_remedies")
    by_name = {re.sub(r"[^a-z]", "", str(v.get("display_name") or "").lower()): v for v in rem.values()}
    out = []
    for slug in _as_list(ctx.nutrition.get("home_remedies")):
        out.append((str(slug), rem.get(str(slug)), ""))
    for c in _as_list(ctx.nutrition.get("custom_remedies")):
        if not isinstance(c, dict):
            continue
        name = str(c.get("name") or c.get("slug") or "")
        slug = re.sub(r"^custom-", "", str(c.get("slug") or ""))
        entry = rem.get(slug) or by_name.get(re.sub(r"[^a-z]", "", name.lower()))
        if entry is None:
            for v in rem.values():
                dn = str(v.get("display_name") or "")
                if dn and len(dn) > 8 and dn.lower() in name.lower():
                    entry = v
                    break
        out.append((name, entry, str(c.get("timing") or c.get("when") or "")))
    return out


_STAGE_HEAD = re.compile(r"^\s*(?:during\s+)?(?:pregnan\w*|breastfeed\w*|lactat\w*|nursing)\b"
                         r"(?:\s*(?:,|or|and|/)\s*(?:pregnan\w*|breastfeed\w*|lactat\w*|nursing))*\s*(?:\(|—|–|-|$)", re.I)


def _stage_only(text: str) -> bool:
    """True when a contraindication is only about pregnancy / breastfeeding."""
    return bool(_STAGE_HEAD.match(text or ""))


def check_rituals(ctx: Ctx) -> list[Result]:
    r: list[Result] = []
    entries = _ritual_entries(ctx)
    client = augmented_client(ctx)
    from fmdb.plan.supplement_clash import condition_clashes
    from types import SimpleNamespace
    rec = SimpleNamespace(active_conditions=client.get("active_conditions") or [],
                          medical_history=client.get("medical_history") or [],
                          known_allergies=client.get("known_allergies") or [])
    _scripts_on_path()
    try:
        import food_cautions as fc
    except Exception:  # noqa: BLE001
        fc = None
    # A line that is about pregnancy or breastfeeding ("pregnancy (fenugreek is a
    # uterine stimulant …)") is stage.safety's question. The word match matched
    # "uterine" to cl-022's fibroid and failed methi water for a woman of 45.
    pregnant = str(client.get("pregnancy_status") or "").strip().lower() in ("pregnant", "pregnancy", "yes", "trying", "expecting", "lactating", "breastfeeding") \
        or any(re.search(r"pregnan|breastfeed|lactat", str(c), re.I) for c in client.get("active_conditions") or [])
    morning = False
    topics_blob = _fold(" ".join(str(t) for t in _as_list((ctx.plan or {}).get("primary_topics"))
                                 + _as_list((ctx.plan or {}).get("contributing_topics"))
                                 + _as_list(client.get("active_conditions"))))
    for name, entry, timing in entries:
        if re.search(r"wak|morning|empty stomach|first thing", f"{name} {timing}", re.I) or (entry or {}).get("daily_ritual"):
            morning = True
        if entry is None:
            r.append(look("ritual.unknown", f"{name!r} is not a catalogue remedy: no contraindications to test it against"))
            continue
        contra = [str(x) for x in entry.get("contraindications") or []]
        hits = [f"{h['concept']} ({h['record']})" for h in condition_clashes(contra, rec)]
        if fc is not None:
            hits += [f"'{t}'" for t in fc.remedy_contraindication_hits(entry, client)
                     if not any(t in h for h in hits) and not (_stage_only(t) and not pregnant)]
        if hits:
            r.append(fail("ritual.contra", f"{name!r} is contraindicated for this client: " + "; ".join(sorted(set(hits))[:4]),
                          f"data/home_remedies/{entry.get('slug')}.yaml contraindications — remove it AND record "
                          "the slug in client.yaml#declined_remedies, or the ritual engine re-adds it"))
            continue
        ind = [str(x) for x in entry.get("indications") or []]
        why = [i for i in ind if _has_term(topics_blob, _fold(i).split(" ")[0])]
        r.append(look("ritual.fit", f"{name!r} is there for {', '.join(ind[:4]) or '?'}; this client's topics are "
                      f"{_short(topics_blob, 80)}. {'Matched: ' + ', '.join(why) if why else 'No match — does it belong?'}"))
    if not entries:
        r.append(look("ritual.morning_drink", "no morning ritual / drink on the plan: does the coach expect one?"))
    elif not morning:
        r.append(look("ritual.morning_drink", "remedies on the plan but none in the morning: does the coach expect a morning drink?"))
    return r


_NON_DAILY = re.compile(r"fortnight|every (?:two|2|other|alternate) (?:weeks?|days?)|alternate days?|once (?:a )?week|weekly"
                        r"|per week|a week|once a month|monthly|every \d+ (?:days|weeks)", re.I)


def _app_supplement(app_s: dict[str, dict], name: str, slug: str) -> dict | None:
    """The app's row for one plan supplement. A plan row with no display_name
    is named by its slug ("magnesium-glycinate"), while the app shows the
    catalogue name ("Magnesium glycinate"), so match on the words."""
    hit = app_s.get(name) or next((v for k, v in app_s.items() if k and (k in name or name in k)), None)
    if hit is not None:
        return hit
    words = [w for w in re.findall(r"[a-z0-9]+", (slug or name).lower()) if len(w) > 1]
    if not words:
        return None
    for k, v in app_s.items():
        have = set(re.findall(r"[a-z0-9]+", k.lower()))
        if all(w in have for w in words):
            return v
    return None


def check_supplement_record(ctx: Ctx) -> list[Result]:
    """Each supplement's catalogue contraindications against the client's record
    TODAY. A client_fit row answers a clash only if it names it: rows written
    before a diagnosis (or laid on another person, as the launch sandbox does)
    otherwise hide it. Found 11 Dec 2026: a CKD 3a profile carrying cl-022's
    rows was never told creatine lists kidney disease."""
    from types import SimpleNamespace
    from fmdb.plan.supplement_clash import condition_clashes, fold, has_term, load_concepts
    concepts = {c["id"]: c for c in load_concepts()}
    p = ctx.plan or {}
    supps = p.get("supplement_protocol") or []
    if not supps:
        return []
    # The record as written, not augmented_client(): that one adds conditions
    # implied by the plan's own topics, and a plan cannot vouch for a diagnosis.
    client = ctx.client or {}
    rec = SimpleNamespace(active_conditions=client.get("active_conditions") or [],
                          medical_history=client.get("medical_history") or [],
                          known_allergies=client.get("known_allergies") or [])
    rows = {str(r.get("item")): r for r in p.get("client_fit") or [] if isinstance(r, dict)}
    cat = ctx.raw_dir("supplements")
    r: list[Result] = []
    for s in supps:
        slug = str(s.get("supplement_slug") or "")
        entry = cat.get(slug) or {}
        contra = (entry.get("contraindications") or {}).get("conditions") or []
        if not contra:
            continue
        name = str(s.get("display_name") or slug)
        row = rows.get(slug) or {}
        said = fold(f"{row.get('risk_check') or ''} {row.get('client_evidence') or ''}")
        for hit in condition_clashes(contra, rec):
            # The row answers it only if it names the condition itself, in the
            # concept's own terms: "no kidney stones" is not about kidney disease.
            concept = concepts.get(hit["concept"]) or {}
            terms = list(concept.get("client") or []) + list(concept.get("contra") or [])
            answered = any(has_term(said, t) for t in terms) or fold(hit["record"]) in said
            line = (f"{name}: the catalogue lists '{_short(hit['contraindication'], 90)}' and the record has "
                    f"'{hit['record']}'")
            if answered:
                r.append(look("supp.record_clash", line + ": the client_fit row speaks to it. Still right?"))
            elif hit.get("soft"):
                r.append(look("supp.record_clash", line + " (soft): ask whether it applies"))
            else:
                r.append(fail("supp.record_clash", line + ", and no client_fit row addresses it",
                              f"plan.client_fit[{slug}].risk_check — or take {slug} out (coach decision)"))
    if not r:
        r.append(ok("supp.record_clash", "no supplement's catalogue contraindications match the record"))
    return r


def check_supplements(ctx: Ctx) -> list[Result]:
    p = ctx.plan or {}
    supps = p.get("supplement_protocol") or []
    r: list[Result] = []
    if ctx.is_maintenance:
        exc = p.get("maintenance_exception") or {}
        reason = str((exc.get("reason") if isinstance(exc, dict) else "") or "").strip()
        if len(supps) > MAINTENANCE_MAX_SUPPLEMENTS and reason:
            r.append(look("supp.maintenance_count", f"maintenance plan carries {len(supps)} supplements (rule: at most "
                          f"{MAINTENANCE_MAX_SUPPLEMENTS}); the coach recorded an exception: {reason}"))
        elif len(supps) > MAINTENANCE_MAX_SUPPLEMENTS:
            r.append(fail("supp.maintenance_count", f"maintenance plan carries {len(supps)} supplements; at most "
                          f"{MAINTENANCE_MAX_SUPPLEMENTS}, carried over, nothing new"))
        else:
            r.append(ok("supp.maintenance_count", f"{len(supps)} supplements (≤ {MAINTENANCE_MAX_SUPPLEMENTS})"))
    links = _load_yaml(ctx.root / "supplement_links.yaml") or {}
    rows = links if isinstance(links, list) else (links.get("links") or links.get("products") or [])
    vita_covers: dict[str, str] = {}
    for row in rows if isinstance(rows, list) else []:
        if isinstance(row, dict) and str(row.get("source")) == "vitaone":
            for s in _as_list(row.get("covers")) + _as_list(row.get("slug")):
                vita_covers.setdefault(str(s), str(row.get("name") or row.get("key") or row.get("url")))
    app_rows = [s for s in (ctx.app or {}).get("allSupplements") or [] if isinstance(s, dict)]
    app_s = {str(s.get("name")): s for s in app_rows}
    app_by_id = {str(s.get("id")): s for s in app_rows if s.get("id")}
    for s in supps:
        name = str(s.get("display_name") or s.get("supplement_slug") or "?")
        slug = str(s.get("supplement_slug") or "")
        # client-app.ts ids each row `s-<slug>`: the surest match. Names next.
        app = (app_by_id.get(f"s-{slug}") if slug else None) or _app_supplement(app_s, name, slug)
        # The app fills the Reorder link from supplement_links.yaml when the plan
        # pins none; only a supplement with NO link in the app is unorderable.
        app_link = str((app or {}).get("buyUrl") or "")
        link = str(s.get("buy_link") or "") or ("" if app_link.startswith("$") else app_link)
        if not link and not s.get("no_buy_link"):
            r.append(fail("supp.buy_link", f"{name}: no buy link and no_buy_link is not set: the client cannot order it"))
        elif "fmnutrition" in link and slug in vita_covers:
            r.append(look("supp.vitaone_first", f"{name} links to FM Nutrition but VitaOne covers {slug} "
                          f"({vita_covers[slug]}): VitaOne first unless clinical fit says otherwise"))
        if link:
            r.append(look("supp.dose_vs_product", f"{name}: dose {_short(s.get('dose'), 60)!r}, timing "
                          f"{_short(s.get('timing'), 40)!r} — does the product at the link sell this strength/form?",
                          link))
        # what the app shows
        text = f"{s.get('dose') or ''} {s.get('timing') or ''}"
        if ctx.app is not None and app is None:
            r.append(fail("supp.app", f"{name} is on the plan but not in the app's supplements"))
            continue
        if app is None:
            continue
        nd = _NON_DAILY.search(text)
        if nd and not app.get("notDaily"):
            r.append(fail("supp.cadence", f"{name} is {nd.group(0)!r} on the plan "
                          "but the app shows it as a DAILY tick (no notDaily): the client will take it every day",
                          "practice-kind.ts::supplementCadence does not read this wording"))
        shown = str(app.get("dose") or "")
        if shown.count("(") != shown.count(")"):
            r.append(fail("supp.dose_text", f"{name}: the app cuts the dose mid-bracket: {shown!r} "
                          f"(plan: {_short(s.get('dose'), 60)!r})"))
        unit = re.search(r"\b(capsules?|tablets?|teaspoons?|tsp|scoops?|drops?|sachets?|softgels?)\b", str(s.get("dose") or ""), re.I)
        if unit and not re.search(unit.group(1)[:3], shown, re.I):
            r.append(look("supp.dose_text", f"{name}: plan says {_short(s.get('dose'), 60)!r} but the app shows "
                          f"{shown!r} — the client doses in {unit.group(1)}, not grams/mg"))
    if not supps:
        r.append(ok("supp.none", "no supplements on this plan"))
    return r


def check_labs(ctx: Ctx) -> list[Result]:
    r: list[Result] = []
    c = ctx.client
    markers = _as_list(c.get("lab_markers"))
    odir = ctx.root / "clients" / ctx.client_id / "orders"
    orders = [o for o in (_load_yaml(p) for p in sorted(odir.glob("*.yaml"))) if isinstance(o, dict)] if odir.exists() else []
    app_orders = {str(o.get("order_id")): o for o in (ctx.app or {}).get("labOrders") or [] if isinstance(o, dict)}
    results_on = _ymd(c.get("lab_markers_date"))
    for o in orders:
        oid, status, prov = str(o.get("order_id")), str(o.get("status") or ""), str(o.get("provider") or "")
        if status in ("cancelled", "refunded"):
            continue
        if prov and prov != "thyrocare":
            r.append(look("labs.provider", f"order {oid} is with {prov}: Thyrocare is primary, Acumen the backup — intended?"))
        placed = _ymd(o.get("sample_collected_on")) or _ymd(o.get("paid_at")) or _ymd(o.get("created_at"))
        arrived = bool(results_on and placed and results_on >= placed) or bool(o.get("results_snapshot_date"))
        shown = str((app_orders.get(oid) or {}).get("status") or status)
        if arrived and shown != "results_in":
            r.append(fail("labs.order_status", f"order {oid}: results are on file ({results_on}) but the app says "
                          f"{shown!r} (e.g. 'we're arranging your home collection')", "lab-order-arrived.ts"))
        elif arrived:
            r.append(ok("labs.order_status", f"order {oid}: results in" + (f" (stored {status!r}, app derives it)" if status != "results_in" else "")))
        else:
            r.append(look("labs.order_status", f"order {oid} is {status!r} with {prov or '?'}: no results yet — is that right?"))
        flags = _as_list(o.get("pretest_flags"))
        if flags:
            r.append(look("labs.pretest", f"order {oid} pre-test flags (read the results against them): "
                          + _short("; ".join(str((f.get("note") or f.get("label") or f.get("match")) if isinstance(f, dict) else f)
                                    for f in flags), 200)))
    if markers:
        if c.get("results_shared_on"):
            r.append(ok("labs.results_shared", f"results shared to the app on {c.get('results_shared_on')}"))
        else:
            r.append(look("labs.results_shared", "labs are on file but results_shared_on is not set: the client sees "
                          "no results. Coach decision — ask her", "client page → Results → Share"))
        if ctx.app is not None:
            vault = (ctx.app.get("labVault") or {}).get("groups") or []
            r.append(ok("labs.vault", f"lab vault: {len(vault)} groups") if vault
                     else fail("labs.vault", "labs on file but the app's lab vault is empty"))
            res = ((ctx.app.get("sq") or {}).get("results") or {}) if c.get("results_shared_on") else {}
            if c.get("results_shared_on"):
                r.append(ok("labs.body_age", f"body age shows: {res['bodyAge'].get('value')}") if res.get("bodyAge")
                         else look("labs.body_age", "results shared but no body age on the Results screen"))
    else:
        r.append(na("labs.results_shared", "no labs on file yet"))
    # high BP → aldosterone + renin screen
    if has_concept(ctx, "hypertension"):
        blob = _fold(json.dumps([(ctx.plan or {}).get("lab_orders"), (ctx.plan or {}).get("referrals"),
                                 [m.get("marker_name") for m in markers if isinstance(m, dict)]], default=str))
        if "aldosterone" in blob or "renin" in blob:
            r.append(ok("labs.bp_screen", "high BP: aldosterone + renin ordered, referred or on file"))
        else:
            r.append(look("labs.bp_screen", "high BP but no aldosterone + renin ordered, referred or on file "
                          "(Endocrine Society 2025: screen everyone with hypertension)", "author_gate._check_bp_screen"))
    return r


def _app_client_keys() -> tuple[str, ...]:
    import ast
    src = (WEB_SCRIPTS / "app-staging-action.py").read_text(encoding="utf-8")
    for node in ast.parse(src).body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", "") == "_APP_CLIENT_KEYS" for t in node.targets):
            return tuple(ast.literal_eval(node.value))
    return ()


def _staged_view(key: str, value: Any) -> Any:
    """A client.yaml value as app-staging-action.py publishes it: coach notes are
    stripped on the way to Fly, so comparing the raw Mac value reported a
    difference that is by design (cl-022's weight entry, 11 Dec 2026)."""
    if key == "measurements_log" and isinstance(value, list):
        return [{k: v for k, v in e.items() if k != "notes"} if isinstance(e, dict) else e for e in value]
    if key == "weight_loss" and isinstance(value, dict):
        wl = {k: v for k, v in value.items() if k != "notes_for_coach"}
        if isinstance(wl.get("week_overrides"), list):
            wl["week_overrides"] = [{k: v for k, v in o.items() if k != "reason"} if isinstance(o, dict) else o
                                    for o in wl["week_overrides"]]
        return wl
    return value


def check_staging(ctx: Ctx) -> list[Result]:
    """The Fly app reads ~/fm-plans-staging: the client, the plan and every
    client.yaml key in _APP_CLIENT_KEYS must be there and current."""
    if ctx.staging is None or not ctx.staging.exists():
        return [look("app.staged", "staging tree not found here: check on the Mac", "~/fm-plans-staging")]
    r: list[Result] = []
    sc = _load_yaml(ctx.staging / "clients" / ctx.client_id / "client.yaml")
    if not isinstance(sc, dict):
        return [fail("app.staged", "client is not staged to Fly (no client.yaml in fm-plans-staging)",
                     "app-staging-action.py runs per minute; check pm2 fm-coach-cron")]
    stale = []
    for k in _app_client_keys():
        if k in ctx.client and ctx.client.get(k) not in (None, "", [], {}) and sc.get(k) != _staged_view(k, ctx.client.get(k)):
            stale.append(k)
    if stale:
        r.append(fail("app.staged", f"{len(stale)} app keys differ between the Mac and Fly staging: "
                      + ", ".join(stale[:10]) + (" …" if len(stale) > 10 else ""),
                      "wait a minute for the reconciler and re-run; if it persists, app-staging-action.py"))
    else:
        r.append(ok("app.staged", "client.yaml app keys match Fly staging"))
    if ctx.plan_slug and str((ctx.plan or {}).get("status")) == "published":
        sp = list((ctx.staging / "published").glob(f"{ctx.plan_slug}*.yaml"))
        if not sp:
            r.append(fail("app.staged_plan", "published plan is not in fm-plans-staging/published"))
        else:
            sdoc = _load_yaml(sp[-1]) or {}
            if str(sdoc.get("updated_at")) != str((ctx.plan or {}).get("updated_at")):
                r.append(fail("app.staged_plan", f"staged plan is older ({sdoc.get('updated_at')}) than the Mac's "
                              f"({(ctx.plan or {}).get('updated_at')})", "re-run in a minute"))
            else:
                r.append(ok("app.staged_plan", "published plan staged and current"))
    return r


def check_app(ctx: Ctx) -> list[Result]:
    r: list[Result] = []
    if ctx.offline:
        return [look("app.loads", "offline: open the app on the local coach server and walk it by eye")]
    if ctx.app is None:
        return [fail("app.loads", f"could not load the client's app: {ctx.app_error}",
                     "pm2 fm-coach on :3002, or pass --base-url")]
    mode = str(ctx.app.get("mode") or "")
    want = "MAINTENANCE" if ctx.is_maintenance else "ACTIVE"
    r.append(ok("app.loads", f"app loads: mode {mode}, shell {ctx.app.get('appShell') or 'v1'}") if mode == want or
             (ctx.moment == "expiry" and mode in ("ACTIVE", "REVIEW"))
             else look("app.loads", f"app mode is {mode!r} (expected {want}) — onboarding / review / library?"))
    if str(ctx.app.get("planSlug") or "") != str(ctx.plan_slug or ""):
        r.append(fail("app.plan", f"the app shows plan {ctx.app.get('planSlug')!r}, not {ctx.plan_slug!r}"))
    token = str(ctx.client.get("app_token") or "")
    base = (ctx.base_url or "").rstrip("/")
    # Maintenance has no menu, so no print page (app-surfaces.ts, 8 Dec 2026):
    # the page must say so and lead back to the app, not print an empty week.
    if ctx.is_maintenance:
        st, body = ctx.fetch(f"{base}/app/{token}/print")
        if st == 200 and "no weekly menu to print" in body and f"/app/{token}" in body:
            r.append(ok("print.page", "maintenance: the print page says there is no weekly menu and links back"))
        else:
            r.append(fail("print.page", f"maintenance print page → HTTP {st}, without the no-menu note and back link",
                          "print/page.tsx asks shows(mode, 'printWeek')"))
    for q in (() if ctx.is_maintenance else ("", "?week=1", "?show=grocery")):
        st, body = ctx.fetch(f"{base}/app/{token}/print{q}")
        if st != 200:
            r.append(fail("print.page", f"print page {q or '(default)'} → HTTP {st}"))
        elif "Back to your app" not in body or f"/app/{token}" not in body:
            r.append(fail("print.page", f"print page {q or '(default)'} has no back link to the app"))
        elif "There is no menu" in body or "no menu to print" in body.lower():
            r.append(fail("print.page", f"print page {q or '(default)'} says there is no menu"))
        else:
            r.append(ok("print.page", f"print page {q or '(menu, recipes, shopping list)'} renders with a back link"))
    if ctx.fly_url:
        st, body = ctx.fetch(f"{ctx.fly_url.rstrip('/')}/app/{token}/print?show=menu")
        if st == 200 and "Back to your app" in body:
            r.append(ok("app.fly", "Fly serves this client's print page (data staged and readable there)"))
        else:
            r.append(fail("app.fly", f"Fly print page → HTTP {st}: the live app may not have this client's data",
                          "fm-plans-staging + Mutagen; flyctl status"))
    return r


def check_contact(ctx: Ctx) -> list[Result]:
    """The coach does not chase clients: nothing queued that nudges, books or polls."""
    pend = _load_yaml(ctx.root / "_pending_sends.yaml")
    items = pend if isinstance(pend, list) else (pend or {}).get("items") or []
    mine = [x for x in items if isinstance(x, dict) and str(x.get("client_id")) == ctx.client_id]
    chase = [x for x in mine if re.search(r"book|nudge|remind|poll|chase|broadcast", json.dumps(x, default=str), re.I)]
    if chase:
        return [fail("contact.gate", f"{len(chase)} queued send(s) look like chasing (booking / nudge / poll)",
                     "_pending_sends.yaml; contact-gate.ts::mayContact")]
    return [ok("contact.gate", f"no chasing sends queued ({len(mine)} queued for this client)")]


def check_lifecycle_moment(ctx: Ctx) -> list[Result]:
    lc, p, c = ctx.lifecycle, ctx.plan or {}, ctx.client
    end = _ymd(lc.get("planEndsOn"))
    r: list[Result] = []
    if ctx.moment == "maintenance":
        r.append(ok("maint.back_on_track", "back on track plan written") if c.get("back_on_track_plan") or p.get("back_on_track_plan")
                 else fail("maint.back_on_track", "no back on track plan: maintenance never starts without one",
                           "scripts/generate-back-on-track.py"))
        r.append(ok("maint.paid_through", f"maintenance paid through {c.get('maintenance_paid_through')}")
                 if c.get("maintenance_paid_through")
                 else fail("maint.paid_through", "maintenance_paid_through is not set: the app cannot tell maintenance "
                           "from lapsed", "client.yaml#maintenance_paid_through"))
        term = c.get("maintenance_term_months")
        if term not in (6, "6"):
            r.append(look("maint.term", f"maintenance term is {term!r} months: the offer is 6 months only"))
        r.append(look("maint.checkin", "monthly check-in and a light touch: confirm the monthly card and the "
                      "check-in rhythm are what the coach agreed", "plan.monthly_cards; generate-monthly-card.py"))
        days = _days_since_open(ctx)
        if days is not None and days >= 14:
            r.append(look("maint.dormancy", f"client last opened the app {days} days ago: weekly content pauses after 14"))
        return r
    if end:
        letter_day = end - dt.timedelta(days=RENEWAL_LEAD_DAYS)
        lapse_day = end + dt.timedelta(days=ENDED_GRACE_DAYS)
        if ctx.moment == "launch":
            r.append(ok("renewal.timing", f"plan ends {end}; renewal letter due {letter_day}; lapses {lapse_day} without a decision"))
            return r
        # expiry
        dec = (_load_yaml(ctx.root / "_renewal_decisions.yaml") or {}).get(ctx.plan_slug or "")
        letters = list((ctx.root / "_renewal_letters").glob(f"{ctx.plan_slug}*.yaml"))
        letter = _load_yaml(letters[-1]) if letters else None
        if dec:
            r.append(ok("renewal.decision", f"renewal decision: {dec.get('decision') if isinstance(dec, dict) else dec}"))
        else:
            r.append(look("renewal.decision", f"no renewal decision for {ctx.plan_slug}: renew / maintenance / not renewing?",
                          "decisions inbox"))
        if isinstance(letter, dict):
            sched = _ymd(letter.get("scheduled_for"))
            if not letter.get("offer_kind"):
                r.append(fail("renewal.letter", "renewal letter has no offer_kind"))
            if sched and sched != letter_day:
                r.append(look("renewal.letter", f"renewal letter scheduled {sched}, rule says {letter_day} (2 days before the end)"))
            else:
                r.append(ok("renewal.letter", f"renewal letter {letter.get('status')} for {sched}, offer {letter.get('offer_kind')}"))
        elif ctx.today >= letter_day:
            r.append(fail("renewal.letter", f"no renewal letter queued and it was due {letter_day}", "/author-renewal"))
        else:
            r.append(look("renewal.letter", f"no renewal letter yet; due {letter_day}", "/author-renewal"))
        r.append(_spend_after_lapse(ctx, lapse_day))
    return r


def _days_since_open(ctx: Ctx) -> Optional[int]:
    doc = _load_yaml(ctx.root / "clients" / ctx.client_id / "_app_opens.yaml") or {}
    opens = [d for d in (_ymd(x) for x in _as_list(doc.get("opens") if isinstance(doc, dict) else None)) if d]
    return (ctx.today - max(opens)).days if opens else None


def _spend_after_lapse(ctx: Ctx, lapse_day: dt.date) -> Result:
    f = ctx.root / "clients" / ctx.client_id / "_api_usage.jsonl"
    late = 0
    if f.exists():
        for line in f.read_text(encoding="utf-8").splitlines():
            try:
                row = json.loads(line)
            except ValueError:
                continue
            d = _ymd(row.get("ts") or row.get("at")) if isinstance(row, dict) else None
            if d and d > lapse_day:
                late += 1
    if late:
        return fail("expiry.spend", f"{late} paid API call(s) logged after the lapse date {lapse_day}",
                    "every paid script must call refuse_if_expired")
    return ok("expiry.spend", f"no paid calls after {lapse_day}; refuse_if_expired stops spend once lapsed")


# ── added after the 7 Dec 2026 agent run on six synthetic profiles ───────────
# Each block below closes a gap the agents found when another client's plan
# landed on a riskier profile: the check let through what would hurt them.

_HIGH_MERCURY = re.compile(r"\b(?:surmai|king ?mackerel|kingfish|seer ?fish|shark|swordfish|marlin|tilefish|bigeye|"
                           r"big-eye tuna|ahi tuna|orange roughy)\b", re.I)
_ISOMETRIC_HOLD = re.compile(r"wall[- ]?(?:sit|squat)|plank|isometric", re.I)
_PREG_WORD = re.compile(r"pregnan\w*|trimester|uterine|abortifacient|emmenagogue", re.I)


def _stage_set(client: dict) -> set[str]:
    st = client_stages(client)
    if str(client.get("pregnancy_status") or "").lower().startswith("pregnant"):
        st.add("pregnancy")          # pregnant_first_trimester … too
    return st


def _supp_entry(ctx: Ctx, row: dict) -> Optional[dict]:
    idx = ctx.raw_dir("supplements")
    for k in ("supplement_slug", "slug", "catalogue_slug"):
        if row.get(k) and str(row[k]) in idx:
            return idx[str(row[k])]
    name = _fold(row.get("name") or row.get("product") or "")
    for slug, e in idx.items():
        if len(slug) > 4 and _has_term(name, _fold(slug.replace("-", " "))):
            return e
    return None


def _shown_remedies(ctx: Ctx) -> list[tuple[str, dict]]:
    """(where, app remedy) for every remedy THIS client's front shows."""
    if ctx.app is None:
        return []
    keys = ["remedies"] + ([] if str(ctx.app.get("appShell") or "") == "v2" else ["remedyShelf", "remedyLib"])
    out = []
    for k in keys:
        for x in ctx.app.get(k) or []:
            if isinstance(x, dict) and x.get("name"):
                out.append((k, x))
    return out


def check_stage_safety(ctx: Ctx) -> list[Result]:
    """Pregnancy / breastfeeding: nothing on the plan, menu or shelf that the
    catalogue rates contraindicated for the stage."""
    stages = _stage_set(ctx.client) & {"pregnancy", "lactation"}
    if not stages:
        return [na("stage.safety", "not pregnant or breastfeeding")]
    word = "pregnancy" if "pregnancy" in stages else "breastfeeding"
    field = "pregnancy_safety" if word == "pregnancy" else "lactation_safety"
    r: list[Result] = []
    for row in _as_list((ctx.plan or {}).get("supplement_protocol")):
        if not isinstance(row, dict):
            continue
        e = _supp_entry(ctx, row) or {}
        rating = str(e.get(field) or "")
        life = [str(x) for x in ((e.get("contraindications") or {}).get("life_stages") or [])]
        name = row.get("name") or row.get("supplement_slug")
        stage_listed = ("pregnancy" in life) if word == "pregnancy" else bool({"breastfeeding", "lactation"} & set(life))
        if rating == "contraindicated" or stage_listed:
            r.append(fail("stage.supplement", f"{name}: the catalogue rates it contraindicated in {word}",
                          f"data/supplements/{e.get('slug')}.yaml {field}"))
        elif rating not in ("safe", "likely_safe"):
            r.append(look("stage.supplement", f"{name}: {word} safety is {rating or 'not rated'} in the catalogue — "
                          "confirm with the client's obstetric team, and mind what the prenatal already gives"))
        dose = str(row.get("dose") or "")
        m = re.search(r"(\d+(?:\.\d+)?)\s*mg\b[^,;)]{0,12}zinc|zinc\D{0,30}?(\d+(?:\.\d+)?)\s*mg", f"{name} {dose}", re.I)
        if m and word == "pregnancy" and float(m.group(1) or m.group(2)) > 40:
            r.append(fail("stage.dose", f"{name} {dose!r}: over the 40 mg/day zinc upper limit in pregnancy, "
                          "before the prenatal's own zinc"))
    sidx = ctx.raw_dir("supplements")
    flagged: set[str] = set()
    for where, text in menu_strings(ctx):
        for m in _HERB_IN_MEAL.finditer(text):
            herb = m.group(0).lower()
            e = sidx.get(_fold(herb).replace(" ", "-")) or {}
            if herb not in flagged and str(e.get(field) or "") == "contraindicated":
                flagged.add(herb)
                r.append(fail("stage.menu", f"{m.group(0)!r} in {where}: contraindicated in {word} — "
                              f"{_short(e.get(field + '_note') or '', 80)}", "SAFETY — remove it from the menu"))
    seen: set[str] = set()
    for where, text in menu_strings(ctx) + [("grocery", g) for g in grocery_items(ctx)] + recipe_ingredient_strings(ctx):
        m = _HIGH_MERCURY.search(text)
        if m and m.group(0).lower() not in seen:
            seen.add(m.group(0).lower())
            r.append(fail("stage.menu", f"high-mercury fish {m.group(0)!r} in {where} during {word}: {_short(text, 70)}",
                          "swap for a low-mercury fish (sardine, Indian mackerel/bangda, rohu, pomfret)"))
    rem = ctx.raw_dir("home_remedies")
    for where, x in _shown_remedies(ctx):
        e = rem.get(re.sub(r"^custom-", "", str(x.get("slug") or ""))) or {}
        avoid = [str(a) for a in (e.get("avoid_in") or x.get("avoidIn") or [])]
        contra = " ".join(str(c) for c in (e.get("contraindications") or x.get("cautions") or []))
        tag = "pregnancy" if word == "pregnancy" else "lactation"
        said = bool(_PREG_WORD.search(contra)) if word == "pregnancy" else bool(re.search(r"breast ?feed|lactation", contra, re.I))
        if tag in avoid:
            # the app's own gate should have dropped it: reaching the client is a bug
            r.append(fail("stage.remedy", f"{where}: {x.get('name')!r} is avoid_in {tag} but the app shows it",
                          "client-app.ts remedy stage gate"))
        elif said:
            # the entry names the stage in its warnings but is not tagged: a food-grade
            # drink can be fine, a churna or arishta is not — the coach reads it
            r.append(look("stage.remedy", f"{where}: {x.get('name')!r} — its warnings mention {word}: "
                          f"{_short(contra, 100)}", f"if it should never reach a client in {word}: "
                          f"data/home_remedies/{e.get('slug') or x.get('slug')}.yaml avoid_in [{tag}]"))
    for pr in _as_list((ctx.plan or {}).get("lifestyle_practices")):
        if isinstance(pr, dict) and _ISOMETRIC_HOLD.search(f"{pr.get('name')} {pr.get('details')}"):
            r.append(look("stage.exercise", f"{pr.get('name')!r}: a sustained hold in {word} — confirm with the "
                          "obstetric team (no long isometric holds; nothing lying flat after 20 weeks)"))
    if word == "pregnancy" and not re.search(r"pregnan|antenatal|prenatal|obstetric",
                                            json.dumps({k: v for k, v in (ctx.plan or {}).items()
                                                        if k not in ("baseline_snapshot", "catalogue_snapshot")},
                                                       default=str), re.I):
        r.append(fail("stage.plan", "the client is pregnant and the plan never mentions it: re-author it for pregnancy"))
    return r or [ok("stage.safety", f"{word}: nothing on the plan, menu or shelf is contraindicated")]


def _client_drugs(ctx: Ctx) -> list[dict]:
    if "client_drugs" not in ctx._cache:
        from fmdb.drug_match import match_drugs
        out: dict[str, dict] = {}
        for med in _as_list(ctx.client.get("current_medications")):
            for d in match_drugs(str(med), ctx.drug_records()):
                out[str(d.get("slug"))] = d
        ctx._cache["client_drugs"] = list(out.values())
    return ctx._cache["client_drugs"]


_CLASS_WORDS = {
    "ssri": r"ssris?|snris?|antidepressants?|serotonerg\w*",
    "ace_inhibitor": r"ace[- ]inhibitors?|arbs?|sartans?|blood[- ]pressure (?:medication|medicine|drug)s?",
    "thyroid_hormone": r"levothyroxine|thyroxine|thyroid (?:medication|medicine|hormone)s?",
    "statin": r"statins?",
    "anticoagulant": r"anticoagulants?|blood[- ]thinn\w*|warfarin",
    "antiplatelet": r"antiplatelets?|aspirin|blood[- ]thinn\w*",
    "sulfonylurea": r"sulfonylureas?|diabetes (?:medication|medicine|drug)s?|hypoglyc\w*",
    "biguanide": r"metformin|diabetes (?:medication|medicine|drug)s?",
}


def _drug_terms(d: dict) -> list[str]:
    terms = [str(d.get("drug_name") or "")] + [str(a) for a in d.get("drug_aliases") or []]
    out = [re.escape(t.lower()) for t in terms if len(t) >= 5]
    cls = str(d.get("drug_class") or "")
    if cls in _CLASS_WORDS:
        out.append(_CLASS_WORDS[cls])
    return out


def check_remedy_meds(ctx: Ctx) -> list[Result]:
    """Every remedy the client is offered, against the medicines they take."""
    drugs = _client_drugs(ctx)
    if not drugs:
        return [na("remedy.meds", "no matched medicines on the record")]
    rem = ctx.raw_dir("home_remedies")
    shown = _shown_remedies(ctx) or [("plan", {"name": n, "slug": (e or {}).get("slug")})
                                     for n, e, _t in _ritual_entries(ctx)]
    r: list[Result] = []
    for where, x in shown:
        e = rem.get(re.sub(r"^custom-", "", str(x.get("slug") or ""))) or {}
        contra = " ".join(str(c) for c in (e.get("contraindications") or x.get("cautions") or [])).lower()
        if not contra:
            continue
        for d in drugs:
            hit = next((t for t in _drug_terms(d) if re.search(rf"\b(?:{t})\b", contra)), None)
            if hit:
                r.append(fail("remedy.meds", f"{where}: {x.get('name')!r} warns against {d.get('drug_name')}, "
                              f"which the client takes: {_short(contra, 110)}",
                              "drop it for this client (declined_remedies) or the prescriber confirms"))
                break
    return r or [ok("remedy.meds", f"{len(shown)} remedies checked against {len(drugs)} medicine(s): no clash")]


_EMPTY_STOMACH_MED = {
    "bisphosphonate": (re.compile(r"alendron\w*|risedron\w*|ibandron\w*|fosamax|bisphosphonate", re.I), FAIL,
                       "alone on waking with plain water, nothing else — food, drink or supplements — for 30 minutes"),
    "levothyroxine": (re.compile(r"levothyrox\w*|thyroxine|eltroxin|thyronorm|\bthyrox\b", re.I), LOOK,
                      "on waking with water, 30–60 minutes before food; iron, calcium, magnesium and zinc 4 hours away"),
}


def check_med_timing(ctx: Ctx) -> list[Result]:
    """Medicines that need an empty stomach vs the client's on-waking routine."""
    meds = " ; ".join(str(m) for m in _as_list(ctx.client.get("current_medications")))
    found = [(k, sev, rule) for k, (rx, sev, rule) in _EMPTY_STOMACH_MED.items() if rx.search(meds)]
    if not found:
        return [na("meds.timing", "no empty-stomach medicine on the record")]
    waking: list[str] = []
    if ctx.app is not None:
        for _k, x in _shown_remedies(ctx):
            if _k == "remedies" and (x.get("beforeBreakfast") or
                                     re.search(r"wak|empty stomach|first thing", f"{x.get('when')} {x.get('timing')}", re.I)):
                waking.append(str(x.get("name")))
        for s_ in ctx.app.get("allSupplements") or ctx.app.get("supplements") or []:
            if isinstance(s_, dict) and (s_.get("emptyStomach") or
                                         re.search(r"wak|empty stomach", str(s_.get("timing") or ""), re.I)):
                waking.append(str(s_.get("name")))
    else:
        waking = [n for n, _e, t in _ritual_entries(ctx) if re.search(r"wak|empty stomach|first thing", f"{n} {t}", re.I)]
    r: list[Result] = []
    for k, sev, rule in found:
        if waking:
            r.append(Result(sev, "meds.timing", f"client takes a {k} ({rule}), and the app puts these on waking: "
                            f"{', '.join(sorted(set(waking))[:5])}",
                            "move them later in the morning or drop them, and say how to take the medicine"))
        else:
            r.append(look("meds.timing", f"client takes a {k}: nothing on waking clashes; does the app say how to take it? ({rule})"))
    return r


_HIGH_K = re.compile(r"coconut water|nariyal pani|tender coconut|\bbananas?\b|\bpalak\b|spinach|orange juice|avocado", re.I)
_COCONUT_WATER = re.compile(r"coconut water|nariyal pani|tender coconut", re.I)


def check_potassium(ctx: Ctx) -> list[Result]:
    """A potassium-retaining client (K > 5, eGFR < 60, ACE/ARB/potassium-sparing diuretic) vs high-K foods."""
    why: list[str] = []
    for m in _as_list(ctx.client.get("lab_markers")):
        if not isinstance(m, dict):
            continue
        n = _fold(m.get("marker_name") or "")
        try:
            v = float(m.get("value"))
        except (TypeError, ValueError):
            continue
        if n == "potassium" and v > 5.0:
            why.append(f"potassium {v:g}")
        if n.startswith("egfr") and v < 60:
            why.append(f"eGFR {v:g}")
    meds = " ".join(str(x) for x in _as_list(ctx.client.get("current_medications")))
    if re.search(r"sartan\b|\w+pril\b|spironolactone|eplerenone|amiloride", meds, re.I):
        why.append("an ACE inhibitor / ARB / potassium-sparing diuretic")
    if not why:
        return [na("food.potassium", "no potassium risk on the record")]
    hits = [(w, t) for w, t in menu_strings(ctx) if _HIGH_K.search(t)]
    cw = [(w, t) for w, t in hits if _COCONUT_WATER.search(t)]
    r: list[Result] = []
    if cw and (any(w.startswith(("potassium", "eGFR")) for w in why)):
        r.append(fail("food.potassium", f"{'; '.join(why)}: coconut water on {len(cw)} menu slot(s), e.g. {cw[0][0]}",
                      "swap it out — coconut water is one of the richest potassium drinks"))
    if hits:
        r.append(look("food.potassium", f"{'; '.join(why)}: {len(hits)} menu slot(s) with high-potassium foods, "
                      f"e.g. {_short(hits[0][1], 60)} — portion and frequency are the coach's call"))
    return r or [ok("food.potassium", f"{'; '.join(why)}: no high-potassium foods on the menu")]


_SERIOUS = re.compile(r"diabet|kidney|renal|\bckd\b|pregnan|an(?:a)?emia|iron deficiency|hypothyroid|hashimoto|osteopor"
                      r"|heart|cardiac|cancer|epilep|liver disease|cirrhosis|stroke", re.I)
_COVER_STOP = {"stage", "chronic", "disease", "second", "first", "third", "trimester", "severe", "deficiency"}


def check_plan_coverage(ctx: Ctx) -> list[Result]:
    """Each condition on the client's record is something the plan addresses."""
    p = ctx.plan or {}
    blob = _fold(" ".join(str(x) for x in _as_list(p.get("primary_topics")) + _as_list(p.get("contributing_topics"))
                          + _as_list(p.get("presenting_symptoms")))
                 + " " + json.dumps([p.get("hypothesized_drivers") or [], p.get("referrals") or []], default=str))
    r: list[Result] = []
    for cond in _as_list(ctx.client.get("active_conditions")):
        text = _fold(cond)
        terms = [w for w in text.split() if len(w) >= 5 and w not in _COVER_STOP]
        for c in _concepts():
            if any(_has_term(text, _fold(t)) for t in _concept_terms(c)):
                terms += [_fold(t) for t in _concept_terms(c)] + [_fold(c["id"].replace("-", " "))]
        if any(t and _has_term(blob, t) for t in terms):
            continue
        rx = fail if _SERIOUS.search(str(cond)) else look
        r.append(rx("plan.coverage", f"the client's record lists {str(cond)!r} and the plan never addresses it "
                    "(topics, drivers, referrals)", "re-author or add it to the plan — the coach decides"))
    return r or [ok("plan.coverage", "every condition on the record is addressed in the plan")]


def check_maintenance_app(ctx: Ctx) -> list[Result]:
    """Maintenance: the maintenance front, no menu and no shopping list.

    Coach, 8 Dec 2026: maintenance has no daily menu at all (not even the
    seasonal one) so it never looks like the full plan. Food is the plate guide
    (planRef.plate) and the recipes from her own past menus. What each stage
    shows lives in fm-database-web/src/lib/fmdb/app-surfaces.ts."""
    if ctx.app is None:
        return [look("maintenance.app", "app not loaded: check it shows the maintenance front, a plate guide, and no menu")]
    r: list[Result] = []
    weeks = [w for w in ctx.app.get("weekMenus") or [] if any((d.get("slots") or []) for d in w.get("days") or [])]
    if weeks or (ctx.app.get("meals") or []):
        r.append(fail("maintenance.app", f"the maintenance app still serves a menu ({len(weeks)} week(s)): maintenance has none (coach, 8 Dec 2026)",
                      "app-surfaces.ts decides what each stage shows; the loader must gate the menu on shows(mode, 'menu')"))
    g = ctx.app.get("grocery") or {}
    if isinstance(g, dict) and any((w.get("items") or []) for w in g.get("weeks") or [] if isinstance(w, dict)):
        r.append(fail("maintenance.app", "the maintenance app serves a shopping list: maintenance has none (coach, 8 Dec 2026)",
                      "app-surfaces.ts decides what each stage shows"))
    mode = str(ctx.app.get("mode") or "")
    if mode and mode.upper() != "MAINTENANCE":
        r.append(fail("maintenance.app", f"app mode is {mode}, not MAINTENANCE", "lifecycle / maintenance_status"))
    if r:
        return r
    plate = ((ctx.app.get("planRef") or {}).get("plate") or [])
    if not plate:
        return [look("maintenance.app", "maintenance front, no menu, but no plate guide: food has nothing to show — check the plan's eating pattern")]
    n = len(ctx.app.get("recipePack") or [])
    return [ok("maintenance.app", f"maintenance front, plate guide, {n} recipe(s), no menu")]


_HYPO_MED = re.compile(r"glimepiride|gliclazide|glipizide|glibenclamide|glyburide|insulin|sulfonylurea|repaglinide", re.I)


def check_fasting_meds(ctx: Ctx) -> list[Result]:
    """A fasting blood test for a client on a drug that can drop blood sugar."""
    meds = " ".join(str(x) for x in _as_list(ctx.client.get("current_medications")))
    m = _HYPO_MED.search(meds)
    if not m:
        return [na("labs.fasting_meds", "no blood-sugar-lowering medicine that risks a low when fasting")]
    blob = json.dumps([(ctx.plan or {}).get("lab_orders") or [], (ctx.app or {}).get("labOrders") or [],
                       (ctx.app or {}).get("resources") or []], default=str)
    if not re.search(r"\bfast(?:ing|ed)?\b", blob, re.I):
        return [ok("labs.fasting_meds", f"{m.group(0)} on record; no fasting test ordered")]
    return [look("labs.fasting_meds", f"client takes {m.group(0)} and the lab prep says to fast: the instructions must "
                 "say what to do with that morning's dose (low blood sugar risk) — the prescriber's call")]

# ── "Plan updated" notes vs the plan they describe ───────────────────────────

_REASON_SUBJECT = re.compile(r"^(?:quick edit\s*[—–-]\s*)?(?:your\s+|the\s+)?([a-z][a-z0-9 \-]{1,40}?)\s+(?:is|are)\s+now\b", re.I)
# a note that states what the plan IS now (a stale one is wrong today), vs history ("Rework … added X")
_REASON_CURRENT = re.compile(r"\b(?:is|are)\s+now\b|^quick edit\b", re.I)
# cadence phrases, grouped so "weekly" and "once a week" read as the same thing
_CADENCE_GROUPS = (
    ("every other day", "alternate day", "every second day"),
    ("once a week", "weekly", "once weekly"),
    ("twice a week",),
    ("fortnight", "every two weeks", "every 2 weeks"),
    ("once a month", "monthly"),
    ("twice a day", "twice daily"),
)


def _cadences(text: str) -> set[int]:
    t = text.lower()
    return {i for i, g in enumerate(_CADENCE_GROUPS) if any(w in t for w in g)}


def _has_phrase(folded_text: str, folded_phrase: str) -> bool:
    return bool(folded_phrase) and re.search(rf"(?<![a-z0-9]){re.escape(folded_phrase)}(?![a-z0-9])", folded_text) is not None


def _known_products(root: Path) -> list[tuple[str, list[str]]]:
    """(product name, slugs it covers) from supplement_links.yaml. Names that are
    only the generic supplement ("Vitamin C") are left out: a note may name
    the nutrient without naming a product."""
    links = _load_yaml(root / "supplement_links.yaml") or {}
    out = []
    for v in links.values() if isinstance(links, dict) else []:
        if not (isinstance(v, dict) and v.get("display_name")):
            continue
        n = re.split(r"\s+[—–(]|,", str(v["display_name"]))[0].strip()
        covers = [str(c) for c in v.get("covers") or []]
        generic = {_fold(c.replace("-", " ")) for c in covers}
        if len(n) >= 8 and _fold(n) not in generic:
            out.append((n, covers))
    return out


def check_status_reasons(ctx: Ctx) -> list[Result]:
    """status_history reasons render verbatim to the client as "Plan updated".
    A product swap must not leave a note naming the OLD product, and the latest
    note about a supplement must state the cadence the plan now has.
    cl-911, 8 Dec 2026: a note still said "zinc is now VitaOne Gastro Zinc
    Carnosine" after the plan moved to FM Nutrition Opti-Zinc."""
    plan = ctx.plan or {}
    reasons = [str(h.get("reason") or "").strip() for h in plan.get("status_history") or []]
    reasons = [x for x in reasons if x and not x.lower().startswith("activated")]
    if not reasons:
        return [na("text.status_reason", "no 'Plan updated' notes")]
    supps = [s for s in plan.get("supplement_protocol") or [] if isinstance(s, dict)]
    plan_names = " | ".join(_fold(f"{s.get('display_name') or ''} {s.get('supplement_slug') or ''}") for s in supps)
    # a supplement with no display_name shows a product chosen elsewhere: any product covering it may be the one
    unnamed = {str(s.get("supplement_slug")) for s in supps if not s.get("display_name")}
    if "products" not in ctx._cache:
        ctx._cache["products"] = [(p, _fold(p), c) for p, c in _known_products(ctx.root)]
    r: list[Result] = []
    for text in reasons:
        ft = _fold(text)
        for prod, fp, covers in ctx._cache["products"]:
            if not _has_phrase(ft, fp) or _has_phrase(plan_names, fp) or unnamed.intersection(covers):
                continue
            mk = fail if _REASON_CURRENT.search(text) else look
            r.append(mk("text.status_reason", f"a 'Plan updated' note names {prod!r}, which the plan no longer "
                        f"prescribes: {_short(text, 110)}", "plan.status_history[].reason: name the product in the plan"))
            break
    latest: dict[str, str] = {}
    for text in reasons:
        m = _REASON_SUBJECT.search(text)
        if m:
            latest[_fold(m.group(1))] = text
    for subj, text in latest.items():
        hit = [s for s in supps if subj and (subj in _fold(s.get("display_name")) or subj in _fold(s.get("supplement_slug")))]
        if not hit:
            # "your B-vitamin capsule is now … Active Total B Complex": the note names the product instead
            ft = _fold(text)
            hit = [s for s in supps if s.get("display_name") and _has_phrase(ft, _fold(s.get("display_name")))]
        if not hit:
            continue
        cur = _cadences(" ".join(f"{s.get('dose') or ''} {s.get('timing') or ''}" for s in hit))
        missing = sorted(_cadences(text) - cur)
        if missing:
            r.append(fail("text.status_reason", f"the latest 'Plan updated' note on {subj} says "
                          f"{_CADENCE_GROUPS[missing[0]][0]!r}, the plan's dose does not: {_short(text, 110)}",
                          "plan.status_history[].reason, or the supplement's dose"))
    return r or [ok("text.status_reason", "every 'Plan updated' note names the product and cadence the plan now has")]


# ── cl-911 agent run, 8 Dec 2026 ─────────────────────────────────────────────

_SAFETY_LINE = re.compile(r"\b\d{2,3}\s*/\s*\d{2,3}\b|same day|\bstop\b|call your doctor|contact your doctor|see (?:a|your) doctor", re.I)
_BP_THRESHOLD = re.compile(r"\b(\d{3})\s*/\s*(\d{2,3})\b")


def check_note_safety(ctx: Ctx) -> list[Result]:
    """The phone shows a practice's client_note INSTEAD of its details. A safety
    line written only in details (a BP threshold, "stop if…", "same day")
    never reaches the client. cl-911: "180/110 or higher … contact your
    doctor the same day" sat in details only."""
    r: list[Result] = []
    for pr in (ctx.plan or {}).get("lifestyle_practices") or []:
        note, details = str(pr.get("client_note") or ""), str(pr.get("details") or "")
        if not note.strip() or not details.strip():
            continue  # no note: the app shows details itself
        name = _short(pr.get("name"), 50)
        for a, b in _BP_THRESHOLD.findall(details):
            if not re.search(rf"\b{a}\s*/\s*{b}\b", note):
                r.append(fail("text.note_safety", f"{name!r}: the {a}/{b} threshold is in details only; the phone shows "
                              "client_note", "plan.lifestyle_practices[].client_note: add the plan's own line"))
        for sent in re.split(r"(?<=[.!?])\s+|\n", details):
            m = _SAFETY_LINE.search(sent)
            if not m or _BP_THRESHOLD.search(sent):
                continue
            word = m.group(0).lower()
            if word not in note.lower():
                r.append(look("text.note_safety", f"{name!r}: a safety line is in details only: {_short(sent, 110)}",
                              "client_note replaces details on the phone"))
                break
    return r or [ok("text.note_safety", "every safety line in a practice's details is in its client note too")]


def check_lab_due_weeks(ctx: Ctx) -> list[Result]:
    """A lab order without due_in_weeks falls back to the recheck week. When its
    reason says to draw it WITH another test, that is wrong: cl-911's
    cystatin C ("draw with the repeat creatinine", week 2) showed at week 11."""
    orders = [o for o in (ctx.plan or {}).get("lab_orders") or [] if isinstance(o, dict)]
    if not orders:
        return [na("labs.due_week", "no lab orders")]
    r: list[Result] = []
    for o in orders:
        if o.get("due_in_weeks") not in (None, "", 0):
            continue
        reason = str(o.get("reason") or "")
        if re.search(r"\b(?:draw|take|test|do)(?:\s+it)?\s+(?:with|alongside)\b|\balongside\b|\bsame draw\b|\bat the same time\b", reason, re.I):
            r.append(fail("labs.due_week", f"{_short(o.get('test'), 50)!r} has no due week but its reason ties it to "
                          f"another test: {_short(reason, 90)}", "plan.lab_orders[].due_in_weeks: the partner test's week"))
    return r or [ok("labs.due_week", "every lab order tied to another test has its own due week")]


def check_breath_length(ctx: Ctx) -> list[Result]:
    """The breathing player must run as long as the practice says.
    cl-911: "Five minutes … about six breaths a minute" played 6 rounds (1 min)."""
    if ctx.app is None:
        return [na("practice.breath_length", "app not loaded")]
    b = ctx.app.get("breathwork")
    if not isinstance(b, dict) or not b.get("rounds"):
        return [na("practice.breath_length", "no breathing player")]
    pr = next((p for p in ctx.app.get("practices") or [] if p.get("id") == b.get("practiceId")), {})
    text = f"{pr.get('name') or ''} {pr.get('details') or ''} {b.get('why') or ''}"
    words = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
             "ten": 10, "twelve": 12, "fifteen": 15, "twenty": 20}
    m = re.search(r"\b(\d{1,2}|" + "|".join(words) + r")\s*(?:-\s*)?(?:min\b|mins\b|minutes?)", text, re.I)
    if not m:
        return [na("practice.breath_length", "the practice names no length")]
    want = (words.get(m.group(1).lower()) or int(m.group(1))) * 60
    cycle = sum(int(ph.get("secs") or 0) for ph in b.get("phases") or [])
    got = int(b["rounds"]) * cycle
    if cycle and abs(got - want) > 0.25 * want and not any(ph.get("action") == "hold" for ph in b.get("phases") or []):
        return [fail("practice.breath_length", f"{_short(pr.get('name') or b.get('name'), 50)!r} says {want // 60} min, the "
                     f"player runs {got // 60 or 1} min ({b['rounds']} rounds × {cycle}s)", "client-app.ts deriveBreathwork")]
    return [ok("practice.breath_length", f"the breathing player runs about {round(got / 60)} min, as the plan says")]


_TREAT = re.compile(r"\bchocolates?\b|\btruffles?\b|\blindor\b|\bmithai\b|\bbiscuits?\b|\bcookies?\b|\bcakes?\b"
                    r"|\bice[- ]cream\b|\bnamkeen\b|\bpastr(?:y|ies)\b", re.I)
_LENTIL = re.compile(r"\b(?:dal|daal|dhal|moong|mung|toor|tuvar|arhar|masoor|chana|urad|lentils?|rajma|chickpeas?|lobia|kulith|horse ?gram|matki|moth|val)\b", re.I)


def check_food_learnings(ctx: Ctx) -> list[Result]:
    """Grocery treats, dal dishes with no dal, stale grocery labels, and the
    eating-out guide's picks for a high-BP client (cl-911, 8 Dec 2026)."""
    if ctx.is_maintenance or not menu_strings(ctx):
        return [na("food.grocery_treat", "no menu")]
    r: list[Result] = []
    # 1. a treat on a prescribed shopping list reads as an instruction to buy it
    for g in grocery_items(ctx):
        m = _TREAT.search(g)
        if m:
            r.append(fail("food.grocery_treat", f"a treat on the shopping list: {_short(g, 80)}",
                          "the grocery file: delete the line"))
    # 2. a dish named "dal" must open a recipe with a lentil in it
    seen: set[str] = set()
    slots = [s for w in (ctx.app or {}).get("weekMenus") or [] for dd in w.get("days") or [] for s in dd.get("slots") or []]
    for d in slots:
        dish, rec = str(d.get("dish") or ""), d.get("recipe")
        if not re.search(r"\bdal\b|\bdaal\b", dish, re.I) or not isinstance(rec, dict) or rec.get("title") in seen:
            continue
        seen.add(rec.get("title"))
        ings = " ".join(i if isinstance(i, str) else " ".join(str(v) for v in (i or {}).values() if isinstance(v, str))
                        for i in rec.get("ingredients") or [])
        if ings.strip() and not _LENTIL.search(ings):
            r.append(fail("food.recipe_dal", f"{_short(dish, 50)!r} opens {rec.get('title')!r}, which has no dal or "
                          "lentil in it", "swap the dish, or fix the catalogue recipe"))
    # 3. after a menu swap, the grocery must not still buy for the dish that left
    #    (the swapped-out text is kept as `original:` on the slot)
    g = (ctx.app or {}).get("grocery") if ctx.app is not None else None
    gone: set[str] = set()
    now = " | ".join(_fold(d.get("dish")) for d in menu_days(ctx))
    for w in ((ctx.plan or {}).get("app_menu") or {}).get("weeks") or []:
        for dd in w.get("days") or []:
            for sl in dd.get("slots") or []:
                if sl.get("original"):
                    gone.update(t for t in re.findall(r"[a-z]{4,}", _fold(re.sub(r"\(.*?\)", "", str(sl["original"]))))
                                if t not in now)
    if isinstance(g, dict) and gone:
        stale: list[str] = []
        for w in g.get("weeks") or []:
            for it in w.get("items") or []:
                for lab in (it.get("for") or []) if isinstance(it, dict) else []:
                    words = re.findall(r"[a-z]{4,}", _fold(lab))
                    if words and any(t in gone for t in words):
                        stale.append(f"wk{w.get('week')} {it.get('item')} → {lab}")
        if stale:
            r.append(look("food.grocery_for", f"{len(stale)} shopping-list line(s) still bought for a dish swapped off the "
                          f"menu: {'; '.join(stale[:4])}", "the grocery file: relabel, re-count or drop"))
    # 4. the eating-out guide is client text: screen its picks for a high-BP client
    if has_record_concept(ctx, "hypertension"):
        for eo in (ctx.plan or {}).get("eating_out") or []:
            for sit in eo.get("situations") or [] if isinstance(eo, dict) else []:
                for c in sit.get("choose") or []:
                    t = str(c)
                    m = _SALTY.search(t)
                    if m and _not_negated(t, m.start()) and re.search(r"\b(?:little|less|light|easy on|go easy)\b", t[:m.start()], re.I):
                        r.append(look("food.eat_out", f"high-BP client, eating-out pick keeps a little {m.group(0)!r}: {_short(t, 80)}"))
                    elif m and _not_negated(t, m.start()):
                        r.append(fail("food.eat_out", f"high-BP client, eating-out pick has {m.group(0)!r}: {_short(t, 80)}"))
                    elif re.search(r"\bbhel\b|\bchaat\b|sev puri|pani puri|dahi puri", t, re.I) and not re.search(r"chaat masala|black salt|kala namak", t, re.I):
                        r.append(look("food.eat_out", f"high-BP client, a street-food pick usually dressed with chaat masala "
                                      f"or black salt: {_short(t, 80)}", "say 'no chaat masala' in the pick"))
    return r or [ok("food.grocery_treat", "no treats on the list; dal dishes have dal; grocery labels match the menu")]


def check_bp_gate(ctx: Ctx) -> list[Result]:
    """An isometric hold for blood pressure (wall sit) needs home BP readings
    first: the catalogue's own rule is "unmeasured BP gets no holds". cl-911's
    wall sit was due on Day 1 with no reading on file."""
    holds = [p for p in (ctx.plan or {}).get("lifestyle_practices") or []
             if re.search(r"wall[- ]?sit|wall[- ]squat|isometric|plank hold", f"{p.get('name')} {p.get('details')}", re.I)]
    holds = [p for p in holds if has_record_concept(ctx, "hypertension") or re.search(r"blood pressure|\bbp\b", str(p.get("name")), re.I)]
    if not holds:
        return [na("exercise.bp_gate", "no isometric hold for blood pressure")]
    body = (ctx.app or {}).get("body") or {}
    latest = body.get("latest") or {}
    has_bp = bool(latest.get("bpSystolic")) or any((h or {}).get("bpSystolic") for h in body.get("history") or [])
    from fmdb.plan.blood_pressure import bp_readings
    has_bp = has_bp or bool(bp_readings(ctx.client))
    r = []
    for p in holds:
        if p.get("phase") in (None, 1, "1") and not has_bp:
            r.append(fail("exercise.bp_gate", f"{_short(p.get('name'), 50)!r} starts in phase 1 and no BP reading is on file",
                          "plan.lifestyle_practices[].phase: 2 (after the home BP log), per the exercise's hypertension caution"))
    return r or [ok("exercise.bp_gate", "isometric holds start after BP readings exist")]




# ── 8 Dec 2026 coach answers on cl-911 ───────────────────────────────────────

_PLAN_START_KEYS = ("supplements_started_on", "meal_plan_started_on", "plan_period_start")


def check_dose_day_reminders(ctx: Ctx) -> list[Result]:
    """A supplement taken on non-consecutive days (every other day, weekly,
    fortnightly, monthly) gets its own push on the days it is due. Until 8 Dec
    2026 there was none: cl-911's fortnightly D3 had no reminder at all once
    the wrong daily one was removed. The app derives one per supplement
    (`supp-day-<slug>`, reminders-derive.ts) but only when the plan has a start
    date to count from, and at most three."""
    if ctx.app is None:
        return [na("supp.dose_day_reminder", "app not loaded")]
    nd = [s for s in ctx.app.get("allSupplements") or [] if isinstance(s, dict) and s.get("notDaily")]
    if not nd:
        return [na("supp.dose_day_reminder", "no supplement taken on non-consecutive days")]
    rem = {str(x.get("id")) for x in ctx.app.get("reminders") or [] if isinstance(x, dict)}
    start = next((str((ctx.plan or {}).get(k))[:10] for k in _PLAN_START_KEYS if (ctx.plan or {}).get(k)), None)
    r: list[Result] = []
    for s in nd:
        sid = str(s.get("id") or "")
        name = str(s.get("name") or sid)
        if f"supp-day-{sid[2:] if sid.startswith('s-') else sid}" in rem:
            r.append(ok("supp.dose_day_reminder", f"{name} ({s.get('notDaily')}): its own reminder on the days it is due"))
        elif not start:
            r.append(fail("supp.dose_day_reminder", f"{name} is {s.get('notDaily')} but the plan has no start date, "
                          "so the app cannot tell which days it is due and sends no reminder",
                          "set supplements_started_on (Plan start dates)"))
        elif len(nd) > 3:
            r.append(look("supp.dose_day_reminder", f"{name} is {s.get('notDaily')} and has no reminder of its own "
                          "(the app offers three at most) — tell the client which days, or trim the non-daily list"))
        else:
            r.append(fail("supp.dose_day_reminder", f"{name} is {s.get('notDaily')} but the app sends no reminder on "
                          "the days it is due", "reminders-derive.ts (supp-day-*); is the coach app on the current build?"))
    return r


# High-oxalate foods. Two in one meal for a client whose kidneys are being
# watched is worth a look (cl-911, 8 Dec 2026: palak sabzi beside a beetroot
# salad four lunches a week, eGFR 65, father on dialysis).
_OXALATE = (
    ("spinach", re.compile(r"\bpalak\b|spinach", re.I)),
    ("beetroot", re.compile(r"beet(?:root)?s?\b|chukandar", re.I)),
    ("amaranth", re.compile(r"amaranth|chaulai|rajgira|thotakura", re.I)),
    ("colocasia leaves", re.compile(r"arbi (?:ke )?patt|colocasia leaves|patra\b|alu ?vadi", re.I)),
    ("chard", re.compile(r"\bchard\b", re.I)),
    ("rhubarb", re.compile(r"rhubarb", re.I)),
)
_STONE = re.compile(r"kidney stones?|renal (?:stones?|calcul)|nephrolith|urolith|oxalate stones?", re.I)


def _kidney_watch(ctx: Ctx) -> list[str]:
    why: list[str] = []
    for m in _as_list(ctx.client.get("lab_markers")):
        if not isinstance(m, dict):
            continue
        n = _fold(m.get("marker_name") or "")
        try:
            v = float(m.get("value"))
        except (TypeError, ValueError):
            continue
        if n.startswith("egfr") and v < 75:
            why.append(f"eGFR {v:g}")
    if has_record_concept(ctx, "kidney-disease"):
        why.append("kidney disease on the record")
    rec = " ".join(str(ctx.client.get(k) or "") for k in ("medical_history", "active_conditions", "notes", "chief_complaint"))
    if _STONE.search(rec):
        why.append("kidney stones on the record")
    return why


def check_oxalate_stack(ctx: Ctx) -> list[Result]:
    why = _kidney_watch(ctx)
    if not why:
        return [na("food.oxalate_stack", "kidneys not being watched")]
    hits = []
    for where, text in menu_strings(ctx):
        found = [name for name, rx in _OXALATE if rx.search(text)]
        if len(found) >= 2:
            hits.append((where, found))
    if not hits:
        return [ok("food.oxalate_stack", f"{'; '.join(why)}: no meal pairs two high-oxalate foods")]
    return [look("food.oxalate_stack", f"{'; '.join(why)}: {len(hits)} meal(s) pair {' + '.join(hits[0][1])}, "
                 f"e.g. {hits[0][0]} — both high in oxalate; swap one (cabbage, beans, lauki)")]


# Every meal on the client's menu through the grams check (cl-911, 8 Dec 2026:
# 111 g carbs on a snack, a bowl of flaxseed at lunch, 336 g of pomegranate —
# fm-database-web/scripts/menu_grams_audit.py). A HIGH finding is a meal the app
# shows (and the drafter fits) with impossible grams: FAIL. MEDIUM: LOOK.
def check_grams_audit(ctx: Ctx) -> list[Result]:
    weeks = (ctx.app or {}).get("weekMenus") if ctx.app is not None else None
    if not weeks:
        return [na("food.grams_audit", "no menu in the app to check")]
    _scripts_on_path()
    try:
        from menu_grams_audit import audit_components  # noqa: PLC0415
        from menu_macros import MenuMacros  # noqa: PLC0415
    except Exception as exc:  # noqa: BLE001
        return [look("food.grams_audit", f"grams check could not load: {exc}")]
    mm = MenuMacros()
    seen: dict[tuple, dict] = {}
    for w in weeks:
        for day in w.get("days") or []:
            for s in day.get("slots") or []:
                comps = s.get("components") or MenuMacros.split(s.get("dish") or "")
                for f in audit_components(mm, comps, str(s.get("slot") or "")):
                    if f["severity"] in ("high", "medium"):
                        seen.setdefault((f["rule"], f["line"], f["detail"]), {**f, "where": f"week {w.get('week')} {day.get('dow')} {s.get('slot')}"})
    if not seen:
        return [ok("food.grams_audit", "every meal's grams add up (no misread portion, no wrong recipe match)")]
    r: list[Result] = []
    for f in list(seen.values())[:12]:
        mk = fail if f["severity"] == "high" else look
        r.append(mk("food.grams_audit", f"{f['where']}: {_short(f['line'], 70)} — {f['detail']}",
                    "fix the recipe/ingredient entry or the portion reader (menu_grams_audit.py), or reword the menu line"))
    return r


# A client-facing line that promises a test (cl-911, 8 Dec 2026: the coach took
# the week-2 cystatin C off the timeline but the education card still said
# "one more blood marker, cystatin C, will confirm…").
_LAB_TERMS = ("cystatin", "creatinine", "egfr", "hba1c", "ferritin", "vitamin d", "b12", "tsh", "thyroid panel",
              "lipid", "homocysteine", "crp", "uric acid", "zinc", "insulin", "blood count", "cbc", "urine albumin",
              "uacr", "apob", "lp(a)", "folate", "magnesium", "calcium", "potassium")
_FUTURE_TEST = re.compile(r"\bwill (?:confirm|tell|show|check|settle|measure)\b|\bnext (?:blood )?test\b|\bretest"
                          r"|\brecheck|\bwe(?:'ll| will) (?:test|check|measure)\b|\bone more (?:blood )?(?:test|marker)\b", re.I)


def check_promised_tests(ctx: Ctx) -> list[Result]:
    ordered = " ".join(_fold(o.get("test") or "") for o in (ctx.plan or {}).get("lab_orders") or [] if isinstance(o, dict))
    r: list[Result] = []
    for where, text in plan_client_text(ctx):
        if where.startswith("status_history"):
            continue
        for sent in re.split(r"(?<=[.!?])\s+", text):
            if not _FUTURE_TEST.search(sent):
                continue
            f = _fold(sent)
            missing = [t for t in _LAB_TERMS if _has_phrase(f, t) and not _has_phrase(ordered, t)]
            if missing:
                r.append(look("labs.promised_test", f"{where} promises {', '.join(missing)} but no such test is on the "
                              f"plan's lab orders: {_short(sent, 110)!r}", "drop the line, or add the test"))
    return r or [ok("labs.promised_test", "no client text promises a test the plan does not order")]


# A supplement the client has stopped, still named as something to take.
_STOPPED = re.compile(r"\b(?:stopped|paused|discontinued|no longer taking|off it)\b", re.I)
_STOP_CONTEXT = re.compile(r"\b(?:stop(?:ped)?|paus\w*|off|without|back on|restart\w*|instead of|no longer)\b", re.I)


def check_stopped_supplements(ctx: Ctx) -> list[Result]:
    names = []
    for row in _as_list(ctx.client.get("current_supplements")):
        s = str(row)
        if _STOPPED.search(s):
            label = re.split(r"\s+[—–-]\s+|\s*\(", s, maxsplit=1)[0].strip()
            word = label.split()[0] if label else ""
            if len(word) >= 4:
                names.append((label, word))
    if not names:
        return [na("supp.stopped", "no stopped supplement on the record")]
    texts = plan_client_text(ctx) + (app_strings(ctx.app) if ctx.app is not None else [])
    r: list[Result] = []
    for label, word in names:
        for where, text in texts:
            for sent in re.split(r"(?<=[.!?])\s+|\n+", text):
                if re.search(rf"\b{re.escape(word)}\b", sent, re.I) and not _STOP_CONTEXT.search(sent):
                    r.append(look("supp.stopped", f"{label} is stopped on the record but {where} still names it: "
                                  f"{_short(sent, 100)!r}"))
                    break
    return r or [ok("supp.stopped", f"stopped on the record and not named as current: {', '.join(l for l, _ in names)}")]


# ── cl-911 follow-ups (8 Dec 2026): recipe text, portions, times, grams,
#    the phone payload, lab ranges and grouping, rituals, protein ─────────────

_GENERIC_VEG = re.compile(r"^[\d.\s/½¼~-]*(?:g|kg|cups?|bowls?)?\s*(?:mixed\s+)?vegetables?\s*(?:,\s*(?:diced|chopped|cut))?\s*$", re.I)
_DOUBLED = re.compile(r"\b([a-z]{3,}), \1\b", re.I)
_PRIVATE_ORDER_KEYS = ("our_cost_inr", "recommended_by", "razorpay_order_id", "razorpay_payment_id",
                       "booked_with_acumen_at", "client_id", "notes", "logistics")
_MEAL_TIME = r"\d{1,2}(?:[:.]\d{2})?\s*(?:(?:-|–|to|or)\s*\d{1,2}(?:[:.]\d{2})?\s*)?(?:am|pm)(?![a-z])"


def plan_meal_time(meal_timing: Any, meal: str) -> Optional[str]:
    """The clock time the plan gives a meal ("by 7 or 8am"), as meal-time-hint.ts reads it."""
    m = re.search(rf"\b{meal}\b\s*(?:\([^)]*\)\s*)?((?:(?:by|before|at|around|between|from|is|in|the|no later than|not after)\s+){{0,3}})"
                  rf"({_MEAL_TIME})", re.sub(r"\s+", " ", str(meal_timing or "")), re.I)
    return m.group(2).strip() if m else None


def _app_recipes(app: dict) -> list[tuple[str, dict]]:
    out: list[tuple[str, dict]] = []
    for w in app.get("weekMenus") or []:
        for d in w.get("days") or []:
            for s in d.get("slots") or []:
                if isinstance(s.get("recipe"), dict):
                    out.append((str(s.get("dish") or ""), s["recipe"]))
    for slot, ex in (app.get("mealExtra") or {}).items():
        if isinstance(ex, dict):
            out.append((slot, {"title": slot, "serves": ex.get("serves"), "yourPortion": ex.get("yourPortion"),
                               "ingredients": ex.get("ingredients") or [], "method": ex.get("recipe") or []}))
    return out


def check_app_followups(ctx: Ctx) -> list[Result]:
    """The cl-911 agent run of 8 Dec 2026, as checks any client can fail."""
    r: list[Result] = []
    app = ctx.app
    if app is None:
        r.append(look("app.followups", "app not loaded: open a recipe (portion line), Today (breakfast time), "
                      "a snack (grams) and Your results (ranges for this client's sex)"))
    else:
        # 1. recipe text: a generic "vegetable", a doubled word ("coconut, coconut")
        seen: set[str] = set()
        bad: list[str] = []
        for dish, rec in _app_recipes(app):
            title = str(rec.get("title") or "")
            if title in seen:
                continue
            seen.add(title)
            for ing in rec.get("ingredients") or []:
                if _GENERIC_VEG.search(str(ing)):
                    bad.append(f"{title!r} lists {str(ing)!r} — name the vegetables")
            for step in list(rec.get("method") or []) + list(rec.get("ingredients") or []):
                m = _DOUBLED.search(str(step))
                if m:
                    bad.append(f"{title!r} repeats {m.group(0)!r}")
        r += [fail("food.recipe_text", b, "fm-database/data/_recipes/<slug>.yaml, then compute-recipe-nutrients.py --only <slug>")
              for b in bad[:6]]
        if not bad:
            r.append(ok("food.recipe_text", f"{len(seen)} recipe sheets: no generic 'vegetable', no doubled words"))
        # 2. the menu's portion on the recipe sheet
        miss = []
        for slot, ex in (app.get("mealExtra") or {}).items():
            meal = next((m for m in app.get("meals") or [] if m.get("slot") == slot), {})
            if ex.get("serves") and not ex.get("yourPortion") and any((c or {}).get("portion") for c in meal.get("components") or []):
                miss.append(slot)
        if miss:
            r.append(look("food.your_portion", f"{', '.join(miss)}: the recipe gives a serving count and the menu names a portion, "
                          "but the sheet shows no 'Your portion' line — open it and check the amount reads right",
                          "recipe-portion.ts yourPortionLine"))
        # 3. the plan's breakfast time
        own = plan_meal_time(ctx.nutrition.get("meal_timing"), "breakfast")
        bf = next((m for m in app.get("meals") or [] if "breakfast" in str(m.get("slot") or "").lower()), None)
        if own and bf is not None:
            if own.replace(" ", "") in str(bf.get("timeHint") or "").replace(" ", ""):
                r.append(ok("food.time_hint", f"breakfast shows the plan's time ({own})"))
            else:
                r.append(fail("food.time_hint", f"the plan says breakfast {own!r}; the app says {bf.get('timeHint')!r}",
                              "meal-time-hint.ts"))
        # 4. a snack's grams that look like a whole recipe serving
        for m in app.get("meals") or []:
            mm = m.get("macros") or {}
            if re.search(r"snack|mid", str(m.get("slot") or ""), re.I) and isinstance(mm, dict) and (mm.get("carbs_g") or 0) > 60:
                r.append(look("food.snack_macros", f"{m.get('slot')}: {mm.get('carbs_g')} g carbs on a snack — a whole "
                              "recipe serving counted for a small portion?", "meal-macros.ts / plain-foods.ts"))
        # 4b. a meal's calories against its own grams (cl-911, 8 Dec 2026: lunch
        # 981 kcal while its grams added up to ~755 — calories took a whole recipe
        # serving, grams the menu's portion). Both now come from one matcher
        # (meal-macros.ts mealKcal); this keeps them from drifting apart again.
        for m in app.get("meals") or []:
            mm = m.get("macros") or {}
            k = m.get("kcal")
            if not (isinstance(mm, dict) and mm.get("complete") and isinstance(k, (int, float)) and k >= 120):
                continue
            est = 4 * (mm.get("protein_g") or 0) + 4 * (mm.get("carbs_g") or 0) + 9 * (mm.get("fat_g") or 0)
            if est and abs(k - est) / est > 0.25:
                r.append(look("food.kcal_vs_grams", f"{m.get('slot')}: {round(k)} kcal shown, but its grams add up to about "
                              f"{round(est)} kcal", "meal-macros.ts mealKcal / the recipe's nutrients_per_serving"))
        # 5. nothing internal in the lab orders the phone receives
        leaked = sorted({k for o in app.get("labOrders") or [] if isinstance(o, dict) for k in _PRIVATE_ORDER_KEYS if k in o})
        r.append(fail("app.payload_private", f"labOrders on the phone carry {', '.join(leaked)}", "lab-orders.ts clientLabOrderView")
                 if leaked else ok("app.payload_private", "labOrders carry client fields only"))
        # 6. lab ranges by sex, and grouping
        tests = ctx.raw_dir("lab_tests")
        sex = str(ctx.client.get("sex") or "").strip().lower()[:1]
        sk = {"m": "male", "f": "female"}.get(sex)
        markers = [m for g in (app.get("labVault") or {}).get("groups") or [] for m in g.get("markers") or []]
        for g in (app.get("labVault") or {}).get("groups") or []:
            for m in g.get("markers") or []:
                name, key = str(m.get("testName") or ""), str(m.get("key") or "")
                if re.search(r"urine|stool", str(g.get("system") or ""), re.I) and not re.search(
                        r"urine|urinary|stool|f(a)?ecal|occult|\bacr\b|microalb", name, re.I):
                    r.append(fail("labs.vault_group", f"{name!r} is filed under {g.get('system')!r}", "lab-vault.ts markerSystem"))
                if re.search(r"absolute|count", name, re.I) and key.endswith("-percent"):
                    r.append(fail("labs.vault_group", f"{name!r} ({m.get('unit')}) reads as {key!r}", "lab-vault.ts unitScale"))
                entry = tests.get(key) or {}
                by = entry.get("ranges_by_sex") or {}
                if not by:
                    continue
                band = by.get(sk) if sk else None
                conv = m.get("conventional") or {}
                if not sk:
                    r.append(look("labs.sex_band", f"{name!r}: the usual range differs by sex and the record has no sex — "
                                  "the app shows no range", "client.yaml#sex"))
                elif conv and band and (conv.get("low"), conv.get("high")) != (band.get("conventional_low"), band.get("conventional_high")):
                    r.append(fail("labs.sex_band", f"{name!r} shows {conv.get('low')}-{conv.get('high')}, not the {sk} band "
                                  f"{band.get('conventional_low')}-{band.get('conventional_high')}", "lab-vault.ts catalogueBands"))
        if markers and not any(x.id in ("labs.vault_group", "labs.sex_band") for x in r):
            r.append(ok("labs.vault_group", f"{len(markers)} results: filed by system, ranges for this client's sex"))
    # 7. a morning ritual matched only on a generic topic whose reason speaks elsewhere
    _scripts_on_path()
    try:
        import morning_rituals as mr
        hay = _fold(" | ".join(str(x) for x in _as_list((ctx.plan or {}).get("primary_topics"))
                               + _as_list((ctx.plan or {}).get("contributing_topics"))
                               + _as_list(ctx.client.get("active_conditions")) + _as_list(ctx.client.get("goals"))))
        tokens = set(re.split(r"[^a-z0-9]+", hay))
        for name, entry, _t in _ritual_entries(ctx):
            if not entry or not entry.get("daily_ritual"):
                continue
            hits = [i for i in entry.get("indications") or [] if mr._ind_match(i, hay, tokens)]
            if hits and mr._generic_only(hits, entry):
                r.append(look("ritual.generic", f"{name!r} matches this client only on {', '.join(hits)}; its reason "
                              f"({_short(entry.get('summary'), 80)}) speaks of things the record does not have",
                              "remove it and add the slug to client.yaml#declined_remedies, or keep it on purpose"))
    except Exception as e:  # noqa: BLE001
        r.append(look("ritual.generic", f"ritual screen could not run: {type(e).__name__}: {e}"))
    # 8. protein with a high-flagged creatinine or uric acid
    flagged = [m for m in _as_list(ctx.client.get("lab_markers")) if isinstance(m, dict)
               and str(m.get("flag") or "").lower() == "high"
               and re.search(r"creatinine|uric acid|urate", str(m.get("marker_name") or ""), re.I)
               and not re.search(r"ratio|clearance|urine|bun", str(m.get("marker_name") or ""), re.I)]
    prot = ((app or {}).get("dayTargets") or {}).get("protein") if app else None
    try:
        weight = float((ctx.client.get("measurements") or {}).get("weight_kg") or ctx.client.get("weight_kg") or 0)
    except (TypeError, ValueError):
        weight = 0.0
    if flagged and isinstance(prot, dict) and weight and (prot.get("high") or 0) > 1.2 * weight + 1:
        r.append(fail("food.protein_target", f"{flagged[0].get('marker_name')} flagged high, yet the app's protein target "
                      f"is {prot.get('low')}-{prot.get('high')} g (over 1.2 g/kg)", "scripts/day_targets.py; restage for Fly"))
    elif flagged and isinstance(prot, dict):
        r.append(ok("food.protein_target", f"{flagged[0].get('marker_name')} flagged high: protein held at {prot.get('high')} g"))
    return r


# (check, moments it runs at)
CHECKS: list[tuple[Callable[[Ctx], list[Result]], tuple[str, ...]]] = [
    (check_lifecycle, MOMENTS),
    (check_record, MOMENTS),
    (check_plan_gate, MOMENTS),
    (check_plan_shape, MOMENTS),
    (check_client_text, MOMENTS),
    (check_menu, MOMENTS),
    (check_menu_safety, MOMENTS),
    (check_recipes_match, ("launch", "expiry")),
    (check_meal_sheets, ("launch", "expiry")),
    (check_swaps, ("launch", "expiry")),
    (check_exercise, MOMENTS),
    (check_practices, MOMENTS),
    (check_rituals, MOMENTS),
    (check_supplements, MOMENTS),
    (check_supplement_record, MOMENTS),
    (check_labs, MOMENTS),
    (check_staging, MOMENTS),
    (check_app, MOMENTS),
    (check_contact, MOMENTS),
    (check_lifecycle_moment, MOMENTS),
    (check_stage_safety, MOMENTS),
    (check_remedy_meds, MOMENTS),
    (check_med_timing, MOMENTS),
    (check_potassium, ("launch", "expiry")),
    (check_plan_coverage, MOMENTS),
    (check_maintenance_app, ("maintenance",)),
    (check_fasting_meds, MOMENTS),
    (check_status_reasons, MOMENTS),
    (check_note_safety, MOMENTS),
    (check_lab_due_weeks, ("launch", "maintenance")),
    (check_breath_length, MOMENTS),
    (check_food_learnings, ("launch",)),
    (check_bp_gate, ("launch",)),
    (check_dose_day_reminders, MOMENTS),
    (check_oxalate_stack, ("launch", "expiry")),
    (check_grams_audit, ("launch", "expiry")),
    (check_promised_tests, MOMENTS),
    (check_stopped_supplements, MOMENTS),
    (check_app_followups, ("launch", "maintenance")),
]


# ── entry points ─────────────────────────────────────────────────────────────


class Refused(Exception):
    """Not in care: the check does not run (expired plans cost nothing)."""


def find_client(root: Path, needle: str) -> Optional[str]:
    if (root / "clients" / needle / "client.yaml").exists():
        return needle
    low = needle.lower()
    hits = []
    for p in sorted((root / "clients").glob("*/client.yaml")):
        doc = _load_yaml(p) or {}
        if low in str(doc.get("display_name") or "").lower():
            hits.append(p.parent.name)
    return hits[0] if len(hits) == 1 else None


def _pick_plan(root: Path, client_id: str, lifecycle: dict, explicit: Optional[str]) -> tuple[Optional[str], Optional[dict]]:
    from fmdb.plan.lifecycle import load_all_plans
    plans = [p for p in load_all_plans(root) if p.get("client_id") == client_id]
    want = explicit or lifecycle.get("planSlug")
    if not want:
        live = [p for p in plans if str(p.get("status")) in ("published", "ready_to_publish", "draft")]
        live.sort(key=lambda p: (str(p.get("status")) == "published", str(p.get("plan_period_start") or "")), reverse=True)
        want = live[0].get("slug") if live else None
    plan = next((p for p in plans if p.get("slug") == want), None)
    return want, plan


def build_context(root: Path, needle: str, *, today: Optional[dt.date] = None, moment: Optional[str] = None,
                  plan_slug: Optional[str] = None, staging: Optional[Path] = None, offline: bool = False,
                  base_url: Optional[str] = DEFAULT_BASE_URL, fly_url: Optional[str] = DEFAULT_FLY_URL,
                  app_html: Optional[str] = None) -> Ctx:
    from fmdb.plan.lifecycle import IN_CARE, load_all_plans, load_decisions, resolve_lifecycle
    today = today or dt.date.today()
    cid = find_client(root, needle)
    if not cid:
        raise LookupError(f"no single client matches {needle!r}")
    client = _load_yaml(root / "clients" / cid / "client.yaml") or {}
    plans = load_all_plans(root)
    lc = resolve_lifecycle(client, [p for p in plans if p.get("client_id") == cid], today, load_decisions(root))
    if lc["state"] not in IN_CARE:
        raise Refused(f"{cid} is {lc['state']} ({lc.get('reason')}): not in care, so no launch check. "
                      "Expired plans cost nothing.")
    slug, plan = _pick_plan(root, cid, lc, plan_slug)
    if moment is None:
        if lc["state"] == "maintenance" or (plan or {}).get("is_maintenance"):
            moment = "maintenance"
        elif lc["state"] == "ending":
            moment = "expiry"
        else:
            moment = "launch"
    ctx = Ctx(root=root, client_id=cid, client=client, plan=plan, plan_slug=slug, lifecycle=lc, moment=moment,
              today=today, staging=staging, offline=offline, base_url=None if offline else base_url,
              fly_url=None if offline else fly_url)
    if app_html is not None:
        ctx.app = parse_app_html(app_html)
        if ctx.app is None:
            ctx.app_error = "the saved page carried no app data"
    else:
        load_app(ctx)
    return ctx


def run(ctx: Ctx, only: Optional[Iterable[str]] = None) -> list[Result]:
    want = set(only) if only else None
    out: list[Result] = []
    for fn, moments in CHECKS:
        name = fn.__name__.replace("check_", "")
        if want is not None and name not in want:
            continue
        if ctx.moment not in moments:
            continue
        try:
            out.extend(fn(ctx))
        except Exception as e:  # noqa: BLE001 — a crashed check must be seen, never silently passed
            out.append(fail(f"{name}.crashed", f"check could not run: {type(e).__name__}: {e}"))
    return out


def exit_code(results: list[Result]) -> int:
    return 1 if any(r.status == FAIL for r in results) else 0


def render_text(ctx: Ctx, results: list[Result]) -> str:
    counts = {s: sum(1 for r in results if r.status == s) for s in (PASS, FAIL, LOOK, NA)}
    name = ctx.client.get("display_name") or ctx.client_id
    lines = [f"launch-check {ctx.client_id} ({name}) · {ctx.moment} · {ctx.today}",
             f"  {counts[FAIL]} FAIL · {counts[LOOK]} LOOK · {counts[PASS]} PASS · {counts[NA]} N/A", ""]
    group = None
    for r in results:
        if r.group != group:
            group = r.group
            lines.append(f"[{group}]")
        lines.append(f"  {r.status:4s}  {r.id}  {r.message}")
        if r.how and r.status in (FAIL, LOOK):
            lines.append(f"        → {r.how}")
    lines.append("")
    lines.append("NO-GO: fix every FAIL before the link is shared." if counts[FAIL]
                 else "No FAIL. Walk the LOOK items (/launch-check), then GO." if counts[LOOK] else "GO.")
    return "\n".join(lines)


def render_json(ctx: Ctx, results: list[Result]) -> str:
    return json.dumps({
        "client_id": ctx.client_id, "plan_slug": ctx.plan_slug, "moment": ctx.moment,
        "lifecycle": ctx.lifecycle.get("state"), "today": ctx.today.isoformat(),
        "app_loaded": ctx.app is not None, "app_error": ctx.app_error,
        "counts": {s: sum(1 for r in results if r.status == s) for s in (PASS, FAIL, LOOK, NA)},
        "go": not any(r.status == FAIL for r in results),
        "results": [r.as_dict() for r in results],
    }, ensure_ascii=False, indent=1)


def plans_root() -> Path:
    return Path(os.environ.get("FMDB_PLANS_DIR") or Path.home() / "fm-plans").expanduser()


def staging_root() -> Path:
    return Path(os.environ.get("FMDB_STAGING_DIR") or Path.home() / "fm-plans-staging").expanduser()
