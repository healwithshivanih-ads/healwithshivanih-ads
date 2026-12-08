#!/usr/bin/env python3
"""Find menu lines and catalogue entries whose GRAMS come out wrong. $0, read-only.

cl-911, 8 Dec 2026: three menu lines on one client's day showed impossible grams
(111 g carbs on a snack, a 120 g bowl of flaxseed at lunch, 336 g of pomegranate),
and the drafter's portion fitter (portion_fit.py) scales a day with the same
numbers. This module is the check that catches such lines BEFORE a menu or a
catalogue entry is added:

  * ``audit_components(mm, components, slot)`` — one meal → findings. Used by
    generate-week-menu.py (the drafter's gate), launch_check.py
    (``food.grams_audit``) and the sweep below.
  * ``audit_catalogue(mm)`` — recipes + ingredient table → findings. Pinned by
    fm-database/tests/test_menu_grams_catalogue.py (CI + pre-push on catalogue
    changes).

Sweep (in-care clients only; their live app payload from the LOCAL coach
server, GET only — never Fly):

    fm-database/.venv/bin/python fm-database-web/scripts/menu_grams_audit.py [--json]
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from menu_macros import DILUTED, KEYS, MenuMacros, _norm_plain, is_nothing, menu_portion, plain_mismatch, portion_factor, split_spoon_add_on  # noqa: E402

SNACK_SLOT = re.compile(r"snack|mid-?morning|evening|tea[- ]?time|pre-?workout|post-?workout", re.I)
SEASONED = re.compile(r"\b(masala|spiced|spicy|salted|chaat|tadka|tempered|seasoned|namkeen|fried|tikka|bhel|sweet|candied|honey|jaggery)\b", re.I)

# One food on a menu line. Over these it is almost certainly a wrong match or
# a wrong portion, not a big helping.
COMPONENT_MAX = {"carbs_g": 90, "fat_g": 45, "protein_g": 70, "fibre_g": 30}
# A snack / mid-morning slot.
SNACK_MAX = {"carbs_g": 60, "fat_g": 30, "protein_g": 40, "fibre_g": 20}
# A main meal.
MEAL_MAX = {"carbs_g": 150, "fat_g": 60, "protein_g": 90, "fibre_g": 40}
# Grams of a nut / seed / dried fruit no menu means as one helping.
BULK_PLAIN_G = {"nut_seed": 60, "dried_fruit": 80}


def _kcal(m: dict) -> float:
    return 4 * m.get("protein_g", 0) + 4 * m.get("carbs_g", 0) + 9 * m.get("fat_g", 0)


def component_detail(mm: MenuMacros, comp: dict) -> dict:
    """How one menu component gets its grams: recipe / plain / nothing / none."""
    title = (comp.get("title") or "").strip()
    portion = comp.get("portion")
    out: dict = {"title": title, "portion": portion, "source": "none", "match": None, "grams": None}
    if not title:
        out["source"] = "nothing"
        return out
    hit = mm.recipe(title)
    if hit and plain_mismatch(title, portion, hit):
        hit = None
    if hit:
        f = portion_factor(hit["portion"], menu_portion(portion))
        out.update(source="recipe", match=hit.get("title"), factor=f,
                   grams={k: hit["m"][k] * (f if f is not None else 1) for k in KEYS})
        return out
    if is_nothing(title):
        out["source"] = "nothing"
        return out
    pm = mm.plain(title, portion)
    if pm:
        out.update(source="plain", grams=pm)
        t = f" {_norm_plain(title).split(' with ')[0]} "
        e = next((x for x in mm._plain if f" {x[0]} " in t), None)
        if e:
            out["match"], out["category"] = e[1], e[2].get("category")
            per = e[2].get("per_100g") or {}
            if per.get("carbs_g") or per.get("protein_g") or per.get("fat_g"):
                # grams of the food itself, back from its carbs+protein+fat
                tot = sum(float(per.get(k) or 0) for k in ("protein_g", "carbs_g", "fat_g"))
                got = sum(pm[k] for k in ("protein_g", "carbs_g", "fat_g"))
                out["food_g"] = round(got / tot * 100) if tot else None
    return out


def audit_components(mm: MenuMacros, components: list[dict], slot: str = "") -> list[dict]:
    """Findings for one meal. Each: {rule, severity, line, detail}."""
    found: list[dict] = []
    total = dict.fromkeys(KEYS, 0.0)
    for c0 in components:
        for comp in split_spoon_add_on(c0):
            d = component_detail(mm, comp)
            line = f"{d['title']} ({d['portion']})" if d["portion"] else d["title"]
            if d["grams"]:
                for k in KEYS:
                    total[k] += d["grams"][k]
            if d["source"] == "none" and d["portion"] and not DILUTED.search(_norm_plain(d["title"])):
                found.append({"rule": "grams.uncounted", "severity": "low", "line": line,
                              "detail": "no recipe or food in the table matches it with this portion: its grams are left out"})
            if d["source"] == "recipe":
                if d.get("factor") is None and d["portion"]:
                    found.append({"rule": "grams.portion_unscaled", "severity": "low", "line": line,
                                  "detail": f"recipe '{d['match']}': the menu's portion can't be compared to its serving, so one whole serving is counted"})
                sw = SEASONED.search(str(d["match"] or ""))
                if sw and not re.search(rf"\b{sw.group(1)}\b", line, re.I):
                    found.append({"rule": "grams.seasoned_match", "severity": "low", "line": line,
                                  "detail": f"counted as the recipe '{d['match']}' ({sw.group(1)}) though the line does not say {sw.group(1)}"})
            if d["source"] == "plain" and d.get("category") in BULK_PLAIN_G and (d.get("food_g") or 0) > BULK_PLAIN_G[d["category"]]:
                found.append({"rule": "grams.bulk_plain", "severity": "high", "line": line,
                              "detail": f"read as about {d['food_g']} g of {d['match']} — a portion of a {d['category'].replace('_', ' ')} nobody eats in one go"})
            if d["grams"]:
                over = [f"{k[:-2]} {round(d['grams'][k])} g" for k, cap in COMPONENT_MAX.items() if d["grams"][k] > cap]
                if over:
                    found.append({"rule": "grams.component_implausible", "severity": "high", "line": line,
                                  "detail": f"one food reads as {', '.join(over)} (via {d['source']} '{d['match']}')"})
    caps = SNACK_MAX if SNACK_SLOT.search(slot or "") else MEAL_MAX
    over = [f"{k[:-2]} {round(total[k])} g" for k, cap in caps.items() if total[k] > cap]
    if over:
        found.append({"rule": "grams.meal_implausible", "severity": "high", "line": slot or "meal",
                      "detail": f"the meal reads as {', '.join(over)}: " + " + ".join(
                          f"{c.get('title')} ({c.get('portion')})" for c in components)})
    return found


# ---------------------------------------------------------------- catalogue

def _per_kcal_gap(per: dict) -> float | None:
    try:
        kcal = float(per.get("kcal") or 0)
    except (TypeError, ValueError):
        return None
    if kcal < 40:
        return None
    est = 4 * float(per.get("protein_g") or 0) + 4 * float(per.get("carbs_g") or 0) + 9 * float(per.get("fat_g") or 0)
    if est <= 0:
        return None
    return abs(est - kcal) / kcal


def audit_catalogue(mm: MenuMacros, recipes: list[dict] | None = None) -> list[dict]:
    """Recipe + ingredient-table entries that would give a menu wrong grams."""
    from menu_macros import _DATA  # noqa: PLC0415
    import yaml  # noqa: PLC0415

    found: list[dict] = []
    if recipes is None:
        recipes = []
        for f in sorted((_DATA / "_recipes").glob("*.yaml")):
            if not f.name.startswith("_"):
                try:
                    recipes.append(yaml.safe_load(f.read_text(encoding="utf-8")) or {})
                except Exception:
                    continue
    alias_owner: dict[str, list[str]] = {}
    for r in recipes:
        slug, name = str(r.get("slug") or ""), str(r.get("name") or "")
        sw = SEASONED.search(name)
        for a in r.get("aliases") or []:
            a = str(a)
            alias_owner.setdefault(re.sub(r"\s+", " ", a.lower().strip()), []).append(slug)
            if sw and not re.search(rf"\b{sw.group(1)}\b", a, re.I):
                found.append({"rule": "catalogue.plain_alias_on_seasoned", "severity": "medium", "where": f"_recipes/{slug}.yaml",
                              "detail": f"alias '{a}' drops '{sw.group(1)}' from '{name}': a plain '{a}' on a menu is counted as this {sw.group(1)} recipe"})
        per = r.get("nutrients_per_serving") or {}
        gap = _per_kcal_gap(per) if isinstance(per, dict) else None
        if gap is not None and gap > 0.30:
            found.append({"rule": "catalogue.recipe_kcal_vs_macros", "severity": "medium", "where": f"_recipes/{slug}.yaml",
                          "detail": f"kcal {per.get('kcal')} vs 4P+4C+9F {round(_kcal(per))} ({round(gap * 100)}% apart)"})
    for a, owners in alias_owner.items():
        if len(set(owners)) > 1:
            found.append({"rule": "catalogue.alias_twice", "severity": "medium", "where": ", ".join(f"_recipes/{o}.yaml" for o in sorted(set(owners))),
                          "detail": f"alias '{a}' is on {len(set(owners))} recipes: which one a menu line gets is luck"})
    seen: dict[str, list[str]] = {}
    for key, e in mm.table.items():
        per = e.get("per_100g")
        if isinstance(per, dict):
            gap = _per_kcal_gap(per)
            if gap is not None and gap > 0.25:
                found.append({"rule": "catalogue.ingredient_kcal_vs_macros", "severity": "medium", "where": f"_ingredient_nutrients.yaml#{key}",
                              "detail": f"kcal {per.get('kcal')} vs 4P+4C+9F {round(_kcal({k: float(per.get(k) or 0) for k in KEYS}))} per 100 g ({round(gap * 100)}% apart)"})
        for a in [key.replace("-", " ")] + list(e.get("aliases") or []):
            seen.setdefault(re.sub(r"\s+", " ", str(a).lower().strip()), []).append(key)
    for a, keys in seen.items():
        if len(set(keys)) > 1:
            found.append({"rule": "catalogue.ingredient_alias_twice", "severity": "medium", "where": "_ingredient_nutrients.yaml",
                          "detail": f"'{a}' names {sorted(set(keys))}"})
    return found


# ---------------------------------------------------------------- sweep

def _in_care() -> list[tuple[str, str]]:
    import subprocess  # noqa: PLC0415
    here = Path(__file__).resolve().parent
    out = subprocess.run([sys.executable, str(here / "in-care.py")], capture_output=True, text=True, check=True).stdout
    return [tuple(line.split("\t")[:2]) for line in out.splitlines() if line.strip()]  # type: ignore[misc]


def sweep(base: str = "http://localhost:3002") -> dict:
    import urllib.request  # noqa: PLC0415
    import yaml  # noqa: PLC0415

    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "fm-database"))
    from fmdb.plan.launch_check import parse_app_html  # noqa: PLC0415

    plans = Path.home() / "fm-plans"
    mm = MenuMacros()
    out: dict = {"clients": {}, "catalogue": audit_catalogue(mm)}
    for cid, state in _in_care():
        cy = plans / "clients" / cid / "client.yaml"
        token = (yaml.safe_load(cy.read_text(encoding="utf-8")) or {}).get("app_token") if cy.exists() else None
        if not token:
            continue
        try:
            html = urllib.request.urlopen(f"{base}/app/{token}", timeout=120).read().decode("utf-8")
        except Exception as exc:  # noqa: BLE001
            out["clients"][cid] = {"state": state, "error": str(exc)}
            continue
        app = parse_app_html(html) or {}
        rows = []
        for w in app.get("weekMenus") or []:
            for day in w.get("days") or []:
                for s in day.get("slots") or []:
                    comps = s.get("components") or MenuMacros.split(s.get("dish") or "")
                    for f in audit_components(mm, comps, s.get("slot") or ""):
                        rows.append({**f, "week": w.get("week"), "day": day.get("dow"), "slot": s.get("slot")})
        out["clients"][cid] = {"state": state, "findings": rows}
    return out


def main() -> int:
    res = sweep()
    if "--json" in sys.argv:
        print(json.dumps(res, indent=1, default=str))
        return 0
    by_rule: dict[str, int] = {}
    for c in res["clients"].values():
        for f in c.get("findings") or []:
            by_rule[f["rule"]] = by_rule.get(f["rule"], 0) + 1
    for f in res["catalogue"]:
        by_rule[f["rule"]] = by_rule.get(f["rule"], 0) + 1
    print(json.dumps(by_rule, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
