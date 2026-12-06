"""Maintenance plans are light-touch (coach decisions, 6 Dec 2026).

A maintenance plan carries at most three supplements, and never starts without
the client's back on track plan. Both are CRITICAL while the plan is a draft or
ready to publish; a published plan is frozen and is not re-judged.

Run: python -m pytest tests/test_maintenance_shape.py
"""

from types import SimpleNamespace as NS

from fmdb.plan.checker import MAINTENANCE_MAX_SUPPLEMENTS, check_maintenance_shape

RESET = {"title": "Back on track", "intro": "", "steps": ["Gentle meals"], "red_flags": []}


def run(plan, client):
    out = []
    check_maintenance_shape(plan, client, out)
    return {(f.severity, f.field) for f in out}


def plan(n, status="draft", maint=True):
    return NS(is_maintenance=maint, status=status, supplement_protocol=[NS(supplement_slug=f"s{i}") for i in range(n)])


def test_three_supplements_and_a_reset_pass():
    assert MAINTENANCE_MAX_SUPPLEMENTS == 3
    assert run(plan(3), NS(back_on_track_plan=RESET)) == set()


def test_four_supplements_is_critical():
    assert run(plan(4), NS(back_on_track_plan=RESET)) == {("CRITICAL", "maintenance_count")}


def test_no_reset_is_critical_even_with_no_client_record():
    assert run(plan(2), NS(back_on_track_plan=None)) == {("CRITICAL", "back_on_track_plan")}
    assert run(plan(2), None) == {("CRITICAL", "back_on_track_plan")}


def test_ready_to_publish_is_gated_too():
    assert run(plan(5, status="ready_to_publish"), NS(back_on_track_plan=None)) == {
        ("CRITICAL", "maintenance_count"),
        ("CRITICAL", "back_on_track_plan"),
    }


def test_published_and_programme_plans_are_left_alone():
    assert run(plan(6, status="published"), None) == set()
    assert run(plan(6, maint=False), None) == set()
