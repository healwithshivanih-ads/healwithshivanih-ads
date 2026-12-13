"""Case checks and the mood check: they fire on the right record, ask once, and
the self-harm answer is never quiet."""

import datetime as dt
import importlib.util
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from fmdb.assess import phq9
from fmdb.assess.case_checks import case_checks, load_checks, save_answer, why_fires
from fmdb.plan.models import Client

REPO = Path(__file__).resolve().parents[2]
WEB = REPO / "fm-database-web"
CLI = WEB / "scripts" / "case-checks.py"
TODAY = dt.date(2026, 12, 13)


def _m(name, value, flag):
    return {"marker_name": name, "value": value, "flag": flag, "unit": "u"}


def _fires(client):
    return [c["id"] for c in load_checks() if why_fires(c, client)]


def test_the_file_is_well_formed():
    ids = [c["id"] for c in load_checks()]
    assert len(ids) == len(set(ids))
    for c in load_checks():
        assert c["title"] and c["next"] and c["urgent"] and 1 <= len(c["ask"]) <= 5
        assert set(c["when"]) <= {"markers", "above", "below", "terms", "terms_anywhere"}


def test_every_marker_named_is_one_the_catalogue_prints():
    src = "".join(p.read_text() for p in (REPO / "fm-database" / "fmdb" / "assess").glob("*.py") if p.name != "case_checks.py")
    src += "".join(p.read_text() for p in (REPO / "fm-database" / "data" / "lab_tests").glob("*.yaml"))
    for c in load_checks():
        for k in ("markers", "above", "below"):
            for name in (c["when"].get(k) or {}):
                assert name in src, f"{c['id']}: no marker is called {name!r}"


def test_right_record_right_check():
    low_t = [_m("Testosterone (total)", 236, "low")]
    assert _fires({"sex": "M", "lab_markers": low_t}) == ["low-testosterone"]
    assert _fires({"sex": "F", "lab_markers": low_t}) == []
    assert _fires({"lab_markers": [_m("DHEA-S", 58.0, "normal")]}) == ["low-adrenal-hormones"]
    assert _fires({"lab_markers": [_m("Absolute Eosinophil Count", 340.0, "normal")]}) == []
    assert _fires({"active_conditions": ["High blood pressure"]}) == ["raised-blood-pressure"]
    assert _fires({}) == []


def test_a_denied_or_explained_word_does_not_fire():
    assert _fires({"notes": "Denies low mood. No low mood."}) == []
    assert _fires({"active_conditions": ["Hypothyroidism — can cause depression"]}) == []
    assert _fires({"notes": "Mood generally low and melancholy."}) == ["low-mood"]


def test_an_answer_is_asked_once_and_again_when_old(tmp_path):
    c = {"sex": "M", "active_conditions": ["Hypertension"]}
    key = "raised-blood-pressure.snoring"
    asks = lambda day: [q["key"] for q in case_checks(c, tmp_path, day)[0]["open"]]  # noqa: E731
    assert key in asks(TODAY)
    save_answer(tmp_path, key, "Snores loudly", TODAY)
    assert key not in asks(TODAY)
    assert case_checks(c, tmp_path, TODAY)[0]["known"][0]["answer"] == "Snores loudly"
    assert key in asks(TODAY + dt.timedelta(days=200))
    with pytest.raises(ValueError):
        save_answer(tmp_path, "raised-blood-pressure.nonsense", "x", TODAY)


def test_pregnancy_is_not_asked_of_a_man(tmp_path):
    c = {"lab_markers": [_m("TSH", 9.9, "high")]}
    man, woman = (str(case_checks({**c, "sex": s}, tmp_path, TODAY)) for s in "MF")
    assert "regnan" not in man and "regnan" in woman and "women only" not in woman


def test_phq9_wording_is_the_same_on_both_sides():
    ts = (WEB / "src/lib/fmdb/questionnaires.ts").read_text()
    for line in (phq9.STEM, phq9.DIFFICULTY_Q, *phq9.ITEMS, *phq9.OPTIONS, *phq9.DIFFICULTY):
        assert f'"{line}"' in ts
    bands = re.findall(r'\{ min: (\d+), label: "([^"]+)", action: "([^"]+)" \}', ts)
    assert [(int(a), b, c) for a, b, c in bands] == sorted(phq9.BANDS)


def _run(root, *args):
    return subprocess.run([sys.executable, str(CLI), *args], capture_output=True, text=True, env={**os.environ, "FMDB_PLANS_DIR": str(root)})


@pytest.fixture
def person(tmp_path):
    d = tmp_path / "clients" / "cl-1"
    d.mkdir(parents=True)
    (d / "client.yaml").write_text(yaml.safe_dump({"client_id": "cl-1", "app_token": "t", "app_shell": "v2", "notes": "low mood"}))
    return d


def test_mood_check_from_chat(person):
    root = person.parents[1]
    assert _run(root, "mood", "cl-1", "--ask").returncode == 0
    ask = yaml.safe_load((person / "client.yaml").read_text())["questionnaire_ask"]
    assert _run(root, "mood", "cl-1", "--ask").returncode != 0  # one at a time
    assert _run(root, "mood", "cl-1", "--save", "1,1,1").returncode != 0  # never half-filled
    out = _run(root, "mood", "cl-1", "--save", "2,2,1,1,0,1,1,1,1").stdout
    assert "10 of 27, Moderate" in out and "QUESTION 9 IS ABOVE 0" in out
    r = phq9.load_phq9(person)[0]
    assert r["ask_id"] == ask["id"] and r["crisis"]
    assert _run(root, "mood", "cl-1", "--stop").returncode != 0  # answered, so nothing waits


def test_a_low_total_never_hides_question_nine(person):
    root = person.parents[1]
    out = _run(root, "mood", "cl-1", "--save", "0,0,0,0,0,0,0,0,1").stdout
    assert "1 of 27" in out and "today" in out and "Nothing more" not in out
    assert "Nothing more" not in phq9.load_phq9(person)[0]["action"]


def test_the_client_folder_cannot_be_escaped(person):
    assert _run(person.parents[1], "show", "../clients/cl-1").returncode != 0


def _staging():
    spec = importlib.util.spec_from_file_location("app_staging_action", WEB / "scripts" / "app-staging-action.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_the_ask_reaches_fly_until_it_is_answered(tmp_path):
    mod = _staging()
    ask = {"id": "qa-1", "kind": "phq9", "status": "open", "asked_at": "2026-12-13T05:00:00Z"}
    assert "questionnaire_ask" in mod._APP_CLIENT_KEYS
    c = Client(client_id="cl-1", intake_date="2026-10-01", sex="M", created_at="2026-10-01T00:00:00Z",
               updated_at="2026-10-01T00:00:00Z", updated_by="t", questionnaire_ask=ask)
    assert c.questionnaire_ask.id == "qa-1"
    assert not mod._questionnaire_answered(tmp_path, ask)
    (tmp_path / "_questionnaires.fly.jsonl").write_text("torn\n" + json.dumps({"ask_id": "qa-1"}) + "\n")
    assert mod._questionnaire_answered(tmp_path, ask)
