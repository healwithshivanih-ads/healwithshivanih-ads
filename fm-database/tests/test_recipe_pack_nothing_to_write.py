"""A menu whose cooked dishes are all in the catalogue is a success, not a failure.

cl-911, 7 Dec 2026: 46 of 60 dishes had catalogue recipes and the other 14 were
fruit-and-nut snacks. generate-week-recipes.py answered ok:false "model returned
no recipes", wrote no pack, and the 07:45 grocery-backfill would re-ask the model
for the same nothing every morning. Now it writes an empty pack and says ok.
No Anthropic call: every dish is passed as covered, so nothing is asked.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "fm-database-web" / "scripts" / "generate-week-recipes.py"


def test_everything_covered_writes_an_empty_pack_and_reports_ok(tmp_path):
    (tmp_path / "clients" / "cl-t" / "meal-plans").mkdir(parents=True)
    dishes = ["Dal fry (1 bowl) + whole-wheat roti (2)", "Egg bhurji (2 eggs)"]
    payload = {
        "client_id": "cl-t",
        "plan_slug": "t-plan-1",
        "weeks": [{"week": 1, "days": [{"dow": "Mon", "slots": [{"slot": "Lunch", "dish": d} for d in dishes]}]}],
        "covered_dishes": dishes,
    }
    # FM_API_OK only gets past the spend guard; every dish is covered, so no API
    # client is even built (a dummy key would fail loudly if a request were sent).
    env = {**os.environ, "FMDB_PLANS_DIR": str(tmp_path), "ANTHROPIC_API_KEY": "unused-no-call", "FM_API_OK": "1"}
    env.pop("ANTHROPIC_BASE_URL", None)
    out = subprocess.run(
        [sys.executable, str(SCRIPT)], input=json.dumps(payload), capture_output=True,
        text=True, env=env, cwd=str(SCRIPT.parent), timeout=60,
    )
    lines = out.stdout.strip().splitlines()
    assert lines, f"script printed nothing (exit {out.returncode}); stderr:\n{out.stderr[-3000:]}"
    res = json.loads(lines[-1])
    assert res["ok"] is True, res
    assert res["count"] == 0
    pack = tmp_path / "clients" / "cl-t" / "meal-plans" / "t-plan-1-recipes.md"
    assert pack.exists()
    assert "### " not in pack.read_text()  # parses to zero recipes
