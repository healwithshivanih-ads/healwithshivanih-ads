"""Questions a client's record raises that only a person can answer.

`data/_case_checks.yaml` holds the checks; this decides which fire and what is
still unanswered. Deterministic, $0, no model call. client-brief.py prints the
open ones so the chat asks the coach; scripts/case-checks.py records answers.

A check asks. It never bans, never diagnoses, and an unreadable record stays
silent rather than guessing.
"""

from __future__ import annotations

import datetime as dt
import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

import yaml

from ..plan.supplement_clash import fold

_DATA = Path(__file__).resolve().parents[2] / "data" / "_case_checks.yaml"
_LABEL_FIELDS = ("active_conditions", "medical_history", "current_medications", "medications", "goals")
AGAIN_AFTER_DAYS = 180
ANSWERS_FILE = "_case_checks.jsonl"


@lru_cache(maxsize=1)
def load_checks() -> list[dict]:
    return yaml.safe_load(_DATA.read_text(encoding="utf-8"))["checks"]


def _list(v: Any) -> list[str]:
    if v is None:
        return []
    return [str(x) for x in v if x] if isinstance(v, list) else [str(v)]


_DENIED = re.compile(r"\b(no|not|denies|denied|without|never)( \w+)? $")


def _has(text: str, terms: list[str]) -> Optional[str]:
    """The first term present as whole words and not plainly denied."""
    for t in terms or []:
        for m in re.finditer(rf"(?<![a-z0-9]){re.escape(fold(t))}(?![a-z0-9])", text):
            if not _DENIED.search(text[: m.start()]):
                return t
    return None


def why_fires(check: dict, client: dict, extra_text: str = "") -> Optional[str]:
    """The reason this check applies to this client, in words, or None."""
    want_sex = check.get("sex")
    if want_sex and str(client.get("sex") or "").strip().upper()[:1] != want_sex:
        return None
    when = check.get("when") or {}
    flags, above, below = (when.get(k) or {} for k in ("markers", "above", "below"))
    for m in client.get("lab_markers") or []:
        if not isinstance(m, dict):
            continue
        name, value, flag = m.get("marker_name"), m.get("value"), m.get("flag")
        num = value if isinstance(value, (int, float)) and not isinstance(value, bool) else None
        if (
            flag in (flags.get(name) or [])
            or (num is not None and name in above and num >= above[name])
            or (num is not None and name in below and num < below[name])
        ):
            return f"{name} {value} {m.get('unit') or ''}".strip()
    labels = " ; ".join(fold(x.split(" — ")[0]) for f in _LABEL_FIELDS for x in _list(client.get(f)))
    hit = _has(labels, when.get("terms") or [])
    if hit:
        return f"on the record: {hit}"
    anywhere = when.get("terms_anywhere")
    if anywhere:
        hit = _has(" ; ".join([labels, fold(str(client.get("notes") or "")), fold(extra_text)]), anywhere)
        if hit:
            return f"in the notes: {hit}"
    return None


def load_answers(client_dir: Path) -> dict[str, dict]:
    """Latest answer per "check.question"."""
    out: dict[str, dict] = {}
    try:
        lines = (client_dir / ANSWERS_FILE).read_text(encoding="utf-8").splitlines()
    except OSError:
        return out
    for ln in lines:
        try:
            r = json.loads(ln)
            out[r["key"]] = {"answer": str(r["answer"]), "on": str(r["on"])}
        except (ValueError, KeyError, TypeError):
            continue
    return out


def save_answer(client_dir: Path, key: str, answer: str, on: dt.date) -> None:
    check_id, _, q = key.partition(".")
    check = next((c for c in load_checks() if c["id"] == check_id), None)
    if check is None or q not in check["ask"]:
        raise ValueError(f"unknown question: {key}")
    if not answer.strip():
        raise ValueError("an answer is needed")
    with (client_dir / ANSWERS_FILE).open("a", encoding="utf-8") as f:
        f.write(json.dumps({"key": key, "answer": answer.strip(), "on": on.isoformat()}, ensure_ascii=False) + "\n")


def case_checks(client: dict, client_dir: Path, today: dt.date, extra_text: str = "", questionnaires: Optional[list] = None) -> list[dict]:
    """Every check that fires, with open questions and what is already known."""
    answers = load_answers(client_dir)
    female = str(client.get("sex") or "").strip().upper()[:1] == "F"
    out = []
    for c in load_checks():
        why = why_fires(c, client, extra_text)
        if not why:
            continue
        fresh_after = (today - dt.timedelta(days=c.get("again_after_days", AGAIN_AFTER_DAYS))).isoformat()
        open_q, known = [], []
        for qid, q in c["ask"].items():
            if "(women only)" in q and not female:
                continue
            key, a = f"{c['id']}.{qid}", answers.get(f"{c['id']}.{qid}")
            if a and a["on"] >= fresh_after:
                known.append({"key": key, "q": q, **a})
            else:
                open_q.append({"key": key, "q": q.replace(" (women only)", "")})
        done = any(str(r.get("date")) >= fresh_after for r in questionnaires or [])
        urgent = " ".join(str(c.get("urgent") or "").split())
        if "(women only)" in urgent:
            urgent = urgent.replace(" (women only)", "") if female else ""
        out.append({
            "id": c["id"], "title": c["title"], "why": why, "open": open_q, "known": known,
            "urgent": urgent, "next": " ".join(str(c.get("next") or "").split()),
            "mood_check_due": c.get("questionnaire") == "phq9" and not done,
        })
    return out
