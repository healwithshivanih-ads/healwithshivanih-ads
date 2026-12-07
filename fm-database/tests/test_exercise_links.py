"""Exercises are built into every plan, automatically.

cl-911, 7 Dec 2026: his Movement session was linked and live in the app, but
"Wall sit for your blood pressure" was a plain practice with `exercises: []`, so
the one exercise aimed at his blood pressure reached him as text: no player, no
level, never screened. Coach rule: exercises are part of every plan we build.
"""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from fmdb.assess.author_gate import validate
from fmdb.plan.checker import Finding
from fmdb.plan.exercise_links import check_plan_exercises, exercise_names, prose_exercise, unlinked_practices
from fmdb.validator import load_all, overlay

DATA = Path(__file__).resolve().parents[1] / "data"

CAT = SimpleNamespace(exercises=[
    SimpleNamespace(slug="wall-squat-hold", aliases=["wall sit", "wall squat", "isometric squat", "squat hold"]),
    SimpleNamespace(slug="bodyweight-squat", aliases=["squat", "squats", "air squat"]),
    SimpleNamespace(slug="floor-bridge", aliases=["glute bridge", "bridge"]),
    SimpleNamespace(slug="single-leg-floor-bridge", aliases=["single leg bridge"]),
])


def test_a_practice_named_after_a_catalogue_exercise_is_found():
    names = exercise_names(CAT.exercises)
    assert prose_exercise("Wall sit for your blood pressure", names) == "wall-squat-hold"
    assert prose_exercise("Single-leg bridge, 3 a side", names) == "single-leg-floor-bridge"
    # One word is never enough: "squat" and "bridge" turn up in ordinary sentences.
    assert prose_exercise("Squat to pick things up", names) is None
    assert prose_exercise("Bridge the gap between meals", names) is None


def test_linked_practices_are_left_alone():
    practices = [
        {"name": "Movement session", "exercises": [{"exercise": "bodyweight-squat"}]},
        {"name": "Wall sit for your blood pressure", "exercises": []},
        {"name": "Glute bridge breathing", "somatic_practice": "x", "exercises": []},
    ]
    assert unlinked_practices(practices, CAT.exercises) == [("Wall sit for your blood pressure", "wall-squat-hold")]


def _plan(practices, maintenance=False):
    return SimpleNamespace(lifestyle_practices=practices, is_maintenance=maintenance)


def test_plan_check_flags_no_session_and_the_text_only_exercise():
    findings: list = []
    check_plan_exercises(_plan([{"name": "Wall sit for your blood pressure", "exercises": []}]), CAT, findings, Finding)
    msgs = [f.detail for f in findings]
    assert len(findings) == 2 and all(f.severity == "WARNING" for f in findings)
    assert "no movement session" in msgs[0] and "wall-squat-hold" in msgs[1]


def test_maintenance_plans_are_light_touch():
    findings: list = []
    check_plan_exercises(_plan([], maintenance=True), CAT, findings, Finding)
    assert findings == []


@pytest.fixture(scope="module")
def real_cat():
    return overlay(load_all(DATA))


def _codes(payload, cat):
    rep = validate(payload, cat=cat)
    return [f.code for f in rep.hard_failures], [f.code for f in rep.warnings]


def test_gate_refuses_an_assessment_without_movement(real_cat):
    hard, _ = _codes({}, real_cat)
    assert hard == ["no_movement_session"]
    hard, _ = _codes({"synthesis_notes": "Post-op week 2.\nNo movement session: surgeon has stopped all exercise."}, real_cat)
    assert hard == []
    hard, _ = _codes({"exercise_suggestions": [{"exercise": "bodyweight-squat"}]}, real_cat)
    assert "no_movement_session" not in hard


def test_gate_warns_when_an_exercise_is_written_as_a_lifestyle_line(real_cat):
    _, warn = _codes({
        "exercise_suggestions": [{"exercise": "bodyweight-squat"}],
        "lifestyle_suggestions": [{"name": "Wall sit for your blood pressure", "cadence": "3x/week"}],
    }, real_cat)
    assert "exercise_as_prose" in warn
