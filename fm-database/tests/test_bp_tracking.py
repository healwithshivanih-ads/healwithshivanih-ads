"""Blood-pressure tracking, the Python halves: the switch reaches Fly and loads;
readings written on Fly reach the Mac and are never lost; the day's figure on
the record is the average, not whichever reading synced first."""

import importlib.util
import json
from pathlib import Path

import yaml

from fmdb.plan.models import Client

_STAGING = Path(__file__).resolve().parents[2] / "fm-database-web" / "scripts" / "app-staging-action.py"
_ASK = {"id": "bpt-1", "start": "2026-12-13", "days": 7, "status": "active"}


def _mod():
    spec = importlib.util.spec_from_file_location("app_staging_action", _STAGING)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _line(i, slot, sys, dia, ts):
    return json.dumps({"id": i, "date": "2026-12-13", "time": "07:00", "slot": slot, "sys": sys, "dia": dia, "ts": ts})


def _setup(tmp_path, snaps):
    fly, mac = tmp_path / "fly", tmp_path / "mac"
    fly.mkdir()
    mac.mkdir()
    (mac / "client.yaml").write_text(yaml.safe_dump({"client_id": "cl-1", "health_snapshots": snaps}))
    return fly, mac


def _snap(mac):
    return yaml.safe_load((mac / "client.yaml").read_text())["health_snapshots"][0]["measurements"]


def test_switch_is_staged_and_loads():
    assert "bp_tracking" in _mod()._APP_CLIENT_KEYS
    c = Client(client_id="cl-1", intake_date="2026-10-01", sex="M", created_at="2026-10-01T00:00:00Z",
               updated_at="2026-10-01T00:00:00Z", updated_by="t", bp_tracking=_ASK)
    assert c.bp_tracking.days == 7


def test_day_figure_is_the_average_and_a_second_pass_changes_nothing(tmp_path):
    mod = _mod()
    fly, mac = _setup(tmp_path, [{"date": "2026-12-13", "source": "client_app", "measurements": {"weight_kg": 70.0, "bp_systolic": 140.0, "bp_diastolic": 90.0}}])
    (fly / "_bp.fly.jsonl").write_text(_line("a", "am", 140, 90, "1") + "\n" + _line("b", "pm", 120, 80, "2") + "\n")
    assert mod._mirror_bp(yaml, fly, mac) == 1
    assert _snap(mac) == {"weight_kg": 70.0, "bp_systolic": 130.0, "bp_diastolic": 85.0}
    assert mod._mirror_bp(yaml, fly, mac) == 0


def test_corrected_reading_counts_once(tmp_path):
    fly, mac = _setup(tmp_path, [{"date": "2026-12-13", "source": "client_app", "measurements": {"bp_systolic": 182.0, "bp_diastolic": 80.0}}])
    (fly / "_bp.fly.jsonl").write_text(_line("a", "am", 182, 80, "1") + "\n" + _line("a", "am", 128, 80, "2") + "\n")
    _mod()._mirror_bp(yaml, fly, mac)
    assert _snap(mac)["bp_systolic"] == 128.0


def test_a_lab_snapshot_is_left_alone(tmp_path):
    fly, mac = _setup(tmp_path, [{"date": "2026-12-13", "source": "thyrocare", "measurements": {"bp_systolic": 118.0}}])
    (fly / "_bp.fly.jsonl").write_text(_line("a", "am", 140, 90, "1") + "\n")
    _mod()._mirror_bp(yaml, fly, mac)
    assert _snap(mac) == {"bp_systolic": 118.0}


def test_a_wiped_fly_file_never_loses_history(tmp_path):
    mod = _mod()
    fly, mac = _setup(tmp_path, [])
    (mac / "_bp.fly.jsonl").write_text(_line("a", "am", 140, 90, "1") + "\n")
    mod._mirror_bp(yaml, fly, mac)
    assert "140" in (fly / "_bp.fly.jsonl").read_text()
    (fly / "_bp.fly.jsonl").write_text(_line("b", "pm", 120, 80, "2") + "\n")
    mod._mirror_bp(yaml, fly, mac)
    assert len((mac / "_bp.fly.jsonl").read_text().splitlines()) == 2
