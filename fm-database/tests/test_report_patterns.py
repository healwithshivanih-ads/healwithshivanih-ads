"""scripts/report-patterns.py: the "patterns so far" note. Made-up records only."""
import importlib.util
from datetime import date
from pathlib import Path

import yaml

WEB = Path(__file__).resolve().parents[2] / "fm-database-web"


def _tool(tmp_path, monkeypatch):
    monkeypatch.setenv("FMDB_PLANS_DIR", str(tmp_path))
    spec = importlib.util.spec_from_file_location("report_patterns", WEB / "scripts" / "report-patterns.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _rec(root, cid, *, sex="M", conditions=(), labs=(), bp=None, bucket="clients"):
    d = root / bucket / cid
    d.mkdir(parents=True)
    doc = {"client_id": cid, "display_name": f"Person {cid}", "sex": sex, "active_conditions": list(conditions),
           "health_snapshots": [{"date": "2026-12-01", "lab_values": [{"test_name": n, "value": v} for n, v in labs]}]}
    if bp:
        doc["bp_systolic"], doc["bp_diastolic"] = bp
    (d / "client.yaml").write_text(yaml.safe_dump(doc))


def test_counts_by_condition_and_flags_only_a_clear_difference(tmp_path, monkeypatch):
    t = _tool(tmp_path, monkeypatch)
    for i in range(3):
        _rec(tmp_path, f"cl-10{i}", conditions=["Hypertension"], labs=[("HDL CHOLESTEROL - DIRECT", "33"), ("HbA1c", "5.4")])
    for i in range(4):
        _rec(tmp_path, f"cl-20{i}", labs=[("HDL CHOLESTEROL - DIRECT", "55"), ("LDL CHOLESTEROL - DIRECT", "90")], bucket="prospects")
    _rec(tmp_path, "cl-900", conditions=["Hypertension"], labs=[("HDL", "20")])  # the test client never counts
    text = t.note(t.load_people(tmp_path), date(2026, 12, 17))
    assert "From 7 records" in text
    assert "## High blood pressure: 3 with it, 4 without" in text
    assert "| HDL under 40 | 3 of 3 | 0 of 4 |" in text
    assert "- HDL under 40: 3 of 3 with high blood pressure, 0 of 4 without." in text
    assert "LDL" not in text.split("## High blood pressure")[1].split("Stands out")[0].split("| HDL")[0]


def test_never_names_anyone_and_writes_the_note(tmp_path, monkeypatch, capsys):
    t = _tool(tmp_path, monkeypatch)
    _rec(tmp_path, "cl-101", conditions=["Type 2 diabetes"], labs=[("HbA1c", "7.1")])
    assert t.main([]) == 0
    text = (tmp_path / "_insights" / "report-patterns.md").read_text()
    assert "cl-101" not in text and "Person" not in text


def test_a_result_that_defines_the_condition_is_not_a_pattern(tmp_path, monkeypatch):
    t = _tool(tmp_path, monkeypatch)
    for i in range(3):
        _rec(tmp_path, f"cl-10{i}", conditions=["Type 2 diabetes"], labs=[("HbA1c", "7.0")])
        _rec(tmp_path, f"cl-20{i}", labs=[("HbA1c", "5.2")])
    text = t.note(t.load_people(tmp_path), date(2026, 12, 17))
    assert "| HbA1c 5.7 or over | 3 of 3 | 0 of 3 |" in text
    assert "HbA1c 5.7 or over: 3 of 3 with diabetes" not in text


def test_a_high_reading_counts_as_high_blood_pressure(tmp_path, monkeypatch):
    t = _tool(tmp_path, monkeypatch)
    _rec(tmp_path, "cl-101", labs=[("HDL", "50")], bp=(150, 95))
    assert "hypertension" in t.load_people(tmp_path)[0]["concepts"]
