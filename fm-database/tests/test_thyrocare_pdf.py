"""The Thyrocare report reader (fmdb/assess/thyrocare_pdf.py), on a made-up report laid out as `pdftotext -layout`
prints the real one. A real report (kept on the Mac only, never in the repo) was checked on 15 Dec 2026: built from
the parsed PDF, the body age report gave the same body age and the same level on every row as the typed-in results."""
from pathlib import Path

import pytest

from fmdb.assess.thyrocare_pdf import parse, read

HEAD = """Report Status :   Complete Report
Patient Name           : ASHA TESTPERSON(52Y/F)                         Sample Collected on (SCT) : 14 Dec 2026 07:39
"""
SUMMARY = """Tests Outside Reference Range
CARDIAC RISK MARKERS
HIGH SENSITIVITY C-REACTIVE PROTEIN (HS-CRP)                                5.8                              mg/L                    <3
"""
TABLE = """      TEST NAME                                                    TECHNOLOGY                      VALUE           UNITS           Bio. Ref. Interval.
      TOTAL CHOLESTEROL                                            PHOTOMETRY                      167            mg/dL           < 200
      BUN / Sr.CREATININE RATIO                                    CALCULATED                      11.37          Ratio           9:1-23:1
      Please correlate with clinical conditions.
       TOTAL CHOLESTEROL                (mg/dl)      HDL         (mg/dl)
       DESIRABLE                        <200         LOW         <40
"""
BLOCKS = """      TEST NAME                                                     TECHNOLOGY                        VALUE            UNITS
      TOTAL IRON BINDING CAPACITY (TIBC)                            PHOTOMETRY                        332             µg/dL
      Bio. Ref. Interval. :
      Male: 225 - 535 µg/dl  Female: 215 - 535 µg/dl
      Method :     Spectrophotometric Assay
      HIGH SENSITIVITY C-REACTIVE PROTEIN (HS-CRP)                  C.L.I.A                           5.8             mg/L
      Bio. Ref. Interval. :
      <1 : Low Risk
      HbA1c                                                      H.P.L.C                           5.5             %
      Bio. Ref. Interval. :
      As per ADA Guidelines                                                Guidance For Known Diabetics
      Below 5.7% : Normal                                                  Below 6.5% : Good Control
      Method :     Fully Automated H.P.L.C method
      25-OH VITAMIN D (TOTAL)                                            E.C.L.I.A                         41.5           ng/mL
      Bio. Ref. Interval. :-
       Deficiency : <=20 ng/ml || Insufficiency : 21-29 ng/ml
       Sufficiency : >= 30 ng/ml || Toxicity : >100 ng/ml
       Clinical Significance:
      DEHYDROEPIANDROSTERONE                                      LC-MS/MS                         179.34          ng/dL
      Bio. Ref. Interval. :
      Age (Years) Males              Females
       6-9          13-187           18-189
      Adult        180-1250         130-980
      Method :      LIQUID CHROMATOGRAPHY TANDEM MASS SPECTROMETRY
"""
URINE = """       TEST NAME                                     METHODOLOGY              VALUE                                  UNITS            Bio. Ref. Interval.
      Complete Urinogram
       PH                                             pH indicator             5.5                                   -                5-8
       URINARY PROTEIN                                PEI                      ABSENT                                mg/dL            Absent
"""


def labs(text=None):
    r = parse(text or "\f".join([HEAD + SUMMARY, HEAD + TABLE, HEAD + BLOCKS, HEAD + URINE]))
    return r, {l["test_name"]: l for l in r["labs"]}


def test_person_and_completeness():
    r, _ = labs()
    assert (r["name"], r["age"], r["sex"], r["collected"], r["complete"]) == ("ASHA TESTPERSON", 52, "F", "2026-12-14", True)
    assert parse(HEAD.replace("Complete Report", "Partial Report") + TABLE)["complete"] is False


def test_table_rows_and_no_explanation_rows():
    _, by = labs()
    assert by["TOTAL CHOLESTEROL"]["value"] == "167" and by["TOTAL CHOLESTEROL"]["reference_range"] == "<200"
    assert by["BUN / Sr.CREATININE RATIO"]["reference_range"] == "9-23"
    assert "DESIRABLE" not in by  # the laboratory's explanation table is not a result


def test_block_ranges_follow_sex_bands_and_age():
    _, by = labs()
    assert by["TOTAL IRON BINDING CAPACITY (TIBC)"]["reference_range"] == "215-535"  # her range, not the men's
    assert by["HbA1c"]["reference_range"] == "<5.7"
    assert by["25-OH VITAMIN D (TOTAL)"]["reference_range"] == "30-100"
    assert by["DEHYDROEPIANDROSTERONE"]["reference_range"] == "130-980"  # adult, women's column


def test_flagged_range_wins_and_summary_not_doubled():
    r, by = labs()
    assert by["HIGH SENSITIVITY C-REACTIVE PROTEIN (HS-CRP)"]["reference_range"] == "<3"
    assert sum(l["test_name"].startswith("HIGH SENSITIVITY") for l in r["labs"]) == 1


def test_urine_rows_are_marked_urine():
    _, by = labs()
    assert by["PH"]["specimen"] == "urine" and by["URINARY PROTEIN"]["value"] == "ABSENT"


REAL = Path.home() / "fm-plans/clients/cl-005/files/2026-12-12-Thyrocare-VL64640E-full.pdf"


@pytest.mark.skipif(not REAL.exists(), reason="the real report is on the coach's Mac only")
def test_real_report_reads_whole():
    r = read(REAL)
    assert r["complete"] and r["sex"] == "M" and len(r["labs"]) > 140
