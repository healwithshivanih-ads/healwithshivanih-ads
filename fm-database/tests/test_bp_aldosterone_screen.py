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


# ── a measured reading counts, wherever it sits (cl-912, 15 Dec 2026) ─────────
# Sumita wrote 140/90 on her intake; it landed in `measurements`, the gate read
# only diagnoses and topics, the launch check read only `bp_systolic`, and her
# chat-written lab list went out without aldosterone + renin.


def test_intake_reading_in_measurements_warns():
    c = {"measurements": {"blood_pressure_systolic": 140, "blood_pressure_diastolic": 90, "measured_on": "2026-12-14"}}
    assert "bp_aldosterone_renin_missing" in _codes(_BASE, c)


def test_reading_in_any_store_warns():
    for c in (
        {"bp_systolic": 150, "bp_diastolic": 85},
        {"measurements_log": [{"date": "2026-12-01", "blood_pressure_systolic": 128, "blood_pressure_diastolic": 92}]},
        {"health_snapshots": [{"date": "2026-11-01", "measurements": {"blood_pressure_systolic": 145, "blood_pressure_diastolic": 88}}]},
    ):
        assert "bp_aldosterone_renin_missing" in _codes(_BASE, c), c


def test_normal_reading_is_quiet():
    c = {"measurements": {"blood_pressure_systolic": 128, "blood_pressure_diastolic": 82}}
    assert "bp_aldosterone_renin_missing" not in _codes(_BASE, c)


def test_bp_management_topic_warns():
    p = {**_BASE, "topics_in_play": [{"topic_slug": "blood-pressure-management", "role": "contributing", "confidence_pct": 70, "rationale": "x"}]}
    assert "bp_aldosterone_renin_missing" in _codes(p, {})


def test_launch_check_reads_the_measurements_snapshot():
    from fmdb.plan.launch_check import implied_conditions
    c = {"measurements": {"blood_pressure_systolic": 140, "blood_pressure_diastolic": 90}}
    hit = [d for d in implied_conditions(c, None, []) if d["concept"] == "hypertension"]
    assert hit and hit[0]["firm"]
    assert not [d for d in implied_conditions({"measurements": {"blood_pressure_systolic": 120}}, None, [])
                if d["concept"] == "hypertension"]


# ── a chat-written lab list goes through lab-list-check.py ───────────────────


def _lab_list_check():
    import importlib.util
    from pathlib import Path
    p = Path(__file__).resolve().parents[2] / "fm-database-web" / "scripts" / "lab-list-check.py"
    spec = importlib.util.spec_from_file_location("lab_list_check", p)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_SUMITA_LIST = "CBC with ESR\nFerritin, Iron, TIBC\nTSH, Free T4\nHbA1c\nLipid profile\nKidney function test\nhs-CRP\n"


def test_lab_list_missing_aldosterone_must_add(tmp_path):
    c = {"measurements": {"blood_pressure_systolic": 140, "blood_pressure_diastolic": 90}}
    res = _lab_list_check().check(c, "cl-x", _SUMITA_LIST, tmp_path)
    assert not res["ok"]
    assert res["must_add"][0]["test"].startswith("Aldosterone + Renin")
    assert "9-10 am" in res["must_add"][0]["reason"]


def test_lab_list_with_aldosterone_or_result_on_file_is_ok(tmp_path):
    mod = _lab_list_check()
    c = {"bp_systolic": 150, "bp_diastolic": 95}
    assert mod.check(c, "cl-x", _SUMITA_LIST + "Aldosterone + renin\n", tmp_path)["ok"]
    on_file = {**c, "lab_markers": [{"marker_name": "Aldosterone/renin ratio", "value": 2}]}
    assert mod.check(on_file, "cl-x", _SUMITA_LIST, tmp_path)["ok"]


def test_lab_list_bp_medicine_counts_and_names_it(tmp_path):
    c = {"current_medications": ["Telma 40 (telmisartan) once daily"]}
    res = _lab_list_check().check(c, "cl-x", _SUMITA_LIST, tmp_path)
    assert not res["ok"]
    assert "telmisartan" in res["must_add"][0]["reason"].lower()


def test_lab_list_normal_bp_is_ok(tmp_path):
    c = {"measurements": {"blood_pressure_systolic": 118, "blood_pressure_diastolic": 76}}
    assert _lab_list_check().check(c, "cl-x", _SUMITA_LIST, tmp_path)["ok"]
