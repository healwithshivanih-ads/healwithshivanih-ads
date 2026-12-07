"""High-BP clients get salt and potassium-food guidance; a potassium-GUARDED
client never gets daily coconut water, low-sodium salt or a potassium supplement.

Asked 7 Dec 2026 ("shouldn't we add coconut water to high BP clients?"). Yes for
most, but telmisartan, losartan, ramipril and spironolactone hold on to
potassium, as do weak kidneys, so one guard (fmdb/plan/potassium_guard.py) now
decides it for the briefing, the author gate and plan-check alike.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from types import SimpleNamespace

from fmdb.assess.author_gate import validate
from fmdb.plan.checker import Finding
from fmdb.plan.potassium_guard import (
    COCONUT_WATER,
    SALT_SUBSTITUTE,
    check_plan_potassium,
    potassium_guard,
    recommends,
)
from fmdb.plan.supplement_clash import drug_records
from fmdb.validator import load_all

DATA = Path(__file__).resolve().parents[1] / "data"


@lru_cache(maxsize=1)
def _cat():
    return load_all(DATA)


def _drugs():
    return drug_records(_cat())


_BP = [{"topic_slug": "hypertension", "role": "primary", "confidence_pct": 70, "rationale": "x"}]
_ON_ARB = {"current_medications": ["Telma-AM 40 — daily"]}


# ── who is guarded ──────────────────────────────────────────────────────────


def test_potassium_raising_medicines_guard_including_indian_combinations():
    for med in ["Telma-AM 40", "Losar-A", "Ramipril 5 mg", "Aldactone 25 mg for acne", "Eplerenone"]:
        assert potassium_guard({"current_medications": [med]}, _drugs()), med


def test_amlodipine_alone_or_a_stopped_medicine_does_not_guard():
    assert potassium_guard({"current_medications": ["Amlodipine 5 mg"]}, _drugs()) == []
    assert potassium_guard({"current_medications": ["Spironolactone — stopped"]}, _drugs()) == []


def test_kidneys_and_potassium_guard():
    assert potassium_guard({"lab_markers": [{"marker_name": "eGFR", "value": 38}]}, _drugs())
    assert potassium_guard({"lab_markers": [{"marker_name": "Potassium", "value": "5.4"}]}, _drugs())
    assert potassium_guard({"active_conditions": ["CKD stage 3"]}, _drugs())
    # Sanjay's numbers: eGFR 65, potassium 4.74. Not guarded.
    sanjay = {"lab_markers": [{"marker_name": "eGFR", "value": 65},
                              {"marker_name": "Potassium", "value": 4.74},
                              {"marker_name": "Sodium/Potassium ratio", "value": 29.3}]}
    assert potassium_guard(sanjay, _drugs()) == []


def test_a_dont_sentence_is_not_a_recommendation():
    assert recommends("Coconut water instead of soda", COCONUT_WATER)
    assert recommends("Avoid packaged juice; one glass of coconut water a day", COCONUT_WATER)
    assert not recommends("Skip the coconut water for now", COCONUT_WATER)
    assert not recommends("Get it from food, not tablets or 'low-sodium' salt", SALT_SUBSTITUTE)
    assert recommends("Switch to Lona salt", SALT_SUBSTITUTE)


# ── the author gate ─────────────────────────────────────────────────────────


def _gate(payload, client):
    rep = validate(payload, cat=_cat(), client=client)
    return {f.code for f in rep.hard_failures}, {f.code for f in rep.warnings}


def test_gate_refuses_coconut_water_for_a_client_on_an_arb():
    p = {"topics_in_play": _BP,
         "nutrition_suggestions": {"add": ["One glass of fresh coconut water a day"],
                                   "reduce": ["Salt under 5 g a day"]}}
    hard, _ = _gate(p, _ON_ARB)
    assert "potassium_guarded" in hard


def test_gate_refuses_a_coconut_water_remedy_and_a_potassium_supplement():
    p = {"topics_in_play": _BP,
         "nutrition_suggestions": {"reduce": ["Salt under 5 g"], "home_remedy_slugs": ["orange-coconut-water-bp"]},
         "supplement_suggestions": [{"supplement_slug": "potassium", "continue_or_change": "new",
                                     "dose": "99 mg", "rationale": "x"}]}
    hard, _ = _gate(p, {"lab_markers": [{"marker_name": "eGFR", "value": 40}]})
    assert "potassium_guarded" in hard


def test_gate_allows_coconut_water_when_not_guarded():
    p = {"topics_in_play": _BP,
         "nutrition_suggestions": {"add": ["One glass of fresh coconut water a day"],
                                   "reduce": ["Salt under 5 g a day"]}}
    hard, warns = _gate(p, {"current_medications": ["Amlodipine 5 mg"]})
    assert "potassium_guarded" not in hard
    assert "bp_salt_potassium_missing" not in warns


def test_gate_warns_when_high_bp_advice_says_nothing_about_salt():
    p = {"topics_in_play": _BP, "nutrition_suggestions": {"add": ["More vegetables"]}}
    _, warns = _gate(p, {})
    assert "bp_salt_potassium_missing" in warns


def test_aldosterone_screen_counts_a_gp_referral_that_names_it():
    p = {"topics_in_play": _BP, "nutrition_suggestions": {"reduce": ["salt"]},
         "referral_triggers": [{"to": "GP", "reason": "Ask about renin and aldosterone.", "urgency": "soon"}]}
    _, warns = _gate(p, {})
    assert "bp_aldosterone_renin_missing" not in warns


# ── plan-check ──────────────────────────────────────────────────────────────


def _plan(add=(), remedies=(), supps=(), practices=()):
    return SimpleNamespace(
        nutrition=SimpleNamespace(add=list(add), home_remedies=list(remedies), custom_remedies=[]),
        supplement_protocol=[SimpleNamespace(supplement_slug=s) for s in supps],
        lifestyle_practices=[SimpleNamespace(name=n, details=d) for n, d in practices],
    )


def _check(plan, client):
    findings: list = []
    check_plan_potassium(plan, client, _cat(), findings, Finding)
    return findings


def test_plan_check_is_critical_for_a_guarded_client():
    client = SimpleNamespace(current_medications=["Losartan 50 mg"], active_conditions=[],
                             medical_history=[], known_allergies=[], lab_markers=[])
    f = _check(_plan(add=["Potassium foods every day: dal, banana, coconut water and curd."],
                     remedies=["orange-coconut-water-bp"], supps=["potassium"]), client)
    assert [x.severity for x in f].count("CRITICAL") == 3


def test_plan_check_is_quiet_when_not_guarded_or_when_it_says_dont():
    unguarded = SimpleNamespace(current_medications=[], active_conditions=[], medical_history=[],
                                known_allergies=[], lab_markers=[])
    assert _check(_plan(add=["One glass of coconut water a day"]), unguarded) == []
    guarded = SimpleNamespace(current_medications=["Telma 40"], active_conditions=[], medical_history=[],
                              known_allergies=[], lab_markers=[])
    assert _check(_plan(add=["Potassium from food, not tablets or low-sodium salt."]), guarded) == []
