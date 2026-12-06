"""Every client with high blood pressure is screened with aldosterone + renin.

Endocrine Society 2025 (Adler et al., doi 10.1210/clinem/dgaf284) suggests
screening everyone with hypertension for primary aldosteronism. Sanjay (cl-911,
Dec 2026) had a BP spike, clean metabolic labs and no cause; the test was never
on our list because the catalogue had no entry and Thyrocare's add-on read as a
specialty test. The gate now warns when a high-BP assessment leaves it out.
"""
from __future__ import annotations

from fmdb.assess.author_gate import validate

_BASE = {"topics_in_play": [], "lab_followups": []}


def _codes(payload, client):
    return {w.code for w in validate(payload, client=client).warnings}


def test_bp_topic_without_the_test_warns():
    p = {**_BASE, "topics_in_play": [{"topic_slug": "hypertension", "role": "primary", "confidence_pct": 60, "rationale": "x"}]}
    assert "bp_aldosterone_renin_missing" in _codes(p, {})


def test_hypertension_on_the_record_warns():
    assert "bp_aldosterone_renin_missing" in _codes(_BASE, {"active_conditions": ["Hypertension (2024)"]})


def test_ordered_or_on_file_is_quiet():
    p = {**_BASE, "topics_in_play": [{"topic_slug": "hypertension", "role": "primary", "confidence_pct": 60, "rationale": "x"}],
         "lab_followups": [{"test": "Aldosterone + Renin", "kind": "new", "reason": "BP screen"}]}
    assert "bp_aldosterone_renin_missing" not in _codes(p, {})
    on_file = {"active_conditions": ["Hypertension"],
               "lab_markers": [{"marker_name": "Aldosterone/renin ratio", "value": 1.6}]}
    assert "bp_aldosterone_renin_missing" not in _codes(_BASE, on_file)


def test_no_high_bp_or_white_coat_only_is_quiet():
    assert "bp_aldosterone_renin_missing" not in _codes(_BASE, {"active_conditions": ["Hypothyroidism"]})
    assert "bp_aldosterone_renin_missing" not in _codes(_BASE, {"active_conditions": ["White-coat hypertension"]})


def test_catalogue_judges_each_by_the_lab_range():
    from fmdb.assess.lab_ratios import compute_ratios
    labs = [
        {"test_name": "ALDOSTERONE", "value": "28.5", "unit": "ng/dL", "reference_range": "2.52-39.2", "date_drawn": "2026-12-20"},
        {"test_name": "PLASMA RENIN DIRECT", "value": "2.1", "unit": "µIU/mL", "reference_range": "4.4-46.1", "date_drawn": "2026-12-20"},
        {"test_name": "ALDOSTERONE / PLASMA DIRECT RENIN RATIO", "value": "13.6", "unit": "Ratio", "reference_range": "<3.7", "date_drawn": "2026-12-20"},
    ]
    got = {m["marker_name"]: m for m in compute_ratios(labs, {})}
    assert got["Aldosterone"]["flag"] == "normal"
    assert got["Renin"]["flag"] == "low"
    assert got["Aldosterone/renin ratio"]["flag"] == "high"
    assert "not a diagnosis" in got["Aldosterone/renin ratio"]["fm_interpretation"]
