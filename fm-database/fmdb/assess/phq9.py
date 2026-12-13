"""PHQ-9 for the Python side: wording, bands and saved answers.

The wording is owned by fm-database-web/src/lib/fmdb/questionnaires.ts;
tests/test_case_checks.py fails if a line here differs from it.
"""

from __future__ import annotations

import json
from pathlib import Path

STEM = "Over the last 2 weeks, how often have you been bothered by any of the following problems?"
OPTIONS = ("Not at all", "Several days", "More than half the days", "Nearly every day")
ITEMS = (
    "Little interest or pleasure in doing things",
    "Feeling down, depressed, or hopeless",
    "Trouble falling or staying asleep, or sleeping too much",
    "Feeling tired or having little energy",
    "Poor appetite or overeating",
    "Feeling bad about yourself — or that you are a failure or have let yourself or your family down",
    "Trouble concentrating on things, such as reading the newspaper or watching television",
    "Moving or speaking so slowly that other people could have noticed? Or the opposite — being so fidgety or restless that you have been moving around a lot more than usual",
    "Thoughts that you would be better off dead or of hurting yourself in some way",
)
DIFFICULTY_Q = "If you checked off any problems, how difficult have these problems made it for you to do your work, take care of things at home, or get along with other people?"
DIFFICULTY = ("Not difficult at all", "Somewhat difficult", "Very difficult", "Extremely difficult")
BANDS = (
    (20, "Severe", "See a doctor as soon as possible."),
    (15, "Moderately severe", "See a doctor within days."),
    (10, "Moderate", "See a doctor or psychologist."),
    (5, "Mild", "Support, and repeat in two weeks."),
    (0, "Minimal", "Nothing more for now."),
)
CRISIS_LINE = (
    "The coach speaks to them today, whatever the total. If they seem at risk they are not left alone: "
    "112 or the nearest hospital. Tele-MANAS, 14416, is free and open 24 hours."
)


def band(total: int) -> tuple[str, str]:
    return next((name, action) for low, name, action in BANDS if total >= low)


def next_step(answers: list[int]) -> str:
    """Question 9 above 0 outranks the total."""
    return "The coach speaks to them today, whatever the total." if answers[8] > 0 else band(sum(answers))[1]


def load_phq9(client_dir: Path) -> list[dict]:
    """Saved results, newest first."""
    rows: dict[str, dict] = {}
    for f in sorted(client_dir.glob("_questionnaires.*.jsonl")):
        for ln in f.read_text(encoding="utf-8").splitlines():
            try:
                r = json.loads(ln)
                a = r["answers"]
                if r["kind"] != "phq9" or len(a) != 9 or any(x not in (0, 1, 2, 3) for x in a):
                    continue
                name, action = band(sum(a))[0], next_step(a)
                rows[r["id"]] = {"ask_id": r.get("ask_id") or "", "date": str(r["date"]), "ts": str(r.get("ts")), "answers": a,
                                 "total": sum(a), "band": name, "action": action, "crisis": a[8] > 0,
                                 "difficulty": r.get("difficulty"), "by": r.get("by")}
            except (ValueError, KeyError, TypeError):
                continue
    return sorted(rows.values(), key=lambda r: r["ts"], reverse=True)
