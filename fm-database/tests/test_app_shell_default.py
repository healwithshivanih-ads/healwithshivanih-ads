"""New clients start on the new client-app front (coach, 6 Dec 2026).

A client's FIRST published plan sets `app_shell: v2` when no design was chosen.
Existing clients, successor plans and an explicit choice are never touched, and
the rest of client.yaml is written back unchanged.

Run: .venv/bin/python -m pytest tests/test_app_shell_default.py  (from fm-database/)
"""

import importlib.util
from pathlib import Path

import yaml

_SCRIPTS = Path(__file__).resolve().parents[2] / "fm-database-web" / "scripts"
_spec = importlib.util.spec_from_file_location("app_shell_default", _SCRIPTS / "app_shell_default.py")
mod = importlib.util.module_from_spec(_spec)
assert _spec.loader is not None
_spec.loader.exec_module(mod)

SLUG = "asha-plan-1-2026-12-06-cl-950"


def _root(tmp_path: Path, client_text: str) -> Path:
    (tmp_path / "clients" / "cl-950").mkdir(parents=True)
    (tmp_path / "clients" / "cl-950" / "client.yaml").write_text(client_text)
    (tmp_path / "published").mkdir()
    (tmp_path / "published" / f"{SLUG}-v1.yaml").write_text("slug: x\n")
    return tmp_path


def _client(root: Path) -> str:
    return (root / "clients" / "cl-950" / "client.yaml").read_text()


def test_first_plan_with_null_switch_turns_new_front_on(tmp_path):
    text = "client_id: cl-950\napp_shell: null\nnotes: 'keep: this'\nwindow: '15_30'\n"
    root = _root(tmp_path, text)
    out = mod.default_app_shell_on_first_publish(root, "cl-950", SLUG, None)
    assert out == {"set": True, "reason": "first_plan"}
    assert _client(root) == text.replace("app_shell: null", "app_shell: v2")
    assert yaml.safe_load(_client(root))["app_shell"] == "v2"


def test_first_plan_with_no_switch_key_appends_it(tmp_path):
    root = _root(tmp_path, "client_id: cl-950\nsex: M")
    out = mod.default_app_shell_on_first_publish(root, "cl-950", SLUG, None)
    assert out["set"] is True
    assert yaml.safe_load(_client(root)) == {"client_id": "cl-950", "sex": "M", "app_shell": "v2"}


def test_explicit_choice_is_kept(tmp_path):
    text = "client_id: cl-950\napp_shell: classic\n"
    root = _root(tmp_path, text)
    out = mod.default_app_shell_on_first_publish(root, "cl-950", SLUG, None)
    assert out == {"set": False, "reason": "already_chosen"}
    assert _client(root) == text


def test_existing_client_is_left_on_their_app(tmp_path):
    text = "client_id: cl-950\napp_shell: null\n"
    root = _root(tmp_path, text)
    (root / "superseded").mkdir()
    (root / "superseded" / "asha-plan-0-2026-06-01-cl-950-v2.yaml").write_text("slug: y\n")
    out = mod.default_app_shell_on_first_publish(root, "cl-950", SLUG, None)
    assert out == {"set": False, "reason": "existing_client"}
    assert _client(root) == text


def test_successor_plan_is_not_a_new_client(tmp_path):
    text = "client_id: cl-950\napp_shell: null\n"
    root = _root(tmp_path, text)
    out = mod.default_app_shell_on_first_publish(root, "cl-950", SLUG, "asha-plan-0-2026-06-01-cl-950")
    assert out == {"set": False, "reason": "continues_earlier_plan"}
    assert _client(root) == text


def test_another_clients_plans_do_not_count(tmp_path):
    root = _root(tmp_path, "client_id: cl-950\napp_shell: null\n")
    (root / "published" / "ravi-plan-1-2026-01-01-cl-95-v1.yaml").write_text("slug: z\n")
    (root / "published" / "ravi-plan-1-2026-01-01-cl-9500-v1.yaml").write_text("slug: z\n")
    assert mod.default_app_shell_on_first_publish(root, "cl-950", SLUG, None)["set"] is True


def test_missing_record_never_raises(tmp_path):
    out = mod.default_app_shell_on_first_publish(tmp_path, "cl-404", SLUG, None)
    assert out == {"set": False, "reason": "no_client_record"}
