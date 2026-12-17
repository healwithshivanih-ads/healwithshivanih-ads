#!/usr/bin/env python3
"""What our own records show so far: which blood results go with which conditions. $0, local, no names.

Her ask (17 Dec 2026): "we should use every clients report to improve our learning and understanding", then
"do both" to a short "patterns so far" note refreshed after each new report. Reads every record with blood results
(clients/ and prospects/), groups people by a condition on their record (or, for blood pressure, a reading of
140/90 or more, or a "yes" on the body age order), and counts how often each result is outside its line in each group.

    report-patterns.py            # prints the note and writes ~/fm-plans/_insights/report-patterns.md
    report-patterns.py --print    # prints only

The note holds counts only: no names, no record ids, no dates of birth. It is a way to notice things worth asking
about, never a diagnosis and never a client-facing sentence. Small groups are shown as small (n), not as findings.
"""
from __future__ import annotations

import os
import re
import sys
from datetime import date
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "fm-database"))

from fmdb.plan.blood_pressure import high_bp_reading  # noqa: E402
from fmdb.plan.launch_check import recorded_concepts  # noqa: E402

# (key, label, name pattern, outside the line). Units are the Indian laboratories' usual ones (mg/dL, %).
MARKERS = [
    ("hdl", "HDL under 40", r"\bhdl\b", lambda x: x < 40),
    ("tg", "Triglycerides 150 or over", r"triglycer", lambda x: x >= 150),
    ("ldl", "LDL 130 or over", r"\bldl\b", lambda x: x >= 130),
    ("lpa", "Lp(a) over 30", r"lipoprotein\s*\(?a\)?|\blp\s*\(?a\)", lambda x: x > 30),
    ("hba1c", "HbA1c 5.7 or over", r"hba1c|glycosylated|glycated h", lambda x: x >= 5.7),
    ("egfr", "eGFR under 60", r"\begfr\b|glomerular filtration", lambda x: x < 60),
    ("uric", "Uric acid over 7", r"uric acid", lambda x: x > 7),
    ("hscrp", "hs-CRP over 3", r"hs-?crp|high sensitivity c", lambda x: x > 3),
    ("tsh", "TSH over 4.5", r"\btsh\b", lambda x: x > 4.5),
    ("hb", "Haemoglobin low (under 12 F, 13 M)", r"^ha?emoglobin\b|^hb\b", None),
]
CONDITIONS = [
    ("hypertension", "High blood pressure"),
    ("diabetes", "Diabetes"),
    ("thyroid-any", "A thyroid condition"),
    ("raised-lipids", "Raised cholesterol"),
]
# A result that defines the condition is not a pattern of it (HbA1c under diabetes is just the diagnosis).
SELF = {"diabetes": {"hba1c"}, "thyroid-any": {"tsh"}, "raised-lipids": {"ldl", "tg", "hdl"}}
MIN_GROUP = 3  # below this a group's counts are shown but never called a pattern
SKIP_IDS = {"cl-900"}  # the test client


def plans_root() -> Path:
    return Path(os.environ.get("FMDB_PLANS_DIR") or Path.home() / "fm-plans").expanduser()


def _num(v) -> float | None:
    m = re.search(r"-?\d+(?:\.\d+)?", str(v if v is not None else ""))
    return float(m.group()) if m else None


def latest_values(c: dict) -> dict[str, float]:
    """The latest value of each marker on the record (snapshots in order, then lab_markers where no snapshot had it)."""
    out: dict[str, float] = {}

    def take(name: str, value, keep_first: bool) -> None:
        n = (name or "").strip().lower()
        if not n or "ratio" in n or n.startswith("non"):
            return
        for key, _, pat, _ in MARKERS:
            if key == "hdl" and re.search(r"\bldl\b", n) and not re.search(r"\bhdl\b", n):
                continue
            if re.search(pat, n):
                x = _num(value)
                if x is not None and not (keep_first and key in out):
                    out[key] = x
                return

    snaps = sorted(c.get("health_snapshots") or [], key=lambda s: str((s or {}).get("date") or ""))
    for s in snaps:
        for lv in (s or {}).get("lab_values") or []:
            if isinstance(lv, dict):
                take(lv.get("test_name"), lv.get("value"), False)
    for m in c.get("lab_markers") or []:
        if isinstance(m, dict):
            take(m.get("name") or m.get("marker") or m.get("test_name"), m.get("value"), True)
    return out


def outside(key: str, x: float, sex: str) -> bool:
    if key == "hb":
        return x < (12 if sex == "F" else 13)
    return next(f for k, _, _, f in MARKERS if k == key)(x)


def load_people(root: Path) -> list[dict]:
    people = []
    for bucket in ("clients", "prospects"):
        for d in sorted((root / bucket).glob("cl-*")):
            f = d / "client.yaml"
            if d.name in SKIP_IDS or not f.is_file():
                continue
            try:
                c = yaml.safe_load(f.read_text()) or {}
            except yaml.YAMLError:
                continue
            if not isinstance(c, dict):
                continue
            vals = latest_values(c)
            if not vals:
                continue
            concepts = recorded_concepts(c)
            if high_bp_reading(c):
                concepts.add("hypertension")
            people.append({"sex": str(c.get("sex") or "").upper()[:1], "vals": vals, "concepts": concepts})
    return people


def count(group: list[dict], key: str) -> tuple[int, int]:
    have = [p for p in group if key in p["vals"]]
    return sum(outside(key, p["vals"][key], p["sex"]) for p in have), len(have)


def note(people: list[dict], on: date) -> str:
    lines = [
        f"# Patterns so far ({on.day} {on:%B %Y})",
        "",
        f"From {len(people)} records with blood results. Counts only, no names. A way to notice what is worth asking "
        "about in a session, never a diagnosis and never a sentence for a client. "
        f"Groups under {MIN_GROUP} people are shown but not called a pattern.",
        "",
    ]
    for cid, label in CONDITIONS:
        yes = [p for p in people if cid in p["concepts"]]
        no = [p for p in people if cid not in p["concepts"]]
        lines += [f"## {label}: {len(yes)} with it, {len(no)} without", ""]
        if not yes:
            lines += ["No one on file yet.", ""]
            continue
        lines += [f"| Result | {label} | Without |", "|---|---|---|"]
        stand = []
        for key, mlabel, _, _ in MARKERS:
            a, an = count(yes, key)
            b, bn = count(no, key)
            if not an and not bn:
                continue
            lines.append(f"| {mlabel} | {a} of {an} | {b} of {bn} |")
            if an >= MIN_GROUP and bn >= MIN_GROUP and key not in SELF.get(cid, set()):
                ra, rb = a / an, b / bn
                if ra >= 0.3 and ra >= 2 * rb + 0.15:
                    stand.append(f"{mlabel}: {a} of {an} with {label.lower()}, {b} of {bn} without.")
        lines.append("")
        if stand:
            lines += ["Stands out:", *[f"- {s}" for s in stand], ""]
    lines += ["Refreshed after each body age report is built (`fm-database-web/scripts/report-patterns.py`).", ""]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    root = plans_root()
    text = note(load_people(root), date.today())
    if "--print" not in argv:
        out = root / "_insights" / "report-patterns.md"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(text)
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
