"""Merge a fresh `compute_ratios` run into the markers a client already has.

`compute_ratios` rebuilds `lab_markers` from the snapshot lab values alone. Used
as a straight replacement it threw away two things the coach relies on (found on
the in-care rebuild of 18 Nov 2026):

  * markers typed in by hand, or authored in chat, that never came from an
    uploaded report (one client lost nine: TPO + thyroglobulin antibodies, RBC
    folate, holoTC, urine ACR ...);
  * the written interpretation on markers whose value had not changed (152
    across ten clients were replaced by the engine's generic line).

The rule here is "the value decides":

  1. Every rebuilt marker is kept. When the client already had the same marker
     (same name, or the same test under another spelling, with the same value),
     its text is carried over: an unchanged value keeps what the coach already
     wrote or read. A changed value gets the fresh engine text.
     One exception (12 Dec 2026): when the STATUS changed on the same value (a
     range fixed for a man's sex turned creatinine 1.29 from high to optimal)
     the engine's own old line is replaced, or "optimal" sits beside "Elevated".
     Text a person wrote is still kept.
     A second one (13 Dec 2026): the engine's "not yet in the lab-test
     catalogue" line never rides along once the test is in the catalogue.
  2. An old marker no rebuilt marker covers is kept when it was not computed
     (hand-entered, or a lab passed through from an older report). A computed
     marker the engine no longer produces is dropped: its inputs are gone. So is
     an uncatalogued lab row whose spelling the catalogue now knows, when the
     rebuilt marker carries the same value (cl-911: "TC/HDL Cholesterol Ratio"
     2.7 "low" sat beside "TC/HDL ratio" 2.706 "optimal").

Who wrote it: engine text is stamped with `engine_text_id`, a short hash of the
line. Text that still matches its stamp is the engine's; edited text no longer
does. Text saved before the stamp is the engine's only if it is made up entirely
of the engine's own sentences; anything else counts as hand-written and is kept.

No API; the only I/O is one read of the engine's source and the lab catalogue.
"""
from __future__ import annotations

import ast
import hashlib
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml

# Words too generic to tie two spellings of one test together.
_GENERIC = {
    "anti", "antibody", "antibodies", "ab", "serum", "blood", "total", "test",
    "level", "levels", "ratio", "count", "index", "plasma", "the", "and", "of",
    "with", "random", "fasting", "spot", "urine", "cholesterol",
}
# Spellings of one test that share no word.
_SYNONYM = {
    "folic": "folate",
    "holotc": "holotranscobalamin",
    "ppbs": "postprandial",
    "uacr": "acr",
    "microalbumin": "acr",
    "tgab": "thyroglobulin",
}


def _fold(name: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(name or "").lower())


def _tokens(name: Any) -> set[str]:
    words = re.findall(r"[a-z0-9]+", str(name or "").lower().replace("post-prandial", "postprandial"))
    out = {_SYNONYM.get(w, w) for w in words}
    return {w for w in out if len(w) >= 3 and w not in _GENERIC}


def _num(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    try:
        return float(re.sub(r"[^0-9.\-]", "", str(v)))
    except (TypeError, ValueError):
        return None


def _same_value(a: Any, b: Any) -> bool:
    x, y = _num(a), _num(b)
    if x is None or y is None:
        return str(a).strip().lower() == str(b).strip().lower()
    return abs(x - y) <= max(abs(x), abs(y)) * 0.005 + 1e-9


def _covers(new: dict, old: dict) -> bool:
    """Is `new` the same test as `old`? Same folded name, or a shared
    distinctive word with the same value."""
    if _fold(new.get("marker_name")) == _fold(old.get("marker_name")):
        return True
    return bool(
        _tokens(new.get("marker_name")) & _tokens(old.get("marker_name"))
        and _same_value(new.get("value"), old.get("value"))
    )


def _text_id(text: Any) -> str:
    return hashlib.sha1(str(text or "").strip().encode("utf-8")).hexdigest()[:12]


def _plain(text: Any) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(text or "").lower()).strip()


@lru_cache(maxsize=1)
def _engine_phrases() -> tuple[str, ...]:
    """Every sentence the engine can write: the string literals in lab_ratios.py
    and the interpretations in the lab catalogue. Longest first."""
    here = Path(__file__).resolve()
    found: set[str] = set()
    for node in ast.walk(ast.parse((here.parent / "lab_ratios.py").read_text("utf-8"))):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            found.add(_plain(node.value))

    def walk(v: Any) -> None:
        if isinstance(v, str):
            found.add(_plain(v))
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)

    for f in (here.parents[2] / "data" / "lab_tests").glob("*.yaml"):
        walk(yaml.safe_load(f.read_text("utf-8")))
    return tuple(sorted((p for p in found if len(p) >= 8), key=len, reverse=True))


def _engine_wrote(old: dict) -> bool:
    """Did the engine, not a person, write this marker's text?"""
    text = old.get("fm_interpretation")
    if old.get("engine_text_id"):
        return _text_id(text) == old["engine_text_id"]
    # Saved before the hash: take out the engine's own sentences, the marker's
    # name and the numbers. Any word left over was added by a person.
    left = f" {_plain(text)} "
    for p in _engine_phrases():
        if f" {p} " in left:
            left = left.replace(f" {p} ", "  ")
    known = set(_plain(old.get("marker_name")).split()) | set(_plain(old.get("unit")).split())
    return not [w for w in left.split() if len(w) > 2 and not w.isdigit() and w not in known]


_UNCATALOGUED = "not yet in the lab-test catalogue"


def _uncatalogued(old: dict) -> bool:
    """An engine placeholder for a lab row the catalogue did not know."""
    return _UNCATALOGUED in str(old.get("fm_interpretation") or "") and _engine_wrote(old)


def _now_catalogued(old: dict, rebuilt: list[dict]) -> bool:
    """Is this old placeholder the same test, same value, as a rebuilt marker?"""
    if not _uncatalogued(old):
        return False
    from fmdb.assess.lab_ratios import _lab_test_index, _norm_marker  # lazy: lab_ratios is heavy
    idx = _lab_test_index()
    entry = idx.get(_norm_marker(old.get("marker_name")))
    for m in rebuilt:
        if not _same_value(m.get("value"), old.get("value")):
            continue
        if _covers(m, old):
            return True
        if entry and (idx.get(_norm_marker(m.get("marker_name"))) or {}).get("slug") == entry.get("slug"):
            return True
    return False


def merge_markers(previous: list[dict] | None, rebuilt: list[dict] | None) -> list[dict]:
    """The rebuilt markers, with unchanged values keeping their old text, plus
    every old hand-entered marker the rebuild does not cover."""
    previous = [m for m in (previous or []) if isinstance(m, dict)]
    rebuilt = [m for m in (rebuilt or []) if isinstance(m, dict)]
    covered: set[int] = set()
    out: list[dict] = []
    for m in rebuilt:
        m = {**m, "engine_text_id": _text_id(m.get("fm_interpretation"))}
        # Same spelling first, so a looser match never steals another marker.
        match = next((i for i, old in enumerate(previous) if i not in covered
                      and _fold(m.get("marker_name")) == _fold(old.get("marker_name"))), None)
        if match is None:
            match = next((i for i, old in enumerate(previous)
                          if i not in covered and _covers(m, old)), None)
        if match is not None:
            covered.add(match)
            old = previous[match]
            text = old.get("fm_interpretation")
            # A man's hormones used to be written up as a woman's (until 12 Dec
            # 2026). That text must not ride along on an unchanged value.
            wrong_sex = ("Female" in str(old.get("panel") or "")
                         and "Male" in str(m.get("panel") or ""))
            stale = ((old.get("flag") != m.get("flag") and _engine_wrote(old))
                     or (_uncatalogued(old) and _UNCATALOGUED not in str(m.get("fm_interpretation"))))
            if (text and not wrong_sex and not stale
                    and _same_value(m.get("value"), old.get("value"))
                    and text != m.get("fm_interpretation")):
                m = {**m, "fm_interpretation": text}
                # The stamp describes the text it sits beside, never a new line.
                m.pop("engine_text_id")
                if old.get("engine_text_id"):
                    m["engine_text_id"] = old["engine_text_id"]
        out.append(m)
    for i, old in enumerate(previous):
        if i in covered or old.get("computed") or _now_catalogued(old, rebuilt):
            continue
        out.append(old)
    return out
