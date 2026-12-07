"""The launch quality check: nothing reaches a client's phone until it passes.

cl-911 (Sanjay), 5-7 Dec 2026: plan-check said "0 findings — clean" while the
client app showed no menu, an exercise as prose, a fortnightly vitamin D ticked
daily, a 3-egg recipe on a 2-egg breakfast, an ashwagandha milk as a snack, a
lab order stuck at "paid" and a 4-7-8 breathing card for a 4-in / 6-out
practice. Each test below pins one of those (or another launch invariant) as a
FAIL the runner must raise, plus the false alarm it must NOT raise.

Offline and $0: no network, no Anthropic import, synthetic clients only.
Run: python -m pytest tests/test_launch_check.py
"""
from __future__ import annotations

import datetime as dt
import json
import sys

import pytest
import yaml

from fmdb.plan import launch_check as lc

TODAY = dt.date(2026, 12, 7)


def make_ctx(tmp_path, client=None, plan=None, app=None, moment="launch", state="active"):
    c = {"client_id": "cl-t", "display_name": "Test Client", "app_token": "x" * 32,
         "dietary_preference": "Non-vegetarian", "known_allergies": ["none"], "active_conditions": []}
    c.update(client or {})
    p = {"slug": "test-plan", "client_id": "cl-t", "status": "published", "plan_period_weeks": 12,
         "lifestyle_practices": [], "supplement_protocol": [], "nutrition": {}}
    p.update(plan or {})
    (tmp_path / "clients" / "cl-t").mkdir(parents=True, exist_ok=True)
    return lc.Ctx(root=tmp_path, client_id="cl-t", client=c, plan=p, plan_slug="test-plan",
                  lifecycle={"state": state, "reason": "test"}, moment=moment, today=TODAY,
                  app=app, offline=True, base_url=None, fly_url=None)


def statuses(results, id_):
    return [r.status for r in results if r.id == id_]


def app_with(**kw):
    base = {"clientId": "cl-t", "planSlug": "test-plan", "mode": "ACTIVE", "weekMenus": [], "meals": [],
            "mealExtra": {}, "recipePack": [], "practices": [], "guidelines": [], "resources": [],
            "allSupplements": [], "labOrders": [], "exerciseSessions": []}
    base.update(kw)
    return base


# ── reading the app out of the page ──────────────────────────────────────────


def test_parse_app_html_resolves_rows_and_references():
    text = "a long remedy summary"
    flight = (f"1:T{len(text.encode()):x},{text}"
              '2:["$","$L3",null,{"data":{"clientId":"cl-t","weekMenus":[],"summary":"$1",'
              '"supplements":[{"id":"s-d"}],"allSupplements":["$2:props:data:supplements:0"],'
              '"buyUrl":"$undefined"}}]\n')
    html = "<script>self.__next_f.push([1," + json.dumps(flight) + "])</script>"
    app = lc.parse_app_html(html)
    assert app["clientId"] == "cl-t"
    assert app["summary"] == text
    assert app["allSupplements"] == [{"id": "s-d"}]
    assert app["buyUrl"] is None


def test_page_without_app_data_is_none():
    assert lc.parse_app_html("<html>error</html>") is None


# ── never on a client who is not in care ─────────────────────────────────────


@pytest.mark.parametrize("client", [
    {"archived": True},
    {"engagement_status": "lapsed", "lapsed_on": "2026-08-01"},
    {"engagement_status": ""},          # a prospect
])
def test_refuses_clients_not_in_care(tmp_path, client):
    d = tmp_path / "clients" / "cl-x"
    d.mkdir(parents=True)
    (d / "client.yaml").write_text(yaml.safe_dump({"client_id": "cl-x", "display_name": "X", **client}))
    with pytest.raises(lc.Refused):
        lc.build_context(tmp_path, "cl-x", today=TODAY, offline=True)


# ── supplements as the app shows them ────────────────────────────────────────


def _supp(**kw):
    s = {"supplement_slug": "vitamin-d3", "display_name": "D-Rise 60K", "dose": "60,000 IU",
         "timing": "Once a fortnight, with a meal", "buy_link": "https://vitaone.in/x", "start_week": 1}
    s.update(kw)
    return s


def test_fortnightly_supplement_shown_daily_fails(tmp_path):
    app = app_with(allSupplements=[{"name": "D-Rise 60K", "dose": "60,000 IU"}])
    r = lc.check_supplements(make_ctx(tmp_path, plan={"supplement_protocol": [_supp()]}, app=app))
    assert FAIL_IN(r, "supp.cadence")


def test_alternate_day_supplement_with_notdaily_passes(tmp_path):
    app = app_with(allSupplements=[{"name": "Zinc", "dose": "1 capsule", "notDaily": "alternate"}])
    plan = {"supplement_protocol": [_supp(display_name="Zinc", dose="1 capsule every other day", timing="With dinner")]}
    r = lc.check_supplements(make_ctx(tmp_path, plan=plan, app=app))
    assert "FAIL" not in statuses(r, "supp.cadence")


def test_dose_cut_mid_bracket_fails(tmp_path):
    app = app_with(allSupplements=[{"name": "Zinc", "dose": "1 capsule (50 mg", "notDaily": "alternate"}])
    plan = {"supplement_protocol": [_supp(display_name="Zinc", dose="1 capsule (50 mg zinc) every other day")]}
    assert FAIL_IN(lc.check_supplements(make_ctx(tmp_path, plan=plan, app=app)), "supp.dose_text")


def test_missing_buy_link_fails_unless_marked(tmp_path):
    plan = {"supplement_protocol": [_supp(buy_link=None, timing="daily")]}
    assert FAIL_IN(lc.check_supplements(make_ctx(tmp_path, plan=plan)), "supp.buy_link")
    plan = {"supplement_protocol": [_supp(buy_link=None, no_buy_link=True, timing="daily")]}
    assert not FAIL_IN(lc.check_supplements(make_ctx(tmp_path, plan=plan)), "supp.buy_link")


def test_maintenance_allows_three_supplements(tmp_path):
    plan = {"is_maintenance": True, "supplement_protocol": [_supp(timing="daily")] * 4}
    r = lc.check_supplements(make_ctx(tmp_path, plan=plan, moment="maintenance"))
    assert FAIL_IN(r, "supp.maintenance_count")


# ── the menu follows the plan and the client ─────────────────────────────────


def _menu(*dishes, slot="Evening snack"):
    return {"weeks": [{"week": 1, "days": [{"slots": [{"slot": slot, "dish": d}]} for d in dishes]}]}


HIGH_BP = {"active_conditions": ["High blood pressure"]}


def test_high_bp_salt_in_menu_fails_but_unsalted_and_negated_pass(tmp_path):
    ctx = make_ctx(tmp_path, client=HIGH_BP, plan={"app_menu": _menu(
        "Masala roasted chana (small handful)",
        "Banana (1) + unsalted peanuts (2 tbsp)",
        "Plain dry-roasted chana, no salt or chaat masala (small handful)",
    )})
    salt = [r for r in lc.check_menu_safety(ctx) if r.id == "food.salt"]
    assert len(salt) == 1 and "Masala roasted chana" in salt[0].message


def test_salt_is_not_flagged_without_high_bp(tmp_path):
    ctx = make_ctx(tmp_path, plan={"app_menu": _menu("Masala roasted chana (small handful)")})
    assert not FAIL_IN(lc.check_menu_safety(ctx), "food.salt")


def test_herb_and_condition_names_in_menu_fail(tmp_path):
    ctx = make_ctx(tmp_path, plan={"app_menu": _menu("Ashwagandha Bedtime Milk (1 cup)",
                                                      "Cooked Apple with Cinnamon for Diarrhea")})
    r = lc.check_menu_safety(ctx)
    assert FAIL_IN(r, "food.herb_in_meal")
    assert FAIL_IN(r, "food.condition_name")


def test_meat_in_a_vegetarian_menu_fails(tmp_path):
    ctx = make_ctx(tmp_path, client={"dietary_preference": "Vegetarian"},
                   plan={"app_menu": _menu("Chicken stock soup (1 bowl)", "Paneer tikka (4 pieces)")})
    diet = [r for r in lc.check_menu_safety(ctx) if r.id == "food.diet"]
    assert len(diet) == 1 and "chicken" in diet[0].message.lower()


def test_menu_missing_fails_and_maintenance_is_exempt(tmp_path):
    assert FAIL_IN(lc.check_menu(make_ctx(tmp_path)), "menu.weeks")
    r = lc.check_menu(make_ctx(tmp_path, plan={"is_maintenance": True}, moment="maintenance"))
    assert statuses(r, "menu.weeks") == ["N/A"]


def _app_menu_day(dish, recipe_title, components=None):
    return app_with(weekMenus=[{"week": 1, "days": [{"today": True, "slots": [
        {"slot": "Breakfast", "dish": dish, "components": components or [], "recipe": {"title": recipe_title}}]}]}])


def test_recipe_with_a_different_egg_count_fails(tmp_path):
    app = _app_menu_day("Egg bhurji (2 eggs) + roti (2)", "3-Egg Bhurji (Onion, Cauliflower, Beans)",
                        [{"title": "Egg bhurji", "portion": "2 eggs"}])
    assert FAIL_IN(lc.check_recipes_match(make_ctx(tmp_path, app=app)), "food.recipe_match")


def test_recipe_scaled_by_the_builder_is_a_look(tmp_path):
    app = _app_menu_day("3-Egg Omelette (made with 2 eggs) + roti (1)", "3-Egg Omelette")
    r = lc.check_recipes_match(make_ctx(tmp_path, app=app))
    assert statuses(r, "food.recipe_match") == ["LOOK"]


def test_matching_recipe_passes(tmp_path):
    app = _app_menu_day("Moong dal chilla (2) + chutney", "Moong Dal Chilla",
                        [{"title": "Moong dal chilla", "portion": "2"}])
    assert statuses(lc.check_recipes_match(make_ctx(tmp_path, app=app)), "food.recipe_match") == ["PASS"]


def test_slot_with_alternatives_but_no_swap_fails(tmp_path):
    app = app_with(
        weekMenus=[{"week": 1, "days": [{"slots": [{"slot": "Lunch", "dish": "Dal + rice"}]},
                                        {"slots": [{"slot": "Lunch", "dish": "Rajma + roti"}]}]}],
        meals=[{"slot": "Lunch"}], mealExtra={"Lunch": {"swaps": []}})
    assert FAIL_IN(lc.check_swaps(make_ctx(tmp_path, app=app)), "food.swap")


# ── practices: bands, guidelines, resources ──────────────────────────────────


def test_event_bound_instruction_as_a_daily_tick_fails(tmp_path):
    app = app_with(practices=[{"name": "Before your next blood test: rest and water", "when": "Daily",
                               "kind": "daily", "part": "morning"}])
    assert FAIL_IN(lc.check_practices(make_ctx(tmp_path, app=app)), "practice.guideline")


def test_breathing_card_must_match_the_prescribed_breath(tmp_path):
    plan = {"lifestyle_practices": [{"name": "Slow breathing", "details": "Breathe in for 4 counts and out for 6"}]}
    app = app_with(practices=[{"name": "Slow breathing", "when": "Before bed", "kind": "daily", "part": "bedtime"}],
                   resources=[{"title": "4-7-8 breathing — the script", "kind": "Practice"}])
    assert FAIL_IN(lc.check_practices(make_ctx(tmp_path, plan=plan, app=app)), "practice.resource")


def test_anytime_practice_is_a_look_not_a_fail(tmp_path):
    app = app_with(practices=[{"name": "Movement session", "when": "Daily", "kind": "daily", "part": "anytime"}])
    r = lc.check_practices(make_ctx(tmp_path, app=app))
    assert statuses(r, "practice.band") == ["LOOK"]


# ── exercise ─────────────────────────────────────────────────────────────────


def test_programme_plan_without_movement_fails_maintenance_exempt(tmp_path):
    assert FAIL_IN(lc.check_exercise(make_ctx(tmp_path)), "exercise.session")
    r = lc.check_exercise(make_ctx(tmp_path, plan={"is_maintenance": True}, moment="maintenance"))
    assert statuses(r, "exercise.session") == ["N/A"]


def _wall_sit(level):
    return {"lifestyle_practices": [{"name": "Wall sit", "cadence": "3 times a week",
                                     "exercises": [{"exercise": "wall-squat-hold", "level": level}]}]}


def test_level_not_on_the_ladder_fails(tmp_path):
    assert FAIL_IN(lc.check_exercise(make_ctx(tmp_path, plan=_wall_sit("Z"))), "exercise.levels")


def test_hypertension_caution_level_must_be_honoured(tmp_path):
    r = lc.check_exercise(make_ctx(tmp_path, client=HIGH_BP, plan=_wall_sit("2")))
    assert FAIL_IN(r, "exercise.caution")
    r = lc.check_exercise(make_ctx(tmp_path, client=HIGH_BP, plan=_wall_sit("BP")))
    assert not FAIL_IN(r, "exercise.caution")


def test_wall_sit_written_as_prose_fails(tmp_path):
    plan = {"lifestyle_practices": [{"name": "Wall squat hold for your blood pressure", "exercises": []},
                                    {"name": "Bird dog", "exercises": [{"exercise": "bird-dog", "level": "1"}]}]}
    assert FAIL_IN(lc.check_exercise(make_ctx(tmp_path, plan=plan)), "exercise.linked")


# ── record, rituals, labs, text ──────────────────────────────────────────────


def test_plan_about_high_bp_with_an_empty_record_fails(tmp_path):
    ctx = make_ctx(tmp_path, plan={"primary_topics": ["hypertension"]})
    assert FAIL_IN(lc.check_record(ctx), "record.conditions")


def test_negated_note_implies_nothing(tmp_path):
    ctx = make_ctx(tmp_path, client={"notes": "No high blood pressure; father has hypertension."})
    assert not [r for r in lc.check_record(ctx) if r.id == "record.conditions" and r.status != "PASS"]


def test_ghee_water_for_a_dyslipidemic_client_fails(tmp_path):
    ctx = make_ctx(tmp_path, client={"active_conditions": ["Dyslipidemia"]},
                   plan={"nutrition": {"custom_remedies": [{"name": "Warm ghee water on waking",
                                                            "timing": "First thing on waking"}]}})
    assert FAIL_IN(lc.check_rituals(ctx), "ritual.contra")


def test_no_morning_drink_is_a_look(tmp_path):
    assert statuses(lc.check_rituals(make_ctx(tmp_path)), "ritual.morning_drink") == ["LOOK"]


def _order(tmp_path, status):
    d = tmp_path / "clients" / "cl-t" / "orders"
    d.mkdir(parents=True, exist_ok=True)
    (d / "o1.yaml").write_text(yaml.safe_dump({"order_id": "o1", "status": status, "provider": "thyrocare",
                                               "sample_collected_on": "2026-12-05"}))


def test_order_left_at_paid_after_results_fails_when_the_app_says_so(tmp_path):
    _order(tmp_path, "paid")
    client = {"lab_markers": [{"marker_name": "HbA1c", "value": 5.2}], "lab_markers_date": "2026-12-05",
              "results_shared_on": "2026-12-07"}
    bad = make_ctx(tmp_path, client=client, app=app_with(labOrders=[{"order_id": "o1", "status": "paid"}]))
    assert FAIL_IN(lc.check_labs(bad), "labs.order_status")
    good = make_ctx(tmp_path, client=client, app=app_with(labOrders=[{"order_id": "o1", "status": "results_in"}]))
    assert statuses(lc.check_labs(good), "labs.order_status") == ["PASS"]


def test_results_not_shared_is_a_coach_decision(tmp_path):
    ctx = make_ctx(tmp_path, client={"lab_markers": [{"marker_name": "HbA1c", "value": 5.2}]})
    assert statuses(lc.check_labs(ctx), "labs.results_shared") == ["LOOK"]


def test_titrate_and_coach_shorthand_in_client_text_fail(tmp_path):
    plan = {"lifestyle_practices": [{"name": "Magnesium", "details": "Titrate up by 100 mg every 3 nights"}],
            "status_history": [{"reason": "Quick edit — B12 held pending MMA (B12 1475 pg/ml)"}]}
    r = lc.check_client_text(make_ctx(tmp_path, plan=plan))
    assert FAIL_IN(r, "text.titrate")
    assert FAIL_IN(r, "text.status_history")


def test_expiry_without_a_renewal_letter_past_due_fails(tmp_path):
    ctx = make_ctx(tmp_path, moment="expiry", state="ending")
    ctx.lifecycle["planEndsOn"] = (TODAY + dt.timedelta(days=1)).isoformat()
    assert FAIL_IN(lc.check_lifecycle_moment(ctx), "renewal.letter")


# ── the runner itself ────────────────────────────────────────────────────────


def test_a_crashing_check_is_a_fail_not_a_pass(tmp_path, monkeypatch):
    def boom(ctx):
        raise RuntimeError("nope")
    monkeypatch.setattr(lc, "CHECKS", [(boom, lc.MOMENTS)])
    r = lc.run(make_ctx(tmp_path))
    assert r[0].status == "FAIL" and lc.exit_code(r) == 1


def test_render_says_no_go_on_a_fail(tmp_path):
    ctx = make_ctx(tmp_path)
    out = lc.render_text(ctx, [lc.fail("x.y", "bad"), lc.ok("x.z", "fine")])
    assert "NO-GO" in out
    assert json.loads(lc.render_json(ctx, [lc.ok("x.z", "fine")]))["go"] is True


def test_no_paid_import():
    """$0: the module and every check it runs never import the Anthropic client."""
    import subprocess
    from pathlib import Path
    code = ("import sys, fmdb.plan.launch_check as lc, fmdb.plan.checker, fmdb.plan.exercise_screen, "
            "fmdb.plan.menu_vs_plan, fmdb.plan.supplement_clash; "
            "sys.path.insert(0, str(lc.WEB_SCRIPTS)); import food_cautions; "
            "assert 'anthropic' not in sys.modules, 'anthropic imported'")
    out = subprocess.run([sys.executable, "-c", code], cwd=Path(lc.__file__).resolve().parents[2],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr[-500:]


def FAIL_IN(results, id_):  # noqa: N802 — reads as an assertion
    return "FAIL" in statuses(results, id_)


# ── a meal's recipe sheet must read as food, for this client ────────────────
# 7 Dec, cl-911: evening "Coconut water" resolved to the remedy "Coconut Water
# with Lemon for Morning Sickness"; his meal sheet said "How long: … first trimester".


def _sheet(method, title="Coconut Water with Lemon", dish="Coconut water (1 glass) + pumpkin seeds"):
    return app_with(weekMenus=[{"week": 1, "days": [{"slots": [
        {"slot": "Evening snack", "dish": dish, "recipe": {"title": title, "ingredients": [], "method": method}}]}]}])


def test_remedy_dosing_text_on_a_meal_sheet_fails(tmp_path):
    app = _sheet(["Add lemon to coconut water.", "How much: 1 cup", "When: on waking or whenever nausea arises",
                  "How long: as needed through the first trimester"])
    r = lc.check_meal_sheets(make_ctx(tmp_path, client={"sex": "M"}, app=app))
    msgs = [x.message for x in r if x.status == "FAIL"]
    assert any("dosing text" in m for m in msgs)
    assert any("pregnancy" in m for m in msgs)


def test_pregnancy_remedy_from_the_catalogue_fails_for_a_man_by_its_stages(tmp_path):
    app = _sheet(["Stir and sip slowly."], title="Coconut Water with Lemon for Morning Sickness")
    assert FAIL_IN(lc.check_meal_sheets(make_ctx(tmp_path, client={"sex": "M"}, app=app)), "food.meal_sheet")


def test_pregnancy_words_pass_for_a_pregnant_client(tmp_path):
    app = _sheet(["Stir and sip slowly; kind to the stomach in the first trimester."], title="Coconut water")
    r = lc.check_meal_sheets(make_ctx(tmp_path, client={"sex": "F", "pregnancy_status": "pregnant"}, app=app))
    assert statuses(r, "food.meal_sheet") == ["PASS"]


def test_ordinary_recipe_sheet_passes(tmp_path):
    app = _sheet(["Heat oil, add cumin.", "Add the dal and simmer 10 minutes."], title="Moong Dal",
                 dish="Moong dal + rice")
    assert statuses(lc.check_meal_sheets(make_ctx(tmp_path, app=app)), "food.meal_sheet") == ["PASS"]


def test_client_stages():
    assert lc.client_stages({"sex": "F", "pregnancy_status": "pregnant"}) == {"pregnancy"}
    assert lc.client_stages({"sex": "F", "cycle_status": "perimenopausal"}) == {"perimenopausal"}
    assert lc.client_stages({"sex": "M", "cycle_status": "menstruating"}) == set()


def test_condition_only_the_plan_names_says_the_plan_may_be_wrong(tmp_path):
    # 7 Dec sandbox: a healthy profile carrying a BP plan was told to add hypertension
    r = lc.check_record(make_ctx(tmp_path, plan={"primary_topics": ["hypertension"]}))
    hit = [x for x in r if x.id == "record.conditions" and x.status == "FAIL"]
    assert hit and "written for someone else" in hit[0].message
