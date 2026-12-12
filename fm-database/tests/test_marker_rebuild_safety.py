"""A marker rebuild must not lose or corrupt what the coach already has.

Found on the in-care rebuild of 18 Nov 2026: a same-day HbA1c of 5.8 % read as
a haemoglobin of 5.8 g/dL, RBC folate 448 replaced a deficient serum folate of
3.9, nine hand-entered markers vanished, and 152 written interpretations were
replaced by the engine's generic line.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import yaml

from fmdb.assess.lab_ratios import compute_ratios
from fmdb.assess.marker_merge import merge_markers

D = "2026-07-06"


def _by_name(markers):
    return {m["marker_name"]: m for m in markers}


# ── pickers ────────────────────────────────────────────────────────────────

def test_hba1c_never_reads_as_haemoglobin():
    labs = [
        {"test_name": "HbA1c (Glycosylated Hemoglobin)", "value": "5.8", "unit": "%", "date_drawn": D},
        {"test_name": "Hemoglobin", "value": "12.2", "unit": "g/dL", "date_drawn": D},
    ]
    m = _by_name(compute_ratios(labs))
    assert m["Hemoglobin"]["value"] == 12.2
    assert m["HbA1c"]["value"] == 5.8


def test_hba1c_alone_gives_no_haemoglobin():
    labs = [{"test_name": "Hb A1c", "value": "6.1", "unit": "%", "date_drawn": D}]
    assert "Hemoglobin" not in _by_name(compute_ratios(labs))


def test_mch_and_mchc_are_not_haemoglobin():
    labs = [
        {"test_name": "Mean Corpuscular Hemoglobin (MCH)", "value": "29", "date_drawn": D},
        {"test_name": "Mean Corpuscular Hemoglobin Concentration", "value": "33", "date_drawn": D},
    ]
    assert "Hemoglobin" not in _by_name(compute_ratios(labs))


def test_plain_hb_spellings_still_read():
    for name in ("Hemoglobin", "Haemoglobin", "Hb", "HGB"):
        m = _by_name(compute_ratios([{"test_name": name, "value": "13.1", "date_drawn": D}]))
        assert m["Hemoglobin"]["value"] == 13.1, name


def test_rbc_folate_is_not_serum_folate():
    labs = [
        {"test_name": "Folate", "value": "3.9", "date_drawn": "2026-07-01"},
        {"test_name": "RBC folate", "value": "448.4", "date_drawn": "2026-08-10"},
    ]
    m = _by_name(compute_ratios(labs))
    assert m["Folate"]["value"] == 3.9
    assert m["Folate"]["flag"] != "optimal"
    # RBC folate is not consumed by the serum picker, so it passes through.
    assert any("rbc folate" in n.lower() for n in m)


def test_haemolysate_folate_is_not_serum_folate():
    labs = [{"test_name": "Hemolysate folate", "value": "512", "date_drawn": D}]
    assert "Folate" not in _by_name(compute_ratios(labs))


def test_folic_acid_still_reads_as_folate():
    m = _by_name(compute_ratios([{"test_name": "Folic Acid", "value": "7.8", "date_drawn": D}]))
    assert m["Folate"]["value"] == 7.8


# ── merge ──────────────────────────────────────────────────────────────────

def _mk(name, value, text="engine text", computed=False, panel="Thyroid"):
    return {"marker_name": name, "value": value, "unit": "", "reference_range": "",
            "flag": "optimal", "fm_interpretation": text, "panel": panel, "computed": computed}


def test_hand_entered_marker_survives_a_rebuild():
    old = [_mk("RBC folate", 448.4, "hand-written: confirms true deficiency", panel="Key Nutrients")]
    new = [_mk("Folate", 3.9, panel="Key Nutrients")]
    out = _by_name(merge_markers(old, new))
    assert set(out) == {"Folate", "RBC folate"}
    assert out["RBC folate"]["fm_interpretation"].startswith("hand-written")


def test_unchanged_value_keeps_its_written_text():
    old = [_mk("TSH", 2.1, "coach wrote this")]
    new = [_mk("TSH", 2.1, "TSH 2.1: FM optimal")]
    assert merge_markers(old, new)[0]["fm_interpretation"] == "coach wrote this"


def _creat(flag, text, **kw):
    return {**_mk("Creatinine", 1.29, text), "unit": "mg/dL", "flag": flag, **kw}


_HIGH = "Creatinine 1.29: Elevated — kidney filtration stress; assess eGFR trend"
_FINE = "Creatinine 1.29: Normal range"


def test_status_change_replaces_the_engines_old_line():
    """Sanjay cl-911, 12 Dec 2026: "optimal" beside "Elevated"."""
    out = merge_markers([_creat("high", _HIGH)], [_creat("optimal", _FINE)])
    assert out[0]["fm_interpretation"] == _FINE


def test_status_change_keeps_what_a_person_wrote():
    for mine in ("Trains hard; raised muscle mass explains this", _HIGH + " (he trains hard)"):
        out = merge_markers([_creat("high", mine)], [_creat("optimal", _FINE)])
        assert out[0]["fm_interpretation"] == mine


def test_stamp_tells_engine_text_from_edited_text():
    first = merge_markers([], [_creat("high", "A line the engine no longer has")])
    assert merge_markers(first, [_creat("optimal", _FINE)])[0]["fm_interpretation"] == _FINE
    edited = [{**first[0], "fm_interpretation": _HIGH + " He trains."}]
    for _ in range(2):  # the stamp must not turn edited text back into engine text
        edited = merge_markers(edited, [_creat("optimal", _FINE)])
        assert edited[0]["fm_interpretation"].endswith("He trains.")


def test_old_engine_text_kept_once_is_still_replaced_later():
    kept = merge_markers([_creat("high", _HIGH)], [_creat("high", "Creatinine 1.29: new wording")])
    assert kept[0]["fm_interpretation"] == _HIGH
    assert merge_markers(kept, [_creat("optimal", _FINE)])[0]["fm_interpretation"] == _FINE


def test_changed_value_gets_fresh_text():
    old = [_mk("TSH", 2.1, "coach wrote this")]
    new = [_mk("TSH", 4.6, "TSH 4.6: raised")]
    out = merge_markers(old, new)
    assert len(out) == 1
    assert out[0]["value"] == 4.6
    assert out[0]["fm_interpretation"] == "TSH 4.6: raised"


def test_other_spelling_with_same_value_is_one_marker():
    old = [_mk("Anti-TPO antibodies", 11.6, "negative: closes the gap")]
    new = [_mk("TPO antibodies", 11.6)]
    out = merge_markers(old, new)
    assert [m["marker_name"] for m in out] == ["TPO antibodies"]
    assert out[0]["fm_interpretation"] == "negative: closes the gap"


def test_shared_word_but_different_value_stays_separate():
    old = [_mk("Anti-thyroglobulin antibodies", 1.2)]
    new = [_mk("Thyroglobulin", 18.0)]
    assert len(merge_markers(old, new)) == 2


def test_stale_computed_marker_is_dropped():
    old = [_mk("LH/FSH ratio", 2.4, computed=True)]
    new = [_mk("TSH", 2.0)]
    assert [m["marker_name"] for m in merge_markers(old, new)] == ["TSH"]


def test_exact_name_wins_over_a_looser_match():
    old = [_mk("Free T3", 3.1, "ft3 text"), _mk("Total T3", 3.1, "tt3 text")]
    new = [_mk("Total T3", 3.1)]
    out = _by_name(merge_markers(old, new))
    assert out["Total T3"]["fm_interpretation"] == "tt3 text"
    assert "Free T3" in out


def test_empty_inputs():
    assert merge_markers(None, None) == []
    assert merge_markers([_mk("TSH", 2)], []) == [_mk("TSH", 2)]


# ── the rebuild script end to end ──────────────────────────────────────────

def test_recompute_script_keeps_hand_markers(tmp_path):
    root = tmp_path / "plans"
    cdir = root / "clients" / "cl-test"
    cdir.mkdir(parents=True)
    client = {
        "client_id": "cl-test",
        "lab_markers": [_mk("Anti-TPO antibodies", 11.6, "hand: negative"),
                        _mk("Hemoglobin", 12.2, "hand: fine", panel="Iron & Blood")],
        "health_snapshots": [{"date": D, "lab_values": [
            {"test_name": "HbA1c (Glycosylated Hemoglobin)", "value": "5.8", "unit": "%"},
            {"test_name": "Hemoglobin", "value": "12.2", "unit": "g/dL"},
        ]}],
    }
    (cdir / "client.yaml").write_text(yaml.safe_dump(client), encoding="utf-8")
    script = Path(__file__).resolve().parents[2] / "fm-database-web" / "scripts" / "recompute-lab-markers.py"
    r = subprocess.run(
        [sys.executable, str(script)], input=json.dumps({"client_id": "cl-test"}),
        capture_output=True, text=True, env={**os.environ, "FMDB_PLANS_DIR": str(root)}, timeout=60,
    )
    assert json.loads(r.stdout)["ok"], r.stderr
    out = _by_name(yaml.safe_load((cdir / "client.yaml").read_text())["lab_markers"])
    assert out["Anti-TPO antibodies"]["fm_interpretation"] == "hand: negative"
    assert out["Hemoglobin"]["value"] == 12.2
    assert out["Hemoglobin"]["fm_interpretation"] == "hand: fine"
    assert out["HbA1c"]["value"] == 5.8


# ── assessment saves (cl-911, 5 Dec 2026) ─────────────────────────────────
# Saving an assessment with no new report merged a rebuild that held only the
# waist-to-height index, and the merge dropped all 26 stored lab indices.

_LIPIDS = [{"test_name": "Triglycerides", "value": "82.7", "unit": "mg/dL"},
           {"test_name": "HDL Cholesterol - Direct", "value": "57.2", "unit": "mg/dL"}]
_CBC = [{"test_name": "Neutrophils - Absolute Count", "value": "3.51", "unit": "X 10³/µL"},
        {"test_name": "Lymphocytes - Absolute Count", "value": "2.33", "unit": "X 10³/µL"}]


def test_rebuild_spans_every_snapshot_and_keeps_hand_markers():
    from fmdb.assess.lab_rebuild import rebuild_lab_outputs
    data = {
        "sex": "M",
        "lab_markers": [_mk("Anti-TPO antibodies", 11.6, "hand: negative")],
        "health_snapshots": [
            {"date": "2026-06-01", "lab_values": _LIPIDS},
            {"date": "2026-12-05", "lab_values": _CBC},
        ],
    }
    rebuild_lab_outputs(data)
    out = _by_name(data["lab_markers"])
    assert "TG/HDL ratio" in out              # inputs only in the older report
    assert "Neutrophil/Lymphocyte ratio (NLR)" in out
    assert out["Anti-TPO antibodies"]["fm_interpretation"] == "hand: negative"
    assert data["lab_markers_date"] == "2026-12-05"


def test_assess_rebuilds_markers_only_from_history_and_only_with_new_labs():
    src = (Path(__file__).resolve().parents[2] / "fm-database-web" / "scripts" / "assess.py").read_text()
    assert "merge_markers(raw_client.get(\"lab_markers\"), computed_ratios)" not in src
    assert 'raw_client["lab_markers"] =' not in src
    i = src.index("rebuild_lab_outputs(raw_client)")
    assert "if extracted_labs:" in src[src.rindex("\n", 0, i - 200):i]


# ── fasting glucose picker (every spelling seen on real reports, Nov 2026) ──

import pytest

_FASTING = ["Glucose Fasting", "Fasting Glucose", "Glucose fasting", "Glucose - Fasting",
            "Fasting Blood Sugar (Glucose)", "Glucose, Fasting", "Glucose Plasma, Fasting",
            "Fasting glucose (FBS)", "Fasting Plasma Glucose", "FBS", "Blood Glucose",
            "Plasma Glucose"]
_NOT_FASTING = ["Estimated Average Glucose (eAG)", "Glucose Post Prandial",
                "Blood Glucose - Post Prandial", "Postprandial Glucose (2-hr)",
                "Post-prandial glucose (PPBS)", "PP Plasma Glucose",
                "Glucose, Random (Hexokinase)", "Glucose, Post-Prandial",
                "GLUCOSE (Post prandial)", "Average Blood Glucose (ABG) Calculated",
                "eAG (estimated average glucose)", "Urine Glucose"]


def _fasting(name):
    m = _by_name(compute_ratios([{"test_name": name, "value": "91", "date_drawn": D}]))
    return m.get("Fasting glucose", {}).get("value")


@pytest.mark.parametrize("name", _FASTING)
def test_fasting_glucose_spellings_read(name):
    assert _fasting(name) == 91


@pytest.mark.parametrize("name", _NOT_FASTING)
def test_non_fasting_glucose_never_reads_as_fasting(name):
    assert _fasting(name) is None


def test_same_day_pp_glucose_does_not_beat_fasting():
    labs = [{"test_name": "Blood Glucose - Post Prandial", "value": "162", "date_drawn": D},
            {"test_name": "Glucose, Fasting", "value": "79.5", "date_drawn": D}]
    assert _by_name(compute_ratios(labs))["Fasting glucose"]["value"] == 79.5


# ── a different measure is not a different spelling (cl-911, 5 Dec 2026) ───
# Thyrocare's Lp-PLA2 is an activity test (nmol/min/mL, low risk under 225);
# the catalogue range (0-150) is for the mass test in ng/mL.

def _lppla2(value, unit, rng):
    labs = [{"test_name": "Lp-PLA2", "value": value, "unit": unit, "reference_range": rng, "date_drawn": D}]
    return _by_name(compute_ratios(labs))["Lp-PLA2"]


def test_activity_lppla2_is_judged_by_the_labs_own_range():
    m = _lppla2("180", "nmol/min/mL", "<225")
    assert m["unit"] == "nmol/min/mL"
    assert m["flag"] == "normal"            # was "suboptimal" against 0-150 ng/mL
    assert "lab's range" in m["fm_interpretation"]
    assert _lppla2("300", "nmol/min/mL", "<225")["flag"] == "high"


def test_mass_lppla2_still_uses_the_catalogue_range():
    m = _lppla2("160", "ng/mL", "0-200")
    assert m["unit"] == "ng/mL"
    assert m["flag"] == "suboptimal"


def test_unit_class_only_names_unmistakable_measures():
    from fmdb.assess.lab_ratios import _unit_class
    assert _unit_class("nmol/min/mL") == "rate"
    assert _unit_class("nmol/L") == "molar"
    assert _unit_class("µmol/L") == "molar"
    assert _unit_class("mg/dL") == "mass"
    assert _unit_class("ng/mL") == "mass"
    assert _unit_class("µg/dL") == "mass"
    for u in ("%", "µIU/mL", "U/L", "Ratio", "mg/g", "", None):
        assert _unit_class(u) is None, u


def test_a_placeholder_the_catalogue_now_knows_is_dropped_not_doubled():
    from fmdb.assess.marker_merge import merge_markers

    line = ("Outside the lab's reference range. Captured from the lab report — not yet in the "
            "lab-test catalogue. Add a LabTest entry or alias to give it FM interpretation.")
    old = [
        {"marker_name": "TC/HDL ratio", "value": 2.706, "flag": "optimal", "computed": True, "fm_interpretation": line},
        {"marker_name": "TC/HDL Cholesterol Ratio", "value": 2.7, "flag": "low", "fm_interpretation": line},
        {"marker_name": "Phosphorous", "value": 3.56, "flag": "normal", "fm_interpretation": line},
        {"marker_name": "Odd Marker", "value": 9, "flag": "normal", "fm_interpretation": line},
        {"marker_name": "Hand Phosphorus", "value": 3.56, "flag": "normal", "fm_interpretation": "Coach: fine for now"},
    ]
    new = [
        {"marker_name": "TC/HDL ratio", "value": 2.706, "flag": "optimal", "computed": True, "fm_interpretation": "Favourable"},
        {"marker_name": "Phosphorus", "value": 3.56, "flag": "optimal", "fm_interpretation": "Within FM-optimal range"},
    ]
    out = {m["marker_name"]: m for m in merge_markers(old, new)}
    assert set(out) == {"TC/HDL ratio", "Phosphorus", "Odd Marker"}
    assert out["TC/HDL ratio"]["fm_interpretation"] == "Favourable"
    assert out["Phosphorus"]["fm_interpretation"] == "Coach: fine for now"   # her words stay
