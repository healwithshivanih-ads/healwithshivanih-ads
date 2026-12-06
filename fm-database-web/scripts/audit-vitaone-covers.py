#!/usr/bin/env python3
"""
Weekly buy-link leak audit → emails the coach when a Reorder link misses VitaOne.

Python twin of the dashboard chip FmVitaoneCoverageChip (getVitaoneCoverageStatus
→ src/lib/vitaone-coverage.ts). The coach's rule: VitaOne first, then FM
Nutrition, then anyone else. A LEAK is a supplement prescribed in the live plan
of an in-care India client whose Reorder link goes to FM Nutrition, iHerb,
Amazon or another store instead of VitaOne. The matcher ranks by match score
first and retailer second, so an exact `covers` on an iHerb entry (score 2000)
beats a VitaOne entry that matches only loosely.

Not leaks: a per-plan `buy_link` pinned to VitaOne / FM Nutrition, `no_buy_link`,
no catalogue match (the app falls back to the VitaOne shop search),
international clients (iHerb is their store by design), ACCEPTED_GAPS.

Only clients IN CARE, through the one lifecycle resolver (fmdb.plan.lifecycle);
a lapsed client's plan stays in published/ forever and is never read here.

$0: no API calls. Sends email ONLY when leaks > 0 (silence = all clean).

    fm-database/.venv/bin/python fm-database-web/scripts/audit-vitaone-covers.py --dry-run
    ... --json          print the leaks as JSON (used by the parity test), never emails
    ... --candidates    also name the nearest VitaOne / FM Nutrition product per leak

Runs weekly via launchd (scripts/launchd/com.healwithshivanih.vitaone-covers-audit.plist).
Reads Gmail SMTP creds from fm-database-web/.env.local.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import smtplib
import ssl
import sys
from email.message import EmailMessage
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "fm-database"))

from fmdb.plan.lifecycle import IN_CARE, load_all_plans, resolve_all  # noqa: E402

PLANS_ROOT = Path(os.environ.get("FMDB_PLANS_DIR") or (Path.home() / "fm-plans")).expanduser()
ENV_LOCAL = HERE.parent / ".env.local"

# Mirrors SOURCE_RANK in src/lib/server-actions/supplement-links-match.ts
RANK = {"vitaone": 0, "fmnutrition": 1, "amazon": 2, "custom": 3, "other": 4, "iherb": 5}
INTERNATIONAL_SOURCES = {"iherb"}
PINNED_OK = {"vitaone", "fmnutrition"}

# Keep in sync with ACCEPTED_GAPS in src/lib/vitaone-coverage.ts
# (vitaone-coverage.test.ts pins the two lists together).
ACCEPTED_GAPS = {
    "cordyceps", "medicinal-mushrooms", "taurine", "l-theanine", "bromelain",
    "chromium", "creatine-monohydrate", "oregano-oil", "saccharomyces-boulardii",
    "zinc-picolinate", "indole-3-carbinol", "vitamin-k2",
    # FM Nutrition / Autoimmunity Care brand blends — no VitaOne equivalent
    # (verified 2026-07-07).
    "h-pylori-combo", "leaky-gut-care",
}

LABEL = {"fmnutrition": "FM Nutrition", "iherb": "iHerb", "amazon": "Amazon",
         "custom": "other store", "other": "other store", "vitaone": "VitaOne"}


# ── matcher: a straight port of pickLinkEntry (supplement-links-match.ts) ─────

def canon(s: str) -> str:
    return re.sub(r"^_+|_+$", "", re.sub(r"[^a-z0-9]+", "_", (s or "").lower()))


def contains_at_boundary(hay: str, needle: str) -> bool:
    if not hay or not needle:
        return False
    if hay == needle:
        return True
    return f"_{needle}_" in f"_{hay}_"


def source_of(v: dict) -> str:
    return v.get("source") or ("vitaone" if "vitaone" in (v.get("url") or "") else "other")


def ships_international(v: dict) -> bool:
    return v.get("ships_international") is True or source_of(v) in INTERNATIONAL_SOURCES


def is_international_client(country) -> bool:
    c = str(country or "").strip().lower()
    return bool(c) and c != "in" and "india" not in c


def pick_link_entry(links: dict, raw_name: str, catalogue_slug: str | None = None,
                    international: bool = False) -> dict | None:
    slug = canon((raw_name or "").strip())
    entries = [(k, v) for k, v in links.items()
               if isinstance(v, dict) and (not international or ships_international(v))]
    cands: list[tuple[dict, int]] = []
    cat = canon(catalogue_slug or "")
    if cat:
        for k, v in entries:
            toks = [canon(t) for t in [k, *(v.get("aliases") or []), *(v.get("covers") or [])]]
            if cat in toks:
                cands.append((v, 2000))
    if slug and isinstance(links.get(slug), dict) and (not international or ships_international(links[slug])):
        cands.append((links[slug], 1000))
    for _, v in entries:
        if slug and slug in [canon(a) for a in (v.get("aliases") or [])]:
            cands.append((v, 900))
    if slug:
        for k, v in entries:
            for tok in [canon(t) for t in [k, *(v.get("aliases") or [])]]:
                if len(tok) < 3:
                    continue
                if contains_at_boundary(tok, slug) or (tok in slug and "_" in tok):
                    cands.append((v, len(tok)))
    if not cands:
        return None
    # Python's sort is stable, like Array.prototype.sort.
    cands.sort(key=lambda c: (-c[1], RANK.get(source_of(c[0]), 9)))
    return cands[0][0]


# ── the guardrail rules: mirror src/lib/vitaone-coverage.ts ───────────────────

def url_source(url: str) -> str:
    u = url.lower()
    if "vitaone" in u:
        return "vitaone"
    if "fmnutrition" in u:
        return "fmnutrition"
    if "iherb" in u:
        return "iherb"
    if "amzn.to" in u or "amazon" in u:
        return "amazon"
    return "other"


def row_destination(links: dict, row: dict):
    if row.get("no_buy_link") is True:
        return None
    slug = str(row.get("supplement_slug") or "").strip()
    pinned = row.get("buy_link").strip() if isinstance(row.get("buy_link"), str) else ""
    if pinned:
        return url_source(pinned), True
    if not slug:
        return None
    entry = pick_link_entry(links, slug, slug)
    if not entry or not entry.get("url"):
        return None
    return source_of(entry), False


def find_coverage_leaks(links: dict, plans: list[dict]) -> list[dict]:
    by_key: dict[tuple, dict] = {}
    for plan in plans:
        seen = set()
        for row in plan.get("supplement_protocol") or []:
            row = row or {}
            slug = str(row.get("supplement_slug") or "").strip()
            if not slug or slug in ACCEPTED_GAPS:
                continue
            dest = row_destination(links, row)
            if not dest or dest[0] == "vitaone":
                continue
            src, pinned = dest
            if pinned and src in PINNED_OK:
                continue
            key = (slug, src, pinned)
            if key in seen:
                continue
            seen.add(key)
            item = by_key.setdefault(key, {"slug": slug, "source": src, "plans": 0, "pinned": pinned})
            item["plans"] += 1
    # Same order as the TS sort: plans desc, slug, source.
    return sorted(by_key.values(), key=lambda i: (-i["plans"], i["slug"], i["source"]))


def live_in_care_plans(root: Path, today: dt.date) -> list[dict]:
    """The live published plan of every in-care India client — nobody else."""
    lifecycles = resolve_all(root, today)
    live: set[str] = set()
    for cid, lc in lifecycles.items():
        if lc.get("state") not in IN_CARE or not lc.get("planSlug"):
            continue
        try:
            client = yaml.safe_load((root / "clients" / cid / "client.yaml").read_text()) or {}
        except Exception:
            client = {}
        if client.get("archived") is True or is_international_client(client.get("country")):
            continue
        live.add(lc["planSlug"])
    return [p for p in load_all_plans(root) if p.get("_bucket") == "published" and p.get("slug") in live]


def find_leaks(root: Path = PLANS_ROOT, today: dt.date | None = None) -> list[dict]:
    links = yaml.safe_load((root / "supplement_links.yaml").read_text()) or {}
    today = today or dt.datetime.now(dt.timezone(dt.timedelta(hours=5, minutes=30))).date()
    return find_coverage_leaks(links, live_in_care_plans(root, today))


def nearest_preferred(links: dict, slug: str) -> list[str]:
    """What the matcher would pick if only VitaOne / FM Nutrition were on file.
    A hint for the coach, never applied: a multi-ingredient blend must not be
    bound to a single-ingredient slug (double-dose risk)."""
    out = []
    for src in ("vitaone", "fmnutrition"):
        pool = {k: v for k, v in links.items() if isinstance(v, dict) and source_of(v) == src}
        e = pick_link_entry(pool, slug, slug)
        if e:
            out.append(f"{LABEL[src]}: {e.get('display_name') or '?'}")
    return out


# ── email ─────────────────────────────────────────────────────────────────────

def describe(item: dict) -> str:
    n = item["plans"]
    where = LABEL.get(item["source"], item["source"])
    pinned = ", pinned on the plan" if item["pinned"] else ""
    return f"{item['slug']} → {where}{pinned} ({n} plan{'s' if n != 1 else ''})"


def load_env(path: Path) -> dict:
    env = {}
    if not path.exists():
        return env
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, val = line.partition("=")
        env[k.strip()] = val.strip().strip('"').strip("'")
    return env


def send_email(leaks, env) -> bool:
    user = env.get("GMAIL_USER") or os.environ.get("GMAIL_USER")
    pw = env.get("GMAIL_APP_PASSWORD") or os.environ.get("GMAIL_APP_PASSWORD")
    to = env.get("VITAONE_AUDIT_EMAIL") or user
    if not (user and pw and to):
        print("ERROR: GMAIL_USER / GMAIL_APP_PASSWORD not set — cannot email", file=sys.stderr)
        return False
    body = (
        f"{len(leaks)} supplement(s) prescribed in live plans of clients in care "
        f"send the Reorder button somewhere other than VitaOne:\n\n"
        + "\n".join(f"  • {describe(i)}" for i in leaks)
        + "\n\nFix each: if VitaOne stocks the same single ingredient, pin the plan's "
        "buy_link to it or add the slug to that VitaOne product's `covers` in "
        "~/fm-plans/supplement_links.yaml (never bind a multi-ingredient blend to a "
        "single-ingredient slug). If only FM Nutrition stocks it, do the same with FM "
        "Nutrition. If neither does, add the slug to ACCEPTED_GAPS "
        "(scripts/audit-vitaone-covers.py + src/lib/vitaone-coverage.ts).\n\n"
        "Full list also on the Practice page (💸 chip).\n"
    )
    msg = EmailMessage()
    msg["Subject"] = f"💸 Buy-link leak — {len(leaks)} item(s) not going to VitaOne"
    msg["From"] = user
    msg["To"] = to
    msg.set_content(body)
    with smtplib.SMTP_SSL("smtp.gmail.com", 465, context=ssl.create_default_context()) as smtp:
        smtp.login(user, pw)
        smtp.send_message(msg)
    print(f"emailed {to}: {len(leaks)} leak(s)")
    return True


def main() -> int:
    as_json = "--json" in sys.argv
    dry = "--dry-run" in sys.argv or as_json
    leaks = find_leaks()
    if as_json:
        print(json.dumps(leaks))
        return 0
    if not leaks:
        print("no leaks — every prescribed item goes to VitaOne, a pinned VitaOne/FMN link, or an accepted gap")
        return 0
    print(f"{len(leaks)} leak(s):")
    links = yaml.safe_load((PLANS_ROOT / "supplement_links.yaml").read_text()) or {} \
        if "--candidates" in sys.argv else {}
    for item in leaks:
        print(f"  {describe(item)}")
        if links:
            for c in nearest_preferred(links, item["slug"]) or ["no VitaOne / FM Nutrition match by name"]:
                print(f"      nearest {c}")
    if dry:
        print("(dry-run — not sending)")
        return 0
    send_email(leaks, load_env(ENV_LOCAL))
    return 0


if __name__ == "__main__":
    sys.exit(main())
