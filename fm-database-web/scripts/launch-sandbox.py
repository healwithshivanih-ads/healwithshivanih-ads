#!/usr/bin/env python3
"""Sandbox of synthetic test clients for the launch-check agent run.

    # 1. lay an in-care client's plan onto the six synthetic profiles
    fm-database/.venv/bin/python fm-database-web/scripts/launch-sandbox.py build cl-911 --out /tmp/lc-sandbox

    # 2. serve the sandbox (no .env.local: no API key, no sends), from fm-database-web/
    env -u ANTHROPIC_API_KEY FMDB_PLANS_DIR=/tmp/lc-sandbox FMDB_PYTHON=… next dev --webpack -p 3013

    # 3. run the launch check on every profile against that server
    fm-database/.venv/bin/python fm-database-web/scripts/launch-sandbox.py check --out /tmp/lc-sandbox

The profiles (low → critical risk: a healthy woman, BP on amlodipine, diabetes +
CKD + ARB + aspirin + milk-protein allergy, perimenopause on an SSRI, pregnancy,
maintenance on alendronate with a Jain diet) live in
fm-database/tests/fixtures/launch_profiles.yaml. Each gets the template's plan,
menu and lab order, so every place the profile differs from the template is a
case the launch check must FAIL. The agents then walk each app (see the
/launch-check skill, "Agent run").

Never writes to ~/fm-plans (refuses to). The template must be IN CARE: a lapsed,
archived or prospect client is refused. $0: file copying and the $0 runner.
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "fm-database"))

import yaml  # noqa: E402

from fmdb.plan import launch_check as lc  # noqa: E402
from fmdb.plan import launch_sandbox as sb  # noqa: E402


def cmd_build(args) -> int:
    root = lc.plans_root()
    out = Path(args.out).expanduser().resolve()
    if out.exists() and any(out.iterdir()):
        print(f"ERROR  {out} is not empty: give a new folder")
        return 2
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            ctx = lc.build_context(root, args.template, offline=True, fly_url=None)
    except lc.Refused as e:
        print(f"REFUSED  {e}")
        return 3
    except LookupError as e:
        print(f"ERROR  {e}")
        return 2
    made = sb.build(root, ctx.client_id, out, plan_slug=ctx.plan_slug)
    base = args.base_url.rstrip("/")
    print(json.dumps([{**m, "app_url": f"{base}/app/{m['app_token']}"} for m in made], indent=1))
    return 0


def cmd_check(args) -> int:
    out = Path(args.out).expanduser().resolve()
    meta = yaml.safe_load((out / "_launch_sandbox.yaml").read_text())
    os.environ["FMDB_PLANS_DIR"] = str(out)
    rows, worst = [], 0
    for p in meta["profiles"]:
        noise = io.StringIO()
        with contextlib.redirect_stdout(noise):
            ctx = lc.build_context(out, p["id"], moment=p.get("moment"), staging=None,
                                   base_url=args.base_url, fly_url=None)
            results = lc.run(ctx)
        (out / f"lc-{p['id']}.txt").write_text(lc.render_text(ctx, results))
        n = {s: sum(1 for r in results if r.status == s) for s in (lc.FAIL, lc.LOOK, lc.PASS)}
        rows.append(f"{p['id']}  {p['risk']:<9} {p.get('moment', 'launch'):<12} "
                    f"FAIL {n[lc.FAIL]:>3}  LOOK {n[lc.LOOK]:>3}  PASS {n[lc.PASS]:>3}  {p['summary'][:60]}")
        worst = max(worst, lc.exit_code(results))
    print("\n".join(rows))
    print(f"\nReports: {out}/lc-<id>.txt")
    return worst


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Synthetic-client sandbox for the launch-check agent run ($0).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="lay an in-care client's plan onto the synthetic profiles")
    b.add_argument("template", help="in-care client id or name to use as the template")
    b.add_argument("--out", required=True, help="a NEW folder for the sandbox plans root")
    b.add_argument("--base-url", default="http://localhost:3013")
    c = sub.add_parser("check", help="run the launch check on every sandbox profile")
    c.add_argument("--out", required=True)
    c.add_argument("--base-url", default="http://localhost:3013")
    args = ap.parse_args(argv)
    return cmd_build(args) if args.cmd == "build" else cmd_check(args)


if __name__ == "__main__":
    sys.exit(main())
