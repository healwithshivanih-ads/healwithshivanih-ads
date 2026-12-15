#!/usr/bin/env python3
"""Check a lab list against the client's record BEFORE it is sent. $0, read-only.

Why this exists (15 Dec 2026). The rules that add a test to a lab list
(high blood pressure → aldosterone + renin, a medicine → its monitoring labs)
lived only in the assessment path: the assess prompt, its gate and the launch
check. A lab list written in an ordinary chat passed none of them. Sumita
(cl-912) wrote BP 140/90 on her intake at 12:04 on 14 Dec; at 16:02 a chat-
written list went to her on WhatsApp without aldosterone + renin, she had the
draw the next morning, and the test could not be added. It had happened before.

Every lab list for a client, however it was written, goes through this first:

    cd fm-database-web
    pbpaste | ../fm-database/.venv/bin/python scripts/lab-list-check.py <id|name>
    ../fm-database/.venv/bin/python scripts/lab-list-check.py cl-912 --list draft.txt

The list is plain text, one test or one panel per line, as it will be sent.
Exit 0 = nothing to add. Exit 1 = a MUST ADD line: put the test on the list
(or say in chat why not) before sending. LOOK lines are for the coach to judge.
Add --json for a machine-readable answer.

The decision "is this client high-BP?" is fmdb.plan.blood_pressure plus the
launch check's own condition reading (diagnoses, BP medicines, readings), the
same one plan-check and launch-check use, so the three cannot disagree.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
from pathlib import Path
from typing import Any, Optional

FMDB_ROOT = Path(__file__).resolve().parents[2] / "fm-database"
sys.path.insert(0, str(FMDB_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import yaml  # noqa: E402

from fmdb.plan.blood_pressure import aldo_renin_on_file, high_bp_reading, names_aldo_renin  # noqa: E402

# Medicines the doctor must read an aldosterone/renin result against (they
# shift both values). Never tell the client to stop one for the test.
_RAAS_DRUG_SLUGS = ("ace-inhibitors-arbs", "beta-blockers", "thiazide-diuretics",
                    "potassium-sparing-diuretics", "oral-contraceptives")

ALDO_DRAW = ("Draw at 9-10 am, after 2 hours up and 15 minutes seated, on usual salt, "
             "with no licorice / mulethi for 4 weeks.")


def _plans_root() -> Path:
    env = os.environ.get("FMDB_PLANS_DIR", "").strip()
    return Path(env).expanduser() if env else Path.home() / "fm-plans"


def _load(p: Path) -> dict:
    try:
        d = yaml.safe_load(p.read_text()) or {}
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def find_client(root: Path, needle: str) -> tuple[Optional[dict], str]:
    """(client, id) by id, then by a name fragment that matches one person."""
    needle = needle.strip()
    for base in ("clients", "prospects"):
        p = root / base / needle / "client.yaml"
        if p.exists():
            return _load(p), needle
    hits = []
    for base in ("clients", "prospects"):
        d_base = root / base
        for f in sorted(d_base.glob("*/client.yaml")) if d_base.is_dir() else []:
            d = _load(f)
            if needle.lower() in str(d.get("display_name") or "").lower():
                hits.append((d, f.parent.name))
    if len(hits) == 1:
        return hits[0]
    if len(hits) > 1:
        names = ", ".join(f"{h[1]} {h[0].get('display_name')}" for h in hits)
        raise SystemExit(f"'{needle}' matches more than one person: {names}. Use the id.")
    return None, needle


def _ctx(root: Path, client_id: str, client: dict):
    from fmdb.plan.launch_check import Ctx
    return Ctx(root=root, client_id=client_id, client=client, plan=None, plan_slug=None,
               lifecycle={}, moment="launch", today=dt.date.today(), offline=True)


def _matched_drugs(ctx) -> list[dict]:
    from fmdb.drug_match import match_drugs
    out, seen = [], set()
    for line in ctx.client.get("current_medications") or []:
        for d in match_drugs(str(line), ctx.drug_records()):
            if d["slug"] not in seen:
                seen.add(d["slug"])
                out.append({**d, "line": str(line)})
    return out


def check(client: dict, client_id: str, lab_text: str, root: Optional[Path] = None) -> dict:
    """{must_add: [...], look: [...], high_bp: evidence|None}. Pure apart from
    reading the catalogue, so tests can call it with a dict."""
    from fmdb.plan.launch_check import ctx_implied, recorded_concepts

    ctx = _ctx(root or _plans_root(), client_id, client)
    must, look = [], []

    # ── high blood pressure → aldosterone + renin ────────────────────────────
    bp_evidence = high_bp_reading(client)
    if not bp_evidence:
        if "hypertension" in recorded_concepts(client):
            bp_evidence = "hypertension on the record"
        else:
            hit = next((d for d in ctx_implied(ctx) if d["concept"] == "hypertension"), None)
            if hit:
                bp_evidence = hit["evidence"]
    if bp_evidence and not names_aldo_renin(lab_text) and not aldo_renin_on_file(client):
        drugs = _matched_drugs(ctx)
        on_raas = [d["line"] for d in drugs if d["slug"] in _RAAS_DRUG_SLUGS]
        reason = (f"High blood pressure ({bp_evidence}). Endocrine Society 2025: screen everyone with "
                  f"hypertension for primary aldosteronism. {ALDO_DRAW}")
        if on_raas:
            reason += (f" On {', '.join(on_raas)}: the doctor reads the result against that medicine; "
                       "never stop it for the test.")
        must.append({"test": "Aldosterone + Renin (with the ratio)", "reason": reason})

    # ── medicines → their monitoring labs (the coach judges coverage) ────────
    for d in _matched_drugs(ctx):
        raw = ctx.raw_dir("drug_depletions").get(d["slug"]) or {}
        for lab in raw.get("monitoring_labs") or []:
            look.append({"test": str(lab), "reason": f"monitoring for {d['line']} ({d['slug']}): is it on the list?"})

    return {"client_id": client_id, "high_bp": bp_evidence, "must_add": must, "look": look,
            "ok": not must}


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("client", help="client id or a name fragment")
    ap.add_argument("--list", help="file with the lab list; default stdin")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)

    root = _plans_root()
    client, cid = find_client(root, a.client)
    if client is None:
        print(f"No client or prospect matches {a.client!r}.", file=sys.stderr)
        return 2
    text = Path(a.list).read_text() if a.list else sys.stdin.read()
    if not text.strip():
        print("Give the lab list on stdin or with --list.", file=sys.stderr)
        return 2

    res = check(client, cid, text, root)
    if a.json:
        print(json.dumps(res, indent=1))
    else:
        name = client.get("display_name") or cid
        print(f"Lab list check · {name} · {cid}")
        for m in res["must_add"]:
            print(f"  MUST ADD  {m['test']}\n            {m['reason']}")
        for lk in res["look"]:
            print(f"  LOOK      {lk['test']} — {lk['reason']}")
        if res["ok"]:
            print("  OK        nothing the rules require is missing.")
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
