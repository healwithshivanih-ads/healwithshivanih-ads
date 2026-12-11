"""The reset card is client-facing: no coach name, no coach notes about the client.

cl-022, 11 Dec 2026: the card said "book a re-check with Shivani" and pasted the
plan's nutrition `pattern`, which the coach had written as notes ("built around
the one dinner menu she cooks … She works in food").
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

_SCRIPT = Path(__file__).resolve().parents[2] / "fm-database-web" / "scripts" / "generate-back-on-track.py"


def _mod():
    spec = importlib.util.spec_from_file_location("generate_back_on_track", _SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _text(card: dict) -> str:
    return " ".join([card.get("intro", ""), *card.get("steps", []), *card.get("red_flags", [])])


def test_no_coach_name_and_no_coach_notes():
    card = _mod()._build_card(
        {"display_name": "Test Client"},
        {"nutrition": {"pattern": "Non-vegetarian, built around the dinner she cooks. She works in food"}},
    )
    text = _text(card)
    assert "Shivani" not in text
    assert "She works" not in text and " she " not in text
    assert "your coach" in text


def test_a_short_label_pattern_is_kept():
    card = _mod()._build_card({"display_name": "Test"}, {"nutrition": {"pattern": "gentle anti-inflammatory"}})
    assert "gentle anti-inflammatory" in card["steps"][0]
