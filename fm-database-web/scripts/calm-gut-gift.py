#!/usr/bin/env python3
"""Give one person a free Calm Gut pilot place (8 weeks) and print their app link.

    fm-database/.venv/bin/python fm-database-web/scripts/calm-gut-gift.py \
        --name "Asha Rao" --email asha@example.com [--phone +9198...] \
        [--start 2026-12-15] [--dry-run] [--even-if-client]

What it writes: one `guided/<gd-id>/subscriber.yaml` in the Fly-synced tree
(FMDB_STAGING_DIR, default ~/fm-plans-staging), the same record
`/api/guided-enroll` writes for a gift (`guided-tier.ts::createGuidedSubscriber`):
product course, courses [calm-gut], reason gift, amount 0, a `gift-<uuid>` key.
Mutagen carries it to Fly within seconds; the link then works.

It sends nothing. You send the link yourself. Never open the link to check it:
the first two devices to open a course link take its two phone slots.

Refuses:
- an email that already has an OPEN Calm Gut place (prints that link instead).
  A place that has run out (its access_last_day, or its year for an older
  place, as in the app) does not count: that person gets a new place and a
  new link,
- an email on a client record in FMDB_PLANS_DIR (default ~/fm-plans): the pilot
  is for people outside Sequoya. `--even-if-client` overrides, for a past client
  you mean to include,
- a start date in the future (every track would show locked until then:
  enrol on the day instead) or more than 7 days back.

The record shape is pinned by `src/lib/fmdb/calm-gut-gift.test.ts`, which reads
what this script writes through the app's own code.
"""
from __future__ import annotations

import argparse
import calendar
import datetime as dt
import os
import re
import secrets
import sys
import uuid
from pathlib import Path
from zoneinfo import ZoneInfo

import yaml

COURSE = "calm-gut"
TZ = "Asia/Kolkata"
# A place lasts this many months from start_date, last day included, in IST.
# The app's constant is guided-tier.ts::COURSE_ACCESS_MONTHS; keep them equal.
COURSE_ACCESS_MONTHS = 12
# A pilot place is free for this many weeks (her call, 12 Dec 2026: "they get
# it free only for 8 weeks"). The app's constant is guided-tier.ts::PILOT_ACCESS_WEEKS.
PILOT_ACCESS_WEEKS = 8
APP_BASE = os.environ.get("GUIDED_APP_BASE_URL", "https://intake.theochretree.com").rstrip("/")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def staging_root() -> Path:
    return Path(os.environ.get("FMDB_STAGING_DIR") or Path.home() / "fm-plans-staging")


def plans_root() -> Path:
    return Path(os.environ.get("FMDB_PLANS_DIR") or Path.home() / "fm-plans")


def read_yaml(p: Path) -> dict:
    try:
        d = yaml.safe_load(p.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError):
        return {}
    return d if isinstance(d, dict) else {}


def emails_in(d: dict) -> set[str]:
    """Top-level `email` and any `<section>.email` one level down."""
    out = set()
    for k, v in d.items():
        if k == "email" and isinstance(v, str):
            out.add(v.strip().lower())
        elif isinstance(v, dict) and isinstance(v.get("email"), str):
            out.add(v["email"].strip().lower())
    return out


def client_with_email(email: str) -> str | None:
    for f in sorted((plans_root() / "clients").glob("*/client.yaml")):
        if email in emails_in(read_yaml(f)):
            return f.parent.name
    return None


def access_last_day(start_ymd: object) -> dt.date | None:
    """The last day a course place is open, inclusive: the same date
    COURSE_ACCESS_MONTHS later (29 Feb -> 28 Feb). None if unreadable.
    Mirrors guided-tier.ts::courseAccessLastDay (parity pinned by
    calm-gut-gift.test.ts)."""
    try:
        start = dt.date.fromisoformat(str(start_ymd))
    except ValueError:
        return None
    months = start.month - 1 + COURSE_ACCESS_MONTHS
    y, m = start.year + months // 12, months % 12 + 1
    return dt.date(y, m, min(start.day, calendar.monthrange(y, m)[1]))


def pilot_last_day(start: dt.date) -> dt.date:
    """The last open day of a pilot place (start + 8 weeks - 1 day).
    Mirrors guided-tier.ts::pilotAccessLastDay."""
    return start + dt.timedelta(days=PILOT_ACCESS_WEEKS * 7 - 1)


def place_last_day(d: dict) -> dt.date | None:
    """A place's own access_last_day (a pilot place), else the end of its
    year. Mirrors guided-tier.ts::courseLastDay."""
    try:
        return dt.date.fromisoformat(str(d.get("access_last_day")))
    except ValueError:
        return access_last_day(d.get("start_date"))


def place_ended(d: dict, today: dt.date) -> bool:
    """Has this place run out (today in IST)? An unreadable start keeps it
    open, as the app does."""
    last = place_last_day(d)
    return last is not None and today > last


def course_places(email: str) -> list[dict]:
    out = []
    for f in sorted((staging_root() / "guided").glob("*/subscriber.yaml")):
        d = read_yaml(f)
        if (
            d.get("product") == "course"
            and COURSE in (d.get("courses") or [])
            and d.get("status", "active") == "active"
            and str(d.get("email", "")).strip().lower() == email
        ):
            out.append(d)
    return out


def existing_place(email: str, today: dt.date) -> dict | None:
    """An OPEN Calm Gut place on this email. One whose year is over does not
    count: that person may be given a new year."""
    for d in course_places(email):
        if not place_ended(d, today):
            return d
    return None


def iso_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def main() -> int:
    ap = argparse.ArgumentParser(description="Give a free Calm Gut pilot place.")
    ap.add_argument("--name", required=True)
    ap.add_argument("--email", required=True)
    ap.add_argument("--phone", default="")
    ap.add_argument("--start", default="", help="YYYY-MM-DD, today or up to 7 days back; default today (IST)")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--even-if-client", action="store_true")
    a = ap.parse_args()

    name = a.name.strip()[:120]
    email = a.email.strip().lower()[:200]
    phone = a.phone.strip().replace(" ", "")[:20]
    if not name:
        sys.exit("A name is needed.")
    if not EMAIL_RE.match(email):
        sys.exit(f"'{a.email}' is not an email address. It is needed: a third phone's code goes there.")

    today = dt.datetime.now(ZoneInfo(TZ)).date()
    if a.start:
        try:
            start = dt.date.fromisoformat(a.start)
        except ValueError:
            sys.exit(f"--start must be YYYY-MM-DD, not '{a.start}'.")
        if start > today:
            sys.exit(f"--start {start} is in the future: the app would show every track locked. Enrol on the day.")
        if start < today - dt.timedelta(days=7):
            sys.exit(f"--start {start} is more than 7 days before today ({today}).")
    else:
        start = today

    if not staging_root().is_dir():
        sys.exit(f"{staging_root()} does not exist: nothing would reach the live app.")

    have = existing_place(email, today)
    if have:
        print(f"{email} already has a Calm Gut place ({have.get('subscriber_id')}, started {have.get('start_date')}).")
        print(f"Link: {APP_BASE}/app/{have.get('app_token')}")
        return 0

    cid = client_with_email(email)
    if cid and not a.even_if_client:
        sys.exit(
            f"{email} is on client record {cid}. The pilot is for people outside Sequoya. "
            "If you mean to include this person, run again with --even-if-client."
        )

    now = iso_now()
    sub_id = f"gd-{secrets.token_hex(5)}"
    token = secrets.token_hex(16)
    record = {
        "subscriber_id": sub_id,
        "product": "course",
        "courses": [COURSE],
        "display_name": name,
        "email": email,
        "phone": phone,
        "app_token": token,
        "protocol_slug": "",
        "dietary_preference": "",
        "extra_protocols": [],
        "start_date": start.isoformat(),
        "payment_id": f"gift-{uuid.uuid4()}",
        "amount_paisa": 0,
        "source": "web",
        "reason": "gift",
        "access_last_day": pilot_last_day(start).isoformat(),
        "status": "active",
        "timezone": TZ,
        "purchased_at": now,
        "created_at": now,
        "updated_at": now,
        "version": 1,
    }
    target = staging_root() / "guided" / sub_id / "subscriber.yaml"
    if a.dry_run:
        print(f"Dry run: would write {target}")
        print(yaml.safe_dump(record, sort_keys=False, allow_unicode=True), end="")
        return 0

    target.parent.mkdir(parents=True, exist_ok=False)
    target.write_text(yaml.safe_dump(record, sort_keys=False, allow_unicode=True), encoding="utf-8")
    for d in course_places(email):
        if place_ended(d, today):
            print(f"Their earlier place ({d.get('subscriber_id')}) ended after {place_last_day(d)}: this is a new place.")
    print(f"Calm Gut pilot place for {name} <{email}>, week 1 opens {start.isoformat()}, free until {pilot_last_day(start).isoformat()} ({sub_id}).")
    print(f"Link: {APP_BASE}/app/{token}")
    print("Send it yourself. Don't open it first: each link works on two phones.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
