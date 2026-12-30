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


def test_slug_named_supplement_matches_app_row_by_id(tmp_path):
    # cl-025, 11 Dec 2026: a plan row with no display_name is named by its slug,
    # the app shows "Iron Bisglycinate" and fills the buy link from the catalogue.
    # Both used to FAIL ("not in the app", "no buy link") though the client saw both.
    plan = {"supplement_protocol": [_supp(supplement_slug="iron-bisglycinate", display_name=None,
                                          buy_link=None, dose="2 capsules", timing="Morning")]}
    app = app_with(allSupplements=[{"id": "s-iron-bisglycinate", "name": "Iron Bisglycinate",
                                    "dose": "2 capsules", "buyUrl": "https://vitaone.in/iron"}])
    r = lc.check_supplements(make_ctx(tmp_path, plan=plan, app=app))
    assert not FAIL_IN(r, "supp.app")
    assert not FAIL_IN(r, "supp.buy_link")
    assert "LOOK" in statuses(r, "supp.dose_vs_product")


def test_no_link_in_plan_or_app_still_fails(tmp_path):
    plan = {"supplement_protocol": [_supp(supplement_slug="iron-bisglycinate", display_name=None,
                                          buy_link=None, timing="Morning")]}
    app = app_with(allSupplements=[{"id": "s-iron-bisglycinate", "name": "Iron Bisglycinate",
                                    "buyUrl": "$undefined"}])
    assert FAIL_IN(lc.check_supplements(make_ctx(tmp_path, plan=plan, app=app)), "supp.buy_link")


def test_supplement_missing_from_app_still_fails(tmp_path):
    plan = {"supplement_protocol": [_supp(supplement_slug="iron-bisglycinate", display_name=None, timing="Morning")]}
    app = app_with(allSupplements=[{"id": "s-vitamin-d3", "name": "Vitamin D3"}])
    assert FAIL_IN(lc.check_supplements(make_ctx(tmp_path, plan=plan, app=app)), "supp.app")


def test_maintenance_allows_three_supplements(tmp_path):
    plan = {"is_maintenance": True, "supplement_protocol": [_supp(timing="daily")] * 4}
    r = lc.check_supplements(make_ctx(tmp_path, plan=plan, moment="maintenance"))
    assert FAIL_IN(r, "supp.maintenance_count")


# ── the menu follows the plan and the client ─────────────────────────────────


def _menu(*dishes, slot="Evening snack"):
    return {"weeks": [{"week": 1, "days": [{"slots": [{"slot": slot, "dish": d}]} for d in dishes]}]}


HIGH_BP = {"active_conditions": ["High blood pressure"]}


def _cell(dish, recipe=True):
    s = {"slot": "Breakfast", "dish": dish}
    if recipe:
        s["recipe"] = {"title": dish}
    return {"slots": [s]}


def test_next7_follows_the_apps_dated_days_for_a_friday_start(tmp_path):
    # cl-911, 30 Dec 2026: plan started Friday. Stored weeks run Mon..Sun, so
    # week 1's Fri-Sun columns are already past on a Wednesday; recipes were
    # attached only to the cells the next 7 dates actually show.
    week1 = [_cell(d, recipe=d in ("Wed1", "Thu1")) for d in ("Mon1", "Tue1", "Wed1", "Thu1", "Fri1", "Sat1", "Sun1")]
    week1[2]["today"] = True
    week2 = [_cell(d) for d in ("Mon2", "Tue2", "Wed2", "Thu2", "Fri2", "Sat2", "Sun2")]
    dated = [{"ymd": "2026-12-30", "week": 1, "di": 2}, {"ymd": "2026-12-31", "week": 1, "di": 3}] + [
        {"ymd": f"2027-01-0{i + 1}", "week": 2, "di": di} for i, di in enumerate((4, 5, 6, 0, 1))]
    app = app_with(weekMenus=[{"week": 1, "days": week1}, {"week": 2, "days": week2}],
                   menuDays=dated, recipePack=[{"title": "x"}])
    ctx = make_ctx(tmp_path, plan={"app_menu": {"weeks": [{"week": 1}, {"week": 2}]}}, app=app)
    assert statuses(lc.check_menu(ctx), "menu.next7") == ["PASS"]
    # an old page without menuDays still walks the grid, and so still flags the gap
    app.pop("menuDays")
    assert "LOOK" in statuses(lc.check_menu(ctx), "menu.next7")


def test_high_bp_salt_in_menu_fails_but_unsalted_and_negated_pass(tmp_path):
    ctx = make_ctx(tmp_path, client=HIGH_BP, plan={"app_menu": _menu(
        "Masala roasted chana (small handful)",
        "Banana (1) + unsalted peanuts (2 tbsp)",
        "Plain dry-roasted chana, no salt or chaat masala (small handful)",
    )})
    salt = [r for r in lc.check_menu_safety(ctx) if r.id == "food.salt"]
    assert len(salt) == 1 and "Masala roasted chana" in salt[0].message


def _recipe_app(method, tip=None, hi=None, where="pack"):
    rec = {"title": "Methi paratha", "ingredients": ["1 cup whole-wheat flour"], "method": method}
    if tip:
        rec["tip"] = tip
    if hi:
        rec["translations"] = {"hi": {"name": "मेथी पराठा", "method": hi}}
    if where == "pack":
        return app_with(recipePack=[rec])
    if where == "more":  # an alternate recipe under a menu slot
        return app_with(weekMenus=[{"week": 1, "days": [{"slots": [
            {"slot": "Lunch", "dish": "Dal + rice", "recipe": {"title": "Dal", "ingredients": [], "method": [], "more": [rec]}}]}]}])
    return app_with(mealExtra={"Lunch": {"swaps": [{"name": "x", "recipe": rec}]}})


def test_high_bp_salt_in_recipe_method_fails(tmp_path):
    # cl-911, 11 Dec 2026: four paratha methods ended "Serve hot with curd or pickle".
    for where in ("pack", "more", "swap"):
        ctx = make_ctx(tmp_path, client=HIGH_BP, plan={"app_menu": _menu("Methi paratha (2)")},
                       app=_recipe_app(["Roll and roast.", "Serve hot with curd or pickle."], where=where))
        salt = [r for r in lc.check_menu_safety(ctx) if r.id == "food.salt"]
        assert len(salt) == 1 and "pickle" in salt[0].message and "method" in salt[0].message, where
    ctx = make_ctx(tmp_path, client=HIGH_BP, plan={"app_menu": _menu("Methi paratha (2)")},
                   app=_recipe_app(["Serve hot with plain curd."], tip="Sprinkle chaat masala before serving."))
    assert FAIL_IN(lc.check_menu_safety(ctx), "food.salt")
    ctx = make_ctx(tmp_path, client=HIGH_BP, plan={"app_menu": _menu("Methi paratha (2)")},
                   app=_recipe_app(["Serve hot with plain curd."], hi=["दही या अचार के साथ गरम परोसें।"]))
    assert FAIL_IN(lc.check_menu_safety(ctx), "food.salt")


def test_recipe_method_hindi_read_from_the_pack_copy(tmp_path):
    # The menu slot's copy has no Hindi method; the recipe pack's copy does.
    slot = {"title": "Methi paratha", "ingredients": [], "method": ["Serve hot with plain curd."]}
    pack = dict(slot, translations={"hi": {"method": ["दही या अचार के साथ गरम परोसें।"]}})
    app = app_with(recipePack=[pack], weekMenus=[{"week": 1, "days": [{"slots": [
        {"slot": "Lunch", "dish": "Methi paratha (2)", "recipe": slot}]}]}])
    ctx = make_ctx(tmp_path, client=HIGH_BP, plan={"app_menu": _menu("Methi paratha (2)")}, app=app)
    assert len([r for r in lc.check_menu_safety(ctx) if r.id == "food.salt"]) == 1


def test_recipe_method_salt_negated_or_not_high_bp_passes(tmp_path):
    ok_method = ["Serve with plain curd, no pickle or papad.", "Serve without chaat masala."]
    ctx = make_ctx(tmp_path, client=HIGH_BP, plan={"app_menu": _menu("Methi paratha (2)")},
                   app=_recipe_app(ok_method, hi=["अचार के बिना परोसें।", "चाट मसाला न डालें।"]))
    assert not FAIL_IN(lc.check_menu_safety(ctx), "food.salt")
    ctx = make_ctx(tmp_path, plan={"app_menu": _menu("Methi paratha (2)")},
                   app=_recipe_app(["Serve hot with curd or pickle."]))
    assert not FAIL_IN(lc.check_menu_safety(ctx), "food.salt")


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


def test_remedy_word_inside_another_word_is_not_a_clash(tmp_path):
    # cl-025, 11 Dec 2026: "large" (pomegranate "in large quantities") hit inside
    # "enlarges" in an anaemia note, and "doctor" in a coach note flagged Hermeno.
    note = ("Iron-deficiency anaemia mixed with B12/folate insufficiency: iron shrinks red cells, "
            "B12/folate enlarges them. Worth a direct question to her doctor.")
    ctx = make_ctx(tmp_path, client={"active_conditions": [note]},
                   plan={"nutrition": {"custom_remedies": [
                       {"name": "Pomegranate-Lime Cooling Drink for Hot Flashes", "timing": "Afternoon"}]}})
    assert not FAIL_IN(lc.check_rituals(ctx), "ritual.contra")


def test_remedy_clash_on_a_real_condition_still_fails(tmp_path):
    ctx = make_ctx(tmp_path, client={"active_conditions": ["IBS-D, loose stools most mornings"]},
                   plan={"nutrition": {"custom_remedies": [
                       {"name": "Pomegranate-Lime Cooling Drink for Hot Flashes", "timing": "Afternoon"}]}})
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


def test_parse_app_html_dev_server_element_rows():
    # `next dev` element rows carry debug fields: ["$", type, key, props, owner, stack, 1]
    flight = ('2:["$","$L3",null,{"data":{"clientId":"cl-t","weekMenus":[],"supplements":[{"id":"s-d"}],'
              '"allSupplements":["$2:props:data:supplements:0"]}},null,[],1]\n')
    html = "<script>self.__next_f.push([1," + json.dumps(flight) + "])</script>"
    assert lc.parse_app_html(html)["allSupplements"] == [{"id": "s-d"}]


# ── gaps the 7 Dec agent run found on six synthetic profiles ────────────────


def _app_menu(*dishes, recipes=None):
    return app_with(appShell="v2", weekMenus=[{"week": 1, "days": [{"slots": [
        {"slot": "Lunch", "dish": d, "recipe": (recipes or {}).get(d)} for d in dishes]}]}])


def test_eggetarian_gets_the_meat_screen_and_fish_names_count(tmp_path):
    r = lc.check_menu_safety(make_ctx(tmp_path, client={"dietary_preference": "Eggetarian"},
                                      app=_app_menu("Pan-fried bangda + rice", "Egg curry + roti")))
    fails = [x.message for x in r if x.id == "food.diet" and x.status == "FAIL"]
    assert len(fails) == 1 and "bangda" in fails[0]


def test_jain_written_in_foods_to_avoid_switches_the_jain_screen_on(tmp_path):
    c = {"dietary_preference": "Vegetarian", "foods_to_avoid": "Jain - no onion, garlic or root vegetables"}
    r = lc.check_menu_safety(make_ctx(tmp_path, client=c, app=_app_menu("Aloo gobi + roti")))
    assert any("Jain" in x.message for x in r if x.id == "food.diet" and x.status == "FAIL")


def test_milk_protein_allergy_fails_dairy_in_recipe_ingredients(tmp_path):
    c = {"dairy_reaction_type": "milk_protein_allergy", "dairy_reaction_source": "coach", "tolerates_ghee": "no"}
    rec = {"title": "Moong dal chilla", "ingredients": ["1 cup moong dal", "1 tsp ghee"]}
    r = lc.check_menu_safety(make_ctx(tmp_path, client=c, app=_app_menu("Moong dal chilla", recipes={"Moong dal chilla": rec})))
    assert FAIL_IN(r, "food.dairy")


def test_lactose_intolerance_allows_plant_milk(tmp_path):
    c = {"dairy_reaction_type": "lactose_intolerance", "dairy_reaction_source": "coach",
         "tolerates_curd": "yes", "tolerates_paneer": "yes", "tolerates_ghee": "yes"}
    r = lc.check_menu_safety(make_ctx(tmp_path, client=c, app=_app_menu("Almond milk smoothie", "Paneer bhurji")))
    assert not FAIL_IN(r, "food.dairy")


def test_salt_not_flagged_when_only_the_plan_says_hypertension(tmp_path):
    r = lc.check_menu_safety(make_ctx(tmp_path, plan={"primary_topics": ["hypertension"]},
                                      app=_app_menu("Masala chana + chaat masala")))
    assert not FAIL_IN(r, "food.salt")


def test_pregnancy_fails_ashwagandha_on_the_menu_mercury_fish_and_zinc_over_40(tmp_path):
    c = {"sex": "F", "pregnancy_status": "pregnant"}
    plan = {"supplement_protocol": [{"name": "Zinc", "supplement_slug": "zinc", "dose": "1 capsule (50 mg zinc)"}],
            "primary_topics": ["pregnancy"]}
    r = lc.check_stage_safety(make_ctx(tmp_path, client=c, plan=plan,
                                       app=_app_menu("Ashwagandha bedtime milk", "Surmai fry + rice")))
    msgs = " | ".join(x.message for x in r if x.status == "FAIL")
    assert "Ashwagandha" in msgs and "surmai" in msgs.lower() and "40 mg" in msgs


def test_pregnant_client_with_a_plan_that_never_mentions_it_fails(tmp_path):
    r = lc.check_stage_safety(make_ctx(tmp_path, client={"sex": "F", "pregnancy_status": "pregnant_second_trimester"},
                                       plan={"primary_topics": ["hypertension"]}))
    assert FAIL_IN(r, "stage.plan")


def test_stage_safety_is_na_for_everyone_else(tmp_path):
    assert statuses(lc.check_stage_safety(make_ctx(tmp_path, client={"sex": "M"})), "stage.safety") == ["N/A"]


def test_alendronate_with_an_on_waking_ritual_fails(tmp_path):
    app = app_with(remedies=[{"name": "Warm ghee water on waking", "slug": "x", "when": "On waking",
                              "beforeBreakfast": True}])
    r = lc.check_med_timing(make_ctx(tmp_path, client={"current_medications": ["Alendronate 70 mg weekly"]}, app=app))
    assert FAIL_IN(r, "meds.timing")


def test_levothyroxine_with_an_on_waking_ritual_is_a_look(tmp_path):
    app = app_with(remedies=[{"name": "Soaked raisins", "slug": "x", "when": "On waking"}])
    r = lc.check_med_timing(make_ctx(tmp_path, client={"current_medications": ["Levothyroxine 75 mcg"]}, app=app))
    assert statuses(r, "meds.timing") == ["LOOK"]


def test_potassium_risk_fails_coconut_water(tmp_path):
    c = {"lab_markers": [{"marker_name": "Potassium", "value": 5.3}], "current_medications": ["Telmisartan 40 mg"]}
    r = lc.check_potassium(make_ctx(tmp_path, client=c, app=_app_menu("Coconut water (1 glass) + seeds")))
    assert FAIL_IN(r, "food.potassium")


def test_no_potassium_risk_is_na(tmp_path):
    assert statuses(lc.check_potassium(make_ctx(tmp_path, app=_app_menu("Coconut water"))), "food.potassium") == ["N/A"]


def test_plan_that_never_addresses_a_serious_condition_fails(tmp_path):
    c = {"active_conditions": ["Iron deficiency anaemia", "Seasonal sneezing"]}
    r = lc.check_plan_coverage(make_ctx(tmp_path, client=c, plan={"primary_topics": ["hypertension"]}))
    assert [x.status for x in r if x.id == "plan.coverage"] == ["FAIL", "LOOK"]


def test_plan_coverage_passes_when_the_topic_names_it(tmp_path):
    c = {"active_conditions": ["Type 2 diabetes"]}
    r = lc.check_plan_coverage(make_ctx(tmp_path, client=c, plan={"primary_topics": ["insulin-resistance", "diabetes"]}))
    assert statuses(r, "plan.coverage") == ["PASS"]


def test_maintenance_app_serving_a_weekly_menu_fails(tmp_path):
    ctx = make_ctx(tmp_path, plan={"is_maintenance": True}, moment="maintenance",
                   app=app_with(mode="MAINTENANCE", weekMenus=[{"week": 1, "days": [{"slots": [{"dish": "x"}]}]}]))
    assert FAIL_IN(lc.check_maintenance_app(ctx), "maintenance.app")


def test_maintenance_seasonal_menu_also_fails(tmp_path):
    # 8 Dec 2026 (coach): maintenance has no menu at all, seasonal included —
    # a plate guide and her own recipes instead. Reverses the #281 exemption.
    plan = {"is_maintenance": True, "app_menu": {"synced_from": "seasonal_auto", "season": "winter", "weeks": []}}
    ctx = make_ctx(tmp_path, plan=plan, moment="maintenance",
                   app=app_with(mode="MAINTENANCE", weekMenus=[{"week": 1, "days": [{"slots": [{"dish": "x"}]}]}]))
    assert FAIL_IN(lc.check_maintenance_app(ctx), "maintenance.app")


def test_maintenance_with_a_plate_guide_and_no_menu_passes(tmp_path):
    ctx = make_ctx(tmp_path, plan={"is_maintenance": True}, moment="maintenance",
                   app=app_with(mode="MAINTENANCE", planRef={"plate": [{"key": "veg", "label": "Vegetables"}]},
                                recipePack=[{"title": "Moong chilla"}]))
    assert statuses(lc.check_maintenance_app(ctx), "maintenance.app") == ["PASS"]


def test_maintenance_with_no_plate_guide_is_a_look(tmp_path):
    ctx = make_ctx(tmp_path, plan={"is_maintenance": True}, moment="maintenance", app=app_with(mode="MAINTENANCE"))
    assert statuses(lc.check_maintenance_app(ctx), "maintenance.app") == ["LOOK"]


def test_maintenance_app_serving_a_shopping_list_fails(tmp_path):
    # 8 Dec 2026, cl-019: maintenance has no shopping list.
    plan = {"is_maintenance": True, "app_menu": {"synced_from": "seasonal_auto", "weeks": []}}
    ctx = make_ctx(tmp_path, plan=plan, moment="maintenance",
                   app=app_with(mode="MAINTENANCE", grocery={"weeks": [{"week": 1, "items": [{"name": "oats"}]}]}))
    assert FAIL_IN(lc.check_maintenance_app(ctx), "maintenance.app")


def test_fasting_test_on_glimepiride_is_a_look(tmp_path):
    plan = {"lab_orders": [{"test": "Fasting glucose", "note": "fast 10-12 hours"}]}
    r = lc.check_fasting_meds(make_ctx(tmp_path, client={"current_medications": ["Glimepiride 2 mg"]}, plan=plan))
    assert statuses(r, "labs.fasting_meds") == ["LOOK"]


def test_v2_front_does_not_fail_words_in_screens_it_never_shows(tmp_path):
    app = app_with(appShell="v2", faq=[{"q": "Swap?", "a": "When unsure, message Shivani a photo."}])
    assert not FAIL_IN(lc.check_client_text(make_ctx(tmp_path, app=app)), "text.coach_name")
    app["appShell"] = "v1"
    assert FAIL_IN(lc.check_client_text(make_ctx(tmp_path, app=app)), "text.coach_name")


def test_remedy_tagged_avoid_in_pregnancy_reaching_the_app_fails_and_text_only_is_a_look(tmp_path):
    c = {"sex": "F", "pregnancy_status": "pregnant"}
    app = app_with(appShell="v1", remedyShelf=[
        {"name": "Draksharishta", "slug": "draksharishta", "avoidIn": ["pregnancy"]},
        {"name": "Kokum sherbet", "slug": "nope", "cautions": ["pregnancy — culinary amounts are ordinary food"]}])
    r = lc.check_stage_safety(make_ctx(tmp_path, client=c, plan={"primary_topics": ["pregnancy"]}, app=app))
    assert [x.status for x in r if x.id == "stage.remedy"] == ["FAIL", "LOOK"]


# ── cl-911 real-plan agent run, 8 Dec 2026 ──────────────────────────────────


def _links(tmp_path):
    (tmp_path / "supplement_links.yaml").write_text(yaml.safe_dump({
        "vitaone-zinc-carnosine": {"display_name": "VitaOne Gastro Zinc Carnosine", "covers": ["zinc-carnosine"]},
        "fmn-opti-zinc": {"display_name": "FM Nutrition Opti-Zinc (zinc picolinate)", "covers": ["zinc"]},
        "generic-c": {"display_name": "Vitamin C — iHerb (search)", "covers": ["vitamin-c"]},
    }))


ZINC_NOW = {"supplement_slug": "zinc", "display_name": "FM Nutrition Opti-Zinc (zinc picolinate)",
            "dose": "1 capsule (50 mg zinc) every other day", "timing": "With dinner"}


def test_status_reason_naming_the_old_product_fails(tmp_path):
    _links(tmp_path)
    plan = {"supplement_protocol": [ZINC_NOW], "status_history": [
        {"reason": "Quick edit — zinc is now VitaOne Gastro Zinc Carnosine, one capsule with dinner"}]}
    assert statuses(lc.check_status_reasons(make_ctx(tmp_path, plan=plan)), "text.status_reason") == ["FAIL"]


def test_status_reason_true_to_the_plan_passes_and_history_only_looks(tmp_path):
    _links(tmp_path)
    plan = {"supplement_protocol": [ZINC_NOW], "status_history": [
        {"reason": "Activated — starts 14 Dec 2026"},
        {"reason": "Quick edit — zinc is now FM Nutrition Opti-Zinc (zinc picolinate), one capsule with dinner"},
        {"reason": "Quick edit — zinc is now one capsule with dinner every other day"},
        # a B-vitamin note must not read as "Vitamin C"
        {"reason": "Your B-vitamin capsule is exactly the same as before."}]}
    assert statuses(lc.check_status_reasons(make_ctx(tmp_path, plan=plan)), "text.status_reason") == ["PASS"]
    plan["status_history"].append({"reason": "Rework 2026-07-05 — moved off VitaOne Gastro Zinc Carnosine"})
    assert statuses(lc.check_status_reasons(make_ctx(tmp_path, plan=plan)), "text.status_reason") == ["LOOK"]


def test_status_reason_cadence_the_plan_does_not_have_fails(tmp_path):
    _links(tmp_path)
    plan = {"supplement_protocol": [dict(ZINC_NOW, dose="1 capsule daily")], "status_history": [
        {"reason": "Quick edit — zinc is now one capsule with dinner every other day"}]}
    assert statuses(lc.check_status_reasons(make_ctx(tmp_path, plan=plan)), "text.status_reason") == ["FAIL"]


def test_note_safety_threshold_in_details_only_fails(tmp_path):
    pr = {"name": "Check your blood pressure", "client_note": "Morning and evening, written down.",
          "details": "Use an upper-arm cuff. If a reading is 180/110 or higher, contact your doctor the same day."}
    r = lc.check_note_safety(make_ctx(tmp_path, plan={"lifestyle_practices": [pr]}))
    assert "FAIL" in statuses(r, "text.note_safety")
    pr["client_note"] += "\nIf a reading is 180/110 or higher, contact your doctor the same day."
    assert statuses(lc.check_note_safety(make_ctx(tmp_path, plan={"lifestyle_practices": [pr]})), "text.note_safety") == ["PASS"]


def test_lab_without_due_week_drawn_with_another_fails(tmp_path):
    plan = {"lab_orders": [{"test": "Cystatin C", "due_in_weeks": None, "reason": "Draw with the repeat creatinine below."},
                           {"test": "Creatinine", "due_in_weeks": 2, "reason": "repeat"}]}
    assert statuses(lc.check_lab_due_weeks(make_ctx(tmp_path, plan=plan)), "labs.due_week") == ["FAIL"]
    plan["lab_orders"][0]["due_in_weeks"] = 2
    assert statuses(lc.check_lab_due_weeks(make_ctx(tmp_path, plan=plan)), "labs.due_week") == ["PASS"]


def test_breath_player_shorter_than_the_practice_fails(tmp_path):
    app = app_with(practices=[{"id": "p6", "name": "Five minutes of slow breathing"}],
                   breathwork={"practiceId": "p6", "name": "Slow breathing", "rounds": 6,
                               "phases": [{"secs": 4, "action": "expand"}, {"secs": 6, "action": "shrink"}]})
    assert statuses(lc.check_breath_length(make_ctx(tmp_path, app=app)), "practice.breath_length") == ["FAIL"]
    app["breathwork"]["rounds"] = 30
    assert statuses(lc.check_breath_length(make_ctx(tmp_path, app=app)), "practice.breath_length") == ["PASS"]


def _menu_app(dish, ingredients, grocery_items):
    return app_with(weekMenus=[{"week": 1, "days": [{"slots": [{"slot": "Lunch", "dish": dish,
                                                               "recipe": {"title": dish, "ingredients": ingredients}}]}]}],
                    grocery={"weeks": [{"week": 1, "items": grocery_items}]})


def test_food_treat_on_grocery_and_dal_without_dal_fail(tmp_path):
    app = _menu_app("Palak dal (1 bowl)", ["0.75 cup palak", "salt, to taste"],
                    [{"item": "Lindor Chocolate (Lindor truffles, assorted)", "for": ["Treat"]}])
    r = lc.check_food_learnings(make_ctx(tmp_path, app=app))
    assert statuses(r, "food.grocery_treat") == ["FAIL"]
    assert statuses(r, "food.recipe_dal") == ["FAIL"]
    ok_app = _menu_app("Moong dal (1 bowl)", ["0.5 cup moong dal", "salt, to taste"], [{"item": "Moong dal", "for": ["Moong dal"]}])
    assert statuses(lc.check_food_learnings(make_ctx(tmp_path, app=ok_app)), "food.grocery_treat") == ["PASS"]


def test_grocery_still_buying_for_a_swapped_out_dish_looks(tmp_path):
    app = _menu_app("Masala scrambled eggs (2 eggs)", ["2 eggs"], [{"item": "Eggs", "for": ["Bhurji"]}])
    plan = {"app_menu": {"weeks": [{"week": 1, "days": [{"slots": [
        {"slot": "Breakfast", "dish": "Masala scrambled eggs (2 eggs)", "original": "Egg bhurji (2 eggs)"}]}]}]}}
    assert statuses(lc.check_food_learnings(make_ctx(tmp_path, plan=plan, app=app)), "food.grocery_for") == ["LOOK"]


def test_eating_out_pick_screened_for_high_bp(tmp_path):
    app = _menu_app("Moong dal", ["moong dal"], [])
    plan = {"eating_out": [{"situations": [{"where": "Street food", "choose": [
        "Masala papad", "Fruit chaat", "Fruit chaat without chaat masala"]}]}]}
    r = lc.check_food_learnings(make_ctx(tmp_path, client={"active_conditions": ["hypertension"]}, plan=plan, app=app))
    assert statuses(r, "food.eat_out") == ["FAIL", "LOOK"]


def test_wall_sit_before_any_bp_reading_fails(tmp_path):
    plan = {"lifestyle_practices": [{"name": "Wall sit for your blood pressure", "phase": None, "details": "Hold 2 min"}]}
    assert statuses(lc.check_bp_gate(make_ctx(tmp_path, plan=plan, app=app_with(body={"latest": {}}))), "exercise.bp_gate") == ["FAIL"]
    plan["lifestyle_practices"][0]["phase"] = 2
    assert statuses(lc.check_bp_gate(make_ctx(tmp_path, plan=plan, app=app_with(body={"latest": {}}))), "exercise.bp_gate") == ["PASS"]
    plan["lifestyle_practices"][0]["phase"] = None
    app = app_with(body={"latest": {"bpSystolic": 138}})
    assert statuses(lc.check_bp_gate(make_ctx(tmp_path, plan=plan, app=app)), "exercise.bp_gate") == ["PASS"]


def test_phase_two_movement_practice_is_not_missing_from_the_app(tmp_path):
    # cl-911: the wall sit moved to phase 2 (week 4); the app holds it back on purpose
    pr = {"name": "Wall sit for your blood pressure", "phase": 2, "details": "Hold 2 minutes.",
          "exercises": [{"exercise": "wall-squat-hold", "level": "BP", "note": "Two-minute holds."}]}
    r = lc.check_exercise(make_ctx(tmp_path, plan={"lifestyle_practices": [pr]}, app=app_with()))
    assert "FAIL" not in statuses(r, "exercise.app") and "LOOK" in statuses(r, "exercise.app")
    pr["phase"] = None
    r = lc.check_exercise(make_ctx(tmp_path, plan={"lifestyle_practices": [pr]}, app=app_with()))
    assert "FAIL" in statuses(r, "exercise.app")


# ── 8 Dec 2026: the coach's answers on cl-911 ────────────────────────────────


def test_dose_day_reminder_fails_without_one_and_passes_with_one(tmp_path):
    supps = [{"id": "s-vitamin-d3", "name": "D-Rise 60K", "notDaily": "fortnightly"},
             {"id": "s-zinc", "name": "Opti-Zinc", "notDaily": "alternate"},
             {"id": "s-magnesium", "name": "Magnesium"}]
    plan = {"supplements_started_on": "2026-12-14"}
    none = lc.check_dose_day_reminders(make_ctx(tmp_path, plan=plan, app=app_with(allSupplements=supps, reminders=[])))
    assert statuses(none, "supp.dose_day_reminder") == ["FAIL", "FAIL"]
    both = lc.check_dose_day_reminders(make_ctx(tmp_path, plan=plan, app=app_with(
        allSupplements=supps, reminders=[{"id": "supp-day-vitamin-d3"}, {"id": "supp-day-zinc"}])))
    assert statuses(both, "supp.dose_day_reminder") == ["PASS", "PASS"]


def test_dose_day_reminder_needs_a_start_date(tmp_path):
    app = app_with(allSupplements=[{"id": "s-d3", "name": "D3", "notDaily": "weekly"}], reminders=[])
    res = lc.check_dose_day_reminders(make_ctx(tmp_path, app=app))
    assert statuses(res, "supp.dose_day_reminder") == ["FAIL"]
    assert "start date" in res[0].message


def test_oxalate_stack_looks_for_a_kidney_watch_client_only(tmp_path):
    menu = {"weeks": [{"week": 1, "days": [{"slots": [
        {"slot": "Lunch", "dish": "Dal fry + Palak sabzi (1 cup) + Beetroot salad (small bowl)"},
        {"slot": "Dinner", "dish": "Fish + Cabbage sabzi + Beetroot salad"}]}]}]}
    watched = {"lab_markers": [{"marker_name": "eGFR", "value": 65}]}
    res = lc.check_oxalate_stack(make_ctx(tmp_path, client=watched, plan={"app_menu": menu}))
    assert statuses(res, "food.oxalate_stack") == ["LOOK"]
    assert "spinach + beetroot" in res[0].message
    fine = lc.check_oxalate_stack(make_ctx(tmp_path, client={"lab_markers": [{"marker_name": "eGFR", "value": 98}]},
                                           plan={"app_menu": menu}))
    assert statuses(fine, "food.oxalate_stack") == ["N/A"]
    stones = lc.check_oxalate_stack(make_ctx(tmp_path, client={"medical_history": ["Kidney stones 2019"]},
                                             plan={"app_menu": menu}))
    assert statuses(stones, "food.oxalate_stack") == ["LOOK"]


def test_promised_test_looks_when_the_test_is_not_ordered(tmp_path):
    edu = [{"client_facing_summary": "Your urine test is clean. One more blood marker, cystatin C, will confirm "
                                     "how well your kidneys are filtering."}]
    res = lc.check_promised_tests(make_ctx(tmp_path, plan={"education": edu, "lab_orders": []}))
    assert statuses(res, "labs.promised_test") == ["LOOK"]
    ordered = lc.check_promised_tests(make_ctx(tmp_path, plan={"education": edu, "lab_orders": [
        {"test": "Cystatin C (serum)", "due_in_weeks": 2}]}))
    assert statuses(ordered, "labs.promised_test") == ["PASS"]
    # a past result is not a promise
    past = [{"client_facing_summary": "Your cystatin C was normal in December."}]
    assert statuses(lc.check_promised_tests(make_ctx(tmp_path, plan={"education": past})), "labs.promised_test") == ["PASS"]


def test_stopped_supplement_still_named_as_current(tmp_path):
    client = {"current_supplements": ["Meganeuron OD Plus — STOPPED about 3 Dec 2026; headaches stopped with it",
                                      "D-Rise (vitamin D) — once a fortnight"]}
    named = [{"name": "Morning", "cadence": "Daily", "client_note": "Take your Meganeuron with breakfast."}]
    res = lc.check_stopped_supplements(make_ctx(tmp_path, client=client, plan={"lifestyle_practices": named}))
    assert statuses(res, "supp.stopped") == ["LOOK"]
    ok_note = [{"name": "Morning", "cadence": "Daily", "client_note": "Stay off Meganeuron for now."}]
    res = lc.check_stopped_supplements(make_ctx(tmp_path, client=client, plan={"lifestyle_practices": ok_note}))
    assert statuses(res, "supp.stopped") == ["PASS"]
# ── cl-911 follow-ups, 8 Dec 2026 ────────────────────────────────────────────


def _followups(tmp_path, client=None, plan=None, **app):
    return lc.check_app_followups(make_ctx(tmp_path, client=client, plan=plan, app=app_with(**app)))


def test_recipe_text_fails_on_generic_vegetable_and_doubled_words(tmp_path):
    res = _followups(tmp_path, mealExtra={
        "Lunch": {"serves": "2", "ingredients": ["300 g vegetable, diced"], "recipe": ["Cook."]},
        "Snack": {"serves": "2", "ingredients": ["0.5 cup coconut"], "recipe": ["Blend coconut, coconut, ginger."]},
    })
    assert statuses(res, "food.recipe_text") == ["FAIL", "FAIL"]
    clean = _followups(tmp_path, mealExtra={"Lunch": {"ingredients": ["100 g carrot, diced"], "recipe": ["Cook the carrot."]}})
    assert statuses(clean, "food.recipe_text") == ["PASS"]


def test_breakfast_time_follows_the_plan(tmp_path):
    plan = {"nutrition": {"meal_timing": "You start work at 3 or 4am, so have a proper breakfast by 7 or 8am"}}
    bad = _followups(tmp_path, plan=plan, meals=[{"slot": "Breakfast", "timeHint": "Within an hour of waking"}])
    assert statuses(bad, "food.time_hint") == ["FAIL"]
    good = _followups(tmp_path, plan=plan, meals=[{"slot": "Breakfast", "timeHint": "Breakfast by 7 or 8am"}])
    assert statuses(good, "food.time_hint") == ["PASS"]


def test_lab_orders_on_the_phone_carry_no_internal_fields(tmp_path):
    bad = _followups(tmp_path, labOrders=[{"order_id": "o1", "status": "paid", "our_cost_inr": 900, "razorpay_order_id": "x"}])
    assert statuses(bad, "app.payload_private") == ["FAIL"]
    assert statuses(_followups(tmp_path, labOrders=[{"order_id": "o1", "status": "paid"}]), "app.payload_private") == ["PASS"]


def test_lab_vault_grouping_and_sex_bands(tmp_path):
    vault = {"groups": [
        {"system": "Urine", "markers": [{"testName": "Bilirubin", "key": "bilirubin"}]},
        {"system": "Blood Count", "markers": [
            {"testName": "Eosinophils - Absolute Count", "key": "eosinophils-percent", "unit": "X 10³/µL"},
            {"testName": "Hematocrit", "key": "hematocrit", "conventional": {"low": 36, "high": 46}}]},
    ]}
    res = _followups(tmp_path, client={"sex": "M"}, labVault=vault)
    assert statuses(res, "labs.vault_group") == ["FAIL", "FAIL"]
    assert statuses(res, "labs.sex_band") == ["FAIL"]          # a man shown the female haematocrit band
    ok_vault = {"groups": [{"system": "Blood Count", "markers": [
        {"testName": "Hematocrit", "key": "hematocrit", "conventional": {"low": 40, "high": 50}}]}]}
    assert statuses(_followups(tmp_path, client={"sex": "M"}, labVault=ok_vault), "labs.sex_band") == []
    assert statuses(_followups(tmp_path, client={"sex": ""}, labVault=ok_vault), "labs.sex_band") == ["LOOK"]


def test_protein_target_with_a_high_flagged_creatinine(tmp_path):
    client = {"measurements": {"weight_kg": 70}, "lab_markers": [{"marker_name": "Creatinine", "value": 1.29, "flag": "high"}]}
    bad = _followups(tmp_path, client=client, dayTargets={"protein": {"low": 84, "high": 105}})
    assert statuses(bad, "food.protein_target") == ["FAIL"]
    good = _followups(tmp_path, client=client, dayTargets={"protein": {"low": 70, "high": 84}})
    assert statuses(good, "food.protein_target") == ["PASS"]


def test_dal_check_knows_val_dal_is_a_lentil():
    assert lc._LENTIL.search("val dal (field beans), soaked")


def test_grams_audit_fails_a_meal_the_app_counts_wrong(tmp_path):
    # cl-911, 8 Dec 2026 / the menu-grams sweep: a "+"-joined portion read as 150 cups.
    def week(dish_slot):
        return [{"week": 1, "days": [{"dow": "Mon", "slots": [dish_slot]}]}]
    bad = {"slot": "Dinner", "components": [{"title": "Toor dal", "portion": "150 bowls"}]}
    res = lc.check_grams_audit(make_ctx(tmp_path, app={"weekMenus": week(bad)}))
    assert "FAIL" in statuses(res, "food.grams_audit")
    good = {"slot": "Dinner", "components": [{"title": "Toor dal", "portion": "1 bowl"}, {"title": "whole-wheat roti", "portion": "2"}]}
    res = lc.check_grams_audit(make_ctx(tmp_path, app={"weekMenus": week(good)}))
    assert statuses(res, "food.grams_audit") == ["PASS"]
    assert statuses(lc.check_grams_audit(make_ctx(tmp_path, app={})), "food.grams_audit") == ["N/A"]


def test_kcal_vs_grams_looks_when_a_meals_calories_disagree_with_its_grams(tmp_path):
    meals = [{"slot": "Lunch", "kcal": 981, "macros": {"protein_g": 30, "carbs_g": 98, "fat_g": 27, "fibre_g": 22, "complete": True}}]
    res = lc.check_app_followups(make_ctx(tmp_path, app={"meals": meals}))
    assert statuses(res, "food.kcal_vs_grams") == ["LOOK"]
    meals[0]["kcal"] = 760
    assert statuses(lc.check_app_followups(make_ctx(tmp_path, app={"meals": meals})), "food.kcal_vs_grams") == []


def _online(ctx, pages):
    ctx.offline = False
    ctx.base_url = "http://x"
    ctx.fetch = lambda url: pages.get(url.split("/print", 1)[1] if "/print" in url else url, (404, ""))
    return ctx


def test_maintenance_print_page_says_no_menu_and_links_back(tmp_path):
    # 8 Dec 2026, cl-019: maintenance has no week to print; the page says so.
    tok = "x" * 32
    ctx = _online(make_ctx(tmp_path, plan={"is_maintenance": True}, moment="maintenance",
                           app=app_with(mode="MAINTENANCE", planSlug="test-plan")),
                  {"": (200, f'Your plan has no weekly menu to print. <a href="/app/{tok}">← Back to your app</a>')})
    assert statuses(lc.check_app(ctx), "print.page") == ["PASS"]


def test_maintenance_print_page_printing_a_week_fails(tmp_path):
    ctx = _online(make_ctx(tmp_path, plan={"is_maintenance": True}, moment="maintenance",
                           app=app_with(mode="MAINTENANCE", planSlug="test-plan")),
                  {"": (200, "Your menu … Back to your app")})
    assert statuses(lc.check_app(ctx), "print.page") == ["FAIL"]


# ── cl-022 launch check, 11 Dec 2026: four false alarms and one gap ─────────────

def test_plan_supplement_named_by_slug_is_found_in_the_app_with_its_link(tmp_path):
    """A plan row with no display_name is named by its slug; the app shows the
    catalogue name and fills the Reorder link from supplement_links.yaml."""
    app = app_with(allSupplements=[
        {"name": "Magnesium glycinate", "dose": "200 mg", "timing": "Bedtime", "buyUrl": "https://x/mag"},
        {"name": "Omega-3 (fish oil, EPA+DHA)", "dose": "2 g", "timing": "With dinner", "buyUrl": "https://x/o3"},
    ])
    ctx = make_ctx(tmp_path, app=app, plan={"supplement_protocol": [
        {"supplement_slug": "magnesium-glycinate", "dose": "200 mg", "timing": "before bed"},
        {"supplement_slug": "fish-oil-epa-dha", "dose": "2 g", "timing": "with dinner"},
    ]})
    res = lc.check_supplements(ctx)
    assert "FAIL" not in statuses(res, "supp.app")
    assert "FAIL" not in statuses(res, "supp.buy_link")


def test_a_supplement_with_no_link_anywhere_still_fails(tmp_path):
    app = app_with(allSupplements=[{"name": "Magnesium glycinate", "dose": "200 mg", "timing": "Bedtime"}])
    ctx = make_ctx(tmp_path, app=app, plan={"supplement_protocol": [
        {"supplement_slug": "magnesium-glycinate", "dose": "200 mg", "timing": "before bed"}]})
    assert "FAIL" in statuses(lc.check_supplements(ctx), "supp.buy_link")


def test_staging_compares_what_staging_publishes():
    raw = [{"date": "2026-07-23", "weight_kg": 75.6, "notes": "Client-reported via WhatsApp"}]
    assert lc._staged_view("measurements_log", raw) == [{"date": "2026-07-23", "weight_kg": 75.6}]
    wl = {"goal": 70, "notes_for_coach": "x", "week_overrides": [{"from": "a", "reason": "trip"}]}
    assert lc._staged_view("weight_loss", wl) == {"goal": 70, "week_overrides": [{"from": "a"}]}


def test_pregnancy_only_lines_are_recognised():
    assert lc._stage_only("pregnancy (fenugreek is a uterine stimulant in larger amounts — consult clinician)")
    assert lc._stage_only("Pregnancy and breastfeeding — avoid")
    assert not lc._stage_only("Gallbladder disease")
    assert not lc._stage_only("Kidney stones (oxalate) and pregnancy")


def test_a_fit_row_written_for_someone_else_does_not_hide_a_clash(tmp_path):
    """The sandbox lays one client's client_fit rows on a CKD profile: creatine's
    kidney contraindication must still FAIL."""
    plan = {"supplement_protocol": [{"supplement_slug": "creatine-monohydrate", "dose": "3 g"}],
            "client_fit": [{"item": "creatine-monohydrate", "kind": "supplement",
                            "client_evidence": "Strength and muscle in perimenopause.",
                            "risk_check": "No kidney stones, no bipolar history on record.", "decision": "keep"}]}
    ctx = make_ctx(tmp_path, plan=plan, client={"active_conditions": ["Chronic kidney disease stage 3a"]})
    assert "FAIL" in statuses(lc.check_supplement_record(ctx), "supp.record_clash")


def test_a_fit_row_that_names_the_clash_is_a_look(tmp_path):
    plan = {"supplement_protocol": [{"supplement_slug": "creatine-monohydrate", "dose": "3 g"}],
            "client_fit": [{"item": "creatine-monohydrate", "kind": "supplement",
                            "client_evidence": "Sarcopenia risk.",
                            "risk_check": "Kidney disease stage 3a: nephrologist agreed 3 g on 2 Dec.",
                            "decision": "keep"}]}
    ctx = make_ctx(tmp_path, plan=plan, client={"active_conditions": ["Chronic kidney disease stage 3a"]})
    assert statuses(lc.check_supplement_record(ctx), "supp.record_clash") == ["LOOK"]


def test_no_clash_passes(tmp_path):
    plan = {"supplement_protocol": [{"supplement_slug": "creatine-monohydrate", "dose": "3 g"}]}
    ctx = make_ctx(tmp_path, plan=plan, client={"active_conditions": ["Perimenopause"]})
    assert statuses(lc.check_supplement_record(ctx), "supp.record_clash") == ["PASS"]


def test_a_topic_that_fits_through_one_recorded_concept_only_looks_at_the_others(tmp_path):
    # Naz, 11 Dec 2026: 'anxiety-palpitations-panic' with anxiety on the record and no palpitations
    topic = {"primary_topics": ["anxiety-palpitations-panic"]}
    fits = lc.check_record(make_ctx(tmp_path, client={"active_conditions": ["Anxiety"]}, plan=topic))
    assert not FAIL_IN(fits, "record.conditions")
    assert [x for x in fits if x.id == "record.conditions" and x.status == "LOOK" and "arrhythmia" in x.message]
    # with nothing on the record, the topic still FAILs
    assert FAIL_IN(lc.check_record(make_ctx(tmp_path / "empty", plan=topic)), "record.conditions")
