"""A man's sex hormones are read as a man's (12 Dec 2026, cl-005).

His prolactin of 28.3 (men 4-15) read "normal ... can suppress ovulation", and
his FSH of 12.9 read "menopause transition". Women, and clients whose sex is
unknown, keep the cycle-dependent neutral reading. Total T3 printed in ng/mL
(0.98) also read "Low" against a 70 ng/dL floor.
"""
from __future__ import annotations

import re

from fmdb.assess.lab_ratios import compute_ratios


def _lab(name, value, unit="", rng=""):
    return {"test_name": name, "value": str(value), "unit": unit, "reference_range": rng, "date_drawn": "2026-12-12"}


def _read(labs, sex=None):
    return {m["marker_name"]: m for m in compute_ratios(labs, {"sex": sex} if sex else None)}


PANEL = [
    _lab("LH/FSH Ratio", 0.41, "Ratio", "0.7-1.5"),   # printed first: must not be read as LH or FSH
    _lab("Prolactin", 28.3, "ng/mL", "4.04-15.2"),
    _lab("LH", 5.31, "mIU/mL", "1.7-8.6"),
    _lab("FSH", 12.9, "mIU/mL", "1.5-12.4"),
    _lab("Free Testosterone", 6.41, "pg/mL", "1.00-28.28"),
    _lab("Testosterone (Total)", 204.17, "ng/dL"),
    _lab("Estradiol", 22, "pg/mL"),
    _lab("DHEA-S", 390.5, "µg/dL", "80-560"),
    _lab("SHBG", 26.9, "nmol/L", "10-57"),
]
FEMALE_WORDS = re.compile(r"ovulat|ovarian|menopaus|cycle|pcos|follicular|luteal|pregnan|\bfemale|\bwomen", re.I)


def test_a_mans_hormones_are_judged_against_mens_ranges():
    m = _read(PANEL, "M")
    assert m["Prolactin"]["flag"] == "high" and "TSH" in m["Prolactin"]["fm_interpretation"]
    assert m["Follicle Stimulating Hormone (FSH)"]["value"] == 12.9
    assert m["Follicle Stimulating Hormone (FSH)"]["flag"] == "high"
    assert m["Luteinising Hormone (LH)"]["value"] == 5.31
    assert m["Luteinising Hormone (LH)"]["flag"] == "normal"
    assert m["Free Testosterone"]["flag"] == "normal"
    assert m["DHEA-S"]["flag"] == "normal"
    assert m["Testosterone (total)"]["flag"] == "low"     # no printed range: catalogue men's band
    assert m["Estradiol (E2)"]["flag"] == "normal"        # no range anywhere: neutral, not guessed


def test_no_womens_wording_or_pcos_ratio_for_a_man():
    m = _read(PANEL, "M")
    assert not [n for n in m if "ratio" in n.lower() and "LH" in n]
    for name in ("Prolactin", "Follicle Stimulating Hormone (FSH)", "Luteinising Hormone (LH)",
                 "Free Testosterone", "Testosterone (total)", "Estradiol (E2)", "DHEA-S"):
        row = m[name]
        assert row["panel"] == "Hormones — Male", name
        assert not FEMALE_WORDS.search(row["fm_interpretation"] + row["reference_range"]), name


def test_catalogue_band_is_used_when_the_report_prints_none():
    for name, value in (("Prolactin", 18), ("LH", 9.5), ("FSH", 14)):
        flags = [r["flag"] for r in compute_ratios([_lab(name, value)], {"sex": "M"})]
        assert flags == ["high"], name


def test_a_different_unit_is_never_held_against_the_catalogue_band():
    m = _read([_lab("Testosterone, Total", 15.2, "nmol/L")], "M")["Testosterone (total)"]
    assert m["flag"] == "normal" and m["unit"] == "nmol/L"


def test_women_and_unknown_sex_keep_the_cycle_reading():
    for sex in ("F", None):
        m = _read(PANEL, sex)
        assert m["Prolactin"]["flag"] == "normal" and "ovulation" in m["Prolactin"]["fm_interpretation"]
        assert m["Luteinising Hormone (LH)"]["value"] == 5.31
        assert m["LH/FSH ratio"]["value"] == 0.412


def test_total_t3_in_ng_per_ml_is_converted():
    m = _read([_lab("Triiodothyronine Total (T3)", "0.98", "ng/mL", "0.81-1.81")])["Total T3"]
    assert (m["value"], m["unit"], m["flag"]) == (98.0, "ng/dL", "optimal")
    assert "181" in m["reference_range"]
    assert _read([_lab("Total T3", 60, "ng/dL")])["Total T3"]["flag"] == "low"


def test_a_rebuild_drops_womens_text_already_on_a_mans_record():
    from fmdb.assess.marker_merge import merge_markers
    labs = [_lab("Testosterone (Total)", 204.17, "ng/dL")]
    old = compute_ratios(labs)                     # what his record held: the women's reading
    assert "PCOS" in old[0]["fm_interpretation"]
    merged = merge_markers(old, compute_ratios(labs, {"sex": "M"}))
    assert len(merged) == 1 and merged[0]["flag"] == "low"
    assert not FEMALE_WORDS.search(merged[0]["fm_interpretation"])
    # text written since, on the men's panel, still survives
    merged[0]["fm_interpretation"] = "coach's note"
    again = merge_markers(merged, compute_ratios(labs, {"sex": "M"}))
    assert again[0]["fm_interpretation"] == "coach's note"
