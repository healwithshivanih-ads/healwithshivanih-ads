#!/usr/bin/env python3
"""Generate the structured weekly grocery list for a client's fortnight menu.

Reads JSON from stdin:
  {
    "client_id": "cl-005",
    "plan_slug": "hariharan-plan-5-2026-06-10-cl-005",
    "weeks": [{"week": 1, "days": [{"dow": "Mon", "slots": [{"slot": "Breakfast", "dish": "Ragi dosa with sambar"}, ...]}, ...]}, ...],
    "recipes_text": "...optional recipe-pack markdown (ingredient lists)...",
    "dietary_preference": "Vegetarian (eggetarian)",
    "dry_run": false
  }

  Optional (incremental refresh, 2026-08-22):
    "keep_weeks": [...]   — grocery week entries already on disk to carry forward
                            UNCHANGED; merged with the freshly generated weeks
                            and written as one file. `weeks` may then be empty
                            (nothing to generate, just re-write the kept set).
    each week in "weeks" may carry "menu_key" — a fingerprint of the dishes it
    was built from; stamped onto the generated entry so the caller can tell
    later whether the menu changed underneath it (src/lib/fmdb/grocery-weeks.ts).

Writes JSON to stdout:
  { "ok": bool, "path": str|null, "weeks": [{"week": N, "items": N}], "generated": [N, ...], "usage": {...}|null, "error": str|null }

One Haiku call with tool-use returns per-week ingredient lists with
quantities, Indian-shopping categories, and pantry-staple flags. The result
is written ATOMICALLY to meal-plans/<plan_slug>-grocery.yaml — the client
app only ever reads that file (src/lib/fmdb/client-app.ts AppGrocery).

The list is derived ONLY from the dishes on the menu (+ the recipe pack's
ingredient lists when supplied) — the model is told not to invent dishes.
Quantities are for ONE person for the week; the app notes household scaling.
"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import yaml

SCRIPTS_DIR = Path(__file__).resolve().parent
FMDB_ROOT = SCRIPTS_DIR.parent.parent / "fm-database"
sys.path.insert(0, str(FMDB_ROOT))
sys.path.insert(0, str(SCRIPTS_DIR))

from atomic_write import write_text_atomic  # noqa: E402
from locale_profile import locale_directive  # noqa: E402
from model_output import usable_dicts  # noqa: E402


def _load_dotenv() -> None:
    try:
        from dotenv import load_dotenv  # type: ignore

        load_dotenv(FMDB_ROOT / ".env", override=True)
    except Exception:
        envp = FMDB_ROOT / ".env"
        if envp.exists():
            for line in envp.read_text().splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, _, v = line.partition("=")
                    os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


MODEL = "claude-haiku-4-5"

CATEGORIES = [
    "Grains & atta",
    "Dals & legumes",
    "Vegetables & fresh",
    "Dairy",
    "Nuts, seeds & dry fruit",
    "Spices & masala",
    "Other",
]

_TOOL = {
    "name": "record_grocery_list",
    "description": "Record the structured weekly grocery list.",
    "input_schema": {
        "type": "object",
        "properties": {
            "weeks": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "week": {"type": "integer"},
                        "items": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "item": {"type": "string"},
                                    "qty": {"type": "string"},
                                    "category": {"type": "string", "enum": CATEGORIES},
                                    "staple": {"type": "boolean"},
                                    "for": {"type": "array", "items": {"type": "string"}},
                                },
                                "required": ["item", "category"],
                            },
                        },
                    },
                    "required": ["week", "items"],
                },
            }
        },
        "required": ["weeks"],
    },
}

SYSTEM = """You are building a weekly grocery shopping list for an Indian functional-medicine client from their prescribed meal plan.

HARD RULES:
1. Derive ingredients ONLY from the dishes on the menu (and the recipe pack's ingredient lists when given). Never invent dishes or add foods that aren't implied by the menu.
2. Use the shopping NAMES and sourcing appropriate to the client's LOCATION — follow the LOCALE directive at the top of the user message (Indian names for an India client; US grocery names with the Indian name in brackets for a US client; etc.).
3. Quantities are for ONE person for ONE week, rounded to practical purchase sizes, in the LOCATION's everyday units — follow LOCALE (metric g/kg/ml for India; lb/oz/count for the US). Count repeated dishes across the week when sizing ("1 small bunch", "12 (1/day + cooking)").
4. Categorise for the shopping trip using exactly the given categories.
5. Mark `staple: true` for pantry items virtually every Indian kitchen already stocks (salt, haldi, jeera, basic oil, common whole spices) — buyers skip these unless out.
6. Aggregate: one line per ingredient per week, not per dish. List the dishes it's for in `for` (max 4, short names).
7. Respect the stated dietary preference absolutely — never list ingredients that violate it.
8. NEVER list any food on the client's avoid-list (or a dish/ingredient built on it) — not even as a staple.
9. Keep each week's list focused: typically 20-40 lines including staples."""


def _build_user(payload: dict[str, Any]) -> str:
    lines: list[str] = []
    lines.append(locale_directive(payload.get("country"), "grocery"))
    lines.append("")
    pref = payload.get("dietary_preference") or ""
    avoid = payload.get("foods_to_avoid") or ""
    if pref:
        lines.append(f"DIETARY PREFERENCE (absolute): {pref}")
    if avoid:
        lines.append(f"FOODS TO AVOID (never list): {avoid}")
    if pref or avoid:
        lines.append("")
    for wk in payload.get("weeks") or []:
        lines.append(f"## Week {wk.get('week')}")
        for day in wk.get("days") or []:
            slots = ", ".join(
                f"{s.get('slot')}: {s.get('dish')}" for s in (day.get("slots") or []) if s.get("dish")
            )
            if slots:
                lines.append(f"- {day.get('dow')}: {slots}")
        lines.append("")
    rec = (payload.get("recipes_text") or "").strip()
    if rec:
        lines.append("## Recipe pack (ingredient lists — use these for exact ingredients)\n")
        lines.append(rec[:20000])
    return "\n".join(lines)


def _usable_weeks(raw: Any, wk_no: int) -> list[dict[str, Any]]:
    """Keep the well-formed week objects, stamped with the source week number.

    Defensive, same posture as _merge_recipes in generate-week-recipes.py and
    fmdb.ingest.staging: the model occasionally emits a bare string or null
    where an object belongs. The caller used to assign straight into each
    element (`gw["week"] = wk_no`), so one such entry raised TypeError and cost
    the entire grocery list — the same failure that lost cl-006's recipe pack
    on 2026-08-02, one cron over. Record it on stderr and skip it instead.

    Unlike the recipe pack, main() still BAILS if a week yields nothing usable:
    a grocery list silently missing a week is worse than no list, because the
    client shops from it.
    """
    out: list[dict[str, Any]] = []
    for gw in usable_dicts(raw, f"grocery week {wk_no}", "week"):
        gw["week"] = wk_no  # force the source week number (model may echo 1)
        out.append(gw)
    return out


def main() -> None:
    _load_dotenv()
    payload = json.loads(sys.stdin.read() or "{}")
    client_id = payload.get("client_id") or ""
    from _api_guard import refuse_if_expired
    refuse_if_expired(client_id, "generate-grocery-list.py")
    plan_slug = payload.get("plan_slug") or ""
    weeks = payload.get("weeks") or []
    keep_weeks = [w for w in (payload.get("keep_weeks") or []) if isinstance(w, dict)]
    if not client_id or not plan_slug or (not weeks and not keep_weeks):
        print(json.dumps({"ok": False, "error": "client_id, plan_slug and weeks (or keep_weeks) are required", "path": None, "weeks": [], "usage": None}))
        return

    plans_root = Path(os.environ.get("FMDB_PLANS_DIR") or (Path.home() / "fm-plans")).expanduser()
    out_path = plans_root / "clients" / client_id / "meal-plans" / f"{plan_slug}-grocery.yaml"

    if payload.get("dry_run"):
        print(json.dumps({"ok": True, "path": str(out_path), "weeks": [{"week": w.get("week"), "items": 0} for w in weeks], "generated": [w.get("week") for w in weeks], "usage": None, "error": None, "dry_run": True}))
        return

    client = None
    if weeks:
        from anthropic_client import build_client  # noqa: E402

        client = build_client()

    # ONE Haiku call PER WEEK. A 2-week detailed menu (5 slots × 7 days × 2)
    # overflows the 8192 max_tokens in a single call → truncation → nothing
    # saved. Per-week keeps each request comfortably in budget; we stitch the
    # weeks back together so the app still gets one grocery doc with a tab per
    # rotation week (the app shows the current week, with a toggle to the other).
    pref = payload.get("dietary_preference") or ""
    avoid = payload.get("foods_to_avoid") or ""
    country = payload.get("country") or ""
    from fmdb.plan.menu_vs_plan import plan_nutrition, reduced_items, scrub_grocery_items  # noqa: E402
    _cut = reduced_items(plan_nutrition(plans_root, plan_slug))
    if _cut:
        avoid = ", ".join(x for x in [avoid, *[v for k, v in _cut.items() if k != "fruit_juice"]] if x)
    recipes_text = payload.get("recipes_text") or ""
    all_weeks: list[dict[str, Any]] = []
    usage_entry = None
    for wk in weeks:
        wk_no = wk.get("week")
        sub = {"dietary_preference": pref, "foods_to_avoid": avoid, "country": country, "weeks": [wk], "recipes_text": recipes_text}
        try:
            resp = client.messages.create(
                model=MODEL,
                max_tokens=8192,
                system=SYSTEM,
                tools=[_TOOL],
                tool_choice={"type": "tool", "name": "record_grocery_list"},
                messages=[{"role": "user", "content": _build_user(sub)}],
            )
        except Exception as e:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": f"API call failed (week {wk_no}): {e}", "path": None, "weeks": [], "usage": None}))
            return

        # Truncation guard (audit rule 2026-06-05): never persist clipped output.
        if resp.stop_reason == "max_tokens":
            print(json.dumps({"ok": False, "error": f"output truncated on week {wk_no} (max_tokens) — not saved", "path": None, "weeks": [], "usage": None}))
            return

        tool_input: dict[str, Any] | None = None
        for block in resp.content:
            if getattr(block, "type", "") == "tool_use" and getattr(block, "name", "") == "record_grocery_list":
                tool_input = block.input  # type: ignore[assignment]
                break
        if not tool_input or not tool_input.get("weeks"):
            print(json.dumps({"ok": False, "error": f"model returned no grocery data (week {wk_no})", "path": None, "weeks": [], "usage": None}))
            return

        good_weeks = _usable_weeks(tool_input["weeks"], wk_no)
        # The list follows the plan's own eat-less list (cl-911: "Kala namak"
        # listed as a staple on a plan that cuts black salt).
        for gw in good_weeks:
            for note in scrub_grocery_items(gw.get("items") or [], _cut):
                print(f"[grocery] week {gw.get('week')}: {note}", file=sys.stderr)
        for gw in good_weeks:
            if wk.get("menu_key"):
                gw["menu_key"] = str(wk["menu_key"])
        if not good_weeks:
            # Every entry for this week was malformed. Same bail as the
            # no-weeks case above: a grocery list silently missing a week is
            # worse than none, because the client shops from it.
            print(json.dumps({"ok": False, "error": f"model returned no usable grocery data (week {wk_no})", "path": None, "weeks": [], "usage": None}))
            return
        all_weeks.extend(good_weeks)

        try:
            from fmdb.usage import log_usage  # noqa: E402

            usage_entry = log_usage(
                client_id=client_id,
                script="generate-grocery-list.py",
                model=MODEL,
                usage=resp.usage,
                notes=f"grocery week {wk_no} for {plan_slug}",
            )
        except Exception:
            pass

    # Merge: kept entries for weeks we did NOT just generate, plus the fresh
    # ones, one entry per week, ascending — the app's grocery picker walks this.
    generated_nos = {w.get("week") for w in all_weeks}
    merged = [w for w in keep_weeks if w.get("week") not in generated_nos] + all_weeks
    merged.sort(key=lambda w: (w.get("week") if isinstance(w.get("week"), (int, float)) else 0))
    all_weeks = merged

    doc = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "plan_slug": plan_slug,
        "model": MODEL,
        "weeks": all_weeks,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(out_path, yaml.safe_dump(doc, sort_keys=False, allow_unicode=True))

    print(
        json.dumps(
            {
                "ok": True,
                "path": str(out_path),
                "weeks": [{"week": w.get("week"), "items": len(w.get("items") or [])} for w in all_weeks],
                "generated": sorted(n for n in generated_nos if isinstance(n, (int, float))),
                "usage": usage_entry,
                "error": None,
            }
        )
    )


if __name__ == "__main__":
    main()
