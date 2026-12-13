"""The coach-side lab read uses the client's own sex band (8 Dec 2026).

The client app has read `ranges_by_sex` since PR #272; the coach side still
judged everyone by the flat (women's) numbers, so a man's creatinine 1.29 read
"elevated" against 0.6-1.1 when his usual range is 0.74-1.35 (cl-911). Sex
unknown keeps the old, more conservative women's thresholds.
"""
from __future__ import annotations

from pathlib import Path

import yaml

from fmdb.assess.lab_ratios import compute_ratios

DATA = Path(__file__).resolve().parent.parent / "data"


def _lab(name, value, unit="", rng=""):
    return {"test_name": name, "value": str(value), "unit": unit, "reference_range": rng, "date_drawn": "2026-12-05"}


def _flag(labs, name, sex=None):
    out = compute_ratios(labs, {"sex": sex} if sex else None)
    hits = [r for r in out if r["marker_name"].lower().startswith(name.lower())]
    assert hits, [r["marker_name"] for r in out]
    return hits[0]


def test_creatinine_reads_against_the_clients_own_range():
    labs = [_lab("Creatinine", 1.29, "mg/dL")]
    man = _flag(labs, "Creatinine", "M")
    assert man["flag"] != "high" and "men" in man["reference_range"]
    assert _flag(labs, "Creatinine", "F")["flag"] == "high"
    assert _flag(labs, "Creatinine")["flag"] == "high"          # unknown: the women's cut
    assert _flag([_lab("Creatinine", 1.4, "mg/dL")], "Creatinine", "M")["flag"] == "high"


def test_haemoglobin_for_a_man_uses_his_band():
    labs = [_lab("Hemoglobin", 16.5, "g/dL")]
    assert _flag(labs, "Hemoglobin", "M")["flag"] == "suboptimal"   # inside 13-17, above FM 14-15
    assert _flag(labs, "Hemoglobin", "F")["flag"] == "high"
    assert _flag([_lab("Hemoglobin", 12.5, "g/dL")], "Hemoglobin", "M")["flag"] == "low"


def test_ferritin_high_line_for_a_man_is_his_own():
    labs = [_lab("Ferritin", 250, "ng/mL")]
    assert _flag(labs, "Ferritin", "M")["flag"] == "optimal"
    assert _flag(labs, "Ferritin", "F")["flag"] == "high"
    assert _flag([_lab("Ferritin", 450, "ng/mL")], "Ferritin", "M")["flag"] == "high"


def test_passthrough_marker_uses_the_sex_band():
    # haematocrit 47.3 % is inside a man's 40-50 but above a woman's 36-46
    labs = [_lab("Hematocrit", 47.3, "%")]
    assert _flag(labs, "Hemat", "M")["flag"] not in ("high", "suboptimal")
    assert _flag(labs, "Hemat", "F")["flag"] in ("high", "suboptimal")


def test_creatinine_and_ferritin_carry_both_bands():
    for slug in ("creatinine", "ferritin"):
        t = yaml.safe_load((DATA / "lab_tests" / f"{slug}.yaml").read_text())
        assert set(t["ranges_by_sex"]) == {"male", "female"}, slug
    c = yaml.safe_load((DATA / "lab_tests" / "creatinine.yaml").read_text())["ranges_by_sex"]
    assert (c["male"]["conventional_low"], c["male"]["conventional_high"]) == (0.74, 1.35)
    assert (c["female"]["conventional_low"], c["female"]["conventional_high"]) == (0.59, 1.04)


def test_palak_moong_dal_is_merged_into_palak_dal():
    # 8 Dec 2026: once fixed, the two had one ingredient list; coach: merge them.
    assert not (DATA / "_recipes" / "palak-moong-dal.yaml").exists()
    r = yaml.safe_load((DATA / "_recipes" / "palak-dal.yaml").read_text())
    assert "Palak moong dal" in r["aliases"]
    items = " ".join(str(i.get("item")) for i in r["ingredients"])
    assert "palak" in items and "moong dal" in items


def test_uric_acid_for_a_man_is_not_judged_by_the_womens_cut():
    # 13 Dec 2026: cl-005 (7.0) and cl-911 (6.29) both read "high (women)".
    labs = [_lab("Uric Acid", 6.29, "mg/dL")]
    man = _flag(labs, "Uric acid", "M")
    # Men's functional range approved by the coach 13 Dec 2026: good to 5.6, high above 7.0.
    assert man["flag"] == "suboptimal" and "women" not in man["reference_range"]
    assert _flag([_lab("Uric Acid", 5.4, "mg/dL")], "Uric acid", "M")["flag"] == "optimal"
    assert _flag([_lab("Uric Acid", 7.0, "mg/dL")], "Uric acid", "M")["flag"] == "suboptimal"
    assert _flag(labs, "Uric acid", "F")["flag"] == "high"
    assert _flag(labs, "Uric acid")["flag"] == "high"            # unknown: unchanged
    assert _flag([_lab("Uric Acid", 7.6, "mg/dL")], "Uric acid", "M")["flag"] == "high"


def test_creatinine_is_never_optimal_beside_a_reduced_egfr():
    labs = [_lab("Creatinine - Serum", 1.29, "mg/dL"), _lab("Est. Glomerular Filtration Rate (eGFR)", 65, "mL/min/1.73 m2")]
    man = _flag(labs, "Creatinine", "M")
    assert man["flag"] == "normal" and "65" in man["fm_interpretation"]


def test_a_ratio_the_lab_also_prints_appears_once():
    labs = [
        _lab("Total Cholesterol", 154.8, "mg/dL"), _lab("HDL Cholesterol - Direct", 57.2, "mg/dL"),
        _lab("LDL Cholesterol - Direct", 84, "mg/dL"), _lab("Triglycerides", 82.7, "mg/dL"),
        _lab("TC/HDL Cholesterol Ratio", 2.7, "Ratio", "3-5"), _lab("Trig/HDL Ratio", 1.45, "Ratio", "<3.12"),
        _lab("Albumin - Serum", 4.5, "gm/dL"), _lab("Serum Globulin", 2.2, "gm/dL"),
        _lab("Serum Albumin/Globulin Ratio", 2.05, "Ratio", "0.9-2"),
    ]
    out = compute_ratios(labs, {"sex": "M"})
    for needle in ("tc/hdl", "tg/hdl", "albumin/globulin"):
        hits = [r for r in out if needle in r["marker_name"].lower()]
        assert len(hits) == 1 and hits[0]["flag"] == "optimal", (needle, hits)


def test_lead_and_cadmium_use_the_approved_ranges_not_the_labs():
    # 13 Dec 2026: lead 59 read "normal" against the lab's <150.
    def f(name, v, unit="µg/L"): return _flag([_lab(name, v, unit)], name, "M")["flag"]
    assert f("Lead (blood)", 59.2) == "suboptimal" and f("Lead (blood)", 16.6) == "optimal"
    assert f("Cadmium (blood)", 0.24) == "optimal" and f("Cadmium (blood)", 0.45) == "suboptimal"
    assert f("Cadmium (blood)", 0.9) == "high"
    assert f("Lead (blood)", 5.9, "µg/dL") == "suboptimal"      # 59 µg/L, not 5.9


def test_a_yes_no_antibody_is_never_optimal():
    assert _flag([_lab("Anti-TPO", 1.3, "IU/mL")], "TPO antibodies", "M")["flag"] == "normal"


def test_a_loose_name_pattern_does_not_swallow_another_result():
    # 13 Dec 2026: TRAb was claimed by the TSH pattern, MPV/PDW/PCT by "platelet"
    # (so October's values stayed on the page) and plain DHEA by DHEA-S.
    labs = [_lab("TSH Receptor Antibodies (TRAb)", 0.98, "IU/L"), _lab("TSH - Ultrasensitive", 9.9, "µIU/mL"),
            _lab("Mean Platelet Volume (MPV)", 11, "fL"), _lab("Platelet Count", 165, "X 10³/µL"),
            _lab("DHEA (Dehydroepiandrosterone)", 179.34, "ng/dL"), _lab("DHEA-S", 58, "µg/dL")]
    assert _flag(labs, "TSH", "M")["value"] == 9.9
    assert _flag(labs, "TSH Receptor Antibodies (TRAb)", "M")["value"] == 0.98
    assert _flag(labs, "MPV", "M")["value"] == 11 and _flag(labs, "Platelets", "M")["value"] == 165
    assert _flag(labs, "DHEA-S", "M")["value"] == 58
    assert _flag(labs, "DHEA (Dehydroepiandrosterone)", "M")["value"] == 179.3


def test_manganese_and_cobalt_use_the_approved_tops():
    # Approved by the coach 13 Dec 2026: top of usual, not the lab's 20 and 1.5.
    def f(name, v): return _flag([_lab(name, v, "µg/L")], name, "M")["flag"]
    assert f("Manganese (blood)", 18.9) == "suboptimal" and f("Manganese (blood)", 8.5) == "optimal"
    assert f("Cobalt (blood)", 0.9) == "suboptimal" and f("Cobalt (blood)", 0.47) == "optimal"
    assert f("Manganese (blood)", 22) == "high" and f("Cobalt (blood)", 1.8) == "high"
