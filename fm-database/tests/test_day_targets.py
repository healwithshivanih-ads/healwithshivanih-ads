"""The daily nutrient targets (fm-database-web/scripts/day_targets.py) against
the coach-confirmed table in docs/client-app-redesign/BUILD-PLAN.md
"### Confirmed targets" (20 Nov 2026)."""
import sys
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent.parent.parent / "fm-database-web" / "scripts"
sys.path.insert(0, str(_SCRIPTS))

from day_targets import day_targets  # noqa: E402


def base(**over):
    c = {
        "sex": "F",
        "date_of_birth": "1980-01-01",
        "measurements": {"weight_kg": 70, "height_cm": 160},
        "active_conditions": [],
        "current_medications": [],
        "lab_markers": [{"marker_name": "eGFR", "value": 95}],
    }
    c.update(over)
    return c


def test_everyday_client():
    t = day_targets(base())
    assert t["status"] == "ok"
    assert t["kcal"]["maintenance"] > 1500
    # BMI 27.3, so body weight: 1.2-1.5 g/kg of 70
    assert t["protein"] == {"low": 84, "high": 105}
    assert t["fibre"] == 25
    assert t["fat_share"] == [0.2, 0.3]
    assert t["carb_share"] == [0.5, 0.55]  # standard by default


def test_carb_level_defaults_from_the_record():
    assert day_targets(base(active_conditions=["PCOS"]))["carb_share"] == [0.45, 0.45]
    assert day_targets(base(active_conditions=["PCOS"], carb_level="standard"))["carb_share"] == [0.5, 0.55]


def test_carb_levels_the_coach_sets():
    assert day_targets(base(carb_level="standard"))["carb_share"] == [0.5, 0.55]
    g = day_targets(base(carb_level="glycaemic"))
    assert g["carb_share"] == [0.45, 0.45]
    assert g["fat_share"][1] == 0.35  # open ruling 1 default
    assert day_targets(base(carb_level=0.40))["carb_share"] == [0.4, 0.4]


def test_weight_loss_keeps_the_usual_band_and_uses_phases():
    t = day_targets(base(weight_loss={"enabled": True, "pace": "moderate", "activity_level": "sedentary"}))
    assert t["protein"] == {"low": 84, "high": 105}
    assert set(t["kcal"]["phases"]) == {"wk1_2", "wk3_4", "wk5_8", "wk9_10", "wk11_12"}
    assert min(t["kcal"]["phases"].values()) >= 1200


def test_adjusted_weight_at_bmi_30():
    t = day_targets(base(measurements={"weight_kg": 100, "height_cm": 160}))
    assert t["protein"]["low"] < 1.2 * 100


def test_no_automatic_targets():
    for over in (
        {"pregnancy_status": "pregnant"},
        {"active_conditions": ["Type 1 diabetes"]},
        {"active_conditions": ["Cirrhosis"]},
        {"medical_history": ["Anorexia nervosa (2015)"]},
        {"lab_markers": [{"marker_name": "eGFR", "value": 25}]},
        {"measurements": {"weight_kg": 45, "height_cm": 165}},
    ):
        assert day_targets(base(**over))["status"] == "none", over
    assert day_targets(base(active_conditions=["Cirrhosis"]))["client_line"] == "Do not cut protein or skip meals."


def test_kidney():
    t = day_targets(base(lab_markers=[{"marker_name": "eGFR", "value": 50}]))
    assert t["protein"] == {"low": 56, "high": 56}  # low target, no reason given
    assert t["protein_note"] is None
    assert t["menu_protein_g"] == 56
    # one high creatinine, no diagnosis: the usual band plus a doctor line
    t = day_targets(base(lab_markers=[{"marker_name": "eGFR", "value": 80}, {"marker_name": "Creatinine", "value": 1.4}]))
    assert t["protein"] and t["protein_note"] == "Check this kidney result with your doctor."
    # kidney disease: no deficit
    t = day_targets(base(active_conditions=["CKD stage 3"], weight_loss={"enabled": True}))
    assert "maintenance" in t["kcal"]


def test_gout_gets_a_low_band_with_no_reason():
    t = day_targets(base(active_conditions=["Gout"]))
    assert t["protein"] == {"low": 56, "high": 70} and t["protein_note"] is None


def test_fibre_exclusions():
    assert day_targets(base(active_conditions=["Ulcerative colitis"]))["fibre"] == 15
    assert day_targets(base(active_conditions=["SIBO"]))["fibre"] == 15
    assert day_targets(base(active_conditions=["SIBO"], fibre_g=15))["fibre"] == 15
    assert day_targets(base(active_conditions=["IBS"]))["fibre"] == 25
    # "ulcer" must not be read as ulcerative colitis, nor the reverse
    assert day_targets(base(active_conditions=["Peptic ulcer"]))["fibre"] == 25


def test_medicines():
    wl = {"enabled": True, "pace": "moderate"}
    assert "maintenance" in day_targets(base(current_medications=["Glimepiride 1 mg"], weight_loss=wl))["kcal"]
    assert "maintenance" in day_targets(base(current_medications=["Ozempic 0.5 mg weekly"], weight_loss=wl))["kcal"]
    t = day_targets(base(current_medications=["Jardiance 10"], carb_level=0.40))
    assert t["carb_share"][0] >= 0.45


def test_over_65():
    # below BMI 30: no deficit; the usual band, never raised
    t = day_targets(base(date_of_birth="1950-01-01", weight_loss={"enabled": True}))
    assert "maintenance" in t["kcal"]
    assert t["protein"] == {"low": 84, "high": 105}
    # BMI 30+: a deficit at slow pace
    t = day_targets(base(date_of_birth="1950-01-01", measurements={"weight_kg": 90, "height_cm": 160}, weight_loss={"enabled": True, "pace": "fast"}))
    assert "phases" in t["kcal"] and "over 65: slow pace" in t["notes"]
    # a high-protein plan is not raised over 65
    t = day_targets(base(date_of_birth="1950-01-01"), pattern="High-protein Mediterranean")
    assert t["protein"] == {"low": 84, "high": 105}


def test_protein_follows_the_plan_diet_line():
    assert day_targets(base(), pattern="Moderate-protein, low-refined-carb")["protein"] == {"low": 70, "high": 84}
    assert day_targets(base(), pattern="High protein, low GI")["protein"] == {"low": 112, "high": 140}
    t = day_targets(base(), pattern="Low-protein, renal-friendly")
    assert t["protein"] == {"low": 56, "high": 56} and t["menu_protein_g"] == 56
    assert day_targets(base(), pattern="Anti-inflammatory, whole foods")["protein"] == {"low": 84, "high": 105}


def test_no_kidney_test():
    # no test, no risk: the usual band
    assert day_targets(base(lab_markers=[]))["protein"] == {"low": 84, "high": 105}
    # no test, diabetes or high blood pressure: held at 1.0-1.2 until tested
    t = day_targets(base(lab_markers=[], active_conditions=["Hypertension"]))
    assert t["protein"] == {"low": 70, "high": 84}
    assert any("order a kidney test" in n for n in t["notes"])
    # a high-protein plan with no kidney test stays at the usual band
    assert day_targets(base(lab_markers=[]), pattern="High-protein")["protein"] == {"low": 84, "high": 105}


def test_high_flagged_creatinine_or_uric_acid_holds_protein_moderate():
    # cl-911, 8 Dec 2026: creatinine 1.29 and uric acid flagged high, eGFR 65,
    # no diagnosis — he got the full 1.2-1.5 g/kg.
    for marker in ({"marker_name": "Creatinine", "value": 1.29, "flag": "high"},
                   {"marker_name": "Uric Acid", "value": 7.6, "flag": "high"}):
        t = day_targets(base(lab_markers=[{"marker_name": "eGFR", "value": 65}, marker]))
        assert t["protein"] == {"low": 70, "high": 84}, marker   # 1.0-1.2 g/kg of 70 kg
    # not flagged high → the usual band
    t = day_targets(base(lab_markers=[{"marker_name": "eGFR", "value": 95}, {"marker_name": "Uric Acid", "value": 5, "flag": "normal"}]))
    assert t["protein"] == {"low": 84, "high": 105}
    # a urine creatinine is not the blood marker
    t = day_targets(base(lab_markers=[{"marker_name": "eGFR", "value": 95}, {"marker_name": "Urine creatinine", "value": 200, "flag": "high"}]))
    assert t["protein"] == {"low": 84, "high": 105}
