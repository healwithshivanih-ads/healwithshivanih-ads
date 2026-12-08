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
