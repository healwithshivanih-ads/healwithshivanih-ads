#!/usr/bin/env python3
"""Stage CLIENT-FACING plan artifacts into the Fly-synced staging tree.

Why: after the intake staging cutover (FMDB_PLANS_DIR=/data/fm-plans-staging
on Fly), the public machine no longer holds published plans, letters or
sessions — which broke every token-gated client surface on the public host:
/app/<letter_token>, /letter/<token>, /recipes/<slug>, /supplements/<slug>.

This shim extends the staging philosophy (only active clients, only the
minimum data) to the client app: when the coach shares an app/letter link,
the client's OWN client-facing artifacts are staged; a per-minute refresh
keeps them current and mirrors app check-ins back to the authoritative
store; revoking the plan purges them from Fly.

What gets staged per client (and nothing else):
  - published/<plan_slug>-v*.yaml  — SANITIZED: notes_for_coach +
    ai_sanity_check stripped (coach-private; no client surface reads them)
  - clients/<id>/client.yaml       — app-relevant keys merged over any
    existing intake stub (never clobbers a live intake_form_draft); includes a
    TRIMMED health_snapshots (date + lab_values + measurements only) for the
    lab vault + body charts, plus lab_reference_ranges
  - clients/<id>/meal-plans/<plan_slug>*  — letter .md/.html (+ recipes etc.)
  - clients/<id>/sessions/*        — only sessions carrying poll_response /
    checkin_response (the app's wellbeing trend), copy-if-missing
  - supplement_links.yaml          — buy links for /supplements
  - clients/<id>/_app_staged.yaml  — marker {plan_slug, staged_at}; intake
    purge keeps the dir alive when this exists

Actions (stdin JSON):
  {"action": "stage", "client_id": str, "plan_slug": str}
  {"action": "refresh"}        # re-stage all marked clients + reverse-mirror
                               # app check-ins; purge if plan unpublished
Output: {"ok": bool, ...counts, "error": str?}
NO-OP when FMDB_STAGING_DIR is unset.
"""
from __future__ import annotations

import json
import os
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace


def _plans_root() -> Path:
    env = os.environ.get("FMDB_PLANS_DIR")
    if env:
        return Path(env).expanduser().resolve()
    return Path.home() / "fm-plans"


def _auth_person(auth: Path, client_id: str) -> Path:
    """Resolve a person's directory in the AUTHORITATIVE tree.

    Mirrors `fmdb.plan.storage.client_dir`: signed-up clients live in
    `clients/<id>/`, people who never signed up are parked in `prospects/<id>/`.

    This matters for the reverse-mirror in `_refresh`: a parked person can still
    hold a live app token, and their app check-ins / MSQ submissions / push
    subscriptions must land back in the authoritative store. Resolving only
    `clients/` would make those writes silently vanish.

    Falls back to `clients/` for unknown ids so staging a new client is
    unaffected.
    """
    active = auth / "clients" / client_id
    if active.exists():
        return active
    parked = auth / "prospects" / client_id
    if parked.exists():
        return parked
    return active


def _staging_root() -> "Path | None":
    env = os.environ.get("FMDB_STAGING_DIR")
    if not env:
        return None
    return Path(env).expanduser().resolve()


# client.yaml keys the client app's loader reads (superset of the intake
# stub keys so a merged file serves both surfaces).
_APP_CLIENT_KEYS = (
    "client_id",
    "alcohol_ok",
    "display_name",
    "date_of_birth",
    "age_band",
    "sex",
    "email",
    "mobile_number",
    "city",
    "country",
    # IANA tz — the Fly app anchors "today" (menu day / week counter) and the
    # reminders cron on this; without it a US client renders on IST.
    "timezone",
    # Which front the app renders ("v2" = the new Sequoya shell, unset =
    # today's app). The app is served from Fly, so without this key the switch
    # set on the Mac never reaches the phone and the client stays on today's
    # app. app-shell.ts decides; tests/test_app_shell_field.py pins this key.
    "app_shell",
    # Coach's switch for menu grams in the new app (meal-macros.ts nutrientsShown).
    "app_nutrients",
    # Courses given in the client's own app (client-courses.ts), e.g. Calm Gut.
    "courses",
    # Released results (new front, step 5): the switch, its note, and the
    # computed markers that hold body age. Read only when results are shared.
    "results_shared_on",
    "results_shared_note",
    # Released progress (Your progress): the snapshot date, the coach's note and
    # her weight switch (progress-view.ts). Nothing shows until she shares.
    "progress_shared_on",
    "progress_shared_note",
    "progress_hide_weight",
    "lab_markers",
    "lab_markers_date",
    # Coach-set inputs to the daily targets (day_targets.py).
    "carb_level",
    "fibre_g",
    "intake_date",
    "next_contact_date",
    "active_conditions",
    # The mind-body gate. Without it the Fly copy silently falls back to
    # "off", so the coach opens a client on the Mac and the app never shows
    # the reads — the exact allowlist trap intake fields fall into.
    "mind_body_depth",
    "mind_body_shared",
    # The coach's chosen EFT scripts. Same trap, found 2026-08-13: the drip
    # override `mindbody_eft` was already projected (below) but `eft_themes`
    # never was, so a coach-set theme list stayed on the Mac and the app fell
    # back to autoDetectEftThemes. That auto-detect keys "cravings" off /sugar/,
    # which matched Kamla's PREDIABETES condition text and handed a
    # health-anxiety client a cravings script. cl-005's themes had never applied
    # either. Unlocking EFT without projecting the themes is half a decision.
    "eft_themes",
    "goals",
    "dietary_preference",
    "foods_to_avoid",
    "non_negotiables",
    "ayurveda_constitution",
    "ayurveda_assessment",
    "cycle_status",
    # Cycle-sync data drives the client app's computed seed-cycling section
    # (which seeds to eat today = follicular flax+pumpkin vs luteal
    # sesame+sunflower). Client-updatable via the in-app "period started"
    # reset (save-app-period.py).
    "last_menstrual_period",
    "last_period_end_date",
    "cycle_length_days",
    "cycle_regularity",
    "pregnancy_status",
    "lactation_started",
    "app_token",
    "app_token_created_at",
    "lab_reference_ranges",
    # consult-tier ("discovery") app: tier + credit window + the Starting Map.
    # engagement_status drives the Fly tier resolver (signed_up → package);
    # discovery_call_date drives the 15-day upgrade-credit countdown;
    # discovery_summary is the client-facing orientation artifact (no protocol).
    "engagement_status",
    "discovery_call_date",
    "discovery_summary",
    # the ₹999 short-call credit: the Fly Foundation pay route reads it to charge
    # ₹11,001 instead of ₹12,000. Without it here the credit never reaches Fly.
    "triage_call_date",
    "triage_paid_at",
    # the body age report credit: the report fee comes off the Foundation session
    # for 14 days after the report date (foundationPriceFor). The pay page is
    # served from Fly, so without these two the buyer is charged the full price.
    # Only the type and the date go to Fly; findings and tags stay on the Mac.
    "body_age_report_kind",
    "body_age_report_date",
    # Sequoya "Founding 20". founding_member → the "Founding member" mark in the
    # app + on the growing tree. gifted_foundation_session → the /foundation
    # page shows the gift card (not the pay step) and the Fly pay route refuses
    # to charge. DELIBERATELY ABSENT: founding_splus_rate_inr (the locked
    # Sequoya+ rate is private — never on Fly) and founding_gift (coach-side
    # bookkeeping). tests/test_founding_member_fields.py pins both halves.
    "founding_member",
    "gifted_foundation_session",
    # "one app link, intake inside": the discovery onboarding stage resolver reads
    # these. intake_token → the in-app "Start my intake" link (already a public Fly
    # credential — the intake form is a public Fly route); intake_submitted_at →
    # advances the stage past onboarding. Both non-PHI; the raw intake_form_draft is
    # still NOT projected. expires_at/short_code keep the staged intake link valid.
    "intake_token",
    "intake_token_expires_at",
    "intake_short_code",
    "intake_submitted_at",
    # app-read fields beyond the original intake-stub set (audited across
    # client-app.ts + recipes.ts on 2026-06-15 — these ARE consumed by the app)
    "known_allergies",
    # Milk-protein allergy vs lactose intolerance (fmdb/plan/dairy.py). Read by
    # the app's Dairy-free / Lactose-free chip and by the meal-photo check's
    # allergy line (allergyPromptLine). Without these, Fly reads a "Milk"
    # allergy with no type and treats it as an unconfirmed milk allergy.
    "dairy_reaction_type",
    "tolerates_ghee",
    "medical_history",
    # What they are actually taking. Sits in the same class as known_allergies and
    # medical_history, both already projected — and it is the list a client or their
    # family most often wants to check against what the plan is asking of them.
    # Deliberately ONLY the plain list: the nine intake medication BUCKETS
    # (acid_suppressants, statins_bp_diabetes, …) stay behind, per the
    # minimise-the-public-box rule above.
    "current_medications",
    "current_supplements",
    "measurements",
    # The coach's "+ Log entry" time-series. `measurements` alone is ONE flat
    # snapshot, so without this the app's Progress chart could only ever plot a
    # single coach reading — every earlier weigh-in / BP the coach logged was
    # invisible to the client. Her own self-logged rows arrive via
    # health_snapshots (already staged), so the chart was showing half the
    # story. Per-entry `notes` is a COACH note and is stripped below.
    "measurements_log",
    "ayurveda_enabled",
    "mindbody_eft",  # mind-body drip coach override: auto | unlocked | locked
    "mindbody_sleep",
    "plan_modules",  # gates app layers (e.g. schussler_salts tissue-salt section)
    # plan end-game (graduation → maintenance/grace/library). The app-mode
    # resolver (app-mode.ts) reads maintenance_status + maintenance_paid_through
    # to drive MAINTENANCE/GRACE/LIBRARY; back_on_track_plan is the self-serve
    # flare-reset card shown in the maintenance + library floors. Non-PHI.
    "maintenance_status",
    "maintenance_started_on",
    "maintenance_paid_through",
    "maintenance_term_months",
    "back_on_track_plan",
    # weight_loss goal + travel/illness week_overrides. The app reads these for
    # the weight-loss card AND the travel-extension (pause the plan clock, show
    # the travel card). Coach-only subfields (notes_for_coach + each override's
    # `reason`) are stripped below before staging.
    "weight_loss",
    # The coach's food diary switch (docs/FOOD_DIARY_PLAN.md). The client card
    # and /api/app-diary on Fly read it; without it here a diary started on the
    # Mac never opens in the app. Its `focus` is the coach's own note and is
    # stripped below.
    "food_diary",
    # The coach's morning + evening blood pressure ask (bp-tracking.ts): the
    # Today card on Fly reads it.
    "bp_tracking",
    # A follow-up questionnaire the coach asked for (questionnaires.ts). Only
    # while it is unanswered: dropped in _stage_one once an answer is on the Mac.
    "questionnaire_ask",
)

# Coach-only fields stripped from the plan before it reaches the public Fly box —
# never client-facing, and would otherwise serialise into the app's RSC payload.
# maintenance_exception is the coach's own reasoning (lab values, her decision)
# for letting one maintenance plan past the supplement rules; no app surface reads it.
_PLAN_PRIVATE_KEYS = ("notes_for_coach", "ai_sanity_check", "status_history", "catalogue_snapshot",
                      "maintenance_exception")

#: The ONLY keys projected for an ancestor (superseded / revoked) plan.
#
# Why ancestors need to exist here at all: programme-tenure.ts sums
# `weeksWithCoach` across the whole supersede chain, and client-app.ts finds that
# chain with `priorPlansForClient()`, which reads `superseded/` and `revoked/`.
# Those buckets were never projected, so on Fly the chain was always length 1 and
# tenure collapsed to the current phase — which handed Nidhi Jain a week-1 sapling
# in place of the fruiting tree she had grown over twelve weeks (2026-08-02). The
# tenure fix itself was correct; it was starved of its input on the public host.
#
# Why a STUB and not the plan: tenure reads dates and pointers only. None of the
# clinical payload — nutrition, supplement_protocol, hypothesized_drivers,
# lab_orders, referrals, baseline_snapshot — is ever consulted, so none of it is
# projected. An ancestor stub therefore adds NO new clinical PHI to the public
# box: the slug and the supersede pointer are already implied by the published
# plan's own `supersedes` field, and the rest is period metadata.
#
# Keep this list minimal. If a future consumer needs another ancestor field, add
# that one field — do not switch to projecting whole ancestor plans.
_TENURE_STUB_KEYS = (
    "slug",
    "client_id",
    "supersedes",
    "version",
    "status",
    "plan_period_start",
    "plan_period_weeks",
    "plan_period_recheck_date",
    "meal_plan_started_on",
    "supplements_started_on",
)

#: Buckets holding a client's earlier phases, mirroring priorPlansForClient().
_ANCESTOR_BUCKETS = ("superseded", "revoked")


def _published_files(root: Path, plan_slug: str) -> list[Path]:
    d = root / "published"
    if not d.exists():
        return []
    return sorted(d.glob(f"{plan_slug}-v*.yaml"))


def _stage_ancestor_stubs(yaml, auth: Path, stag: Path, client_id: str) -> int:
    """Project metadata-only stubs for this client's earlier phases.

    Returns the number of stubs written. Idempotent: rewrites each stub every
    call and deletes stubs for ancestors that no longer exist authoritatively
    (a phase un-superseded, or the client's history pruned).

    Best-effort by design — the caller must not fail a stage because an ancestor
    was unreadable. Without stubs tenure degrades to "this plan only", which is
    exactly the pre-2026-08-13 behaviour, not a crash.
    """
    written = 0
    for bucket in _ANCESTOR_BUCKETS:
        auth_dir, stag_dir = auth / bucket, stag / bucket
        keep: set[str] = set()
        if auth_dir.is_dir():
            for p in sorted(auth_dir.glob("*.y*ml")):
                try:
                    d = yaml.safe_load(p.read_text()) or {}
                except Exception:
                    continue
                if d.get("client_id") != client_id:
                    continue
                stub = {k: d[k] for k in _TENURE_STUB_KEYS if k in d}
                if not stub.get("slug"):
                    continue  # unusable for chain building
                stub["_projection"] = "tenure-stub"  # so nothing mistakes it for a full plan
                stag_dir.mkdir(parents=True, exist_ok=True)
                (stag_dir / p.name).write_text(
                    yaml.safe_dump(stub, sort_keys=False, allow_unicode=True)
                )
                keep.add(p.name)
                written += 1
        # Drop stale stubs for THIS client only — never touch another client's files.
        if stag_dir.is_dir():
            for p in sorted(stag_dir.glob("*.y*ml")):
                if p.name in keep:
                    continue
                try:
                    old = yaml.safe_load(p.read_text()) or {}
                except Exception:
                    continue
                if old.get("client_id") == client_id:
                    p.unlink(missing_ok=True)
    return written


def _latest_published_slug_for(yaml, root: Path, client_id: str) -> str:
    """Highest-version published plan slug for a client, or "" if none. Lets a
    staged discovery client auto-upgrade to package staging the moment a plan
    ships, even if the publish path didn't explicitly re-stage them."""
    d = root / "published"
    if not d.exists():
        return ""
    best_slug, best_v = "", -1
    for p in sorted(d.glob("*-v*.yaml")):
        try:
            data = yaml.safe_load(p.read_text()) or {}
        except Exception:
            continue
        if data.get("client_id") != client_id:
            continue
        v = data.get("version")
        v = v if isinstance(v, int) else 0
        if v > best_v:
            best_v = v
            best_slug = str(data.get("slug") or p.stem.rsplit("-v", 1)[0])
    return best_slug


def _intake_active(d: dict) -> bool:
    """Is an intake / top-up in progress? True when a token exists AND hasn't
    expired. A finalized client whose single-use token was cleared (or whose
    top-up token has since expired) is NOT active, so its staged client.yaml gets
    minimised. Conservative on missing/unparseable expiry (treat as active)."""
    d = d or {}
    tok = str(d.get("intake_token") or "").strip()
    if not tok:
        return False
    exp = str(d.get("intake_token_expires_at") or "").strip()
    if not exp:
        return True
    try:
        dt = datetime.fromisoformat(exp.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt > datetime.now(timezone.utc)
    except Exception:
        return True


def _stage_one(yaml, auth: Path, stag: Path, client_id: str, plan_slug: str) -> dict:
    counts = {"plan_files": 0, "letters": 0, "sessions_staged": 0, "tenure_stubs": 0}

    # plan-less "discovery" (consult-tier) client: an app_token but no published
    # plan. Stage ONLY the trimmed client.yaml (app_token + discovery fields +
    # lab vault) — no published plan, no letters. plan_slug == "" signals this;
    # the app's loader resolves tier from engagement_status + plan presence.
    discovery = not plan_slug

    # 1. sanitized published plan(s) — package clients only
    if not discovery:
        plan_published = False
        (stag / "published").mkdir(parents=True, exist_ok=True)
        for p in _published_files(auth, plan_slug):
            d = yaml.safe_load(p.read_text()) or {}
            for k in _PLAN_PRIVATE_KEYS:
                d.pop(k, None)
            (stag / "published" / p.name).write_text(
                yaml.safe_dump(d, sort_keys=False, allow_unicode=True)
            )
            counts["plan_files"] += 1
            plan_published = True
        if not plan_published:
            return {"ok": False, "error": f"plan not published: {plan_slug}", **counts}
        # Purge sibling staged plans for this client from an earlier phase.
        # _refresh's purge below only fires for the marker's OWN plan_slug
        # going unpublished — a superseded slug's marker gets overwritten to
        # the new slug on re-stage, so the old file was never revisited and
        # lingered forever. A client should only ever have ONE staged
        # published plan; anything else here is a stale orphan (2026-07-02 —
        # cl-005 got stuck on a leftover superseded copy this way).
        for p in (stag / "published").glob("*-v*.yaml"):
            if p.name.startswith(f"{plan_slug}-v"):
                continue
            try:
                sib = yaml.safe_load(p.read_text()) or {}
            except Exception:
                continue
            if sib.get("client_id") == client_id:
                p.unlink(missing_ok=True)

        # 1b. ancestor tenure stubs — metadata only, so the growing tree and
        # every other accrued-progress surface can see the whole chain. See
        # _TENURE_STUB_KEYS for why this is a stub and not the plan.
        try:
            counts["tenure_stubs"] = _stage_ancestor_stubs(yaml, auth, stag, client_id)
        except Exception as e:  # pragma: no cover - never fail a stage on this
            print(f"WARN: ancestor stub projection failed for {client_id}: {e}", file=sys.stderr)

    # 2. client.yaml — app keys merged over any existing staging stub
    auth_client = _auth_person(auth, client_id) / "client.yaml"
    if not auth_client.exists():
        return {"ok": False, "error": f"client not found: {client_id}", **counts}
    adata = yaml.safe_load(auth_client.read_text()) or {}
    sdir = stag / "clients" / client_id
    sdir.mkdir(parents=True, exist_ok=True)
    s_client = sdir / "client.yaml"
    existing = {}
    if s_client.exists():
        try:
            existing = yaml.safe_load(s_client.read_text()) or {}
        except Exception:
            existing = {}
    # PHI minimisation (2026-06-15): once intake is finished, rebuild the staged
    # client.yaml from ONLY the app-relevant allowlist (_APP_CLIENT_KEYS +
    # trimmed health_snapshots) — the raw intake submission (intake_form_draft +
    # the Tier-1 screening inventories, medication / reproductive / COVID history,
    # body-signs, etc.) is NOT projected to the public Fly box. While an intake or
    # top-up is in progress we keep the existing file intact so the public intake
    # form's live draft + prefill survive; the next refresh after submit minimises.
    intake_active = _intake_active(adata) or _intake_active(existing)
    merged = dict(existing) if intake_active else {}
    for k in _APP_CLIENT_KEYS:
        if k in adata:
            merged[k] = adata[k]
        elif intake_active:
            # key removed in authoritative (e.g. a coach reset a mind-body
            # override back to auto) → drop it from the preserved staged file too,
            # so removals propagate even while an intake/top-up is in progress.
            merged.pop(k, None)
    merged["client_id"] = client_id
    # Trimmed health snapshots — ONLY what the client app reads (the lab vault
    # + body-composition charts): each snapshot's date + lab_values +
    # measurements. Drops source / linked_session_id / medications / conditions
    # to keep the PHI footprint on the public Fly box minimal.
    snaps = adata.get("health_snapshots")
    if isinstance(snaps, list):
        trimmed_snaps = []
        for snap in snaps:
            if not isinstance(snap, dict):
                continue
            t = {}
            if snap.get("date") is not None:
                t["date"] = snap.get("date")
            if isinstance(snap.get("lab_values"), list):
                t["lab_values"] = snap.get("lab_values")
            if isinstance(snap.get("measurements"), dict):
                t["measurements"] = snap.get("measurements")
            if t.get("lab_values") or t.get("measurements"):
                trimmed_snaps.append(t)
        if trimmed_snaps:
            merged["health_snapshots"] = trimmed_snaps
        else:
            merged.pop("health_snapshots", None)
    else:
        merged.pop("health_snapshots", None)
    # measurements_log: each entry may carry a coach `notes` string written from
    # the dashboard's "+ Log entry" form ("BP taken after the stairs" etc.).
    # The numbers are the client's own and belong in her chart; the note is a
    # coach sticky and must not reach the public Fly box.
    mlog = merged.get("measurements_log")
    if isinstance(mlog, list):
        merged["measurements_log"] = [
            {k: v for k, v in e.items() if k != "notes"} if isinstance(e, dict) else e
            for e in mlog
        ]
    # weight_loss: strip coach-only text before it reaches the public Fly box.
    # notes_for_coach is explicitly "never sent to client"; each week_override's
    # `reason` is a coach sticky note (e.g. "work trip with client lunches").
    # The app only needs the goal numbers + each override's dates/context/
    # location/mode — those stay.
    wl = merged.get("weight_loss")
    if isinstance(wl, dict):
        wl = dict(wl)
        wl.pop("notes_for_coach", None)
        ovs = wl.get("week_overrides")
        if isinstance(ovs, list):
            wl["week_overrides"] = [
                {k: v for k, v in o.items() if k != "reason"}
                if isinstance(o, dict) else o
                for o in ovs
            ]
        merged["weight_loss"] = wl
    # food_diary: `focus` is the coach's private note ("protein", "what she
    # snacks on") — the app needs only the dates and status.
    if _questionnaire_answered(_auth_person(auth, client_id), merged.get("questionnaire_ask")):
        merged.pop("questionnaire_ask", None)
    fd = merged.get("food_diary")
    if isinstance(fd, dict):
        merged["food_diary"] = {k: v for k, v in fd.items() if k != "focus"}
    # Daily nutrient targets (scripts/day_targets.py) are decided HERE, from
    # the full Mac record: lab results and the rest never reach Fly. New-app
    # clients only. Coach-side `notes` and the kidney menu figure stay home.
    if merged.get("app_shell") == "v2":
        try:
            from day_targets import day_targets as _day_targets

            # The plan's diet line ("Moderate-protein, …") sets the protein band.
            _pat = None
            for _pf in _published_files(auth, plan_slug)[-1:] if plan_slug else []:
                _pat = ((yaml.safe_load(_pf.read_text()) or {}).get("nutrition") or {}).get("pattern")
            dt = _day_targets(adata, None, _pat)
            # Alcohol answer, plan by plan (scripts/alcohol_risk.py): one
            # yes/no, never the reason.
            try:
                from alcohol_risk import alcohol_risk as _alcohol_risk

                _plan = None
                for _pf in _published_files(auth, plan_slug)[-1:] if plan_slug else []:
                    _plan = yaml.safe_load(_pf.read_text()) or {}
                merged["alcohol_risk"] = bool(_alcohol_risk(adata, _plan))
            except Exception as e:
                merged["alcohol_risk"] = True  # unknown: the gentle "skip it"
                print(f"[app-staging] alcohol_risk failed for {adata.get('client_id')}: {e}", file=sys.stderr)
            merged["day_targets"] = {k: v for k, v in dt.items() if k not in ("notes", "menu_protein_g", "record", "kcal_now")}
        except Exception as e:  # a target failure must never stop the copy
            merged.pop("day_targets", None)
            print(f"[app-staging] day_targets failed for {adata.get('client_id')}: {e}", file=sys.stderr)
    s_client.write_text(yaml.safe_dump(merged, sort_keys=False, allow_unicode=True))

    # 3. letters (md + html + sidecars) + the send log. The app trusts ONLY
    # letters recorded in _send_log.yaml, and sent letters sometimes carry a
    # successor plan slug — so stage the log plus every file matching the
    # published slug OR any slug that appears in the log.
    auth_mp = _auth_person(auth, client_id) / "meal-plans"
    # discovery clients have no plan_slug → an empty prefix would match EVERY
    # file; skip letters entirely for them (they have no plan/letters anyway).
    if not discovery and auth_mp.exists():
        smp = sdir / "meal-plans"
        smp.mkdir(parents=True, exist_ok=True)
        prefixes = {plan_slug}
        send_log = auth_mp / "_send_log.yaml"
        if send_log.exists():
            shutil.copy2(send_log, smp / "_send_log.yaml")
            try:
                for entry in yaml.safe_load(send_log.read_text()) or []:
                    s = (entry or {}).get("plan_slug")
                    if s:
                        prefixes.add(s)
            except Exception:
                pass
        for f in auth_mp.iterdir():
            if f.is_file() and any(f.name.startswith(p) for p in prefixes):
                shutil.copy2(f, smp / f.name)
                counts["letters"] += 1

    # 4. app-relevant sessions (wellbeing trend), copy-if-missing
    auth_sess = _auth_person(auth, client_id) / "sessions"
    if auth_sess.exists():
        ssess = sdir / "sessions"
        ssess.mkdir(parents=True, exist_ok=True)
        for f in sorted(auth_sess.glob("*.yaml")):
            dest = ssess / f.name
            if dest.exists():
                continue
            try:
                sdata = yaml.safe_load(f.read_text()) or {}
            except Exception:
                continue
            if (
                sdata.get("poll_response")
                or sdata.get("checkin_response")
                or sdata.get("msq_response")
                # programme feedback: the app reads it to know which stage is
                # already answered, so it must not re-ask after a restage.
                or sdata.get("feedback_response")
            ):
                shutil.copy2(f, dest)
                counts["sessions_staged"] += 1

    # 5. buy links for /supplements
    links = auth / "supplement_links.yaml"
    if links.exists():
        shutil.copy2(links, stag / "supplement_links.yaml")

    # 5b. coach app-overrides (hidden remedy suggestions) — the app loader
    # filters from this, so Fly must carry it (added 2026-06-12)
    ov = _auth_person(auth, client_id) / "app-overrides.yaml"
    if ov.exists():
        shutil.copy2(ov, sdir / "app-overrides.yaml")

    # 5c. lab orders — the coach creates `recommended` orders on the Mac; the
    # client pays on Fly (the webhook flips them to `paid`, reverse-mirrored back
    # in _refresh). Forward-stage newest-wins: a coach edit propagates, but a Fly
    # `paid` status (already mirrored to auth before this runs in _refresh) is
    # preserved rather than clobbered back to `recommended`.
    auth_orders = _auth_person(auth, client_id) / "orders"
    if auth_orders.exists():
        sord = sdir / "orders"
        sord.mkdir(parents=True, exist_ok=True)
        for f in auth_orders.glob("*.yaml"):
            dest = sord / f.name
            try:
                if (not dest.exists()) or f.stat().st_mtime > dest.stat().st_mtime:
                    shutil.copy2(f, dest)
            except Exception:
                pass

    # 5d. maintenance payments (one-time orders + quarterly subscription records).
    # Created on Fly at pay/charge time; _refresh reverse-mirrors them to auth
    # before this runs. Forward-stage newest-wins keeps the staging copy consistent
    # (and propagates a coach-side comp) without clobbering a fresher Fly status.
    auth_maint = _auth_person(auth, client_id) / "maintenance"
    if auth_maint.exists():
        smnt = sdir / "maintenance"
        smnt.mkdir(parents=True, exist_ok=True)
        for f in auth_maint.glob("*.yaml"):
            dest = smnt / f.name
            try:
                if (not dest.exists()) or f.stat().st_mtime > dest.stat().st_mtime:
                    shutil.copy2(f, dest)
            except Exception:
                pass

    # 5b. in-app chat written on the MAC → staging, so the client's app and
    # the coach app on Fly can both see her replies. Only the Mac's own file
    # moves in this direction; Fly's comes back the other way in _refresh.
    # Sending the whole thread would be wrong in the other direction too —
    # each host is the sole author of its own file, and that is what makes
    # the pair conflict-free.
    aperson = _auth_person(auth, client_id)
    mac_thread = aperson / "_thread.mac.jsonl"
    if mac_thread.exists():
        dest = sdir / mac_thread.name
        try:
            if (not dest.exists()) or mac_thread.stat().st_size > dest.stat().st_size:
                shutil.copy2(mac_thread, dest)
        except Exception:
            pass

    # 6. marker — rewritten ONLY when client_id/plan_slug actually change.
    #
    # The stamp moves on every run, and this file is Mutagen-synced to Fly,
    # which detects changes by content hash. Restamping all 18 markers every
    # few minutes kept them permanently "modified" on the Mac; when a Fly
    # deploy replaced the machine and the sync lost its ancestor state, that
    # turned into a conflict per marker on files whose only difference was the
    # timestamp (2026-08-09). Nothing reads staged_at — the consumers here
    # (_refresh below) and in intake-token-action.py use client_id, plan_slug
    # and mere existence — so leaving a stale stamp costs nothing, and the
    # field now means "when staging for this plan last changed".
    marker_path = sdir / "_app_staged.yaml"
    marker_ident = {"client_id": client_id, "plan_slug": plan_slug}
    prev = {}
    if marker_path.exists():
        try:
            prev = yaml.safe_load(marker_path.read_text()) or {}
        except Exception:
            prev = {}
    if {k: prev.get(k) for k in marker_ident} != marker_ident:
        marker_path.write_text(
            yaml.safe_dump(
                {**marker_ident, "staged_at": datetime.now(timezone.utc).isoformat()},
                sort_keys=False,
            )
        )
    return {"ok": True, **counts}


"""Body-measurement keys a client can self-log from the app's Progress sheet.
Snapshots use the canonical short BP keys (see lib/fmdb/measurements.ts)."""
_SELF_LOG_KEYS = ("weight_kg", "waist_cm", "hip_cm", "bp_systolic", "bp_diastolic", "hr_bpm")


def _mirror_self_logged_vitals(yaml, src: Path, dest: Path) -> int:
    """Fold client-app-logged vitals from the staged client.yaml back into the
    authoritative one. Returns 1 if `dest` changed, else 0.

    Scope is deliberately narrow: ONLY `health_snapshots` rows carrying body
    measurements or a mood score. Everything else in the staged file is a
    projection of the Mac's own data and must not flow backwards — the staged
    copy is trimmed (it drops `source`, medications, conditions), so a
    wholesale merge would erode the authoritative record.

    Merge rules, all chosen so this can only ever ADD information:
      · match by date; a new date appends a fresh snapshot
      · per key, only fill what the Mac does not already have — a coach
        correction on the dashboard always outranks the app's copy of it
      · lab_values are never touched (labs flow Mac → Fly, never back)
    """
    # A missing file or a half-written one mid-save is normal here (this runs
    # every minute); bail quietly and pick it up next pass.
    try:
        staged = yaml.safe_load(src.read_text()) or {}
    except Exception:
        return 0
    if not isinstance(staged, dict):
        return 0
    incoming = [s for s in (staged.get("health_snapshots") or []) if isinstance(s, dict)]
    if not incoming:
        return 0
    try:
        local = yaml.safe_load(dest.read_text()) or {}
    except Exception:
        return 0
    if not isinstance(local, dict):
        return 0

    snaps = local.get("health_snapshots")
    if not isinstance(snaps, list):
        snaps = []
    by_date = {s.get("date"): s for s in snaps if isinstance(s, dict) and s.get("date")}
    changed = False

    def _num(v):
        return v if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 else None

    for row in incoming:
        date = row.get("date")
        if not date:
            continue
        rm = row.get("measurements") if isinstance(row.get("measurements"), dict) else {}
        vitals = {k: _num(rm.get(k)) for k in _SELF_LOG_KEYS}
        vitals = {k: v for k, v in vitals.items() if v is not None}
        mood = _num(row.get("mood_score"))
        if not vitals and mood is None:
            continue  # a pure lab snapshot — Mac already owns it

        target = by_date.get(date)
        if target is None:
            target = {"date": date, "source": "client_app"}
            snaps.append(target)
            by_date[date] = target
            changed = True
        tm = target.get("measurements")
        if not isinstance(tm, dict):
            tm = {}
        for k, v in vitals.items():
            if _num(tm.get(k)) is None:   # never overwrite a coach-entered value
                tm[k] = v
                changed = True
        if tm:
            target["measurements"] = tm
        if mood is not None and _num(target.get("mood_score")) is None:
            target["mood_score"] = mood
            changed = True

    if not changed:
        return 0
    snaps.sort(key=lambda s: str(s.get("date") or ""))
    local["health_snapshots"] = snaps
    tmp = dest.with_suffix(f".tmp-{os.getpid()}")
    tmp.write_text(yaml.safe_dump(local, sort_keys=False, allow_unicode=True))
    tmp.replace(dest)
    return 1


def _mirror_food_diary(sdir: Path, auth_person: Path) -> "tuple[int, list[str]]":
    """Fly → Mac: every _food_diary.<host>.jsonl except the Mac's own, plus
    files/diary/*.jpg. Mac → Fly: _food_diary.mac.jsonl. Never deletes.
    Returns (files copied, errors)."""
    copied = 0
    errors: list = []
    for jf in sorted(sdir.glob("_food_diary.*.jsonl")):
        if jf.name == "_food_diary.mac.jsonl":
            continue  # the Mac owns that one; never copy it backwards
        dest = auth_person / jf.name
        try:
            if (not dest.exists()) or jf.stat().st_size > dest.stat().st_size:
                shutil.copy2(jf, dest)
                copied += 1
        except Exception as e:
            errors.append(f"diary-mirror: {e}")
    s_photos = sdir / "files" / "diary"
    if s_photos.is_dir():
        a_photos = auth_person / "files" / "diary"
        try:
            a_photos.mkdir(parents=True, exist_ok=True)
            for img in s_photos.glob("*.jpg"):
                dest = a_photos / img.name
                if not dest.exists():
                    shutil.copy2(img, dest)
                    copied += 1
        except Exception as e:
            errors.append(f"diary-photo-mirror: {e}")
    mac = auth_person / "_food_diary.mac.jsonl"
    if mac.exists():
        dest = sdir / mac.name
        try:
            if (not dest.exists()) or mac.stat().st_size > dest.stat().st_size:
                shutil.copy2(mac, dest)
                copied += 1
        except Exception as e:
            errors.append(f"diary-stage: {e}")
    return copied, errors


def _mirror_bp(yaml, sdir: Path, auth_person: Path) -> int:
    """Blood-pressure readings (src/lib/fmdb/bp-tracking.ts). Fly → Mac by
    union of lines, so a re-staged (shorter) Fly file never loses history; the
    Mac's copy goes back only when Fly has none. Then each day's figure on the
    record becomes that day's AVERAGE: the snapshot holds one value per date,
    and _mirror_self_logged_vitals alone would keep the morning's for ever.
    Only `client_app` snapshots are touched, never a lab's or the coach's."""
    name = "_bp.fly.jsonl"
    src, dest = sdir / name, auth_person / name
    changed = _merge_jsonl(src, dest, key=None) if src.exists() else 0
    if not dest.exists():
        return changed
    if not src.exists():
        shutil.copy2(dest, src)

    newest: dict = {}
    for ln in dest.read_text(encoding="utf-8").splitlines():
        try:
            r = json.loads(ln)
            if r["id"] not in newest or str(r["ts"]) >= str(newest[r["id"]]["ts"]):
                newest[r["id"]] = r
        except (ValueError, KeyError, TypeError):
            continue
    days: dict = {}
    for r in newest.values():
        days.setdefault(r.get("date"), []).append(r)

    person = auth_person / "client.yaml"
    local = yaml.safe_load(person.read_text()) or {}
    dirty = False
    for s in local.get("health_snapshots") or []:
        if not isinstance(s, dict) or s.get("source") != "client_app" or str(s.get("date")) not in days:
            continue
        rs = days[str(s["date"])]
        m = s.get("measurements") if isinstance(s.get("measurements"), dict) else {}
        want = {
            "bp_systolic": float(int(sum(r["sys"] for r in rs) / len(rs) + 0.5)),
            "bp_diastolic": float(int(sum(r["dia"] for r in rs) / len(rs) + 0.5)),
        }
        if any(m.get(k) != v for k, v in want.items()):
            s["measurements"] = {**m, **want}
            dirty = True
    if dirty:
        tmp = person.with_suffix(f".tmp-{os.getpid()}")
        tmp.write_text(yaml.safe_dump(local, sort_keys=False, allow_unicode=True))
        tmp.replace(person)
        changed = 1
    return changed


def _questionnaire_answered(person: Path, ask) -> bool:
    """True when an answer to this ask is already on the Mac. The answers are
    never copied back to Fly, so a purged Fly folder must not ask again."""
    ask_id = ask.get("id") if isinstance(ask, dict) else None
    if not ask_id:
        return False
    for f in person.glob("_questionnaires.*.jsonl"):
        for ln in f.read_text(encoding="utf-8").splitlines():
            try:
                if json.loads(ln).get("ask_id") == ask_id:
                    return True
            except (ValueError, AttributeError):
                continue
    return False


def _mirror_supply(sdir: Path, auth_person: Path) -> "tuple[int, list[str]]":
    """Fly → Mac only: _supply.<host>.jsonl, the client's own order/arrival taps
    (src/lib/fmdb/supply.ts). Append-only per host, so a bigger copy is newer.
    The Mac never writes one, so nothing goes the other way."""
    copied = 0
    errors: list = []
    for jf in sorted(sdir.glob("_supply.*.jsonl")):
        if jf.name == "_supply.mac.jsonl":
            continue
        dest = auth_person / jf.name
        try:
            if (not dest.exists()) or jf.stat().st_size > dest.stat().st_size:
                shutil.copy2(jf, dest)
                copied += 1
        except Exception as e:
            errors.append(f"supply-mirror: {e}")
    return copied, errors


def _mirror_menu_swaps(sdir: Path, auth_person: Path) -> "tuple[int, list[str]]":
    """Fly → Mac only: _menu_swaps.<host>.jsonl, the client's own meal swaps
    (src/lib/fmdb/menu-swaps.ts). Append-only per host, so a bigger copy is
    newer. The Mac never writes one, so nothing goes the other way."""
    copied = 0
    errors: list = []
    for jf in sorted(sdir.glob("_menu_swaps.*.jsonl")):
        if jf.name == "_menu_swaps.mac.jsonl":
            continue
        dest = auth_person / jf.name
        try:
            if (not dest.exists()) or jf.stat().st_size > dest.stat().st_size:
                shutil.copy2(jf, dest)
                copied += 1
        except Exception as e:
            errors.append(f"menu-swaps-mirror: {e}")
    return copied, errors


def _merge_jsonl(src: Path, dest: Path, key: "str | None") -> int:
    """Fold a JSONL log written on Fly into the authoritative copy on the Mac.

    Returns 1 if `dest` changed, else 0.

    Two merge modes, because the two logs the app writes differ in shape:

      key=None  — append-only (practice sessions). Union by identical line;
                  each record carries a microsecond timestamp, so two distinct
                  sessions can never collide.
      key="..." — upserted (daily ticks, one row per date). Union by that
                  field, newest `ts` wins, so a fuller end-of-day row replaces
                  the morning's rather than sitting beside it.

    Existing local rows are always preserved: Fly only holds what was written
    since the last re-stage, so this must never truncate the Mac's history.
    Malformed lines are kept rather than dropped — a parse failure is not a
    licence to delete somebody's record.
    """

    def read(p: Path) -> list:
        try:
            return [ln for ln in p.read_text(encoding="utf-8").splitlines() if ln.strip()]
        except OSError:
            return []

    fly = read(src)
    if not fly:
        return 0
    local = read(dest)

    if key is None:
        seen = set(local)
        merged = list(local)
        for ln in fly:
            if ln not in seen:
                seen.add(ln)
                merged.append(ln)
    else:
        by_key: dict = {}
        order: list = []
        for ln in local + fly:  # Fly second so it can win on an equal ts
            try:
                rec = json.loads(ln)
                k = rec.get(key)
                ts = str(rec.get("ts") or "")
            except (json.JSONDecodeError, AttributeError):
                order.append(ln)  # unparseable — carried through as-is
                continue
            if k is None:
                order.append(ln)
                continue
            prev = by_key.get(k)
            if prev is None:
                by_key[k] = (ts, ln)
                order.append(("key", k))
            elif ts >= prev[0]:
                by_key[k] = (ts, ln)
        merged = [by_key[o[1]][1] if isinstance(o, tuple) else o for o in order]

    if merged == local:
        return 0
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + f".tmp-{os.getpid()}")
    tmp.write_text("\n".join(merged) + "\n", encoding="utf-8")
    tmp.replace(dest)
    return 1


def _mirror_body_age_orders(yaml, auth: Path, stag: Path, out: dict) -> None:
    """Body age report orders are placed and paid on Fly (the public order page), in <root>/body-age-orders/.
    Bring them to the Mac, where the coach works them.

    One-way and narrow on purpose: a file is copied when the Mac does not have it, or when the Mac's copy is
    still `pending` and Fly's has since been settled (`paid` or `cancelled`). Once the Mac's copy is paid or
    further on, Fly's is never taken again, so nothing the coach has done to an order (records, booked,
    collected) can be overwritten by an older copy."""
    src = stag / "body-age-orders"
    if not src.is_dir():
        return
    dest_dir = auth / "body-age-orders"
    for f in sorted(src.glob("ba-*.yaml")):
        try:
            dest = dest_dir / f.name
            if dest.exists():
                mine = (yaml.safe_load(dest.read_text()) or {}).get("status")
                theirs = (yaml.safe_load(f.read_text()) or {}).get("status")
                if not (mine == "pending" and theirs in ("paid", "cancelled")):
                    continue
            dest_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(f, dest)
            out["body_age_orders_mirrored"] = out.get("body_age_orders_mirrored", 0) + 1
        except Exception as e:
            out["errors"].append(f"body-age-order-mirror {f.name}: {e}")


def _refresh(yaml, auth: Path, stag: Path) -> dict:
    out = {"refreshed": 0, "checkins_mirrored": 0, "purged": 0, "errors": []}
    _mirror_body_age_orders(yaml, auth, stag, out)
    clients_dir = stag / "clients"
    if not clients_dir.exists():
        return {"ok": True, **out}
    for sdir in sorted(clients_dir.iterdir()):
        marker = sdir / "_app_staged.yaml"
        if not marker.exists():
            continue
        try:
            m = yaml.safe_load(marker.read_text()) or {}
        except Exception:
            continue
        client_id = m.get("client_id") or sdir.name
        plan_slug = m.get("plan_slug") or ""

        # reverse-mirror: app check-ins, MSQ + feedback submissions written on Fly →
        # authoritative store
        ssess = sdir / "sessions"
        auth_sess = _auth_person(auth, client_id) / "sessions"
        if ssess.exists() and (_auth_person(auth, client_id)).exists():
            auth_sess.mkdir(parents=True, exist_ok=True)
            for pattern in ("*-app-checkin.yaml", "*-app-msq.yaml", "*-app-travel.yaml", "*-app-feedback.yaml"):
                for f in sorted(ssess.glob(pattern)):
                    dest = auth_sess / f.name
                    if not dest.exists():
                        shutil.copy2(f, dest)
                        out["checkins_mirrored"] += 1

        # reverse-mirror: lab orders updated on Fly (client paid → the webhook
        # flipped the order to `paid`) → authoritative store. Newest-wins by mtime
        # so a Fly status advance comes back. Runs BEFORE _stage_one re-stages, so
        # the Mac is current before it gets forward-staged again.
        sord = sdir / "orders"
        auth_ord = _auth_person(auth, client_id) / "orders"
        if sord.exists() and (_auth_person(auth, client_id)).exists():
            auth_ord.mkdir(parents=True, exist_ok=True)
            for f in sorted(sord.glob("*.yaml")):
                dest = auth_ord / f.name
                try:
                    if (not dest.exists()) or f.stat().st_mtime > dest.stat().st_mtime:
                        shutil.copy2(f, dest)
                        out["checkins_mirrored"] += 1
                except Exception as e:
                    out["errors"].append(f"{client_id} order-mirror: {e}")

        # reverse-mirror: maintenance payments written on Fly — both one-time
        # ORDERS (webhook flipped to paid) and quarterly SUBSCRIPTION charges
        # (subscription.charged set paid_through) → authoritative store, then
        # RECONCILE the latest window into client.yaml (the authoritative home of
        # maintenance_paid_through, which is one-way Mac→Fly). Newest-wins by mtime;
        # reconcile is idempotent (only advances the date forward). Unified rule:
        # a record's paid_through is non-null ⟺ a real payment landed, so we fold
        # in any record carrying a paid_through (pending/created records have null).
        smaint = sdir / "maintenance"
        auth_maint = _auth_person(auth, client_id) / "maintenance"
        auth_cdir = _auth_person(auth, client_id)
        if smaint.exists() and auth_cdir.exists():
            auth_maint.mkdir(parents=True, exist_ok=True)
            best_paid_through = None
            for f in sorted(smaint.glob("*.yaml")):
                dest = auth_maint / f.name
                try:
                    if (not dest.exists()) or f.stat().st_mtime > dest.stat().st_mtime:
                        shutil.copy2(f, dest)
                        out["checkins_mirrored"] += 1
                    # Fold paid_through from the STAGING source `f` (kept current with
                    # Fly = the payment write-origin), NOT the mtime-gated `dest` copy:
                    # if the copy was skipped (Mac mtime >= Fly mtime), reading dest
                    # would miss a fresh renewal and let coverage silently drift. Value
                    # is max-wins, so reading the freshest source is always correct.
                    rec = yaml.safe_load(f.read_text()) or {}
                    pt = rec.get("paid_through")
                    if isinstance(pt, str) and (best_paid_through is None or pt > best_paid_through):
                        best_paid_through = pt
                except Exception as e:
                    out["errors"].append(f"{client_id} maint-mirror: {e}")
            # fold the latest paid window into client.yaml (authoritative)
            cpath = auth_cdir / "client.yaml"
            if best_paid_through and cpath.exists():
                try:
                    cdoc = yaml.safe_load(cpath.read_text()) or {}
                    cur = cdoc.get("maintenance_paid_through")
                    if not isinstance(cur, str) or best_paid_through > cur:
                        cdoc["maintenance_paid_through"] = best_paid_through
                        cdoc["maintenance_status"] = "active"
                        if not cdoc.get("maintenance_started_on"):
                            from datetime import timedelta
                            cdoc["maintenance_started_on"] = (
                                datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)
                            ).strftime("%Y-%m-%d")
                        cpath.write_text(yaml.safe_dump(cdoc, sort_keys=False, allow_unicode=True))
                        out["checkins_mirrored"] += 1
                except Exception as e:
                    out["errors"].append(f"{client_id} maint-reconcile: {e}")

        # reverse-mirror: foundation-session payments written on Fly (the pay
        # webhook flipped the order to `paid`) → authoritative store, then fold
        # the paid stamp into client.yaml so the coach's overview reflects it.
        # Same discipline as maintenance: newest-wins by mtime; the stamp on
        # client.yaml only changes when a newer paid record appears. A pay order
        # is CREATED on Fly and marked paid there, so this is the ONLY path by
        # which the coach's Mac learns the foundation session was paid.
        sfound = sdir / "foundation"
        auth_found = _auth_person(auth, client_id) / "foundation"
        if sfound.exists() and auth_cdir.exists():
            auth_found.mkdir(parents=True, exist_ok=True)
            best_paid = None  # (paid_at, payment_id) of the newest paid order
            for f in sorted(sfound.glob("*.yaml")):
                dest = auth_found / f.name
                try:
                    if (not dest.exists()) or f.stat().st_mtime > dest.stat().st_mtime:
                        shutil.copy2(f, dest)
                        out["checkins_mirrored"] += 1
                    rec = yaml.safe_load(f.read_text()) or {}
                    if rec.get("status") == "paid":
                        pa = rec.get("paid_at")
                        if isinstance(pa, str) and (best_paid is None or pa > best_paid[0]):
                            best_paid = (pa, rec.get("razorpay_payment_id"))
                except Exception as e:
                    out["errors"].append(f"{client_id} foundation-mirror: {e}")
            cpath = auth_cdir / "client.yaml"
            if best_paid and cpath.exists():
                try:
                    cdoc = yaml.safe_load(cpath.read_text()) or {}
                    if cdoc.get("foundation_session_paid_at") != best_paid[0]:
                        cdoc["foundation_session_paid_at"] = best_paid[0]
                        if best_paid[1]:
                            cdoc["foundation_session_payment_id"] = best_paid[1]
                        cpath.write_text(yaml.safe_dump(cdoc, sort_keys=False, allow_unicode=True))
                        out["checkins_mirrored"] += 1
                except Exception as e:
                    out["errors"].append(f"{client_id} foundation-reconcile: {e}")

        # reverse-mirror: app open timestamps (adoption tracking) — UNION
        # merge, never overwrite: Fly appends new opens between cron runs
        # while the authoritative copy holds the full history.
        s_opens = sdir / "_app_opens.yaml"
        a_opens = _auth_person(auth, client_id) / "_app_opens.yaml"
        if s_opens.exists() and (_auth_person(auth, client_id)).exists():
            try:
                fly_list = (yaml.safe_load(s_opens.read_text()) or {}).get("opens") or []
                auth_list = []
                if a_opens.exists():
                    auth_list = (yaml.safe_load(a_opens.read_text()) or {}).get("opens") or []
                merged = sorted(set(str(x) for x in auth_list) | set(str(x) for x in fly_list))[-2000:]
                if merged != auth_list:
                    a_opens.write_text(yaml.safe_dump({"opens": merged}, sort_keys=False))
            except Exception as e:
                out["errors"].append(f"{client_id} opens-merge: {e}")

        # reverse-mirror: in-app chat written on Fly → authoritative store.
        # The thread is split one file PER WRITING HOST (_thread.fly.jsonl,
        # _thread.mac.jsonl) precisely so this copy can never conflict: Fly
        # owns its file, the Mac owns its own, and neither is ever the
        # destination of the other. Append-only, so a straight copy of the
        # newer file is always correct — no merge, nothing to lose.
        auth_person = _auth_person(auth, client_id)
        if auth_person.exists():
            for tf in sorted(sdir.glob("_thread.*.jsonl")):
                if tf.name == "_thread.mac.jsonl":
                    continue  # the Mac owns that one; never copy it backwards
                dest = auth_person / tf.name
                try:
                    if (not dest.exists()) or tf.stat().st_size > dest.stat().st_size:
                        shutil.copy2(tf, dest)
                        out["checkins_mirrored"] += 1
                except Exception as e:
                    out["errors"].append(f"{client_id} thread-mirror: {e}")

            # forward: the Mac's own thread file → staging, so the client app
            # and the coach app on Fly see her replies. Done HERE rather than
            # only in _stage_one because that path is gated on a published
            # plan, and a conversation must not depend on whether someone has
            # a plan yet.
            mac_thread = auth_person / "_thread.mac.jsonl"
            if mac_thread.exists():
                dest = sdir / mac_thread.name
                try:
                    if (not dest.exists()) or mac_thread.stat().st_size > dest.stat().st_size:
                        shutil.copy2(mac_thread, dest)
                        out["checkins_mirrored"] += 1
                except Exception as e:
                    out["errors"].append(f"{client_id} thread-stage: {e}")

            # reverse-mirror: chat PHOTOS written on Fly → authoritative store.
            # Without this the coach's desktop shows a message that says a
            # photo arrived and cannot display it, which reads as the app
            # losing the client's picture.
            #
            # Copy-only, never delete: the retention sweep is the only thing
            # allowed to remove media, and a mirror that mirrored deletions
            # would let one machine's sweep silently erase the other's copy.
            s_media = sdir / "files" / "chat"
            if s_media.is_dir():
                a_media = auth_person / "files" / "chat"
                try:
                    a_media.mkdir(parents=True, exist_ok=True)
                    for img in s_media.glob("*.jpg"):
                        dest = a_media / img.name
                        if not dest.exists():
                            shutil.copy2(img, dest)
                            out["checkins_mirrored"] += 1
                except Exception as e:
                    out["errors"].append(f"{client_id} media-mirror: {e}")

            # Food diary (docs/FOOD_DIARY_PLAN.md) — same two halves as the
            # chat. The client's photos + entries are written on Fly
            # (_food_diary.fly.jsonl, files/diary/*.jpg) and come back here;
            # the coach's corrections are written on the Mac
            # (_food_diary.mac.jsonl) and go out, so /m on Fly shows them.
            # One file per writing host, append-only, so a size-newer copy
            # is always right. Photos: copy-only, never delete.
            n, errs = _mirror_food_diary(sdir, auth_person)
            out["checkins_mirrored"] += n
            out["errors"].extend(f"{client_id} {e}" for e in errs)
            n, errs = _mirror_supply(sdir, auth_person)
            out["checkins_mirrored"] += n
            out["errors"].extend(f"{client_id} {e}" for e in errs)
            n, errs = _mirror_menu_swaps(sdir, auth_person)
            out["checkins_mirrored"] += n
            out["errors"].extend(f"{client_id} {e}" for e in errs)

        # reverse-mirror: push subscription (written on Fly when the client
        # toggles notifications on/off in settings) → authoritative store.
        # Fly is the sole writer; newest wins.
        s_push = sdir / "_push_subscription.yaml"
        a_push = _auth_person(auth, client_id) / "_push_subscription.yaml"
        if s_push.exists() and (_auth_person(auth, client_id)).exists():
            try:
                if (not a_push.exists()) or s_push.stat().st_mtime > a_push.stat().st_mtime:
                    shutil.copy2(s_push, a_push)
                    out["checkins_mirrored"] += 1
            except Exception as e:
                out["errors"].append(f"{client_id} push-mirror: {e}")

        # reverse-mirror: reminder preferences (written on Fly when the client
        # sets time-of-day reminders in settings) → authoritative store, where
        # the app-reminders cron reads them. Fly is the sole writer; newest
        # wins. NB: the cron's own _reminders_fired.yaml is Mac-only and is
        # deliberately NOT synced here — keeping fired-state off Fly prevents a
        # preference edit from clobbering it and causing a double-fire.
        s_rem = sdir / "_reminders.yaml"
        a_rem = _auth_person(auth, client_id) / "_reminders.yaml"
        if s_rem.exists() and (_auth_person(auth, client_id)).exists():
            try:
                if (not a_rem.exists()) or s_rem.stat().st_mtime > a_rem.stat().st_mtime:
                    shutil.copy2(s_rem, a_rem)
                    out["checkins_mirrored"] += 1
            except Exception as e:
                out["errors"].append(f"{client_id} reminders-mirror: {e}")

        # reverse-mirror: app-installed flag (written on Fly when the app runs
        # in standalone / home-screen mode → real adoption signal). Fly is the
        # sole writer (it preserves first_installed_at across confirmations);
        # newest wins, same as push.
        s_inst = sdir / "_app_installed.yaml"
        a_inst = _auth_person(auth, client_id) / "_app_installed.yaml"
        if s_inst.exists() and (_auth_person(auth, client_id)).exists():
            try:
                if (not a_inst.exists()) or s_inst.stat().st_mtime > a_inst.stat().st_mtime:
                    shutil.copy2(s_inst, a_inst)
                    out["checkins_mirrored"] += 1
            except Exception as e:
                out["errors"].append(f"{client_id} installed-mirror: {e}")

        # reverse-mirror: the two adherence logs the client app writes on Fly —
        # her daily checklist ticks and her guided-practice sessions.
        #
        # These were stranded. Every coach-side reader (the mind-body drip
        # panel, the daily-log panel, anything phasing built on top) resolves
        # ~/fm-plans on the Mac, while the app writes to the Fly staging tree —
        # so four clients had real practice sessions on Fly and the Mac showed
        # zero for all of them. Same trap as the client.yaml allowlist, in the
        # opposite direction: a file the APP writes is invisible to the coach
        # until it is mirrored here.
        #
        # Merge, never copy: the Mac holds the full history while Fly holds only
        # what was written since the last purge/re-stage, so a straight copy
        # would truncate the record.
        auth_person = _auth_person(auth, client_id)
        if auth_person.exists():
            # Daily ticks: ONE row per day, upserted on Fly as she ticks — so
            # merge by date and let the newest ts win.
            try:
                out["checkins_mirrored"] += _merge_jsonl(
                    sdir / "_daily_ticks.jsonl", auth_person / "_daily_ticks.jsonl", key="date"
                )
            except Exception as e:
                out["errors"].append(f"{client_id} ticks-mirror: {e}")
            # Practice sessions: append-only, many rows per day — union by
            # identical line (each carries a microsecond timestamp).
            try:
                out["checkins_mirrored"] += _merge_jsonl(
                    sdir / "_practice_log.jsonl", auth_person / "_practice_log.jsonl", key=None
                )
            except Exception as e:
                out["errors"].append(f"{client_id} practice-mirror: {e}")
            # Self-logged vitals — weight / waist / hip / BP / mood the CLIENT
            # taps into the app's Progress quick-log (save-app-body.py).
            #
            # These were being DESTROYED, not merely stranded. save-app-body.py
            # writes them into client.yaml, but on Fly that is the *staged*
            # client.yaml — and `_stage_one` below rebuilds that file from the
            # Mac's allowlist on the very next refresh, i.e. within a minute.
            # So a client logged her BP, saw it accepted, and sixty seconds
            # later it existed nowhere: never mirrored to the coach, then
            # overwritten on Fly. cl-009 has four health_snapshots and every
            # one carries `measurements: None`.
            #
            # Runs BEFORE _stage_one in this same pass, which is the only
            # window where the row still exists. Merge by date and never let a
            # staged row drop a value the Mac already holds — the Mac stays
            # authoritative; this rescues what only Fly ever saw.
            try:
                out["checkins_mirrored"] += _mirror_self_logged_vitals(
                    yaml, sdir / "client.yaml", auth_person / "client.yaml"
                )
            except Exception as e:
                out["errors"].append(f"{client_id} vitals-mirror: {e}")
            # After the vitals: it averages the day those just created.
            try:
                out["checkins_mirrored"] += _mirror_bp(yaml, sdir, auth_person)
            except Exception as e:
                out["errors"].append(f"{client_id} bp-mirror: {e}")
            # Questionnaire answers: Fly → Mac only, union by line.
            try:
                out["checkins_mirrored"] += _merge_jsonl(
                    sdir / "_questionnaires.fly.jsonl", auth_person / "_questionnaires.fly.jsonl", key=None
                )
            except Exception as e:
                out["errors"].append(f"{client_id} questionnaire-mirror: {e}")

        # plan revoked / superseded → purge the app artifacts from Fly
        if plan_slug and not _published_files(auth, plan_slug):
            for p in (stag / "published").glob(f"{plan_slug}-v*.yaml"):
                p.unlink(missing_ok=True)
            shutil.rmtree(sdir / "meal-plans", ignore_errors=True)
            # A live conversation OUTLIVES the plan. Dropping the marker here
            # would stop this client syncing altogether, and the first thing
            # they would notice is that messages to their coach stopped
            # arriving — the moment a plan is superseded is exactly when
            # someone is most likely to be asking about it. Plan artifacts go;
            # the thread and the marker that keeps it flowing stay.
            has_thread = any(sdir.glob("_thread.*.jsonl")) or any(
                _auth_person(auth, client_id).glob("_thread.*.jsonl")
            )
            if not has_thread:
                marker.unlink(missing_ok=True)
            out["purged"] += 1
            continue

        # discovery client (marker carries no plan) who now HAS a published plan
        # → upgrade the marker's plan so they re-stage as a full package client.
        # Their bookmarked /app link then flips from the discovery surface to the
        # full app in place. Belt-and-braces if the publish path didn't re-stage.
        if not plan_slug:
            upgraded = _latest_published_slug_for(yaml, auth, client_id)
            if upgraded:
                plan_slug = upgraded

        # otherwise re-stage so coach edits (doses, new letters, lab results, the
        # discovery summary) stay fresh — package (plan_slug set) OR discovery
        # (plan_slug ""). Wrapped so a single client's malformed / half-written
        # YAML (this cron runs every minute and can catch a plan or client.yaml
        # mid-save) can't raise out of _stage_one and abort the WHOLE refresh —
        # that silently freezes EVERY other client's app data on Fly until the
        # next clean run. Isolate per-client; surface the failure loudly.
        try:
            res = _stage_one(yaml, auth, stag, client_id, plan_slug)
        except Exception as e:
            out["errors"].append(f"{client_id}: stage failed (retry next run): {e}")
            continue
        if res.get("ok"):
            out["refreshed"] += 1
        else:
            out["errors"].append(f"{client_id}: {res.get('error')}")
    return {"ok": True, **out}


def main() -> int:
    raw = sys.stdin.read()
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError as e:
        json.dump({"ok": False, "error": f"invalid JSON: {e}"}, sys.stdout)
        return 2

    stag = _staging_root()
    if stag is None:
        json.dump({"ok": True, "staging_disabled": True}, sys.stdout)
        return 0
    try:
        import yaml  # type: ignore
    except ImportError as e:
        json.dump({"ok": False, "error": f"pyyaml: {e}"}, sys.stdout)
        return 1

    # Parse with libyaml (the C scanner) instead of PyYAML's pure-Python one.
    #
    # This shim is the payload of a cron that fires EVERY MINUTE, and a refresh
    # re-stages every app client — ~940 YAML loads of big documents per run.
    # Profiled 2026-08-21: 97% of a 60-second refresh was inside safe_load, so
    # each run outlived its own 60s tick, runs overlapped, and the pile-up blew
    # the 90s shim timeout — surfacing as "app-staging-action.py produced no
    # output" every few minutes in the fm-coach log.
    #
    # CSafeLoader is not a laxer parser: it reuses PyYAML's own SafeConstructor
    # and Resolver and swaps only the scanner/parser/composer for the C ones, so
    # tag resolution is identical — including YAML 1.1 traps this repo has been
    # bitten by before (unquoted `15_30` is still the int 1530, see
    # dumpYaml/js-yaml note in CLAUDE.md). Verified across 18 such cases.
    #
    # Falls back to the pure-Python loader when the wheel has no libyaml, which
    # is only slow, never wrong. safe_dump is passed through untouched: writes
    # are 7 calls a run and none of the cost.
    _loader = getattr(yaml, "CSafeLoader", None) or yaml.SafeLoader
    fast_yaml = SimpleNamespace(
        safe_load=lambda stream: yaml.load(stream, Loader=_loader),
        safe_dump=yaml.safe_dump,
    )

    auth = _plans_root()
    action = payload.get("action") or ""
    if action == "stage":
        client_id = (payload.get("client_id") or "").strip()
        # plan_slug optional: "" stages a plan-less consult-tier ("discovery")
        # client (client.yaml + lab vault only).
        plan_slug = (payload.get("plan_slug") or "").strip()
        if not client_id:
            json.dump({"ok": False, "error": "client_id required"}, sys.stdout)
            return 2
        json.dump(_stage_one(fast_yaml, auth, stag, client_id, plan_slug), sys.stdout)
        return 0
    if action == "refresh":
        json.dump(_refresh(fast_yaml, auth, stag), sys.stdout)
        return 0
    json.dump({"ok": False, "error": f"unknown action: {action}"}, sys.stdout)
    return 2


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        # The reconcile cron runs every minute, so a `pm2 restart` (now fired
        # automatically after every build) routinely lands mid-refresh. pm2
        # SIGINTs the Node parent and this child dies with it — wherever the
        # interpreter happened to be standing, usually deep inside a
        # yaml.safe_load. KeyboardInterrupt is a BaseException, so it walks
        # straight through _refresh's and _stage_one's `except Exception`
        # guards and out to the top, printing a traceback that reads exactly
        # like a corrupt client.yaml. It is not: nothing was half-written, and
        # the next run a minute later picks up cleanly.
        #
        # Emit valid JSON so runShim reports an interrupted run instead of
        # "produced no output" + a misleading stack trace (2026-07-26: this
        # cost an hour of chasing a data bug that did not exist).
        json.dump({"ok": False, "interrupted": True,
                   "error": "interrupted mid-refresh (server restart) — retries next run"},
                  sys.stdout)
        raise SystemExit(0)
