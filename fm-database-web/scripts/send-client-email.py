#!/usr/bin/env python3
"""Email a client from chat, and record it in their message thread.

THE ONE DOOR for an email written in a Claude chat (an intake link, a note, a
follow-up). The app's own email buttons already send AND record
(sendClientEmailAction + recordOutboundMessageAction channel "email"); an
email sent from chat by hand used to reach the client and leave nothing on
their record. On 11 Dec 2026 Rohini Chandra's (cl-913) intake email went out
that way and her client page showed no send. This script does both halves in
one step, so a chat send cannot skip the record.

    # 1. Dry run (the default): prints exactly what would go, sends nothing
    send-client-email.py cl-913 --subject "Your intake form" --body-file note.txt

    # 2. Send from the coach's own mailbox and record it in the thread
    send-client-email.py cl-913 --subject "..." --body-file note.txt --send

    # 3. Record an email ALREADY sent some other way (Gmail by hand, an old
    #    script): writes the thread entry only
    send-client-email.py cl-913 --subject "..." --body-file note.txt \\
        --record-only --sent-at 2026-12-11T05:12:00Z

Rules it keeps:
  * Sender: the coach's own Workspace mailbox (COACH_GMAIL_USER /
    COACH_GMAIL_APP_PASSWORD), falling back to the ops mailbox — the same
    choice as src/lib/fmdb/mail-from.ts. From: "<COACH_NAME> <address>".
  * Contact gate: the same matrix as contact-gate.ts for the purposes a coach
    sends by hand (reply, transactional, plan). Archived is refused; a person
    who declined gets reply/transactional only. Default purpose: transactional.
  * Record: `[plan: …] [window: …] [source: email_outbound] [subject: …]
    [sent_at: …]` appended to the rolling thread via save-session.py, the
    marker from thread_marker.py (pinned to thread-marker.ts). The client page
    shows it in the conversation as an email with its subject.

Credentials come from the environment, else from the .env.local beside this
app (or the file named by FMDB_ENV_FILE). Prints one JSON object on stdout.
"""
from __future__ import annotations

import argparse
import html
import json
import os
import re
import smtplib
import subprocess
import sys
from datetime import date, datetime, timezone
from email.message import EmailMessage
from email.utils import make_msgid
from pathlib import Path

HERE = Path(__file__).resolve().parent
FMDB_ROOT = HERE.parent.parent / "fm-database"
sys.path.insert(0, str(FMDB_ROOT))
sys.path.insert(0, str(HERE))

from thread_marker import thread_marker_for  # noqa: E402

# contact-gate.ts ALLOWED, for the purposes a coach sends by hand. The other
# purposes (intake chasing, drips, renewal, win-back, marketing) belong to the
# app's own automation and are refused here rather than half-ported.
ALLOWED_STATES = {
    "reply": {"maintenance", "active", "ending", "onboarding", "lapsed", "prospect"},
    "transactional": {"maintenance", "active", "ending", "onboarding", "lapsed", "prospect"},
    "plan": {"active", "ending", "maintenance", "onboarding"},
}


def may_contact(lifecycle: dict, purpose: str) -> tuple[bool, str]:
    """mayContact() from contact-gate.ts, restricted to ALLOWED_STATES' rows."""
    if purpose not in ALLOWED_STATES:
        return False, f"{purpose} is not a purpose this script sends (reply, transactional, plan)"
    state = lifecycle.get("state")
    if state == "archived":
        return False, "archived — out of every list"
    if lifecycle.get("declined") and purpose not in ("reply", "transactional"):
        return False, "declined the programme — reply or transactional only"
    if state not in ALLOWED_STATES[purpose]:
        return False, f"{purpose} is not sent to a {state} person"
    return True, "ok"


def plans_root() -> Path:
    env = os.environ.get("FMDB_PLANS_DIR")
    return Path(env).expanduser().resolve() if env else Path.home() / "fm-plans"


def load_env_file() -> dict[str, str]:
    path = os.environ.get("FMDB_ENV_FILE")
    p = Path(path).expanduser() if path else HERE.parent / ".env.local"
    out: dict[str, str] = {}
    if not p.exists():
        return out
    for line in p.read_text().splitlines():
        m = re.match(r"^\s*([A-Z_][A-Z0-9_]*)=(.*)$", line)
        if m:
            out[m.group(1)] = m.group(2).strip().strip('"').strip("'")
    return out


def mailer(env: dict[str, str], from_name: str = "") -> dict | None:
    """mail-from.ts clientMailer(): coach account, else ops account. `from_name` replaces the name shown."""
    def get(k: str) -> str:
        return (os.environ.get(k) or env.get(k) or "").strip()

    name = from_name or get("COACH_NAME") or "Shivani Hari"
    for user_k, pass_k, personal in (
        ("COACH_GMAIL_USER", "COACH_GMAIL_APP_PASSWORD", True),
        ("GMAIL_USER", "GMAIL_APP_PASSWORD", False),
    ):
        user, pw = get(user_k), get(pass_k)
        if user and pw:
            addr = get("GMAIL_FROM") or user
            return {"user": user, "pass": pw, "from": f"{name} <{addr}>", "personal": personal}
    return None


def clean_subject(s: str) -> str:
    # Same cleaning as recordInboundEmailAction: a bracket would end the tag.
    return re.sub(r"[\[\]\n]", " ", s).strip()[:140]


def to_html(text: str) -> str:
    paras = []
    for p in text.strip().split("\n\n"):
        esc = html.escape(p)
        esc = re.sub(r"(https?://[^\s<]+)", r'<a href="\1">\1</a>', esc)
        paras.append("<p>" + esc.replace("\n", "<br>") + "</p>")
    return "\n".join(paras)


def record(client_id: str, subject: str, body: str, sent_at: str, root: Path) -> dict:
    tags = f"[source: email_outbound] [subject: {clean_subject(subject)}] [sent_at: {sent_at}]"
    return record_segment(client_id, tags, body, root)


def record_segment(client_id: str, tags: str, body: str, root: Path) -> dict:
    """Append one tagged message to the person's rolling thread (appendThreadSegment in whatsapp/actions.ts)."""
    from fmdb.plan.lifecycle import load_all_plans  # type: ignore

    marker = thread_marker_for(load_all_plans(root), client_id, datetime.now(timezone.utc))["marker"]
    payload = {
        "client_id": client_id,
        "session_type": "quick_note",
        "presenting_complaints": f"{marker} {tags}\n\n{body.strip()}",
        "append_if_today_match": marker,
        "match_anywhere": True,
    }
    proc = subprocess.run(
        [sys.executable, str(HERE / "save-session.py")],
        input=json.dumps(payload), capture_output=True, text=True, timeout=60,
    )
    try:
        return json.loads(proc.stdout)
    except Exception:
        return {"ok": False, "error": f"save-session produced no JSON: {proc.stderr.strip()[-300:]}"}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("client_id")
    ap.add_argument("--subject", required=True)
    ap.add_argument("--body-file", required=True, help="plain-text body, exactly as the client reads it")
    ap.add_argument("--to", help="defaults to the client's email on file")
    ap.add_argument("--purpose", default="transactional", choices=sorted(ALLOWED_STATES))
    ap.add_argument("--from-name", default="", help='sender name shown, e.g. "The Ochre Tree" for a report buyer')
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--send", action="store_true", help="send, then record")
    mode.add_argument("--record-only", action="store_true", help="record an email already sent elsewhere")
    ap.add_argument("--sent-at", help="ISO time it went (with --record-only); defaults to now")
    a = ap.parse_args()

    def out(obj: dict, code: int) -> int:
        print(json.dumps(obj, ensure_ascii=False))
        return code

    root = plans_root()
    from fmdb.plan.lifecycle import resolve_all  # type: ignore
    from fmdb.plan.storage import client_dir  # type: ignore

    cdir = client_dir(root, a.client_id)
    if not (cdir / "client.yaml").exists():
        return out({"ok": False, "error": f"client not found: {a.client_id}"}, 2)
    import yaml
    client = yaml.safe_load((cdir / "client.yaml").read_text()) or {}

    lifecycle = resolve_all(root, date.today()).get(a.client_id) or {"state": "prospect"}
    ok, why = may_contact(lifecycle, a.purpose)
    if not ok:
        return out({"ok": False, "error": f"contact gate: {why}", "state": lifecycle.get("state")}, 3)

    to = (a.to or client.get("email") or "").strip()
    if not to:
        return out({"ok": False, "error": "no email on file; pass --to"}, 2)
    body = Path(a.body_file).read_text()
    if not body.strip():
        return out({"ok": False, "error": "empty body"}, 2)

    env = load_env_file()
    creds = mailer(env, a.from_name)
    summary = {
        "client_id": a.client_id,
        "name": client.get("display_name"),
        "state": lifecycle.get("state"),
        "purpose": a.purpose,
        "from": creds["from"] if creds else None,
        "to": to,
        "subject": a.subject,
    }

    if a.record_only:
        sent_at = a.sent_at or datetime.now(timezone.utc).isoformat()
        rec = record(a.client_id, a.subject, body, sent_at, root)
        return out({"ok": bool(rec.get("ok")), "mode": "record_only", **summary,
                    "sent_at": sent_at, "recorded": rec}, 0 if rec.get("ok") else 1)

    if not a.send:
        return out({"ok": True, "mode": "dry_run", **summary, "body": body}, 0)

    if not creds:
        return out({"ok": False, "error": "no mailbox configured (COACH_GMAIL_* or GMAIL_*); set FMDB_ENV_FILE"}, 2)
    msg = EmailMessage()
    msg["From"] = creds["from"]
    msg["To"] = to
    msg["Subject"] = a.subject
    msg["Message-ID"] = make_msgid(domain=creds["user"].split("@")[-1])
    msg.set_content(body)
    msg.add_alternative(to_html(body), subtype="html")
    try:
        with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=60) as s:
            s.login(creds["user"], creds["pass"])
            s.send_message(msg)
    except Exception as e:
        return out({"ok": False, "error": f"send failed: {e}", **summary}, 1)

    sent_at = datetime.now(timezone.utc).isoformat()
    rec = record(a.client_id, a.subject, body, sent_at, root)
    if not rec.get("ok"):
        # The email went. Say so loudly: the fix is a --record-only re-run.
        print(f"SENT BUT NOT RECORDED: {rec.get('error')} — re-run with --record-only --sent-at {sent_at}",
              file=sys.stderr)
    return out({"ok": True, "mode": "sent", **summary, "sent_at": sent_at,
                "message_id": msg["Message-ID"], "recorded": rec}, 0 if rec.get("ok") else 1)


if __name__ == "__main__":
    sys.exit(main())
