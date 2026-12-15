#!/usr/bin/env python3
"""Which Thyrocare orders have their "Reports for your Thyrocare order <id>" email in the practice mailbox. Read-only.

Input (stdin JSON):  {"lab_ids": ["VL485DB6", ...], "since_days": 14}
Output (stdout JSON): {"ok": true, "found": {"VL485DB6": "<Date header>"}, "error": null}

Run by the Mac's `body-age-orders` cron (body-age-autopilot.ts) at most every 30 minutes, and only while a report is
due. The email only carries a link (Thyrocare's site blocks plain downloads), so this says "the report is in"; the
scheduled Claude run downloads the complete PDF from the ThyroNXT portal. READ-ONLY by construction, as
fetch-email-replies.py: the mailbox is opened readonly and headers are read with BODY.PEEK, so nothing is marked read.
"""
from __future__ import annotations

import email
import imaplib
import json
import os
import re
import sys
from datetime import date, timedelta


def _creds() -> tuple[str, str] | None:
    for u, p in (("COACH_GMAIL_USER", "COACH_GMAIL_APP_PASSWORD"), ("GMAIL_USER", "GMAIL_APP_PASSWORD")):
        user, pw = (os.environ.get(u) or "").strip(), (os.environ.get(p) or "").strip()
        if user and pw:
            return user, pw
    return None


def main() -> int:
    req = json.loads(sys.stdin.read() or "{}")
    ids = {str(i).upper() for i in req.get("lab_ids") or [] if re.fullmatch(r"V[A-Z0-9]{7}", str(i).upper())}
    out: dict = {"ok": True, "found": {}, "error": None}
    creds = _creds()
    if not ids or not creds:
        out.update(error=None if creds else "no mailbox login set")
        json.dump(out, sys.stdout)
        return 0
    since = (date.today() - timedelta(days=int(req.get("since_days") or 14))).strftime("%d-%b-%Y")
    try:
        imap = imaplib.IMAP4_SSL("imap.gmail.com", timeout=30)
        imap.login(*creds)
        imap.select('"[Gmail]/All Mail"', readonly=True)
        typ, data = imap.search(None, "SINCE", since, "SUBJECT", '"Reports for your Thyrocare order"')
        for num in (data[0].split() if typ == "OK" else []):
            typ, msg = imap.fetch(num, "(BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])")
            h = email.message_from_bytes(msg[0][1])
            if "thyrocare.com" not in (h.get("From") or "").lower():
                continue
            m = re.search(r"order\s+(V[A-Z0-9]{7})\b", h.get("Subject") or "", re.I)
            if m and m.group(1).upper() in ids:
                out["found"][m.group(1).upper()] = h.get("Date") or ""
        imap.logout()
    except Exception as e:  # noqa: BLE001 - the cron tries again in 30 minutes
        out.update(ok=False, error=f"imap: {e}")
    json.dump(out, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
