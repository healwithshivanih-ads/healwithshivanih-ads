"""The launch-check sandbox lays a real plan onto SYNTHETIC profiles.

The template client's identity, contact details and own words must never reach
the sandbox: these tests build one from a fake template that carries every
kind of PHI and assert none of it survives. Offline, $0.
"""
from __future__ import annotations

import yaml
import pytest

from fmdb.plan import launch_sandbox as sb

PROFILE = {"id": "cl-t09", "risk": "high", "moment": "launch", "summary": "Synthetic test woman.",
           "client": {"display_name": "Test Nine", "sex": "F", "pregnancy_status": "pregnant",
                      "active_conditions": ["Pregnancy"], "current_medications": ["Levothyroxine 50 mcg"]},
           "labs": {"TSH": {"value": 3.1, "flag": "high"}, "Brand new marker": {"value": 1}},
           "plan": {"is_maintenance": False}}


@pytest.fixture
def template(tmp_path):
    root = tmp_path / "real"
    cdir = root / "clients" / "cl-501"
    (cdir / "orders").mkdir(parents=True)
    (cdir / "meal-plans").mkdir()
    (root / "published").mkdir()
    client = {"client_id": "cl-501", "display_name": "Ramesh Kulkarni", "mobile_number": "+919800000001",
              "email": "ramesh@example.com", "notes": "Ramesh works nights.", "goals": ["Ramesh wants sleep"],
              "current_medications": ["Amlodipine"], "active_conditions": ["High blood pressure"],
              "app_token": "realtoken" * 4, "intake_insights": {"root_cause": {"label": "Ramesh's night shifts"}},
              "lab_markers": [{"marker_name": "TSH", "value": 1.2, "flag": "optimal"}], "sex": "M"}
    (cdir / "client.yaml").write_text(yaml.safe_dump(client))
    (cdir / "orders" / "lab001.yaml").write_text(yaml.safe_dump(
        {"client_id": "cl-501", "logistics": {"full_name": "Ramesh K", "phone": "+919800000001",
                                             "address": "12 Real Road"}, "razorpay_payment_id": "pay_real"}))
    (cdir / "meal-plans" / "ramesh-plan-1-cl-501-grocery.yaml").write_text("items: [Dal]\nfor: Ramesh\n")
    (cdir / "meal-plans" / "_send_log.yaml").write_text("sent_to: ramesh@example.com\n")
    plan = {"slug": "ramesh-plan-1-cl-501", "client_id": "cl-501", "status": "published",
            "status_history": [{"note": "Ramesh's zinc changed"}], "notes_for_coach": "Ramesh is anxious",
            "baseline_snapshot": {"weight": 80}, "letter_token": "real-letter"}
    (root / "published" / "ramesh-plan-1-cl-501-v1.yaml").write_text(yaml.safe_dump(plan))
    (root / "supplement_links.yaml").write_text("links: []\n")
    (root / "_pending_sends.yaml").write_text("- to: ramesh@example.com\n")
    return root


def _all_text(path):
    return "\n".join(p.read_text() for p in path.rglob("*") if p.is_file())


def test_no_phi_survives(template, tmp_path):
    out = tmp_path / "sandbox"
    sb.build(template, "cl-501", out, profiles=[PROFILE])
    text = _all_text(out).lower()
    for leak in ("ramesh", "kulkarni", "9800000001", "example.com", "real road", "pay_real",
                 "realtoken", "real-letter", "amlodipine", "works nights", "anxious"):
        assert leak not in text, leak
    assert not (out / "_pending_sends.yaml").exists()
    assert not (out / "clients" / "cl-t09" / "meal-plans" / "_send_log.yaml").exists()


def test_profile_applied_and_valid(template, tmp_path):
    out = tmp_path / "sandbox"
    made = sb.build(template, "cl-501", out, profiles=[PROFILE])
    c = yaml.safe_load((out / "clients" / "cl-t09" / "client.yaml").read_text())
    assert c["display_name"] == "Test Nine" and c["pregnancy_status"] == "pregnant"
    assert c["current_medications"] == ["Levothyroxine 50 mcg"]
    labs = {m["marker_name"]: m for m in c["lab_markers"]}
    assert labs["TSH"]["value"] == 3.1 and labs["Brand new marker"]["value"] == 1
    assert c["app_token"] == made[0]["app_token"] and len(c["app_token"]) == 32
    plan = yaml.safe_load(next((out / "published").glob("*.yaml")).read_text())
    assert plan["client_id"] == "cl-t09" and plan["slug"] == made[0]["plan_slug"]
    assert (out / "supplement_links.yaml").exists()


def test_refuses_to_build_inside_the_real_root(template):
    with pytest.raises(ValueError):
        sb.build(template, "cl-501", template, profiles=[PROFILE])


def test_shipped_profiles_are_synthetic_and_valid_ids():
    profiles = yaml.safe_load(sb.PROFILES_FILE.read_text())["profiles"]
    assert len(profiles) >= 5
    for p in profiles:
        assert p["id"].startswith("cl-t") and p["id"] == p["id"].lower()
        assert p["client"]["display_name"].startswith("Test ")
        assert p["risk"] in ("low", "moderate", "high", "critical")
        assert not p["client"].get("mobile_number") and not p["client"].get("email")
