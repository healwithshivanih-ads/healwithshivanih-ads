"""A supplement the client already takes stays THEIR product on the draft.

Sanjay (cl-911, 5 Dec 2026): the assessment said to continue his own
Meganeuron OD Plus and D-Rise, and generate-draft brand-mapped both to VitaOne
slugs, so his app would have shown VitaOne products with VitaOne buy links.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path
from types import SimpleNamespace

_SCRIPT = Path(__file__).resolve().parents[2] / "fm-database-web" / "scripts" / "generate-draft.py"


def _mod():
    spec = importlib.util.spec_from_file_location("generate_draft", _SCRIPT)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


_CLIENT = SimpleNamespace(current_supplements=[
    "Meganeuron OD Plus — daily",
    "D-Rise (vitamin D) — once a fortnight",
])


def _sp(**kw):
    return {"supplement_slug": "vitamin-d3", "is_existing": True, "continue_or_change": "continue",
            "dose": "", "rationale": "", **kw}


def test_continued_product_keeps_its_own_name():
    own = _mod()._own_product
    assert own(_sp(dose="Meganeuron OD Plus, 1 tablet"), _CLIENT) == "Meganeuron OD Plus"
    assert own(_sp(dose="D-Rise 60,000 IU"), _CLIENT) == "D-Rise"


def test_continued_but_unnamed_is_still_theirs():
    # No buy button even when the product cannot be named.
    assert _mod()._own_product(_sp(dose="1 capsule"), _CLIENT) == ""


def test_new_adjusted_or_not_existing_is_ours():
    own = _mod()._own_product
    assert own(_sp(continue_or_change="new", dose="D-Rise"), _CLIENT) is None
    assert own(_sp(continue_or_change="adjust", dose="D-Rise"), _CLIENT) is None
    assert own(_sp(is_existing=False, dose="D-Rise"), _CLIENT) is None


def test_draft_skips_brand_map_and_buy_link_for_own_products():
    src = _SCRIPT.read_text()
    i = src.index("own = _own_product(sp, client)")
    block = src[i:i + 700]
    assert "slug_s if own is not None else _apply_brand_map(slug_s, brand_map)" in block
    assert "no_buy_link=own is not None" in block
    assert "display_name=own or None" in block
