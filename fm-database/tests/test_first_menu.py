"""Publishing a plan builds its daily menu + recipes in the same step.

cl-911 (6-7 Dec 2026): the plan went live from chat with `app_menu: null`, so
the client app had no meals and no recipes. Coach rule: full plan for every
client unless she says otherwise. No Anthropic call in these tests: the menu
script and the recipe request are replaced.
"""
from __future__ import annotations

import json
import subprocess
from datetime import date
from pathlib import Path

from fmdb.plan import first_menu
from fmdb.plan.first_menu import build_first_menu, first_weeks, skip_reason


def test_who_gets_a_first_menu():
    assert skip_reason({"app_menu": None}, None) is None
    assert skip_reason({"app_menu": {"weeks": []}}, "hybrid") is None
    assert skip_reason({"app_menu": None}, "detailed") is None
    assert "principles" in skip_reason({"app_menu": None}, "principles")
    assert "maintenance" in skip_reason({"is_maintenance": True}, None)
    assert "no_weekly_menu" in skip_reason({"no_weekly_menu": True}, None)
    assert "already" in skip_reason({"app_menu": {"weeks": [{"week": 1}]}}, None)


def test_weeks_follow_the_start_date():
    plan = {"meal_plan_started_on": "2026-12-07", "plan_period_weeks": 12}
    assert first_weeks(plan, today=date(2026, 12, 6)) == [1, 2]   # starts tomorrow
    assert first_weeks(plan, today=date(2026, 12, 7)) == [1, 2]   # day 1
    assert first_weeks(plan, today=date(2026, 12, 15)) == [2, 3]  # published late
    assert first_weeks(plan, today=date(2027, 6, 1)) == [12]      # never past the plan


def _root(tmp_path: Path, style: str | None) -> Path:
    d = tmp_path / "clients" / "cl-x"
    d.mkdir(parents=True)
    (d / "client.yaml").write_text(f"client_id: cl-x\n" + (f"meal_plan_style: {style}\n" if style else ""))
    return tmp_path


def test_publish_builds_the_menu_then_asks_for_recipes(tmp_path, monkeypatch):
    calls = {}

    def fake_run(cmd, input, capture_output, text, cwd, env, timeout):
        calls["cmd"] = cmd
        calls["payload"] = json.loads(input)
        calls["api_ok"] = env.get("FM_API_OK")
        return subprocess.CompletedProcess(cmd, 0, stdout='{"ok": true, "weeks": 2, "dishes": 70}\n', stderr="")

    monkeypatch.setattr(first_menu.subprocess, "run", fake_run)
    monkeypatch.setattr(first_menu, "_request_recipes", lambda cid: f"recipes: asked for {cid}")
    plan = {"client_id": "cl-x", "slug": "x-plan-1", "app_menu": None,
            "meal_plan_started_on": date.today().isoformat(), "plan_period_weeks": 12}
    out = build_first_menu(_root(tmp_path, "hybrid"), plan)
    assert out["built"] is True
    assert calls["cmd"][-1].endswith("generate-app-menu.py")
    assert calls["payload"] == {"client_id": "cl-x", "plan_slug": "x-plan-1", "weeks": [1, 2]}
    assert calls["api_ok"] == "1"
    assert "recipes: asked for cl-x" in out["message"]


def test_principles_client_is_left_alone(tmp_path, monkeypatch):
    def boom(*a, **k):
        raise AssertionError("must not spend on a principles client")

    monkeypatch.setattr(first_menu.subprocess, "run", boom)
    out = build_first_menu(_root(tmp_path, "principles"), {"client_id": "cl-x", "slug": "s", "app_menu": None})
    assert out["built"] is False and "principles" in out["message"]


def test_a_failed_build_says_so_and_asks_for_no_recipes(tmp_path, monkeypatch):
    monkeypatch.setattr(
        first_menu.subprocess, "run",
        lambda cmd, **k: subprocess.CompletedProcess(cmd, 0, stdout='{"ok": false, "error": "lapsed"}', stderr=""),
    )
    monkeypatch.setattr(first_menu, "_request_recipes", lambda cid: (_ for _ in ()).throw(AssertionError("no")))
    out = build_first_menu(_root(tmp_path, None), {"client_id": "cl-x", "slug": "s", "app_menu": None})
    assert out["built"] is False and "FAILED (lapsed)" in out["message"]


def test_the_default_style_is_the_full_plan():
    from fmdb.plan.models import Client

    assert Client.model_fields["meal_plan_style"].default == "detailed"
