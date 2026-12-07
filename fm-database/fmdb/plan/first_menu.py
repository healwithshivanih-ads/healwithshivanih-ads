"""A plan that goes live gets its daily menu and recipes in the same step.

Plans go out from chat (`fmdb plan-publish` / `plan-supersede`). On 6 Dec 2026
cl-911's plan went live that way with `app_menu: null`: the coach app's
"Detailed" switch was never pressed, the 07:00 weekly drafter could only ADD a
week to a menu that exists, and the client opened an app with no meals and no
recipes. Coach rule, 7 Dec 2026: every client is on the full plan (daily menu
+ recipes) unless she says otherwise.

So publishing now finishes the job:
  1. build the first two weeks of the menu with the same engine the coach's
     "Detailed" switch uses (fm-database-web/scripts/generate-app-menu.py,
     which also runs the lapsed-client guard), written live on the plan;
  2. ask the running coach app to write that client's recipe pack and grocery
     list (POST /api/cron/grocery-backfill {"client_id"}). If the app is not
     reachable the 07:45 sweep writes them; nothing is lost, only delayed.

Skipped, with the reason printed, when the menu is not wanted: maintenance
plans (seasonal menu), `no_weekly_menu`, a client the coach set to
`meal_plan_style: principles`, or a plan that already carries a menu.

The 07:00 weekly-menu-drafts cron builds a first menu too (same action), as a
safety net for a plan that reaches published/ some other way.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.request
from datetime import date
from pathlib import Path
from typing import Any, Optional

import yaml

_REPO = Path(__file__).resolve().parents[3]
WEB_DIR = _REPO / "fm-database-web"
MENU_SCRIPT = WEB_DIR / "scripts" / "generate-app-menu.py"
COACH_APP = os.environ.get("FMDB_COACH_APP_URL", "http://localhost:3002").rstrip("/")


def _get(obj: Any, key: str) -> Any:
    if isinstance(obj, dict):
        return obj.get(key)
    return getattr(obj, key, None)


def skip_reason(plan: Any, style: Optional[str]) -> Optional[str]:
    """Why this plan should NOT get a first menu, or None when it should."""
    if _get(plan, "is_maintenance"):
        return "maintenance plan (seasonal menu)"
    if _get(plan, "no_weekly_menu"):
        return "plan is marked no_weekly_menu"
    if (style or "").strip().lower() == "principles":
        return "client is on meal_plan_style: principles (coach's choice)"
    menu = _get(plan, "app_menu") or {}
    if isinstance(menu, dict) and (menu.get("weeks") or []):
        return "plan already has a menu"
    return None


def _as_date(v: Any) -> Optional[date]:
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10])
    except (TypeError, ValueError):
        return None


def first_weeks(plan: Any, today: Optional[date] = None) -> list[int]:
    """The client's current plan week and the next one (week 1-2 before start)."""
    today = today or date.today()
    start = _as_date(_get(plan, "meal_plan_started_on")) or _as_date(_get(plan, "plan_period_start"))
    cur = 1
    if start and today > start:
        cur = (today - start).days // 7 + 1
    total = int(_get(plan, "plan_period_weeks") or 12)
    cur = max(1, min(cur, total))
    return [cur] if cur >= total else [cur, cur + 1]


def _client_style(root: Path, client_id: str) -> Optional[str]:
    f = root / "clients" / client_id / "client.yaml"
    try:
        doc = yaml.safe_load(f.read_text()) or {}
    except Exception:
        return None
    v = doc.get("meal_plan_style")
    return str(v) if v else None


def _cron_secret() -> str:
    s = os.environ.get("CRON_SECRET", "")
    if s:
        return s
    # The coach app's own env file (main checkout); worktrees have none.
    for env in (WEB_DIR / ".env.local", Path.home() / "code/healwithshivanih-ads/fm-database-web/.env.local"):
        try:
            for line in env.read_text().splitlines():
                if line.startswith("CRON_SECRET="):
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
        except OSError:
            continue
    return ""


def _request_recipes(client_id: str) -> str:
    secret = _cron_secret()
    if not secret:
        return "recipes: no CRON_SECRET here, the 07:45 sweep will write them"
    req = urllib.request.Request(
        f"{COACH_APP}/api/cron/grocery-backfill",
        data=json.dumps({"client_id": client_id}).encode(),
        headers={"content-type": "application/json", "x-cron-secret": secret},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=600) as r:  # noqa: S310 — fixed local URL
            out = json.loads(r.read().decode() or "{}")
    except Exception as e:  # app down, timeout: the daily sweep still covers it
        return f"recipes: coach app not reachable ({e.__class__.__name__}), the 07:45 sweep will write them"
    rec = out.get("recipes") or {}
    gro = out.get("grocery") or {}
    failed = (rec.get("failed") or []) + (gro.get("failed") or [])
    if failed:
        return f"recipes: written with problems: {failed}"
    return f"recipes: {rec.get('regenerated', 0)} pack(s), grocery: {gro.get('regenerated', 0)} list(s) written"


def build_first_menu(root: Path, plan: Any, *, request_recipes: bool = True) -> dict:
    """Run after a plan is published. Returns {"built": bool, "message": str}."""
    client_id = str(_get(plan, "client_id") or "")
    slug = str(_get(plan, "slug") or "")
    reason = skip_reason(plan, _client_style(root, client_id))
    if reason:
        return {"built": False, "message": f"menu: not built ({reason})"}
    weeks = first_weeks(plan)
    env = dict(os.environ)
    # Publishing IS the coach's authorization for this spend (one Sonnet call,
    # ~$0.05); the script still refuses a lapsed client on its own.
    env["FM_API_OK"] = "1"
    if not env.get("ANTHROPIC_BASE_URL"):
        env.pop("ANTHROPIC_BASE_URL", None)  # empty value breaks the client
    env["FMDB_PLANS_DIR"] = str(root)
    try:
        proc = subprocess.run(
            [sys.executable, str(MENU_SCRIPT)],
            input=json.dumps({"client_id": client_id, "plan_slug": slug, "weeks": weeks}),
            capture_output=True, text=True, cwd=str(WEB_DIR), env=env, timeout=600,
        )
        out = json.loads((proc.stdout or "").strip().splitlines()[-1]) if proc.stdout.strip() else {}
    except Exception as e:
        return {"built": False, "message": f"menu: FAILED ({e}); the 07:00 job will retry tomorrow"}
    if not out.get("ok"):
        err = out.get("error") or (proc.stderr or "").strip()[-300:] or "no output"
        return {"built": False, "message": f"menu: FAILED ({err}); the 07:00 job will retry tomorrow"}
    msg = f"menu: weeks {weeks} built live ({out.get('dishes')} dishes)"
    if request_recipes:
        msg += "\n  " + _request_recipes(client_id)
    return {"built": True, "message": msg}
