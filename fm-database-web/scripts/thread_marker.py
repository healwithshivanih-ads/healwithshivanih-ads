"""The rolling message-thread marker: Python twin of src/lib/fmdb/thread-marker.ts.

Every message to or from a person is appended to ONE rolling session per
published plan per 28-day window, found by the marker at its head:
`[plan: <slug>] [window: <YYYY-MM-DD>]`. send-client-email.py needs the same
marker the app's recordOutboundMessageAction writes, or a chat-sent email would
land in a session of its own. thread-marker.test.ts runs both and fails on any
drift; change them together.

CLI (used by that test):
    python thread_marker.py '{"plans": [...], "client_id": "cl-1", "now": "ISO"}'
prints {"slug", "window_start", "marker"}.
"""
from __future__ import annotations

import json
import sys
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterable, Optional

THREAD_WINDOW_DAYS = 28


def _ymd(v: Any) -> Optional[str]:
    """plan_period_start as YYYY-MM-DD; PyYAML hands back a date for an
    unquoted one, js-yaml a string, so normalise before comparing."""
    if v is None or v == "":
        return None
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    return str(v)


def utc_month_start(now: datetime) -> str:
    return date(now.year, now.month, 1).isoformat()


def compute_window_start(plan_period_start: Optional[str], now: datetime) -> str:
    if not plan_period_start:
        return utc_month_start(now)
    start = datetime.fromisoformat(f"{plan_period_start}T00:00:00+00:00")
    # Math.floor((now - start) / 86_400_000) — floor, also for negatives.
    diff_days = int((now - start).total_seconds() // 86_400)
    if diff_days < 0:
        return plan_period_start
    window_idx = diff_days // THREAD_WINDOW_DAYS
    anchor = start + timedelta(days=window_idx * THREAD_WINDOW_DAYS)
    return anchor.date().isoformat()


def prospect_marker(now: datetime) -> dict:
    ms = utc_month_start(now)
    return {"slug": "prospect", "window_start": ms, "marker": f"[plan: prospect] [window: {ms}]"}


def thread_marker_for(plans: Iterable[dict], client_id: str, now: datetime) -> dict:
    now = now.astimezone(timezone.utc)
    if not client_id:
        return prospect_marker(now)

    def status(p: dict) -> Any:
        # `(p.status ?? p._bucket)` — only a missing/None status falls through.
        s = p.get("status")
        return s if s is not None else p.get("_bucket")

    published = [p for p in plans if p.get("client_id") == client_id and status(p) == "published"]
    if not published:
        return prospect_marker(now)
    # highest version, then latest updated_at
    published.sort(key=lambda p: str(p.get("updated_at") or ""), reverse=True)
    published.sort(key=lambda p: p.get("version") or 0, reverse=True)
    top = published[0]
    slug = top.get("slug") or "prospect"
    ws = compute_window_start(_ymd(top.get("plan_period_start")), now)
    return {"slug": slug, "window_start": ws, "marker": f"[plan: {slug}] [window: {ws}]"}


if __name__ == "__main__":
    args = json.loads(sys.argv[1])
    now = datetime.fromisoformat(args["now"].replace("Z", "+00:00"))
    print(json.dumps(thread_marker_for(args.get("plans") or [], args.get("client_id") or "", now)))
