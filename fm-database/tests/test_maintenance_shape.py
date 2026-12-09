"""Maintenance plans are light-touch (coach decisions, 6 Dec 2026).

A maintenance plan carries at most three supplements, and never starts without
the client's back on track plan. Both are CRITICAL while the plan is a draft or
ready to publish; a published plan is frozen and is not re-judged.

Run: python -m pytest tests/test_maintenance_shape.py
"""

from types import SimpleNamespace as NS

from fmdb.plan.checker import MAINTENANCE_MAX_SUPPLEMENTS, check_maintenance_shape

RESET = {"title": "Back on track", "intro": "", "steps": ["Gentle meals"], "red_flags": []}


# The programme plan before maintenance carried s0..s5.
PREVIOUS = {f"s{i}" for i in range(6)}


def run(plan, client, carried=PREVIOUS):
    out = []
    check_maintenance_shape(plan, client, out, load_predecessor=lambda slug: carried)
    return {(f.severity, f.field) for f in out}


def plan(n, status="draft", maint=True, supersedes="prog-1", slugs=None):
    slugs = slugs if slugs is not None else [f"s{i}" for i in range(n)]
    return NS(is_maintenance=maint, status=status, supersedes=supersedes,
              supplement_protocol=[NS(supplement_slug=s) for s in slugs])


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


# 9 Dec 2026: maintenance adds nothing new. A new supplement is new clinical
# work, which belongs in a programme phase, not in maintenance.

def test_a_supplement_not_on_the_previous_plan_is_critical():
    p = plan(2, slugs=["s0", "ashwagandha"])
    assert run(p, NS(back_on_track_plan=RESET)) == {("CRITICAL", "maintenance_new_supplement")}


def test_carried_over_supplements_pass():
    assert run(plan(3, slugs=["s5", "s1", "s2"]), NS(back_on_track_plan=RESET)) == set()


def test_no_previous_plan_named_is_critical():
    assert run(plan(1, supersedes=None), NS(back_on_track_plan=RESET)) == {("CRITICAL", "maintenance_predecessor")}


def test_unreadable_previous_plan_is_a_warning_not_a_crash():
    assert run(plan(1), NS(back_on_track_plan=RESET), carried=None) == {("WARNING", "maintenance_predecessor")}


def test_the_real_loader_returns_none_for_a_missing_plan(tmp_path, monkeypatch):
    from fmdb.plan import checker
    monkeypatch.setenv("FMDB_PLANS_DIR", str(tmp_path))
    # An unloadable plan reads as None (a warning upstream), never an exception.
    assert checker._load_predecessor_supplements("missing-plan") is None
