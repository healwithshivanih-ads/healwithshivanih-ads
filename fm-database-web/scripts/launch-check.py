#!/usr/bin/env python3
"""Launch quality check for one client. Run it before an app link is shared.

    fm-database/.venv/bin/python fm-database-web/scripts/launch-check.py cl-911
    … launch-check.py "Sanjay" --json            # machine-readable
    … launch-check.py cl-911 --moment maintenance  # force the moment
    … launch-check.py cl-911 --offline             # plan data only, no app/print/Fly fetch

When: every new client or plan launch (before the link goes out), every move
from programme to maintenance, every programme reaching its end. Never on a
lapsed, archived or prospect client: it refuses (exit 3) and costs nothing.

Prints PASS / FAIL / LOOK lines; exit 1 on any FAIL, 0 otherwise, 2 on a usage
error. $0: no Anthropic call. Read-only: it never changes client data or plans.

The app data is read from the LOCAL coach server (default http://localhost:3002,
override with --base-url or LAUNCH_CHECK_BASE_URL), never from Fly's /app page,
which logs every render as a client open. Fly is checked through its print page.

The checklist: docs/claude/launch-checklist.md. The skill: /launch-check.
The logic: fm-database/fmdb/plan/launch_check.py.
"""

from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import io
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "fm-database"))

from fmdb.plan import launch_check as lc  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Launch quality check for one client (no API spend).")
    ap.add_argument("client", help="client id (cl-911) or a unique part of the name")
    ap.add_argument("--moment", choices=lc.MOMENTS, help="launch | maintenance | expiry (default: from the lifecycle)")
    ap.add_argument("--plan", help="plan slug to check (default: the one the app shows)")
    ap.add_argument("--json", action="store_true", help="print JSON instead of text")
    ap.add_argument("--offline", action="store_true", help="skip the app, print and Fly fetches")
    ap.add_argument("--base-url", default=os.environ.get("LAUNCH_CHECK_BASE_URL", lc.DEFAULT_BASE_URL))
    ap.add_argument("--fly-url", default=os.environ.get("LAUNCH_CHECK_FLY_URL", lc.DEFAULT_FLY_URL))
    ap.add_argument("--no-fly", action="store_true", help="skip the Fly print-page check")
    ap.add_argument("--app-html", help="read the app page from this saved file instead of fetching it")
    ap.add_argument("--today", help="YYYY-MM-DD (testing)")
    args = ap.parse_args(argv)

    today = dt.date.fromisoformat(args.today) if args.today else None
    app_html = Path(args.app_html).read_text(encoding="utf-8") if args.app_html else None
    # Library code may print warnings; stdout carries only the report.
    noise = io.StringIO()
    try:
        with contextlib.redirect_stdout(noise):
            ctx = lc.build_context(
                lc.plans_root(), args.client, today=today, moment=args.moment, plan_slug=args.plan,
                staging=lc.staging_root(), offline=args.offline, base_url=args.base_url,
                fly_url=None if args.no_fly else args.fly_url, app_html=app_html,
            )
            results = lc.run(ctx)
    except lc.Refused as e:
        print(f"REFUSED  {e}")
        return 3
    except LookupError as e:
        print(f"ERROR  {e}")
        return 2
    finally:
        if noise.getvalue().strip():
            sys.stderr.write(noise.getvalue())
    print(lc.render_json(ctx, results) if args.json else lc.render_text(ctx, results))
    return lc.exit_code(results)


if __name__ == "__main__":
    sys.exit(main())
