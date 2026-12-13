#!/usr/bin/env python
"""case-checks.py — the chat's hands for the case checks and the mood check.

    case-checks.py show   <client_id>
    case-checks.py answer <client_id> low-mood.since "About two years"
    case-checks.py mood   <client_id>                       # the questions, to paste or read out
    case-checks.py mood   <client_id> --ask                 # put the card in the client's app
    case-checks.py mood   <client_id> --stop                # take the card back
    case-checks.py mood   <client_id> --save 2,1,3,2,0,1,1,0,0 [--difficulty 1]

$0, no model call, sends nothing to anyone. The rules are in
fm-database/data/_case_checks.yaml; the questionnaire's wording and bands are
owned by src/lib/fmdb/questionnaires.ts (test_case_checks.py pins the copy here).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import secrets
import sys
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "fm-database"))
sys.path.insert(0, str(HERE))

from atomic_write import write_text_atomic  # noqa: E402
from fmdb.assess.case_checks import case_checks, save_answer  # noqa: E402
from fmdb.assess.phq9 import (  # noqa: E402
    CRISIS_LINE, DIFFICULTY, DIFFICULTY_Q, ITEMS, OPTIONS, STEM, band, load_phq9, next_step,
)

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def render_checks(checks: list[dict]) -> list[str]:
    """Markdown lines, shared with client-brief.py."""
    lines: list[str] = []
    for c in checks:
        if not (c["open"] or c["known"] or c["mood_check_due"]):
            continue
        state = "" if c["open"] or c["mood_check_due"] else " · all answered"
        lines.append(f"- **{c['title']}** ({c['why']}){state}")
        if c["mood_check_due"]:
            lines.append("  - ASK: no mood check on file. Send it in the app, or do it together? `low-mood.phq9`")
        lines += [f"  - ASK: {' '.join(q['q'].split())} `{q['key']}`" for q in c["open"]]
        lines += [f"  - known {k['on']}: {k['answer']} `{k['key']}`" for k in c["known"]]
        if c["urgent"]:
            lines.append(f"  - doctor: {c['urgent']}")
        lines.append(f"  - then: {c['next']}")
    return lines


def _person(client_id: str) -> Path:
    root = Path(os.environ.get("FMDB_PLANS_DIR") or Path.home() / "fm-plans").expanduser()
    for bucket in ("clients", "prospects"):
        d = root / bucket / client_id
        if (d / "client.yaml").is_file() and d.parent == root / bucket:
            return d
    sys.exit(f"no client with the id {client_id!r}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("do", choices=["show", "answer", "mood"])
    ap.add_argument("client")
    ap.add_argument("key", nargs="?")
    ap.add_argument("text", nargs="?")
    ap.add_argument("--ask", action="store_true")
    ap.add_argument("--stop", action="store_true")
    ap.add_argument("--save")
    ap.add_argument("--difficulty", type=int, choices=range(4))
    a = ap.parse_args()
    person = _person(a.client)
    today = dt.datetime.now(IST).date()
    file = person / "client.yaml"
    c = yaml.safe_load(file.read_text(encoding="utf-8")) or {}

    if a.do == "show":
        print("\n".join(render_checks(case_checks(c, person, today, questionnaires=load_phq9(person)))) or "Nothing to ask.")
        return 0

    if a.do == "answer":
        try:
            save_answer(person, a.key or "", a.text or "", today)
        except ValueError as e:
            sys.exit(str(e))
        print(f"Saved: {a.key}")
        return 0

    if a.save:
        try:
            answers = [int(x) for x in a.save.split(",")]
        except ValueError:
            answers = []
        if len(answers) != len(ITEMS) or any(x not in range(4) for x in answers):
            sys.exit("Nine numbers are needed, each 0 to 3, in order. Nothing was saved.")
        ask = c.get("questionnaire_ask") if isinstance(c.get("questionnaire_ask"), dict) else {}
        done = {r["ask_id"] for r in load_phq9(person)}
        open_id = ask.get("id") if ask.get("status") == "open" and ask.get("id") not in done else ""
        row = {"id": f"qn-{today}-{secrets.token_hex(4)}", "ask_id": open_id, "kind": "phq9", "answers": answers,
               "difficulty": a.difficulty, "by": "coach", "date": today.isoformat(),
               "ts": dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")}
        with (person / "_questionnaires.mac.jsonl").open("a", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")
        print(f"Saved: {sum(answers)} of 27, {band(sum(answers))[0]}. {next_step(answers)}")
        if answers[8] > 0:
            print(f"QUESTION 9 IS ABOVE 0. {CRISIS_LINE}")
        return 0

    if a.ask or a.stop:
        ask = c.get("questionnaire_ask") if isinstance(c.get("questionnaire_ask"), dict) else None
        waiting = bool(ask and ask.get("status") == "open" and ask.get("id") not in {r["ask_id"] for r in load_phq9(person)})
        if a.ask:
            if waiting:
                sys.exit("Already waiting for an answer.")
            if not c.get("app_token") or c.get("app_shell") != "v2":
                sys.exit("This client's app cannot show it. Run without --ask for the questions, then --save the answers.")
            c["questionnaire_ask"] = {"id": f"qa-{secrets.token_hex(6)}", "kind": "phq9", "status": "open",
                                      "asked_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")}
        else:
            if not waiting:
                sys.exit("Nothing is waiting.")
            c["questionnaire_ask"] = {**ask, "status": "stopped"}
        write_text_atomic(file, yaml.safe_dump(c, sort_keys=False, allow_unicode=True))
        print("The card will be on Today in their app within a few minutes. Nothing was sent: the coach lets them know."
              if a.ask else "Taken back.")
        return 0

    print(STEM + "\n" + " · ".join(f"{i} = {o}" for i, o in enumerate(OPTIONS)) + "\n")
    print("\n".join(f"{i}. {x}" for i, x in enumerate(ITEMS, 1)))
    print(f"\n{DIFFICULTY_Q}\n" + " · ".join(DIFFICULTY))
    return 0


if __name__ == "__main__":
    sys.exit(main())
