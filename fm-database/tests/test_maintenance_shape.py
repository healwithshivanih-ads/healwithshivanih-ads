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


# 10 Dec 2026: the coach may let ONE maintenance plan past the supplement rules
# by recording why on the plan. The rule still speaks (WARNING, quoting her
# reason); the predecessor and back-on-track rules do not bend.

def exc_plan(n, reason, slugs=None):
    p = plan(n, slugs=slugs)
    p.maintenance_exception = NS(reason=reason, approved_by="Shivani", approved_on=None)
    return p


def test_a_recorded_exception_turns_the_supplement_rules_into_warnings():
    p = exc_plan(5, "New supplements after the 10 Dec retest", slugs=["s0", "s1", "s2", "psyllium-husk", "vitamin-d3"])
    assert run(p, NS(back_on_track_plan=RESET)) == {
        ("WARNING", "maintenance_count"),
        ("WARNING", "maintenance_new_supplement"),
    }


def test_the_warning_quotes_the_coach_reason():
    out = []
    check_maintenance_shape(exc_plan(4, "retest showed low vitamin D"), NS(back_on_track_plan=RESET), out,
                            load_predecessor=lambda slug: PREVIOUS)
    assert out and all("retest showed low vitamin D" in f.detail for f in out)


def test_an_exception_without_a_reason_is_no_exception():
    assert run(exc_plan(4, "   "), NS(back_on_track_plan=RESET)) == {("CRITICAL", "maintenance_count")}


def test_an_exception_does_not_excuse_a_missing_reset_or_predecessor():
    p = exc_plan(4, "reason")
    p.supersedes = None
    assert run(p, NS(back_on_track_plan=None)) == {
        ("WARNING", "maintenance_count"),
        ("CRITICAL", "maintenance_predecessor"),
        ("CRITICAL", "back_on_track_plan"),
    }


def test_the_plan_model_accepts_the_exception_field():
    from fmdb.plan.models import MaintenanceException, Plan
    assert "maintenance_exception" in Plan.model_fields
    assert MaintenanceException(reason="x").reason == "x"


def test_the_exception_never_reaches_the_public_app():
    """The reason is coach-private (lab values, her decision): staging strips it
    like notes_for_coach before the plan goes to Fly."""
    import importlib.util
    from pathlib import Path
    path = Path(__file__).resolve().parents[2] / "fm-database-web" / "scripts" / "app-staging-action.py"
    spec = importlib.util.spec_from_file_location("app_staging_action", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert "maintenance_exception" in mod._PLAN_PRIVATE_KEYS
