from __future__ import annotations
import argparse
import os
import sys
from pathlib import Path

import yaml

# Auto-load .env from the fm-database project root so ANTHROPIC_API_KEY,
# FMDB_EXTRACTOR, FMDB_USER, etc. are available without requiring the user
# to `source .env` before every command. Silent no-op if dotenv isn't installed.
try:
    from dotenv import load_dotenv

    # override=True so .env wins over stale shell exports (e.g. an empty
    # ANTHROPIC_API_KEY left over from another project's setup script).
    load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=True)
except ImportError:
    pass

from .ingest import audit, staging
from .ingest.extractor import get_extractor
from .ingest.loaders import ATTACHMENT_EXTENSIONS, load_document, mime_for
from .ingest.types import IngestRequest
from .plan import storage as plan_storage
from .plan import prospects, renewals
from .plan import transitions as plan_transitions
from .plan import render as plan_render
from .plan.checker import check_plan
from .plan.models import (
    CatalogueSnapshot,
    Client,
    EducationModule,
    HypothesizedDriver,
    Plan,
    SupplementItem,
)
from .loader import (
    load_claim,
    load_claims,
    load_cooking_adjustment,
    load_cooking_adjustments,
    load_drug_depletion,
    load_drug_depletions,
    load_home_remedies,
    load_home_remedy,
    load_protocol,
    load_protocols,
    load_lab_panel,
    load_lab_panels,
    load_lab_test,
    load_lab_tests,
    load_titration_protocol,
    load_titration_protocols,
    load_tissue_salt,
    load_tissue_salts,
    load_somatic_map,
    load_somatic_maps,
    load_exercise,
    load_exercises,
    load_somatic_practice,
    load_somatic_practices,
    load_mechanism,
    load_mechanisms,
    load_source,
    load_sources,
    load_supplement,
    load_supplements,
    load_symptom,
    load_symptoms,
    load_topic,
    load_topics,
)
from .validator import validate_all

DATA_DIR = Path(__file__).resolve().parent.parent / "data"


def cmd_validate(args: argparse.Namespace) -> None:
    count, errors, warnings = validate_all(DATA_DIR)
    print(f"Checked {count} supplement(s)")
    if errors:
        print(f"\n{len(errors)} error(s):")
        for e in errors:
            print(f"  - {e}")
    if warnings:
        print(f"\n{len(warnings)} warning(s) — unresolved cross-refs (use `fmdb pending-refs` for full list):")
        for w in warnings[: 10 if not args.verbose else len(warnings)]:
            print(f"  ~ {w.render()}")
        if not args.verbose and len(warnings) > 10:
            print(f"  ... +{len(warnings) - 10} more (rerun with -v to see all)")
    if errors:
        sys.exit(1)
    if args.strict and warnings:
        print("\n--strict: warnings treated as errors.")
        sys.exit(1)
    if not errors and not warnings:
        print("All checks passed.")
    elif not errors:
        print("\nNo errors. Warnings are non-blocking.")


def cmd_pending_refs(args: argparse.Namespace) -> None:
    _, _, warnings = validate_all(DATA_DIR)
    xrefs = [w for w in warnings if w.is_xref]
    if not xrefs:
        print("(no unresolved cross-references)")
        return
    # Group by target so the user sees "what stubs am I owed?"
    by_target: dict = {}
    for w in xrefs:
        by_target.setdefault((w.target_kind, w.target_slug), []).append(w)
    for (kind, slug), refs in sorted(by_target.items()):
        print(f"\n{kind} {slug!r}  (referenced by {len(refs)})")
        for w in refs:
            print(f"  ← {w.source_entity} {w.source_slug}.{w.field}")


def _collect_session_selections(root: Path):
    """Yield (selected_symptoms, selected_topics) for every real session.

    Reads `<root>/clients/*/sessions/*.yaml`. Used to build the demand
    frontier — what topics/mechanisms the assessments actually reach.
    """
    sessions_glob = root / "clients"
    if not sessions_glob.exists():
        return
    for sess in sorted(sessions_glob.glob("*/sessions/*.yaml")):
        try:
            d = yaml.safe_load(sess.read_text()) or {}
        except Exception:
            continue
        if not isinstance(d, dict):
            continue
        yield (d.get("selected_symptoms") or [], d.get("selected_topics") or [])


def cmd_duplicates(args: argparse.Namespace) -> None:
    """Find near-duplicate catalogue entities before they accumulate.

    Cleanup is unbounded work; prevention is not. One session found five
    duplicate pairs (CoQ10 x3, mitochondrial, type-2-diabetes) that had sat
    unnoticed, every one of them with overlapping aliases so that alias lookups
    silently resolved last-wins by load order.
    """
    from .duplicates import (find_duplicates, fingerprint, load_baseline,
                             write_baseline, fix_shadow_aliases)
    from .validator import load_all

    loaded = load_all(DATA_DIR)
    findings = find_duplicates(loaded, near_threshold=args.threshold)

    if getattr(args, "fix_aliases", False):
        changes = fix_shadow_aliases(loaded, DATA_DIR)
        if not changes:
            print("No shadow aliases to fix (0 ALIAS_IS_SLUG findings).")
            return
        print(f"Stripped {len(changes)} alias(es) that shadowed a canonical slug:\n")
        for c in changes:
            print(f"  {c['entity_kind']}/{c['owner']}: removed alias "
                  f"{c['removed_alias']!r} (it is the slug of {c['shadowed_slug']!r})")
        print("\nRe-run `fmdb validate` and `fmdb duplicates --check-new` to confirm.")
        return

    if getattr(args, "write_baseline", False):
        n = write_baseline(DATA_DIR, findings)
        print(f"Baseline written: {n} accepted finding(s).")
        print("`fmdb duplicates --check-new` now fails only on findings NOT in it.")
        return

    if getattr(args, "check_new", False):
        # The ratchet. A hard gate on the total is useless when adoption starts
        # at 111 criticals — it just teaches everyone to pass --no-verify. Fail
        # on what is NEW; let the known backlog through and shrink it over time.
        base = load_baseline(DATA_DIR)
        fresh = [f for f in findings if fingerprint(f) not in base]

        if args.json:
            # Machine-readable ratchet, for the dashboard chip. Deliberately an
            # OBJECT, not the bare array plain `--json` emits: the caller needs
            # `known` to say "3 new, on top of 349 already accepted", and the
            # two shapes must stay distinguishable so nothing silently reads a
            # ratchet result as a full scan. Exit code is unchanged (1 when
            # something is new), so the payload arrives on the error's stdout.
            import json
            print(json.dumps({
                "new": [{
                    "check": f.kind, "entity_kind": f.entity_kind, "slugs": f.slugs,
                    "severity": f.severity, "detail": f.detail, "evidence": f.evidence,
                } for f in fresh],
                "known": len(findings),
            }, indent=2))
            if fresh:
                raise SystemExit(1)
            return

        if not fresh:
            print(f"No NEW duplicates ({len(findings)} known, all in baseline).")
            return
        print(f"{len(fresh)} NEW duplicate candidate(s) not in the baseline:\n")
        for f in fresh:
            print("  " + f.render())
        print("\nIf these are genuine, merge them (keeping the retired slug as an")
        print("alias). If a finding is a false positive, and ONLY then, re-run")
        print("`fmdb duplicates --write-baseline` to accept it.")
        raise SystemExit(1)
    if args.kind:
        findings = [f for f in findings if f.entity_kind == args.kind]
    if args.critical:
        findings = [f for f in findings if f.severity == "CRITICAL"]

    if args.json:
        import json
        print(json.dumps([{
            "check": f.kind, "entity_kind": f.entity_kind, "slugs": f.slugs,
            "severity": f.severity, "detail": f.detail, "evidence": f.evidence,
        } for f in findings], indent=2))
        return

    if not findings:
        print("No duplicate candidates found.")
        return

    import collections
    by_check = collections.Counter(f.kind for f in findings)
    n_crit = sum(1 for f in findings if f.severity == "CRITICAL")
    print(f"{len(findings)} duplicate candidate(s), {n_crit} critical")
    print("  " + "  ".join(f"{k}={v}" for k, v in by_check.most_common()))
    print()
    shown = collections.Counter()
    for f in findings:
        if not args.verbose and shown[f.kind] >= 15:
            continue
        shown[f.kind] += 1
        print("  " + f.render())
    if not args.verbose:
        for k, v in by_check.items():
            if v > 15:
                print(f"  ... +{v - 15} more {k} (use -v)")
    if n_crit:
        raise SystemExit(1)


def cmd_orphans(args: argparse.Namespace) -> None:
    """List catalogue entities the assessment can never reach.

    Two modes:
      - default: STRUCTURAL orphans — entities that EXIST and validate, but
        nothing points at them through the edges the assess subgraph walks
        (the failure that hid beta-glucuronidase-deconjugation).
      - --demand: also DEMAND orphans — links resolve, but no assessment
        you've actually run reaches them (the "added a tea, it never shows
        up" failure). Built from real session selections in the plans root.
    """
    from .validator import find_orphans, load_all

    loaded = load_all(DATA_DIR)

    coverage = None
    kwargs: dict = {}
    if getattr(args, "demand", False):
        from .assess.subgraph import DEMAND_KINDS, build_demand_coverage
        root = _plans_root(args)
        coverage = build_demand_coverage(loaded, _collect_session_selections(root))
        kwargs = dict(
            demand_reachable={k: coverage.reachable(k) for k in DEMAND_KINDS},
            demand_scope_frontier=coverage.scope_frontier,
            demand_sessions=coverage.n_sessions,
        )

    orphans = find_orphans(loaded, **kwargs)
    if args.kind:
        orphans = [o for o in orphans if o.kind == args.kind]
    if args.blocking:
        orphans = [o for o in orphans if o.blocking]

    if args.json:
        import json
        # Bare array — the dashboard chip (catalogue-orphan-action.ts) guards on
        # Array.isArray. `category` is additive; consumers ignore unknown fields.
        print(json.dumps([
            {"kind": o.kind, "slug": o.slug, "display_name": o.display_name,
             "reason": o.reason, "blocking": o.blocking, "category": o.category}
            for o in orphans
        ], indent=2))
        return

    if coverage is not None:
        n_hr = len(loaded.home_remedies)
        seen_hr = len(coverage.reachable("home_remedies"))
        # Split the invisible home remedies into the two fixes.
        fr = coverage.scope_frontier
        cap = relink = 0
        for hr in loaded.home_remedies:
            if hr.slug in coverage.reachable("home_remedies"):
                continue
            links = set(hr.linked_to_topics or []) | set(hr.linked_to_mechanisms or [])
            if links & fr:
                cap += 1
            else:
                relink += 1
        print(f"Demand coverage: replayed {coverage.n_sessions} real assessment(s). "
              f"{seen_hr}/{n_hr} home remedies surface in >=1.\n"
              f"Of the {n_hr - seen_hr} that don't: {cap} are cap/tier casualties "
              f"(reachable but crowded out — use a Protocol or direct-add), "
              f"{relink} are retrieval-dead (re-link to an in-demand topic).\n")

    if not orphans:
        print("(no orphans — every entity is reachable by the assessment)")
        return

    by_kind: dict = {}
    for o in orphans:
        by_kind.setdefault(o.kind, []).append(o)

    n_block = sum(1 for o in orphans if o.blocking)
    n_demand = sum(1 for o in orphans if o.category == "demand")
    n_struct = len(orphans) - n_block - n_demand
    print(f"{len(orphans)} orphan(s) — {n_block} assessment-blocking, "
          f"{n_struct} structural-secondary, {n_demand} demand-unreachable\n")
    order = ["mechanism", "supplement", "claim", "protocol",
             "cooking_adjustment", "home_remedy", "symptom"]
    for kind in sorted(by_kind, key=lambda k: order.index(k) if k in order else 99):
        items = by_kind[kind]
        n_d = sum(1 for o in items if o.category == "demand")
        if items[0].blocking:
            flag = "[BLOCKING]"
        elif n_d == len(items):
            flag = "[demand]"
        elif n_d:
            flag = "[mixed]"
        else:
            flag = "[secondary]"
        print(f"{flag} {kind} ({len(items)})")
        shown = items if args.verbose else items[:15]
        for o in shown:
            tag = " ·demand" if o.category == "demand" else ""
            print(f"   {o.slug}  —  {o.display_name}{tag}")
        if len(items) > len(shown):
            print(f"   ... +{len(items) - len(shown)} more (use -v)")
        print()
    if n_block:
        print("Fix a BLOCKING orphan by adding it to the key_mechanisms / "
              "related_mechanisms / linked_to_* of an in-scope entity, then re-run.")
    if n_demand:
        print("Fix a DEMAND orphan by linking it to a topic/mechanism your "
              "assessments actually select (see the frontier), or add it to a "
              "client's plan directly.")


# ---------------------------------------------------------------------------
# Backlog triage
# ---------------------------------------------------------------------------


_STUB_KIND_DIR = {
    "topic": "topics",
    "mechanism": "mechanisms",
    "symptom": "symptoms",
    "supplement": "supplements",
    "cooking_adjustment": "cooking_adjustments",
    "home_remedy": "home_remedies",
}

# Heuristic noise-detection. A backlog item is "noisy" (likely prose, not an
# entity name) if any of these patterns hit. Tuned conservatively — false
# positives waste a coach's time, false negatives just leave items in the queue.
_NOISE_TOKENS = (
    " and ", " or ", " to ", " is ", " are ", " was ", " were ",
    " lowers ", " raises ", " triggers ", " causes ", " inhibits ",
    " stimulates ", " activates ", " reduces ", " increases ",
    " from ", " of the ", " into ", " during ", " between ",
)


def _is_noise(name: str) -> tuple[bool, str]:
    n = name.strip()
    if not n:
        return True, "empty"
    if len(n.split()) > 5:
        return True, f">5 words ({len(n.split())})"
    nl = " " + n.lower() + " "
    for tok in _NOISE_TOKENS:
        if tok in nl:
            return True, f"contains {tok.strip()!r}"
    if n.endswith(("?", ".")) and " " in n:
        return True, "looks like a sentence"
    if n[0].isdigit() and "%" in n:
        return True, "looks like a stat ('50% rise...')"
    return False, ""


def _slugify(name: str) -> str:
    import re
    s = name.lower().strip()
    s = re.sub(r"[^a-z0-9]+", "-", s)
    return s.strip("-")


def cmd_remedy_feature(args: argparse.Namespace) -> None:
    """Pin / unpin a home remedy so the assessment force-includes it past the
    size-cap whenever it's in scope. Text-surgical edit (preserves YAML)."""
    from .loader import load_home_remedies

    path = DATA_DIR / "home_remedies" / f"{args.slug}.yaml"
    if not path.exists():
        print(f"error: no home remedy '{args.slug}' at {path}")
        raise SystemExit(1)
    want = not args.off
    text = path.read_text()
    d = yaml.safe_load(text) or {}
    if bool(d.get("featured", False)) == want:
        print(f"{args.slug}: already featured={want} — no change")
        return

    lines = text.splitlines(keepends=True)
    new_line = f"featured: {'true' if want else 'false'}\n"
    for i, ln in enumerate(lines):
        if ln.lstrip().startswith("featured:") and not ln.startswith(" "):
            lines[i] = new_line
            break
    else:
        # insert before `sources:` (featured precedes it in the model), else before evidence_tier
        anchor = next((i for i, ln in enumerate(lines) if ln.startswith("sources:")), None)
        if anchor is None:
            anchor = next((i for i, ln in enumerate(lines) if ln.startswith("evidence_tier:")), len(lines))
        lines.insert(anchor, new_line)
    path.write_text("".join(lines))

    # Re-validate: the file must still load as a valid HomeRemedy.
    try:
        load_home_remedies(DATA_DIR)
    except Exception as e:  # pragma: no cover - defensive
        path.write_text(text)  # roll back
        print(f"error: edit produced an invalid remedy, rolled back: {e}")
        raise SystemExit(1)
    print(f"{args.slug}: featured={want}. It will now be force-included in any "
          f"assessment where it's in scope (its links match the selection).")


def cmd_remedies_featured(args: argparse.Namespace) -> None:
    """List every home remedy currently pinned (featured=True)."""
    from .loader import load_home_remedies

    feats = [hr for hr in load_home_remedies(DATA_DIR) if getattr(hr, "featured", False)]
    if not feats:
        print("(no featured home remedies — pin one with: fmdb remedy-feature <slug>)")
        return
    print(f"{len(feats)} featured home remedy(ies):")
    for hr in sorted(feats, key=lambda h: h.slug):
        topics = ", ".join(hr.linked_to_topics[:4]) or "(no topic links)"
        print(f"   {hr.slug}  —  {hr.display_name}\n      in scope for: {topics}")


def cmd_backlog_list(args: argparse.Namespace) -> None:
    from . import backlog as backlog_mod
    items = backlog_mod.list_items(DATA_DIR, status=None if args.status == "all" else args.status)
    if args.kind:
        items = [it for it in items if it.get("kind") == args.kind]
    if args.search:
        s = args.search.lower()
        items = [it for it in items if s in it.get("name", "").lower()]
    if args.limit:
        items = items[: args.limit]
    if not items:
        print("(no backlog items match)")
        return
    for it in items:
        marker = {"open": " ", "added": "✓", "rejected": "✗"}.get(it.get("status"), "?")
        print(f"  [{marker}] {it['id']}  {it['kind']:12s}  ({it.get('seen_count', 1)}×)  {it['name']}")


def cmd_backlog_show(args: argparse.Namespace) -> None:
    from . import backlog as backlog_mod
    items = backlog_mod._load(DATA_DIR)
    for it in items:
        if it.get("id") == args.id:
            print(yaml.safe_dump(it, sort_keys=False, allow_unicode=True))
            return
    print(f"backlog item not found: {args.id}", file=sys.stderr)
    sys.exit(2)


def cmd_backlog_clean(args: argparse.Namespace) -> None:
    """Heuristic auto-reject obvious noise."""
    from . import backlog as backlog_mod
    items = backlog_mod.list_items(DATA_DIR, status="open")
    rejects = []
    for it in items:
        is_noise, reason = _is_noise(it.get("name", ""))
        if is_noise:
            rejects.append((it, reason))
    if not rejects:
        print("(no obvious noise found in open items)")
        return
    print(f"Found {len(rejects)} candidate rejections (of {len(items)} open):\n")
    by_reason: dict = {}
    for it, reason in rejects:
        by_reason.setdefault(reason, []).append(it)
    for reason, group in sorted(by_reason.items(), key=lambda x: -len(x[1])):
        print(f"  {len(group):4d}  reason={reason}")
        for it in group[:3]:
            print(f"          [{it['id']}] {it['kind']:10s}  {it['name']}")
        if len(group) > 3:
            print(f"          ... +{len(group) - 3} more")
    if not args.apply:
        print(f"\n(dry-run — pass --apply to mark all {len(rejects)} as rejected)")
        return
    for it, reason in rejects:
        backlog_mod.update_status(DATA_DIR, it["id"], "rejected", note=f"auto-cleaned: {reason}")
    print(f"\n✓ Marked {len(rejects)} items as rejected.")


def cmd_backlog_promote(args: argparse.Namespace) -> None:
    """Promote a backlog item to a stub catalogue YAML + mark item as added."""
    from datetime import date as _date
    from . import backlog as backlog_mod
    items = backlog_mod._load(DATA_DIR)
    item = next((it for it in items if it.get("id") == args.id), None)
    if not item:
        print(f"backlog item not found: {args.id}", file=sys.stderr)
        sys.exit(2)
    kind = args.kind or item["kind"]
    if kind not in _STUB_KIND_DIR:
        print(f"can't promote {kind!r} via stub — author manually", file=sys.stderr)
        sys.exit(2)

    slug = args.slug or _slugify(item["name"])
    display_name = args.display_name or item["name"]
    target = DATA_DIR / _STUB_KIND_DIR[kind] / f"{slug}.yaml"
    if target.exists() and not args.force:
        print(f"❌ already exists: {target}\n   pass --force to overwrite", file=sys.stderr)
        sys.exit(2)

    user = args.updated_by
    today = _date.today().isoformat()
    stub: dict = {
        "slug": slug,
        "display_name": display_name,
    }
    # `aliases` is supported on entities-with-aliases (topic, mechanism, symptom)
    # but NOT on supplement / cooking_adjustment / home_remedy. Add per-kind below.
    if kind in ("topic", "mechanism", "symptom"):
        stub["aliases"] = []
    # Kind-specific required fields with stub defaults
    if kind == "topic":
        stub["summary"] = (item.get("why") or f"Stub for {display_name}; needs full authoring.").strip()
        stub["evidence_tier"] = "fm_specific_thin"
    elif kind == "mechanism":
        stub["category"] = "other"
        stub["summary"] = (item.get("why") or f"Stub for {display_name}; needs full authoring.").strip()
        stub["evidence_tier"] = "fm_specific_thin"
    elif kind == "symptom":
        stub["category"] = "other"
        stub["severity"] = "common"
        stub["description"] = (item.get("why") or f"Stub for {display_name}; needs full authoring.").strip()
    elif kind == "supplement":
        # Supplements have a denser required-field set (forms_available, dose, etc.)
        # Build the minimum that passes Pydantic + validator.
        stub["category"] = "other"
        stub["forms_available"] = []
        stub["typical_dose_range"] = {}
        stub["timing_options"] = []
        stub["take_with_food"] = "optional"
        stub["evidence_tier"] = "fm_specific_thin"
        stub["interactions"] = {"with_supplements": [], "with_medications": [], "with_foods": []}
        stub["contraindications"] = {"conditions": [], "medications": [], "life_stages": []}
        stub["linked_to_topics"] = []
        # Validator requires at least one source on supplements. If the backlog
        # item came from a MindMap mining pass, cite vitaone-mind-map-tool.
        # Otherwise leave a placeholder note so the validator surfaces the gap.
        if item.get("suggested_by") == "mindmap-mine":
            stub["sources"] = [{"id": "vitaone-mind-map-tool",
                                "location": (item.get("why") or "").strip(),
                                "quote": ""}]
        else:
            stub["sources"] = [{"id": "vitaone-mind-map-tool",
                                "location": "stub from backlog — needs proper citation",
                                "quote": ""}]
        stub["notes_for_coach"] = (item.get("why") or "").strip()
    elif kind in ("cooking_adjustment", "home_remedy"):
        stub["category"] = "other"
        stub["description"] = (item.get("why") or f"Stub for {display_name}").strip()
    stub["status"] = "active"
    stub["version"] = 1
    stub["updated_at"] = today
    stub["updated_by"] = user

    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(yaml.safe_dump(stub, sort_keys=False, allow_unicode=True))
    backlog_mod.update_status(DATA_DIR, args.id, "added",
                              note=f"promoted to {target.relative_to(DATA_DIR)}")
    print(f"✓ promoted: {target.relative_to(DATA_DIR)}")
    print(f"  → edit to fill in real content, then: fmdb show-{kind} {slug}")


_ALIAS_KINDS = {"topic", "mechanism", "symptom"}  # only these have aliases on the model
_TARGET_KIND_DIR = {
    "topic": "topics",
    "mechanism": "mechanisms",
    "symptom": "symptoms",
    "supplement": "supplements",
    "claim": "claims",
}


def cmd_backlog_attach(args: argparse.Namespace) -> None:
    """Attach a backlog item to an existing catalogue entity instead of
    promoting it to a new entity. Three modes:

    - `claim`: create a new Claim with statement=name, citing the source the
      item came from, linked to the target entity.
    - `alias`: append the backlog name as an alias of the target entity
      (only topic / mechanism / symptom support aliases).
    - `notes`: append the backlog context to the target entity's notes-like
      field (currently only supported for supplements via notes_for_coach).
    """
    from datetime import date as _date
    from . import backlog as backlog_mod
    items = backlog_mod._load(DATA_DIR)
    item = next((it for it in items if it.get("id") == args.id), None)
    if not item:
        print(f"backlog item not found: {args.id}", file=sys.stderr)
        sys.exit(2)

    mode = args.mode
    target_kind = args.target_kind
    target_slug = args.target_slug
    user = args.updated_by
    today = _date.today().isoformat()
    name = item.get("name", "").strip()
    why = (item.get("why") or "").strip()
    if target_kind not in _TARGET_KIND_DIR:
        print(f"unknown target kind: {target_kind}", file=sys.stderr)
        sys.exit(2)

    target_path = DATA_DIR / _TARGET_KIND_DIR[target_kind] / f"{target_slug}.yaml"
    if not target_path.exists():
        print(f"target entity not found: {target_path.relative_to(DATA_DIR)}", file=sys.stderr)
        sys.exit(2)

    if mode == "alias":
        if target_kind not in _ALIAS_KINDS:
            print(f"alias mode requires target kind in {sorted(_ALIAS_KINDS)}; got {target_kind!r}",
                  file=sys.stderr)
            sys.exit(2)
        target_doc = yaml.safe_load(target_path.read_text()) or {}
        aliases = target_doc.setdefault("aliases", []) or []
        if name in aliases:
            print(f"(alias {name!r} already on {target_kind}/{target_slug} — no change)")
        else:
            aliases.append(name)
            target_doc["aliases"] = aliases
            target_doc["updated_at"] = today
            target_doc["updated_by"] = user
            target_doc["version"] = int(target_doc.get("version", 1)) + 1
            target_path.write_text(yaml.safe_dump(target_doc, sort_keys=False, allow_unicode=True))
            print(f"✓ added alias {name!r} → {target_kind}/{target_slug}")

    elif mode == "claim":
        # Build a stub Claim that passes Pydantic + validator.
        slug = args.slug or _slugify(name)
        claim_path = DATA_DIR / "claims" / f"{slug}.yaml"
        if claim_path.exists() and not args.force:
            print(f"❌ claim already exists: {claim_path.relative_to(DATA_DIR)}\n"
                  f"   pass --force to overwrite, or use --slug to pick a different slug",
                  file=sys.stderr)
            sys.exit(2)
        link_field = {
            "topic": "linked_to_topics",
            "mechanism": "linked_to_mechanisms",
            "supplement": "linked_to_supplements",
        }.get(target_kind)
        if not link_field:
            # symptom and claim aren't valid claim-link targets in the model
            print(f"claim mode can't link to target kind {target_kind!r}; "
                  f"use topic / mechanism / supplement", file=sys.stderr)
            sys.exit(2)
        claim_doc: dict = {
            "slug": slug,
            "statement": name,
            "evidence_tier": args.evidence_tier or "fm_specific_thin",
            "rationale": "",
            "coaching_translation": "",
            "out_of_scope_notes": "",
            "caveats": [],
            "linked_to_topics": [],
            "linked_to_mechanisms": [],
            "linked_to_supplements": [],
            "sources": [{"id": "vitaone-mind-map-tool",
                         "location": why or f"backlog item {args.id}",
                         "quote": ""}],
            "version": 1,
            "status": "active",
            "updated_at": today,
            "updated_by": user,
        }
        claim_doc[link_field] = [target_slug]
        claim_path.write_text(yaml.safe_dump(claim_doc, sort_keys=False, allow_unicode=True))
        print(f"✓ created claim: claims/{slug}.yaml → linked to {target_kind}/{target_slug}")

    elif mode == "notes":
        if target_kind != "supplement":
            print(f"notes mode currently only supports supplement targets; "
                  f"got {target_kind!r}. Use claim or alias for other kinds.",
                  file=sys.stderr)
            sys.exit(2)
        target_doc = yaml.safe_load(target_path.read_text()) or {}
        existing = (target_doc.get("notes_for_coach") or "").rstrip()
        appendix = f"From MindMap: {name}"
        if why:
            appendix += f"  ({why})"
        target_doc["notes_for_coach"] = (
            f"{existing}\n\n{appendix}".strip() if existing else appendix
        )
        target_doc["updated_at"] = today
        target_doc["updated_by"] = user
        target_doc["version"] = int(target_doc.get("version", 1)) + 1
        target_path.write_text(yaml.safe_dump(target_doc, sort_keys=False, allow_unicode=True))
        print(f"✓ appended to {target_kind}/{target_slug}.notes_for_coach")

    else:
        print(f"unknown mode: {mode!r} (expected: claim | alias | notes)", file=sys.stderr)
        sys.exit(2)

    backlog_mod.mark_attached(
        DATA_DIR, args.id,
        attached_as=mode,
        target_kind=target_kind,
        target_slug=target_slug,
        note=args.note or "",
    )


def cmd_backlog_reject(args: argparse.Namespace) -> None:
    from . import backlog as backlog_mod
    result = backlog_mod.update_status(DATA_DIR, args.id, "rejected", note=args.note or "")
    if not result:
        print(f"backlog item not found: {args.id}", file=sys.stderr)
        sys.exit(2)
    print(f"✗ rejected: {result['name']!r}")


def cmd_list(args: argparse.Namespace) -> None:
    supps = load_supplements(DATA_DIR)
    if not supps:
        print("(no supplements)")
        return
    for s in supps:
        print(f"  {s.slug:30s}  {s.display_name:30s}  [{s.evidence_tier.value}]")


def cmd_show(args: argparse.Namespace) -> None:
    s = load_supplement(DATA_DIR, args.slug)
    print(f"{s.display_name}  ({s.slug})  v{s.version}  [{s.status.value}]")
    print(f"  Category:        {s.category.value}")
    print(f"  Forms:           {', '.join(f.value for f in s.forms_available)}")
    print("  Dose ranges:")
    for form, dr in s.typical_dose_range.items():
        print(f"    - {form}: {dr.min}-{dr.max} {dr.unit.value}")
    print(f"  Timing options:  {', '.join(t.value for t in s.timing_options)}")
    print(f"  Take with food:  {s.take_with_food.value}")
    print(f"  Evidence tier:   {s.evidence_tier.value}")
    print(f"  Topics linked:   {', '.join(s.linked_to_topics) or '(none)'}")
    if s.interactions.with_supplements:
        print("  Supplement interactions:")
        for i in s.interactions.with_supplements:
            spacing = f" ({i.hours}h apart)" if i.hours else ""
            print(f"    - {i.slug}: {i.type.value}{spacing} - {i.reason or ''}")
    if any([
        s.contraindications.conditions,
        s.contraindications.medications,
        s.contraindications.life_stages,
    ]):
        print("  Contraindications:")
        for c in s.contraindications.conditions:
            print(f"    - condition: {c}")
        for m in s.contraindications.medications:
            print(f"    - medication: {m}")
        for ls in s.contraindications.life_stages:
            print(f"    - life stage: {ls}")
    if s.notes_for_coach:
        print(f"  Notes for coach: {s.notes_for_coach.strip()}")
    if s.sources:
        print("  Sources:")
        for src in s.sources:
            quote = f' — "{src.quote}"' if src.quote else ""
            loc = f" [{src.location}]" if src.location else ""
            print(f"    - {src.id}{loc}{quote}")
    print(f"  Updated: {s.updated_at} by {s.updated_by}")


def cmd_sources(args: argparse.Namespace) -> None:
    sources = load_sources(DATA_DIR)
    if not sources:
        print("(no sources)")
        return
    for src in sources:
        print(f"  {src.id:35s}  {src.source_type.value:22s}  [{src.quality.value}]  {src.title}")


def cmd_show_source(args: argparse.Namespace) -> None:
    src = load_source(DATA_DIR, args.id)
    print(f"{src.title}  ({src.id})  v{src.version}  [{src.status.value}]")
    print(f"  Type:        {src.source_type.value}")
    print(f"  Quality:     {src.quality.value}")
    if src.authors:
        print(f"  Authors:     {', '.join(src.authors)}")
    if src.year:
        print(f"  Year:        {src.year}")
    if src.publisher:
        print(f"  Publisher:   {src.publisher}")
    if src.url:
        print(f"  URL:         {src.url}")
    if src.doi:
        print(f"  DOI:         {src.doi}")
    if src.internal_path:
        print(f"  Path:        {src.internal_path}")
    if src.notes:
        print(f"  Notes:       {src.notes.strip()}")
    print(f"  Updated:     {src.updated_at} by {src.updated_by}")


def cmd_topics(args: argparse.Namespace) -> None:
    topics = load_topics(DATA_DIR)
    if not topics:
        print("(no topics)")
        return
    for t in topics:
        print(f"  {t.slug:25s}  {t.display_name:30s}  [{t.evidence_tier.value}]")


def cmd_show_topic(args: argparse.Namespace) -> None:
    t = load_topic(DATA_DIR, args.slug)
    print(f"{t.display_name}  ({t.slug})  v{t.version}  [{t.status.value}]")
    if t.aliases:
        print(f"  Aliases:         {', '.join(t.aliases)}")
    print(f"  Evidence tier:   {t.evidence_tier.value}")
    print(f"  Summary:         {t.summary.strip()}")
    if t.common_symptoms:
        print("  Common symptoms:")
        for sym in t.common_symptoms:
            print(f"    - {sym}")
    if t.red_flags:
        print("  Red flags (refer out):")
        for rf in t.red_flags:
            print(f"    - {rf}")
    if t.related_topics:
        print(f"  Related topics:  {', '.join(t.related_topics)}")
    if t.key_mechanisms:
        print(f"  Mechanisms:      {', '.join(t.key_mechanisms)}")
    if t.coaching_scope_notes:
        print(f"  Coaching scope:  {t.coaching_scope_notes.strip()}")
    if t.clinician_scope_notes:
        print(f"  Clinician scope: {t.clinician_scope_notes.strip()}")
    if t.sources:
        print("  Sources:")
        for src in t.sources:
            quote = f' — "{src.quote}"' if src.quote else ""
            loc = f" [{src.location}]" if src.location else ""
            print(f"    - {src.id}{loc}{quote}")
    print(f"  Updated: {t.updated_at} by {t.updated_by}")


def cmd_claims(args: argparse.Namespace) -> None:
    claims = load_claims(DATA_DIR)
    if not claims:
        print("(no claims)")
        return
    for c in claims:
        topics = ",".join(c.linked_to_topics) or "-"
        print(f"  {c.slug:40s}  [{c.evidence_tier.value:20s}]  topics: {topics}")


def cmd_show_claim(args: argparse.Namespace) -> None:
    c = load_claim(DATA_DIR, args.slug)
    print(f"{c.slug}  v{c.version}  [{c.status.value}]  [{c.evidence_tier.value}]")
    print(f"  Statement:    {c.statement.strip()}")
    print(f"  Rationale:    {c.rationale.strip()}")
    if c.coaching_translation:
        print(f"  In session:   {c.coaching_translation.strip()}")
    if c.out_of_scope_notes:
        print(f"  Out of scope: {c.out_of_scope_notes.strip()}")
    if c.caveats:
        print("  Caveats:")
        for cv in c.caveats:
            print(f"    - {cv}")
    if c.linked_to_topics:
        print(f"  Topics:       {', '.join(c.linked_to_topics)}")
    if c.linked_to_mechanisms:
        print(f"  Mechanisms:   {', '.join(c.linked_to_mechanisms)}")
    if c.linked_to_symptoms:
        print(f"  Symptoms:     {', '.join(c.linked_to_symptoms)}")
    if c.linked_to_supplements:
        print(f"  Supplements:  {', '.join(c.linked_to_supplements)}")
    if c.sources:
        print("  Sources:")
        for src in c.sources:
            quote = f' — "{src.quote}"' if src.quote else ""
            loc = f" [{src.location}]" if src.location else ""
            print(f"    - {src.id}{loc}{quote}")
    print(f"  Updated: {c.updated_at} by {c.updated_by}")


def cmd_mechanisms(args: argparse.Namespace) -> None:
    mechs = load_mechanisms(DATA_DIR)
    if not mechs:
        print("(no mechanisms)")
        return
    for m in mechs:
        nalias = f"+{len(m.aliases)}a" if m.aliases else "    "
        print(f"  {m.slug:40s}  {m.category.value:14s} {nalias}  [{m.evidence_tier.value}]  {m.display_name}")


def cmd_show_mechanism(args: argparse.Namespace) -> None:
    m = load_mechanism(DATA_DIR, args.slug)
    print(f"{m.display_name}  ({m.slug})  v{m.version}  [{m.status.value}]")
    print(f"  Category:        {m.category.value}")
    print(f"  Evidence tier:   {m.evidence_tier.value}")
    if m.aliases:
        print(f"  Aliases:         {', '.join(m.aliases)}")
    print(f"  Summary:         {m.summary.strip()}")
    if m.upstream_drivers:
        print("  Upstream drivers:")
        for d in m.upstream_drivers:
            print(f"    - {d}")
    if m.downstream_effects:
        print("  Downstream effects:")
        for d in m.downstream_effects:
            print(f"    - {d}")
    if m.related_mechanisms:
        print(f"  Related:         {', '.join(m.related_mechanisms)}")
    if m.linked_to_topics:
        print(f"  Topics:          {', '.join(m.linked_to_topics)}")
    if m.sources:
        print("  Sources:")
        for src in m.sources:
            quote = f' — "{src.quote}"' if src.quote else ""
            loc = f" [{src.location}]" if src.location else ""
            print(f"    - {src.id}{loc}{quote}")
    print(f"  Updated: {m.updated_at} by {m.updated_by}")


def cmd_symptoms(args: argparse.Namespace) -> None:
    syms = load_symptoms(DATA_DIR)
    if not syms:
        print("(no symptoms)")
        return
    for s in syms:
        nalias = f"+{len(s.aliases)}a" if s.aliases else "    "
        print(f"  {s.slug:30s}  {s.category.value:14s} {s.severity.value:11s} {nalias}  {s.display_name}")


def cmd_show_symptom(args: argparse.Namespace) -> None:
    sym = load_symptom(DATA_DIR, args.slug)
    print(f"{sym.display_name}  ({sym.slug})  v{sym.version}  [{sym.status.value}]")
    print(f"  Category:        {sym.category.value}")
    print(f"  Severity:        {sym.severity.value}")
    if sym.aliases:
        print(f"  Aliases:         {', '.join(sym.aliases)}")
    print(f"  Description:     {sym.description.strip()}")
    if sym.when_to_refer:
        print(f"  When to refer:   {sym.when_to_refer.strip()}")
    if sym.linked_to_topics:
        print(f"  Topics:          {', '.join(sym.linked_to_topics)}")
    if sym.linked_to_mechanisms:
        print(f"  Mechanisms:      {', '.join(sym.linked_to_mechanisms)}")
    if sym.sources:
        print("  Sources:")
        for src in sym.sources:
            quote = f' — "{src.quote}"' if src.quote else ""
            loc = f" [{src.location}]" if src.location else ""
            print(f"    - {src.id}{loc}{quote}")
    print(f"  Updated: {sym.updated_at} by {sym.updated_by}")


def cmd_cooking_adjustments(args: argparse.Namespace) -> None:
    items = load_cooking_adjustments(DATA_DIR)
    if not items:
        print("(no cooking adjustments)")
        return
    for ca in items:
        print(f"  {ca.slug:35s}  {ca.category.value:14s}  [{ca.evidence_tier.value}]  {ca.display_name}")


def cmd_show_cooking_adjustment(args: argparse.Namespace) -> None:
    ca = load_cooking_adjustment(DATA_DIR, args.slug)
    print(f"{ca.display_name}  ({ca.slug})  v{ca.version}  [{ca.status.value}]")
    print(f"  Category:        {ca.category.value}")
    print(f"  Evidence tier:   {ca.evidence_tier.value}")
    if ca.aliases:
        print(f"  Aliases:         {', '.join(ca.aliases)}")
    print(f"  Summary:         {ca.summary.strip()}")
    if ca.benefits:
        print("  Benefits:")
        for b in ca.benefits:
            print(f"    - {b}")
    if ca.swap_from:
        print(f"  Replaces:        {', '.join(ca.swap_from)}")
    if ca.how_to_use:
        print(f"  How to use:      {ca.how_to_use.strip()}")
    if ca.cautions:
        print("  Cautions:")
        for c in ca.cautions:
            print(f"    - {c}")
    if ca.linked_to_topics:
        print(f"  Topics:          {', '.join(ca.linked_to_topics)}")
    if ca.linked_to_mechanisms:
        print(f"  Mechanisms:      {', '.join(ca.linked_to_mechanisms)}")
    if ca.sources:
        print("  Sources:")
        for s in ca.sources:
            quote = f' — "{s.quote}"' if s.quote else ""
            loc = f" [{s.location}]" if s.location else ""
            print(f"    - {s.id}{loc}{quote}")
    print(f"  Updated: {ca.updated_at} by {ca.updated_by}")


def cmd_home_remedies(args: argparse.Namespace) -> None:
    items = load_home_remedies(DATA_DIR)
    if not items:
        print("(no home remedies)")
        return
    for hr in items:
        print(f"  {hr.slug:35s}  {hr.category.value:18s}  [{hr.evidence_tier.value}]  {hr.display_name}")


def cmd_show_home_remedy(args: argparse.Namespace) -> None:
    hr = load_home_remedy(DATA_DIR, args.slug)
    print(f"{hr.display_name}  ({hr.slug})  v{hr.version}  [{hr.status.value}]")
    print(f"  Category:        {hr.category.value}")
    print(f"  Evidence tier:   {hr.evidence_tier.value}")
    if hr.aliases:
        print(f"  Aliases:         {', '.join(hr.aliases)}")
    print(f"  Summary:         {hr.summary.strip()}")
    if hr.indications:
        print(f"  Indications:     {', '.join(hr.indications)}")
    if hr.contraindications:
        print(f"  Contraindications: {', '.join(hr.contraindications)}")
    if hr.preparation:
        print(f"  Preparation:     {hr.preparation.strip()}")
    if hr.typical_dose:
        print(f"  Typical dose:    {hr.typical_dose.strip()}")
    if hr.duration:
        print(f"  Duration:        {hr.duration.strip()}")
    if hr.timing_notes:
        print(f"  Timing notes:    {hr.timing_notes.strip()}")
    if hr.linked_to_topics:
        print(f"  Topics:          {', '.join(hr.linked_to_topics)}")
    if hr.linked_to_mechanisms:
        print(f"  Mechanisms:      {', '.join(hr.linked_to_mechanisms)}")
    if hr.sources:
        print("  Sources:")
        for s in hr.sources:
            quote = f' — "{s.quote}"' if s.quote else ""
            loc = f" [{s.location}]" if s.location else ""
            print(f"    - {s.id}{loc}{quote}")
    print(f"  Updated: {hr.updated_at} by {hr.updated_by}")



def cmd_exercises(args: argparse.Namespace) -> None:
    items = load_exercises(DATA_DIR)
    if getattr(args, "modality", None):
        items = [e for e in items if e.modality.value == args.modality]
    if not items:
        print("(no exercises)")
        return
    for ex in items:
        blocks = sum(1 for c in ex.cautions if c.severity.value == "block")
        flags = "".join((
            "S" if ex.spinal_flexion else "-",      # spinal flexion
            "L" if ex.loads_spine else "-",         # loads spine
            "O" if ex.overhead else "-",            # overhead
            "F" if ex.requires_floor_transfer else "-",  # floor transfer
        ))
        print(f"  {ex.slug:32s}  {ex.modality.value:15s}  {ex.intensity_tier.value:12s}  "
              f"bal{ex.balance_demand}  imp:{ex.impact.value:8s}  {flags}  "
              f"{len(ex.levels)} lvl  {blocks} block  {ex.display_name}")
    print(f"\n  {len(items)} exercise(s).  Flags: S=spinal flexion  L=loads spine  "
          f"O=overhead  F=needs floor transfer")


def cmd_show_exercise(args: argparse.Namespace) -> None:
    ex = load_exercise(DATA_DIR, args.slug)
    print(f"{ex.display_name}  ({ex.slug})  v{ex.version}  [{ex.status.value}]")
    print(f"  Client sees:  {ex.name_for_client}")
    print(f"  Modality:     {ex.modality.value}   Tier: {ex.intensity_tier.value}   Position: {ex.position.value}")
    print(f"  Impact: {ex.impact.value}   Balance demand: {ex.balance_demand}/3   "
          f"Floor transfer: {ex.requires_floor_transfer}")
    print(f"  Spine — loads: {ex.loads_spine}   flexion: {ex.spinal_flexion}   "
          f"loaded rotation: {ex.loaded_spinal_rotation}   Overhead: {ex.overhead}")
    if ex.summary:
        print(f"  Summary:      {ex.summary.strip()}")
    if ex.why_it_works:
        print(f"  Why it works: {ex.why_it_works.strip()}")
    if ex.frequency:
        print(f"  Frequency:    {ex.frequency}")
    if ex.easier_variant or ex.harder_variant:
        print(f"  Ladder:       easier <- {ex.easier_variant or '—'}   |   harder -> {ex.harder_variant or '—'}")
    if ex.setup:
        print("  Setup:")
        for s in ex.setup:
            print(f"    - {s}")
    if ex.steps:
        print("  Steps:")
        for i, s in enumerate(ex.steps, 1):
            print(f"    {i}. {s}")
    if ex.levels:
        print("  Levels (easiest first):")
        for lv in ex.levels:
            sup = f"  [support: {lv.support}]" if lv.support else ""
            print(f"    {lv.level}: {lv.prescription}{sup}")
            if lv.note:
                print(f"       {lv.note}")
    if ex.cautions:
        print("  Cautions:")
        for c in ex.cautions:
            mark = "BLOCK  " if c.severity.value == "block" else "caution"
            print(f"    [{mark}] {c.condition} — {c.reason}")
            if c.modification:
                print(f"              → {c.modification}")
    for label, vals in (("Builds", ex.builds), ("Equipment", ex.equipment),
                        ("Joint stress", [r.value for r in ex.joint_stress]),
                        ("Refer out", ex.refer_out),
                        ("Topics", ex.linked_to_topics), ("Symptoms", ex.linked_to_symptoms)):
        if vals:
            print(f"  {label}:")
            for v in vals:
                print(f"    - {v}")
    if ex.notes_for_coach:
        print(f"  Notes: {ex.notes_for_coach.strip()}")
    if ex.sources:
        print("  Sources:")
        for c in ex.sources:
            print(f"    - {c.id}" + (f" ({c.location})" if c.location else ""))
    print(f"  Updated: {ex.updated_at} by {ex.updated_by}")


def cmd_somatic_practices(args: argparse.Namespace) -> None:
    items = load_somatic_practices(DATA_DIR)
    if not items:
        print("(no somatic practices)")
        return
    for sp in items:
        shape = sp.motion_shape or "-"
        secs = f"{sp.duration_seconds}s" if sp.duration_seconds else "—"
        print(f"  {sp.slug:34s}  {sp.category.value:12s}  {shape:16s}  {secs:>6s}  {len(sp.steps)} steps  {sp.display_name}")


def cmd_show_somatic_practice(args: argparse.Namespace) -> None:
    sp = load_somatic_practice(DATA_DIR, args.slug)
    print(f"{sp.display_name}  ({sp.slug})  v{sp.version}  [{sp.status.value}]")
    print(f"  Category:     {sp.category.value}   Region: {sp.body_region.value}   Position: {sp.position.value}")
    print(f"  Motion shape: {sp.motion_shape or '(unassigned — set by the clustering pass)'}")
    print(f"  Bilateral: {sp.bilateral}   Timed: {sp.timed}   Reps: {sp.reps or '—'}   Total: {sp.duration_seconds or '—'}s")
    if sp.summary:
        print(f"  Summary:      {sp.summary.strip()}")
    if sp.why_it_works:
        print(f"  Why it works: {sp.why_it_works.strip()}")
    if sp.steps:
        print("  Steps:")
        for i, st in enumerate(sp.steps, 1):
            secs = f" ({st.secs}s)" if st.secs else ""
            act = f" [{st.action}]" if st.action else ""
            print(f"    {i}. {st.label}{secs}{act} — {st.cue}")
    for label, vals in (("Equipment", sp.equipment), ("Contraindications", sp.contraindications),
                        ("Symptoms", sp.linked_to_symptoms), ("Topics", sp.linked_to_topics)):
        if vals:
            print(f"  {label}:")
            for v in vals:
                print(f"    - {v}")
    print(f"  Updated: {sp.updated_at} by {sp.updated_by}")


def cmd_somatic_maps(args: argparse.Namespace) -> None:
    items = load_somatic_maps(DATA_DIR)
    if not items:
        print("(no somatic maps)")
        return
    for sm in items:
        gate = "GATED" if sm.coach_only_note else ""
        print(f"  {sm.slug:34s}  {sm.target_kind.value:8s}  {sm.sensitivity.value:11s}  {len(sm.emotional_roots)} roots  {gate:5s}  {sm.display_name}")


def cmd_show_somatic_map(args: argparse.Namespace) -> None:
    sm = load_somatic_map(DATA_DIR, args.slug)
    print(f"{sm.display_name}  ({sm.slug})  v{sm.version}  [{sm.status.value}]")
    print(f"  Target:      {sm.target_kind.value} / {sm.target_slug}")
    print(f"  Sensitivity: {sm.sensitivity.value}")
    if sm.coach_only_note:
        print(f"  !! NEVER AUTO-SURFACE: {sm.coach_only_note.strip()}")
    if sm.emotional_roots:
        print("  Emotional roots:")
        for r in sm.emotional_roots:
            print(f"    - {r.pattern}: {r.note.strip()}" if r.note else f"    - {r.pattern}")
    if sm.reframe:
        print(f"  Reframe:     {sm.reframe.strip()}")
    if sm.inquiry_question:
        print(f"  Inquiry:     {sm.inquiry_question.strip()}")
    if sm.somatic_practice:
        print(f"  Practice:    {sm.somatic_practice}")
    ac = sm.also_consider
    for label, vals in (("supplements", ac.supplements), ("home remedies", ac.home_remedies),
                        ("cooking", ac.cooking_adjustments), ("practical", ac.practical)):
        if vals:
            print(f"  Also consider ({label}): " + ", ".join(vals))
    if sm.pattern_signals:
        print("  Pattern signals:")
        for v in sm.pattern_signals:
            print(f"    - {v}")
    if sm.differential_note:
        print(f"  Differential: {sm.differential_note.strip()}")
    print(f"  Updated: {sm.updated_at} by {sm.updated_by}")

def cmd_tissue_salts(args: argparse.Namespace) -> None:
    items = load_tissue_salts(DATA_DIR)
    if not items:
        print("(no tissue salts)")
        return
    for ts in items:
        num = f"#{ts.salt_number}" if ts.salt_number is not None else "—"
        print(f"  {ts.slug:28s}  {num:>5s}  {ts.category.value:20s}  [{ts.evidence_tier.value}]  {ts.display_name}")


def cmd_show_tissue_salt(args: argparse.Namespace) -> None:
    ts = load_tissue_salt(DATA_DIR, args.slug)
    print(f"{ts.display_name}  ({ts.slug})  v{ts.version}  [{ts.status.value}]")
    print(f"  Category:        {ts.category.value}")
    if ts.salt_number is not None:
        print(f"  Number:          {ts.salt_number}")
    if ts.mineral_compound:
        print(f"  Mineral:         {ts.mineral_compound}")
    if ts.standard_potency:
        print(f"  Potency:         {ts.standard_potency}")
    print(f"  Evidence tier:   {ts.evidence_tier.value}")
    if ts.aliases:
        print(f"  Aliases:         {', '.join(ts.aliases)}")
    if ts.tissue_affinity:
        print(f"  Tissue affinity: {', '.join(ts.tissue_affinity)}")
    if ts.key_indications:
        print("  Indications:")
        for i in ts.key_indications:
            print(f"    - {i}")
    if ts.facial_signs:
        print("  Facial signs:")
        for fs in ts.facial_signs:
            print(f"    - {fs}")
    if ts.typical_use:
        print(f"  Typical use:     {ts.typical_use.strip()}")
    if ts.combines_with:
        print(f"  Combines with:   {', '.join(ts.combines_with)}")
    if ts.component_salts:
        print(f"  Component salts: {', '.join(ts.component_salts)}")
    if ts.cautions:
        print("  Cautions:")
        for c in ts.cautions:
            print(f"    - {c}")
    if ts.india_brands:
        print(f"  India brands:    {', '.join(ts.india_brands)}")
    if ts.linked_to_topics:
        print(f"  Topics:          {', '.join(ts.linked_to_topics)}")
    if ts.linked_to_symptoms:
        print(f"  Symptoms:        {', '.join(ts.linked_to_symptoms)}")
    if ts.sources:
        print("  Sources:")
        for s in ts.sources:
            quote = f' — "{s.quote}"' if s.quote else ""
            loc = f" [{s.location}]" if s.location else ""
            print(f"    - {s.id}{loc}{quote}")
    if ts.notes_for_coach:
        print(f"  Notes for coach: {ts.notes_for_coach.strip()}")
    if ts.notes_for_client:
        print(f"  Notes for client: {ts.notes_for_client.strip()}")
    print(f"  Updated: {ts.updated_at} by {ts.updated_by}")


def cmd_protocols(args: argparse.Namespace) -> None:
    items = load_protocols(DATA_DIR)
    if not items:
        print("(no protocols)")
        return
    for pr in items:
        wks = f"{pr.typical_duration_weeks}w" if pr.typical_duration_weeks else "—"
        print(f"  {pr.slug:35s}  {pr.category.value:24s}  {wks:>4s}  [{pr.evidence_tier.value}]  {pr.display_name}")


def cmd_show_protocol(args: argparse.Namespace) -> None:
    pr = load_protocol(DATA_DIR, args.slug)
    print(f"{pr.display_name}  ({pr.slug})  v{pr.version}  [{pr.status.value}]")
    print(f"  Category:        {pr.category.value}")
    print(f"  Evidence tier:   {pr.evidence_tier.value}")
    if pr.typical_duration_weeks:
        print(f"  Duration:        {pr.typical_duration_weeks} weeks")
    if pr.aliases:
        print(f"  Aliases:         {', '.join(pr.aliases)}")
    print(f"  Summary:         {pr.summary.strip()}")
    if pr.indications:
        print("  Indications:")
        for i in pr.indications:
            print(f"    - {i}")
    if pr.contraindications:
        print("  Contraindications:")
        for c in pr.contraindications:
            print(f"    - {c}")
    if pr.phases:
        print("  Phases:")
        for ph in pr.phases:
            wks = f" ({ph.weeks}w)" if ph.weeks else ""
            print(f"    {ph.name}{wks}")
            if ph.summary:
                print(f"      {ph.summary.strip()}")
            for a in ph.key_actions:
                print(f"        - {a}")
    if pr.key_steps:
        print("  Key steps:")
        for k in pr.key_steps:
            print(f"    - {k}")
    if pr.foods_to_emphasise:
        print("  Foods to emphasise:")
        for f in pr.foods_to_emphasise:
            print(f"    - {f}")
    if pr.foods_to_remove:
        print("  Foods to remove:")
        for f in pr.foods_to_remove:
            print(f"    - {f}")
    if pr.supplements_typically_used:
        print(f"  Supplements:     {', '.join(pr.supplements_typically_used)}")
    if pr.expected_outcomes:
        print("  Expected outcomes:")
        for e in pr.expected_outcomes:
            print(f"    - {e}")
    if pr.cautions:
        print("  Cautions:")
        for c in pr.cautions:
            print(f"    - {c}")
    if pr.linked_to_topics:
        print(f"  Topics:          {', '.join(pr.linked_to_topics)}")
    if pr.linked_to_mechanisms:
        print(f"  Mechanisms:      {', '.join(pr.linked_to_mechanisms)}")
    if pr.linked_to_symptoms:
        print(f"  Symptoms:        {', '.join(pr.linked_to_symptoms)}")
    if pr.sources:
        print("  Sources:")
        for s in pr.sources:
            quote = f' — "{s.quote}"' if s.quote else ""
            loc = f" [{s.location}]" if s.location else ""
            print(f"    - {s.id}{loc}{quote}")
    if pr.notes_for_coach:
        print(f"  Notes for coach: {pr.notes_for_coach.strip()}")
    print(f"  Updated: {pr.updated_at} by {pr.updated_by}")


def cmd_drug_depletions(args: argparse.Namespace) -> None:
    items = load_drug_depletions(DATA_DIR)
    if not items:
        print("(no drug depletions)")
        return
    for dd in items:
        n = len(dd.depletes)
        print(f"  {dd.slug:32s}  {dd.drug_class.value:22s}  depletes={n:>2}  [{dd.evidence_tier.value}]  {dd.drug_name}")


def cmd_show_drug_depletion(args: argparse.Namespace) -> None:
    dd = load_drug_depletion(DATA_DIR, args.slug)
    print(f"{dd.drug_name}  ({dd.slug})  v{dd.version}  [{dd.status.value}]")
    print(f"  Drug class:      {dd.drug_class.value}")
    print(f"  Evidence tier:   {dd.evidence_tier.value}")
    if dd.drug_aliases:
        print(f"  Aliases:         {', '.join(dd.drug_aliases)}")
    if dd.summary:
        print(f"  Summary:         {dd.summary.strip()}")
    if dd.depletes:
        print("  Depletes:")
        for nd in dd.depletes:
            extras = []
            if nd.severity:
                extras.append(nd.severity.value)
            if nd.mechanism:
                extras.append(nd.mechanism)
            tail = f" ({' · '.join(extras)})" if extras else ""
            print(f"    - {nd.nutrient}{tail}")
            if nd.monitoring_recommendation:
                print(f"        monitor: {nd.monitoring_recommendation}")
            if nd.typical_supplement_dose:
                print(f"        suggest: {nd.typical_supplement_dose}")
    if dd.timing_separations:
        print("  Timing separations:")
        for t in dd.timing_separations:
            print(f"    - {t}")
    if dd.contraindicated_supplements:
        print(f"  Avoid supps:     {', '.join(dd.contraindicated_supplements)}")
    if dd.monitoring_labs:
        print("  Monitoring labs:")
        for m in dd.monitoring_labs:
            print(f"    - {m}")
    if dd.coach_notes:
        print(f"  Coach notes:     {dd.coach_notes.strip()}")
    if dd.linked_to_topics:
        print(f"  Topics:          {', '.join(dd.linked_to_topics)}")
    if dd.linked_to_mechanisms:
        print(f"  Mechanisms:      {', '.join(dd.linked_to_mechanisms)}")
    if dd.sources:
        print("  Sources:")
        for s in dd.sources:
            quote = f' — "{s.quote}"' if s.quote else ""
            loc = f" [{s.location}]" if s.location else ""
            print(f"    - {s.id}{loc}{quote}")
    print(f"  Updated: {dd.updated_at} by {dd.updated_by}")


def cmd_titration_protocols(args: argparse.Namespace) -> None:
    items = load_titration_protocols(DATA_DIR)
    if not items:
        print("(no titration protocols)")
        return
    for tp in items:
        weeks = max([s.week for s in tp.schedule], default=0)
        print(f"  {tp.slug:42s}  →  {tp.supplement_slug:24s}  {tp.target_dose_label:14s}  {weeks}w  [{tp.evidence_tier.value}]")


def cmd_show_titration_protocol(args: argparse.Namespace) -> None:
    tp = load_titration_protocol(DATA_DIR, args.slug)
    print(f"{tp.display_name}  ({tp.slug})  v{tp.version}  [{tp.status.value}]")
    print(f"  Supplement:      {tp.supplement_slug}")
    print(f"  Product:         {tp.product_strength}")
    if tp.available_at:
        print(f"  Available at:    {', '.join(tp.available_at)}")
    print(f"  Target dose:     {tp.target_dose_label}")
    if tp.purpose:
        print(f"  Purpose:         {tp.purpose.strip()}")
    if tp.indications:
        print(f"  Indications:     {', '.join(tp.indications)}")
    if tp.contraindications:
        print(f"  Contraindications: {', '.join(tp.contraindications)}")
    if tp.schedule:
        print("  Schedule:")
        print(f"    {'Week':<6}{'AM':>4}{'Mid':>5}{'PM':>4}{'Bed':>5}  Notes")
        for s in tp.schedule:
            print(f"    {s.week:<6}{s.morning:>4}{s.midday:>5}{s.evening:>4}{s.bedtime:>5}  {s.notes}")
    if tp.cautions:
        print("  Cautions:")
        for c in tp.cautions:
            print(f"    - {c}")
    if tp.monitoring:
        print("  Monitoring:")
        for m in tp.monitoring:
            print(f"    - {m}")
    if tp.notes_for_coach:
        print(f"  Coach notes:     {tp.notes_for_coach.strip()}")
    if tp.sources:
        print("  Sources:")
        for s in tp.sources:
            quote = f' — "{s.quote}"' if s.quote else ""
            loc = f" [{s.location}]" if s.location else ""
            print(f"    - {s.id}{loc}{quote}")
    print(f"  Splittable:      {tp.splittable}")
    print(f"  Evidence tier:   {tp.evidence_tier.value}")
    print(f"  Updated: {tp.updated_at} by {tp.updated_by}")


def cmd_lab_tests(args: argparse.Namespace) -> None:
    items = load_lab_tests(DATA_DIR)
    if not items:
        print("(no lab tests)")
        return
    for lt in items:
        conv = f"{lt.conventional_low or ''}-{lt.conventional_high or ''}".strip("-") or "—"
        opt = f"{lt.fm_optimal_low or ''}-{lt.fm_optimal_high or ''}".strip("-") or "—"
        print(f"  {lt.slug:30s}  {lt.units:8s}  conv: {conv:14s}  fm-opt: {opt:14s}  {lt.display_name}")


def cmd_show_lab_test(args: argparse.Namespace) -> None:
    lt = load_lab_test(DATA_DIR, args.slug)
    print(f"{lt.full_name}  ({lt.slug})  v{lt.version}  [{lt.status.value}]")
    print(f"  Display name:    {lt.display_name}")
    if lt.aliases:
        print(f"  Aliases:         {', '.join(lt.aliases)}")
    print(f"  Units:           {lt.units}")
    if lt.sample_type:
        print(f"  Sample type:     {lt.sample_type}")
    if lt.conventional_low is not None or lt.conventional_high is not None:
        print(f"  Conventional:    {lt.conventional_low or '—'} – {lt.conventional_high or '—'} {lt.units}")
    if lt.fm_optimal_low is not None or lt.fm_optimal_high is not None:
        print(f"  FM-optimal:      {lt.fm_optimal_low or '—'} – {lt.fm_optimal_high or '—'} {lt.units}")
    if lt.interpretation_low:
        print(f"  Low means:       {lt.interpretation_low}")
    if lt.interpretation_high:
        print(f"  High means:      {lt.interpretation_high}")
    if lt.when_to_order:
        print(f"  When to order:   {lt.when_to_order}")
    print(f"  Fasting:         {lt.fasting_required}")
    if lt.typical_cost_inr:
        print(f"  Typical cost:    ₹{lt.typical_cost_inr}")
    if lt.notes_for_coach:
        print(f"  Notes:           {lt.notes_for_coach.strip()}")
    if lt.sources:
        print("  Sources:")
        for s in lt.sources:
            quote = f' — "{s.quote}"' if s.quote else ""
            print(f"    - {s.id}{quote}")
    print(f"  Updated: {lt.updated_at} by {lt.updated_by}")


def cmd_lab_panels(args: argparse.Namespace) -> None:
    items = load_lab_panels(DATA_DIR)
    if not items:
        print("(no lab panels)")
        return
    for lp in items:
        n = len(lp.tests)
        cost = f"₹{lp.estimated_cost_inr}" if lp.estimated_cost_inr else "—"
        print(f"  {lp.slug:32s}  {lp.category.value:18s}  {n:>2} tests  {cost:>8s}  [{lp.evidence_tier.value}]  {lp.display_name}")


def cmd_show_lab_panel(args: argparse.Namespace) -> None:
    lp = load_lab_panel(DATA_DIR, args.slug)
    print(f"{lp.display_name}  ({lp.slug})  v{lp.version}  [{lp.status.value}]")
    print(f"  Category:        {lp.category.value}")
    print(f"  Evidence tier:   {lp.evidence_tier.value}")
    print(f"  Summary:         {lp.summary.strip()}")
    if lp.indications:
        print("  Indications:")
        for i in lp.indications:
            print(f"    - {i}")
    print(f"  Fasting:         {lp.fasting_required}")
    if lp.estimated_cost_inr:
        print(f"  Cost (rough):    ₹{lp.estimated_cost_inr}")
    if lp.typical_turnaround_days:
        print(f"  Turnaround:      {lp.typical_turnaround_days} days")
    if lp.tests:
        print(f"  Core tests ({len(lp.tests)}):")
        for t in lp.tests:
            print(f"    - {t}")
    if lp.optional_tests:
        print(f"  Optional add-ons ({len(lp.optional_tests)}):")
        for t in lp.optional_tests:
            print(f"    - {t}")
    if lp.notes_for_coach:
        print(f"  Notes:           {lp.notes_for_coach.strip()}")
    if lp.sources:
        print("  Sources:")
        for s in lp.sources:
            quote = f' — "{s.quote}"' if s.quote else ""
            print(f"    - {s.id}{quote}")
    print(f"  Updated: {lp.updated_at} by {lp.updated_by}")


def cmd_ingest(args: argparse.Namespace) -> None:
    path = Path(args.path).expanduser().resolve()
    if not path.exists():
        print(f"file not found: {path}", file=sys.stderr)
        sys.exit(2)

    import base64 as _b64
    doc_text = load_document(path)
    # If this is a PDF/image, also attach the raw bytes so the AnthropicExtractor
    # can pass them as document/image content blocks (Claude reads them natively).
    attachments: list[dict] = []
    if path.suffix.lower() in ATTACHMENT_EXTENSIONS:
        data = path.read_bytes()
        attachments.append({
            "filename": path.name,
            "mime_type": mime_for(path),
            "data_b64": _b64.b64encode(data).decode("ascii"),
        })
    extra: dict = {}
    if args.url:
        extra["url"] = args.url
    if args.doi:
        extra["doi"] = args.doi
    if args.internal_path:
        extra["internal_path"] = args.internal_path
    if args.author:
        extra["authors"] = list(args.author)
    if args.year:
        extra["year"] = args.year

    req = IngestRequest(
        document_text=doc_text,
        source_id=args.source_id,
        source_title=args.source_title or args.source_id,
        source_type=args.source_type,
        source_quality=args.source_quality,
        source_extra=extra,
        instructions=args.instructions or "",
        attachments=attachments,
    )

    extractor = get_extractor(args.extractor)
    backend = type(extractor).__name__
    print(f"Ingesting {path.name} ({len(doc_text)} chars) via {backend}...")
    result = extractor.extract(req)

    batch_id = staging.make_batch_id(req, doc_text)
    manifest = staging.stage(
        req, result, data_dir=DATA_DIR,
        batch_id=batch_id, updated_by=args.updated_by, doc_text=doc_text,
    )

    audit.append(
        DATA_DIR, "ingest",
        batch_id=batch_id, source_id=req.source_id,
        backend=backend, doc_path=str(path),
        n_entries=len(manifest["entries"]),
        usage=result.usage,
    )

    print(f"Batch: {batch_id}")
    if result.usage:
        u = result.usage
        print(
            f"  usage: in={u.get('input_tokens')} out={u.get('output_tokens')} "
            f"cache_w={u.get('cache_creation_input_tokens')} cache_r={u.get('cache_read_input_tokens')} "
            f"stop={u.get('stop_reason')}"
        )
    counts: dict = {}
    for e in manifest["entries"]:
        counts[(e["entity"], e["status"])] = counts.get((e["entity"], e["status"]), 0) + 1
    for (entity, status), n in sorted(counts.items()):
        print(f"  {entity:12s}  {status:10s}  {n}")
    print(f"\nReview with:  fmdb review {batch_id}")


def cmd_review(args: argparse.Namespace) -> None:
    if args.batch_id:
        manifest = staging.load_batch(DATA_DIR, args.batch_id)
        print(f"Batch {manifest['batch_id']}")
        print(f"  source: {manifest['source_id']}  ({manifest['source_title']})")
        print(f"  doc:    {manifest['doc_chars']} chars, hash {manifest['doc_hash']}")
        print(f"  by:     {manifest['updated_by']}  at {manifest['created_at']}")
        print("  entries:")
        for e in manifest["entries"]:
            line = f"    [{e['status']:10s}]  {e['entity']:12s}  {e.get('slug') or '?'}"
            if e["status"] == "rejected":
                line += f"  ({e.get('reason', '')})"
            print(line)
        return
    batches = staging.list_batches(DATA_DIR)
    if not batches:
        print("(no staged batches)")
        return
    for m in batches:
        new = sum(1 for e in m["entries"] if e["status"] == "new")
        conflict = sum(1 for e in m["entries"] if e["status"] == "conflict")
        rejected = sum(1 for e in m["entries"] if e["status"] == "rejected")
        print(
            f"  {m['batch_id']:55s}  src={m['source_id']:30s}  "
            f"new={new} conflict={conflict} rejected={rejected}"
        )


def _parse_only(only: str | None) -> tuple[str, str] | None:
    if not only:
        return None
    if "/" not in only:
        raise SystemExit("--only must be ENTITY/SLUG (e.g. topics/insomnia)")
    e, s = only.split("/", 1)
    return (e, s)


def cmd_approve(args: argparse.Namespace) -> None:
    only = _parse_only(args.only)
    promoted, errors, warnings = staging.approve(
        DATA_DIR, args.batch_id, only=only, update=args.update, overwrite=args.overwrite,
    )
    for p in promoted:
        print(f"  promoted: {p}")
    for e in errors:
        print(f"  ERROR:    {e}", file=sys.stderr)
    audit.append(
        DATA_DIR, "approve",
        batch_id=args.batch_id, only=args.only,
        promoted=promoted, errors=errors,
        n_warnings=len(warnings),
    )
    if errors:
        sys.exit(1)
    if warnings:
        print(f"\n{len(warnings)} warning(s) introduced — unresolved cross-refs (non-blocking):")
        for w in warnings[:10]:
            print(f"  ~ {w.render()}")
        if len(warnings) > 10:
            print(f"  ... +{len(warnings) - 10} more (see `fmdb pending-refs`)")
    print("\nApproval committed atomically; no post-state errors.")


def cmd_reject(args: argparse.Namespace) -> None:
    only = _parse_only(args.only)
    removed = staging.reject(DATA_DIR, args.batch_id, only=only)
    for r in removed:
        print(f"  removed: {r}")
    audit.append(
        DATA_DIR, "reject",
        batch_id=args.batch_id, only=args.only, removed=removed,
    )


def cmd_audit(args: argparse.Namespace) -> None:
    events = audit.tail(DATA_DIR, n=args.n)
    if not events:
        print("(no audit log yet)")
        return
    for ev in events:
        extras = " ".join(f"{k}={v}" for k, v in ev.items() if k not in ("ts", "event"))
        print(f"  {ev['ts']}  {ev['event']:8s}  {extras}")


# ---------------------------------------------------------------------------
# Client commands
# ---------------------------------------------------------------------------


def _plans_root(args: argparse.Namespace):
    return plan_storage.plans_root(getattr(args, "plans_dir", None))


def cmd_client_new(args: argparse.Namespace) -> None:
    from datetime import datetime as _dt, timezone as _tz, date as _date
    root = _plans_root(args)
    plan_storage.ensure_layout(root)
    now = _dt.now(_tz.utc)

    # Resolve DOB → age_band if dob provided
    dob: "_date | None" = None
    age_band = args.age_band or ""
    if args.dob:
        dob = _date.fromisoformat(args.dob)
        if not age_band:
            # Compute 5-year band from DOB
            today = _date.today()
            age = today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day))
            lo = (age // 5) * 5
            age_band = f"{lo}-{lo + 5}"

    client = Client(
        client_id=args.client_id,
        display_name=args.display_name or "",
        intake_date=_date.fromisoformat(args.intake_date),
        date_of_birth=dob,
        age_band=age_band,
        sex=args.sex,
        active_conditions=list(args.condition or []),
        current_medications=list(args.medication or []),
        known_allergies=list(args.allergy or []),
        goals=list(args.goal or []),
        notes=args.notes or "",
        mobile_number=args.mobile or None,
        created_at=now,
        updated_at=now,
        updated_by=args.updated_by,
        # Dosha questions on by default in intake for every NEW client
        # (coach can deselect on the client Overview). Decoupled from the
        # Ayurveda plan layer, which stays opt-in (ayurveda_enabled=False).
        collect_dosha_quiz=True,
    )
    p = plan_storage.write_client(root, client)
    print(f"created client: {p}")


def cmd_client_show(args: argparse.Namespace) -> None:
    root = _plans_root(args)
    c = plan_storage.load_client(root, args.client_id)
    print(f"{c.client_id}  ({c.display_name or '<no display name>'})  v{c.version}  [{c.status.value}]")
    print(f"  Intake date:        {c.intake_date}")
    print(f"  Age band / sex:     {c.age_band} / {c.sex}")
    if c.active_conditions:
        print(f"  Active conditions:  {', '.join(c.active_conditions)}")
    if c.current_medications:
        print(f"  Medications:        {', '.join(c.current_medications)}")
    if c.known_allergies:
        print(f"  Allergies:          {', '.join(c.known_allergies)}")
    if c.goals:
        print("  Goals:")
        for g in c.goals:
            print(f"    - {g}")
    if c.notes:
        print(f"  Notes:              {c.notes.strip()}")
    print(f"  Updated:            {c.updated_at} by {c.updated_by}")


def cmd_client_list(args: argparse.Namespace) -> None:
    root = _plans_root(args)
    clients = plan_storage.list_clients(root)
    if not clients:
        print(f"(no clients in {root})")
        return
    for c in clients:
        name = c.display_name or "—"
        conds = ", ".join(c.active_conditions[:3]) or "—"
        print(f"  {c.client_id:15s}  {name:25s}  intake {c.intake_date}  "
              f"{c.age_band:6s} {c.sex}  conds: {conds}")


def cmd_renewal_sweep(args: argparse.Namespace) -> None:
    """Lapse signed-up clients whose plan ended and was never renewed.

    Dry-run unless --apply. Never moves a directory and never touches
    app_token: `lapsed` is a value, and a lapsed client keeps their app and
    their Lab Vault (see docs/CLIENT_VS_PROSPECT_SPEC.md section 6).

    The predicate is "has a successor?", never "is a plan running today?" — a
    client between phases has no active plan and has not lapsed at all.
    """
    root = _plans_root(args)
    rep = renewals.sweep(root, apply=args.apply, grace_days=args.grace_days)
    verb = "Lapsed" if args.apply else "Would lapse"

    lapsed = rep["lapsed"]
    if not lapsed:
        print(f"Nothing to lapse (grace: {rep['grace_days']} days).")
    else:
        print(f"{verb} {len(lapsed)}  (ended > {rep['grace_days']}d ago, no successor)")
        for r in lapsed:
            print(f"  {r['client_id']:12s}  {r['display_name']:22s}  "
                  f"ended {r['latest_end']} ({r['days_since_end']}d ago)")

    due = rep["renewal_due"]
    if due:
        print(f"\nRenewal due — inside grace, no successor yet ({len(due)}):")
        for r in due:
            print(f"  {r['client_id']:12s}  {r['display_name']:22s}  "
                  f"ended {r['latest_end']} ({r['days_since_end']}d ago)")

    restored = rep["restored"]
    if restored:
        rverb = "Restored" if args.apply else "Would restore"
        print(f"\n{rverb} {len(restored)} (lapsed but has a plan again):")
        for r in restored:
            print(f"  {r['client_id']:12s}  {r['display_name']}")

    if args.verbose:
        print("\nLeft alone:")
        for r in rep["kept"]:
            nxt = f"  -> {r['next_slug']}" if r.get("next_slug") else ""
            print(f"  {r['client_id']:12s}  {r['display_name']:22s}  {r['reason']}{nxt}")

    for e in rep["errors"]:
        print(f"ERROR {e['client_id']}: {e['error']}", file=sys.stderr)
    if not args.apply and (lapsed or restored):
        print("\n(dry run — re-run with --apply to write)")


def cmd_client_reactivate(args: argparse.Namespace) -> None:
    """Undo a lapse: set engagement_status back to signed_up."""
    root = _plans_root(args)
    res = renewals.reactivate(root, args.client_id)
    if not res.get("ok"):
        print(res.get("error"), file=sys.stderr)
        raise SystemExit(1)
    print(f"{args.client_id}: engagement_status -> signed_up")


def cmd_prospects_sweep(args: argparse.Namespace) -> None:
    """Park non-signed-up people who have gone quiet.

    Dry-run unless --apply, so the coach always sees the list before anything
    moves. Parking is a move to prospects/, never a delete — reads by id keep
    resolving (see storage.client_dir).
    """
    root = _plans_root(args)
    rep = prospects.sweep(root, apply=args.apply, quiet_after_days=args.quiet_days)
    moving = rep.get("moved" if args.apply else "would_move", [])
    verb = "Parked" if args.apply else "Would park"

    if not moving:
        print(f"Nothing to park (quiet threshold: {rep['quiet_after_days']} days).")
    else:
        print(f"{verb} {len(moving)} → prospects/  (quiet ≥ {rep['quiet_after_days']}d)")
        for r in moving:
            print(f"  {r['client_id']:12s}  {r['display_name']:22s}  "
                  f"{r['engagement_status']:9s}  quiet {r['quiet_days']}d")

    restored = rep.get("restored" if args.apply else "would_restore") or []
    if restored:
        rverb = "Restored" if args.apply else "Would restore"
        print(f"\n{rverb} {len(restored)} → clients/ (signed up since being parked):")
        for r in restored:
            print(f"  {r['client_id']:12s}  {r['display_name']}")

    kept = rep.get("kept") or []
    if kept:
        print(f"\nLeft in clients/ ({len(kept)} not signed up but not yet cold):")
        for r in kept:
            print(f"  {r['client_id']:12s}  {r['display_name']:22s}  {r['reason']}")

    errors = rep.get("errors") or []
    if errors:
        print(f"\n{len(errors)} error(s):", file=sys.stderr)
        for r in errors:
            print(f"  {r['client_id']}: {r['error']}", file=sys.stderr)

    if not args.apply and moving:
        print("\n(dry run — re-run with --apply to move them)")


def cmd_prospects_list(args: argparse.Namespace) -> None:
    root = _plans_root(args)
    rows = prospects.list_prospects(root)
    if not rows:
        print(f"(nobody parked in {root / 'prospects'})")
        return
    print(f"{len(rows)} parked in prospects/:")
    for r in rows:
        token = "app-token" if r["has_app_token"] else "—"
        print(f"  {r['client_id']:12s}  {r['display_name']:22s}  "
              f"{r['engagement_status']:9s}  last touch {r['last_touch'] or '?'}  {token}")


def cmd_roster_review(args: argparse.Namespace) -> None:
    """List signed_up records with no evidence of actually being a client.

    Report only — never moves anyone. See prospects.unevidenced_signups.
    """
    root = _plans_root(args)
    rows = prospects.unevidenced_signups(root, quiet_after_days=args.quiet_days)
    if not rows:
        print("Roster looks clean — every signed-up client has an intake or a plan.")
        return
    print(f"{len(rows)} marked signed up with nothing to show for it:")
    for r in rows:
        quiet = "no dateable activity" if r["quiet_days"] is None else f"quiet {r['quiet_days']}d"
        print(f"  {r['client_id']:12s}  {r['display_name']:22s}  {quiet}")
    print("\nNo intake submitted and no plan in any bucket. Confirm each, or set")
    print("engagement_status to pending/declined — the next sweep parks them.")


def cmd_prospects_restore(args: argparse.Namespace) -> None:
    root = _plans_root(args)
    try:
        dest = prospects.restore(root, args.client_id)
    except FileNotFoundError as e:
        print(str(e), file=sys.stderr)
        raise SystemExit(1)
    print(f"restored {args.client_id} → {dest}")


def cmd_client_edit(args: argparse.Namespace) -> None:
    """Open the client YAML in $EDITOR for direct editing."""
    import subprocess
    root = _plans_root(args)
    p = plan_storage.client_path(root, args.client_id)
    if not p.exists():
        print(f"client not found: {args.client_id}", file=sys.stderr)
        sys.exit(2)
    editor = os.environ.get("EDITOR", "nano")
    subprocess.call([editor, str(p)])
    # Re-validate after edit
    try:
        c = plan_storage.load_client(root, args.client_id)
        print(f"validated: {c.client_id} v{c.version}")
    except Exception as e:
        print(f"WARN: file failed to validate after edit:\n  {e}", file=sys.stderr)
        sys.exit(1)


# ---------------------------------------------------------------------------
# Plan commands
# ---------------------------------------------------------------------------


def cmd_plan_new(args: argparse.Namespace) -> None:
    from datetime import datetime as _dt, timezone as _tz, date as _date, timedelta
    root = _plans_root(args)
    plan_storage.ensure_layout(root)

    # Verify client exists (helpful early-fail)
    plan_storage.load_client(root, args.client_id)

    now = _dt.now(_tz.utc)
    start = _date.fromisoformat(args.start) if args.start else _date.today()
    weeks = args.weeks
    recheck = start + timedelta(weeks=weeks)

    plan = Plan(
        slug=args.slug,
        client_id=args.client_id,
        plan_period_start=start,
        plan_period_weeks=weeks,
        plan_period_recheck_date=recheck,
        catalogue_snapshot=CatalogueSnapshot(snapshot_date=_date.today()),
        created_at=now,
        updated_at=now,
        updated_by=args.updated_by,
    )
    p = plan_storage.write_plan(root, plan)
    print(f"created plan: {p}")
    print(f"  → edit with: fmdb plan edit {plan.slug}")
    print(f"  → check with: fmdb plan check {plan.slug}")


def cmd_plan_list(args: argparse.Namespace) -> None:
    root = _plans_root(args)
    plans = plan_storage.list_plans(root)
    if not plans:
        print(f"(no plans in {root})")
        return
    if args.client:
        plans = [p for p in plans if p.client_id == args.client]
    if args.status:
        plans = [p for p in plans if p.status.value == args.status]
    for p in sorted(plans, key=lambda x: (x.client_id, x.plan_period_start), reverse=True):
        prim = ",".join(p.primary_topics) or "—"
        print(f"  {p.slug:50s}  {p.client_id:12s}  "
              f"{p.status.value:18s}  {p.plan_period_start}  topics: {prim}")


def cmd_plan_show(args: argparse.Namespace) -> None:
    root = _plans_root(args)
    p = plan_storage.load_plan(root, args.slug)
    print(f"{p.slug}  v{p.version}  [{p.status.value}]")
    print(f"  Client:                 {p.client_id}")
    print(f"  Plan period:            {p.plan_period_start} → {p.plan_period_recheck_date} "
          f"({p.plan_period_weeks} weeks)")
    print(f"  Primary topics:         {', '.join(p.primary_topics) or '—'}")
    print(f"  Contributing topics:    {', '.join(p.contributing_topics) or '—'}")
    print(f"  Presenting symptoms:    {', '.join(p.presenting_symptoms) or '—'}")
    if p.hypothesized_drivers:
        print("  Hypothesized drivers:")
        for hd in p.hypothesized_drivers:
            print(f"    - {hd.mechanism}: {hd.reasoning}")
    if p.lifestyle_practices:
        print("  Lifestyle practices:")
        for pr in p.lifestyle_practices:
            extra = f" — {pr.details}" if pr.details else ""
            print(f"    - {pr.name} ({pr.cadence}){extra}")
    if p.nutrition.pattern or p.nutrition.add or p.nutrition.reduce:
        print(f"  Nutrition pattern:      {p.nutrition.pattern or '—'}")
        if p.nutrition.add:
            print(f"    Add:                  {', '.join(p.nutrition.add)}")
        if p.nutrition.reduce:
            print(f"    Reduce:               {', '.join(p.nutrition.reduce)}")
        if p.nutrition.meal_timing:
            print(f"    Meal timing:          {p.nutrition.meal_timing}")
        if p.nutrition.cooking_adjustments:
            print(f"    Cooking adjustments:  {', '.join(p.nutrition.cooking_adjustments)}")
        if p.nutrition.home_remedies:
            print(f"    Home remedies:        {', '.join(p.nutrition.home_remedies)}")
    if p.education:
        print("  Education modules:")
        for em in p.education:
            print(f"    - {em.target_kind}/{em.target_slug}")
    if p.supplement_protocol:
        print("  Supplement protocol:")
        for sp in p.supplement_protocol:
            bits = []
            if sp.form: bits.append(sp.form)
            if sp.dose: bits.append(sp.dose)
            if sp.timing: bits.append(sp.timing)
            if sp.duration_weeks: bits.append(f"{sp.duration_weeks}wk")
            print(f"    - {sp.supplement_slug}: {' / '.join(bits) or '(no params)'}")
            if sp.coach_rationale:
                print(f"        rationale: {sp.coach_rationale}")
    if p.lab_orders:
        print("  Lab orders:")
        for lo in p.lab_orders:
            print(f"    - {lo.test} — {lo.reason}")
    if p.referrals:
        print("  Referrals:")
        for r in p.referrals:
            print(f"    - to {r.to} ({r.urgency.value}): {r.reason}")
    if p.tracking.habits or p.tracking.symptoms_to_monitor:
        print("  Tracking:")
        for h in p.tracking.habits:
            print(f"    habit: {h.name} ({h.cadence})")
        if p.tracking.symptoms_to_monitor:
            print(f"    symptoms: {', '.join(p.tracking.symptoms_to_monitor)}")
        if p.tracking.recheck_questions:
            print("    recheck questions:")
            for q in p.tracking.recheck_questions:
                print(f"      - {q}")
    if p.notes_for_coach:
        print(f"  Coach notes:            {p.notes_for_coach.strip()}")
    print(f"  Catalogue snapshot:     {p.catalogue_snapshot.snapshot_date}"
          f" (sha: {p.catalogue_snapshot.git_sha or '—'})")
    print(f"  Updated:                {p.updated_at} by {p.updated_by}")


def cmd_plan_edit(args: argparse.Namespace) -> None:
    import subprocess
    root = _plans_root(args)
    p_path = plan_storage.find_plan_path(root, args.slug)
    if "drafts" not in str(p_path) and not args.force:
        print(f"refusing to edit non-draft plan: {p_path}", file=sys.stderr)
        print("  pass --force to edit anyway (NOT recommended for published plans)")
        sys.exit(2)
    editor = os.environ.get("EDITOR", "nano")
    subprocess.call([editor, str(p_path)])
    # Re-validate
    try:
        plan = plan_storage.load_plan(root, args.slug)
        print(f"validated: {plan.slug} v{plan.version} [{plan.status.value}]")
    except Exception as e:
        print(f"WARN: file failed to validate after edit:\n  {e}", file=sys.stderr)
        sys.exit(1)


def cmd_plan_check(args: argparse.Namespace) -> None:
    """Run deterministic plan checks against the catalogue."""
    from .validator import load_all
    root = _plans_root(args)
    plan = plan_storage.load_plan(root, args.slug)
    try:
        client = plan_storage.load_client(root, plan.client_id)
    except FileNotFoundError:
        print(f"WARN: client {plan.client_id!r} not found — skipping client-specific checks", file=sys.stderr)
        client = None
    catalogue = load_all(DATA_DIR)
    findings = check_plan(plan, client, catalogue)

    if not findings:
        print(f"plan {args.slug}: 0 findings — clean.")
        return

    counts = {"CRITICAL": 0, "WARNING": 0, "INFO": 0}
    for f in findings:
        counts[f.severity] += 1
    print(f"plan {args.slug}: {counts['CRITICAL']} CRITICAL, "
          f"{counts['WARNING']} WARNING, {counts['INFO']} INFO\n")
    for f in findings:
        print(f"  {f.render()}")
    if counts["CRITICAL"]:
        sys.exit(1)


def cmd_plan_ai_check(args: argparse.Namespace) -> None:
    """Run AI sanity check on a plan and (optionally) persist the result.

    Layered on top of cmd_plan_check: catches coherence / client-fit /
    translation / completeness issues a deterministic checker can't see.
    """
    from datetime import datetime as _dt, timezone as _tz

    from .plan.ai_check import ai_check_plan
    from .validator import load_all

    root = _plans_root(args)
    plan = plan_storage.load_plan(root, args.slug)
    try:
        client = plan_storage.load_client(root, plan.client_id)
    except FileNotFoundError:
        print(
            f"WARN: client {plan.client_id!r} not found — client-fit checks limited",
            file=sys.stderr,
        )
        client = None
    catalogue = load_all(DATA_DIR)

    print(f"running AI sanity check on plan {args.slug}...", file=sys.stderr)
    result = ai_check_plan(plan, client, catalogue)
    result["checked_at"] = _dt.now(_tz.utc).isoformat()
    result["checked_by"] = args.updated_by

    concerns = result.get("concerns", [])
    counts = {"critical": 0, "warning": 0, "info": 0}
    for c in concerns:
        sev = c.get("severity", "info")
        if sev in counts:
            counts[sev] += 1

    print(
        f"\nplan {args.slug}: {counts['critical']} critical, "
        f"{counts['warning']} warning, {counts['info']} info"
    )
    print(
        f"  coherence_score={result.get('coherence_score')}/5  "
        f"client_fit_score={result.get('client_fit_score')}/5"
    )
    print(f"\noverall: {result.get('overall_assessment', '')}\n")

    # Group + print by severity (CRITICAL first, then warning, then info)
    severity_order = {"critical": 0, "warning": 1, "info": 2}
    for c in sorted(concerns, key=lambda x: severity_order.get(x.get("severity", "info"), 9)):
        sev = c.get("severity", "info").upper()
        cat = c.get("category", "")
        where = c.get("where", "")
        msg = c.get("message", "")
        print(f"  [{sev:8s}] ({cat}) {where}")
        print(f"             {msg}")
        if c.get("suggested_fix"):
            print(f"             fix: {c['suggested_fix']}")
        print()

    usage = result.get("_usage", {})
    if usage:
        print(
            f"usage: input={usage.get('input_tokens')} "
            f"output={usage.get('output_tokens')} "
            f"cache_read={usage.get('cache_read_input_tokens')} "
            f"cache_creation={usage.get('cache_creation_input_tokens')}",
            file=sys.stderr,
        )

    if args.save:
        plan.ai_sanity_check = result
        plan.updated_by = args.updated_by
        plan_storage.write_plan(root, plan)
        print(f"saved ai_sanity_check to plan {args.slug}", file=sys.stderr)
    else:
        print("(--no-save: result NOT persisted to plan)", file=sys.stderr)

    if counts["critical"]:
        sys.exit(1)


def cmd_plan_add_supplement(args: argparse.Namespace) -> None:
    from datetime import datetime as _dt, timezone as _tz
    root = _plans_root(args)
    plan = plan_storage.load_plan(root, args.slug)
    if plan.status.value != "draft":
        print(f"plan is {plan.status.value!r}, can only add to drafts", file=sys.stderr)
        sys.exit(2)
    plan.supplement_protocol.append(SupplementItem(
        supplement_slug=args.supplement_slug,
        form=args.form or "",
        dose=args.dose or "",
        timing=args.timing or "",
        take_with_food=args.take_with_food or "",
        duration_weeks=args.duration_weeks,
        titration=args.titration or "",
        coach_rationale=args.rationale or "",
    ))
    plan.updated_by = args.updated_by
    plan_storage.write_plan(root, plan)
    print(f"added supplement {args.supplement_slug} to {args.slug}")


def cmd_plan_add_topic(args: argparse.Namespace) -> None:
    root = _plans_root(args)
    plan = plan_storage.load_plan(root, args.slug)
    if plan.status.value != "draft":
        print(f"plan is {plan.status.value!r}, can only add to drafts", file=sys.stderr)
        sys.exit(2)
    target_list = plan.contributing_topics if args.contributing else plan.primary_topics
    if args.topic_slug not in target_list:
        target_list.append(args.topic_slug)
    plan.updated_by = args.updated_by
    plan_storage.write_plan(root, plan)
    kind = "contributing" if args.contributing else "primary"
    print(f"added {kind} topic {args.topic_slug} to {args.slug}")


def cmd_plan_add_symptom(args: argparse.Namespace) -> None:
    root = _plans_root(args)
    plan = plan_storage.load_plan(root, args.slug)
    if plan.status.value != "draft":
        print(f"plan is {plan.status.value!r}, can only add to drafts", file=sys.stderr)
        sys.exit(2)
    target_list = plan.tracking.symptoms_to_monitor if args.monitor else plan.presenting_symptoms
    if args.symptom_slug not in target_list:
        target_list.append(args.symptom_slug)
    plan.updated_by = args.updated_by
    plan_storage.write_plan(root, plan)
    kind = "monitor" if args.monitor else "presenting"
    print(f"added {kind} symptom {args.symptom_slug} to {args.slug}")


def cmd_plan_submit(args: argparse.Namespace) -> None:
    """draft → ready_to_publish (requires plan-check clean)."""
    root = _plans_root(args)
    try:
        plan, _findings = plan_transitions.submit_plan(
            root, args.slug, by=args.updated_by,
            catalogue_dir=DATA_DIR, reason=args.reason or "",
        )
    except RuntimeError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(2)
    print(f"submitted: {args.slug} → ready_to_publish (v{plan.version})")
    print(f"  → publish with: fmdb plan-publish {args.slug}")


def cmd_plan_publish(args: argparse.Namespace) -> None:
    """ready_to_publish → published (irreversible; freezes catalogue snapshot)."""
    root = _plans_root(args)
    try:
        plan, written, sha = plan_transitions.publish_plan(
            root, args.slug, by=args.updated_by,
            catalogue_dir=DATA_DIR, reason=args.reason or "",
        )
    except RuntimeError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(2)
    print(f"published: {args.slug} v{plan.version}")
    print(f"  → file:    {written}")
    print(f"  → sha:     {sha or '(no git repo)'}")
    print(f"  → snapshot date: {plan.catalogue_snapshot.snapshot_date}")
    _menu_after_publish(root, plan, args)


def _menu_after_publish(root: Path, plan, args: argparse.Namespace) -> None:
    """A live plan gets its daily menu + recipes in the same step (cl-911)."""
    if getattr(args, "no_menu", False):
        print("  → menu: skipped (--no-menu)")
        return
    from .plan.first_menu import build_first_menu

    print("  → building the daily menu (~1-2 min)…", flush=True)
    print("  → " + build_first_menu(root, plan)["message"])


def cmd_plan_revoke(args: argparse.Namespace) -> None:
    """published → revoked (requires reason)."""
    root = _plans_root(args)
    try:
        plan, written = plan_transitions.revoke_plan(
            root, args.slug, by=args.updated_by, reason=args.reason,
        )
    except (RuntimeError, ValueError) as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(2)
    print(f"revoked: {args.slug} v{plan.version} → {written}")


def cmd_plan_supersede(args: argparse.Namespace) -> None:
    """Publish a new plan that has supersedes=<old_slug>; flip old to superseded."""
    root = _plans_root(args)
    try:
        new_plan, old_plan, written = plan_transitions.supersede_plan(
            root, args.slug, by=args.updated_by,
            catalogue_dir=DATA_DIR, reason=args.reason or "",
        )
    except RuntimeError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(2)
    print(f"superseded: {old_plan.slug} v{old_plan.version} → superseded")
    print(f"published:  {new_plan.slug} v{new_plan.version} → {written}")
    _menu_after_publish(root, new_plan, args)


def cmd_plan_diff(args: argparse.Namespace) -> None:
    root = _plans_root(args)
    try:
        diff = plan_transitions.diff_plans(root, args.slug_a, args.slug_b)
    except FileNotFoundError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(2)
    if not diff:
        print(f"(no diff between {args.slug_a} and {args.slug_b})")
        return
    print(diff)


def cmd_plan_render(args: argparse.Namespace) -> None:
    """Render a client-facing plan as Markdown or standalone HTML."""
    from .validator import load_all
    from .resources import storage as resources_storage
    root = _plans_root(args)
    plan = plan_storage.load_plan(root, args.slug)
    try:
        client = plan_storage.load_client(root, plan.client_id)
    except FileNotFoundError:
        client = None
    catalogue = load_all(DATA_DIR)
    # Load any attached resources; silently skip orphans so render still works.
    attached = []
    if getattr(plan, "attached_resources", None):
        res_root = resources_storage.resources_root()
        for slug in plan.attached_resources:
            try:
                attached.append(resources_storage.load_resource(res_root, slug))
            except FileNotFoundError:
                pass
    if args.format == "html":
        out = plan_render.render_html(plan, client, catalogue, resources=attached)
    else:
        out = plan_render.render_markdown(plan, client, catalogue, resources=attached)
    if args.output:
        Path(args.output).write_text(out, encoding="utf-8")
        print(f"wrote {args.format} → {args.output}")
    else:
        sys.stdout.write(out)
        if not out.endswith("\n"):
            sys.stdout.write("\n")


def cmd_plan_delete(args: argparse.Namespace) -> None:
    root = _plans_root(args)
    if not args.yes:
        resp = input(f"delete draft plan {args.slug}? (yes/no): ")
        if resp.strip().lower() != "yes":
            print("aborted.")
            return
    p = plan_storage.delete_plan(root, args.slug)
    print(f"deleted: {p}")


def cmd_mindmap_link(args: argparse.Namespace) -> None:
    """Resolve MindMap node labels against the catalogue alias index."""
    import yaml

    from .assess.mindmap_link import link_mindmap_nodes
    from .loader import load_mindmap, load_mindmaps
    from .validator import load_all

    cat = load_all(DATA_DIR)
    if getattr(args, "all", False):
        mindmaps = load_mindmaps(DATA_DIR)
    else:
        if not args.slug:
            print("error: provide a mindmap slug, or use --all")
            sys.exit(2)
        mindmaps = [load_mindmap(DATA_DIR, args.slug)]

    agg = {"linked": 0, "already_linked": 0, "unlinked": 0, "total_nodes": 0,
           "by_kind": {"topic": 0, "mechanism": 0, "symptom": 0, "supplement": 0, "claim": 0}}
    for mm in mindmaps:
        mm, stats = link_mindmap_nodes(mm, cat)
        print(f"\n{mm.slug}")
        print(f"  total nodes:    {stats['total_nodes']}")
        print(f"  newly linked:   {stats['linked']}")
        print(f"  already linked: {stats['already_linked']}")
        print(f"  unlinked:       {stats['unlinked']}")
        print(f"  by kind:        {stats['by_kind']}")
        if stats["newly_linked_samples"]:
            print(f"  sample of newly linked (up to 25):")
            for label, kind, slug in stats["newly_linked_samples"]:
                print(f"    {label!r}  ->  {kind}/{slug}")

        for k, v in stats["by_kind"].items():
            agg["by_kind"][k] += v
        for k in ("linked", "already_linked", "unlinked", "total_nodes"):
            agg[k] += stats[k]

        if args.apply:
            target = DATA_DIR / "mindmaps" / f"{mm.slug}.yaml"
            target.write_text(
                yaml.safe_dump(mm.model_dump(mode="json"), sort_keys=False, allow_unicode=True)
            )
            print(f"  wrote: {target}")

    if len(mindmaps) > 1:
        print("\n=== aggregate ===")
        print(f"  total nodes:    {agg['total_nodes']}")
        print(f"  newly linked:   {agg['linked']}")
        print(f"  already linked: {agg['already_linked']}")
        print(f"  unlinked:       {agg['unlinked']}")
        print(f"  by kind:        {agg['by_kind']}")

    if not args.apply:
        print("\n(dry-run — pass --apply to write changes back to data/mindmaps/*.yaml)")


def cmd_claim_symptom_link(args: argparse.Namespace) -> None:
    """Propose Claim.linked_to_symptoms by reading claim statements."""
    from collections import Counter

    from .claim_symptom_link import BLOCKED_TERMS, apply_links, propose_links
    from .validator import load_all

    cat = load_all(DATA_DIR)
    report = propose_links(cat)

    print(f"  symptom terms used:  {report.terms_used} "
          f"(+{report.terms_ambiguous} ambiguous skipped, "
          f"{len(BLOCKED_TERMS)} blocked)")
    print(f"  claims scanned:      {report.claims_total}")
    print(f"  claims matched:      {report.claims_matched}")
    print(f"  links proposed:      {len(report.proposals)}")
    if report.dropped_over_cap:
        print(f"  links dropped (cap): {report.dropped_over_cap}")

    top = Counter(p.symptom_slug for p in report.proposals)
    print(f"\n  most-linked symptoms: {top.most_common(10)}")

    by_claim = report.by_claim()
    limit = 20 if not args.verbose else len(by_claim)
    print(f"\n  sample ({min(limit, len(by_claim))} of {len(by_claim)} claims):")
    for claim_slug in sorted(by_claim)[:limit]:
        pairs = ", ".join(f"{p.symptom_slug} [{p.matched_term}]" for p in by_claim[claim_slug])
        print(f"    {claim_slug}\n      -> {pairs}")

    if args.apply:
        written, errors = apply_links(DATA_DIR, report)
        print(f"\n  wrote {written} claim file(s)")
        for e in errors:
            print(f"    ! {e}")
        print("  re-run `fmdb validate` to confirm the catalogue is still clean")
    else:
        print("\n(dry-run — pass --apply to write changes back to data/claims/*.yaml)")


def cmd_mindmap_mine(args: argparse.Namespace) -> None:
    """Mine unlinked MindMap nodes for catalogue backlog candidates."""
    from collections import Counter

    from . import backlog
    from .assess.mindmap_link import mine_unlinked
    from .loader import load_mindmaps
    from .validator import load_all

    cat = load_all(DATA_DIR)
    mindmaps = load_mindmaps(DATA_DIR)

    all_candidates: list[dict] = []
    for mm in mindmaps:
        cands = mine_unlinked(mm, cat)
        all_candidates.extend(cands)
        print(f"  {mm.slug}: {len(cands)} candidates")

    by_kind = Counter(c["guessed_kind"] for c in all_candidates)
    by_depth = Counter(c["depth"] for c in all_candidates)
    print(f"\nTotal candidates: {len(all_candidates)}")
    print(f"By guessed_kind: {dict(by_kind)}")
    print(f"By depth: {dict(sorted(by_depth.items()))}")

    samples_per_kind: dict[str, list[dict]] = {}
    for c in all_candidates:
        samples_per_kind.setdefault(str(c["guessed_kind"]), []).append(c)
    for k, items in samples_per_kind.items():
        print(f"\n  Sample for kind={k} (showing 5):")
        for c in items[:5]:
            print(f"    {c['label']!r}  (parent={c['parent_label']!r}, mm={c['mindmap_slug']})")

    if args.add_to_backlog:
        added = 0
        for c in all_candidates:
            kind = c["guessed_kind"] or "topic"
            why = (
                f"Surfaced from MindMap {c['mindmap_slug']!r} under "
                f"branch {c['parent_label']!r} (depth {c['depth']})."
            )
            backlog.add(
                DATA_DIR,
                kind=kind,
                name=c["label"],
                why=why,
                suggested_by="mindmap-mine",
            )
            added += 1
        print(f"\nAdded {added} items to backlog at {DATA_DIR}/_backlog.yaml")
    else:
        print("\n(dry-run — pass --add-to-backlog to enqueue these into the catalogue backlog)")


def main() -> None:
    p = argparse.ArgumentParser(prog="fmdb")
    p.add_argument("--plans-dir", help="override plans root (default: $FMDB_PLANS_DIR or ~/fm-plans)")
    sub = p.add_subparsers(dest="cmd", required=True)

    val = sub.add_parser("validate", help="check all entries (errors + warnings)")
    val.add_argument("-v", "--verbose", action="store_true", help="show all warnings, not just first 10")
    val.add_argument("--strict", action="store_true", help="treat warnings as errors (exit 1 on any)")
    val.set_defaults(func=cmd_validate)
    sub.add_parser("pending-refs", help="list unresolved cross-references grouped by target").set_defaults(func=cmd_pending_refs)

    dup = sub.add_parser("duplicates", help="find near-duplicate catalogue entities (shared aliases, same display name, near-identical slugs)")
    dup.add_argument("--kind", help="filter to one entity dir (topics / mechanisms / supplements / ...)")
    dup.add_argument("--critical", action="store_true", help="only findings that need a merge or a wrong-alias removal")
    dup.add_argument("--threshold", type=float, default=0.6, help="token-overlap threshold for the weak NEAR_SLUG check (default 0.6)")
    dup.add_argument("--fix-aliases", action="store_true", help="mechanically strip aliases that shadow another entity's canonical slug (ALIAS_IS_SLUG); safe, always-correct")
    dup.add_argument("--check-new", action="store_true", help="ratchet: exit 1 only on findings NOT in the accepted baseline (for a pre-commit hook)")
    dup.add_argument("--write-baseline", action="store_true", help="accept the CURRENT findings as the baseline for --check-new")
    dup.add_argument("--json", action="store_true", help="machine-readable output: an array of findings, or with --check-new an object {new: [...], known: N}")
    dup.add_argument("-v", "--verbose", action="store_true", help="show all, not just the first 15 per check")
    dup.set_defaults(func=cmd_duplicates)

    orph = sub.add_parser("orphans", help="list entities the assessment subgraph can never reach (inverse of pending-refs)")
    orph.add_argument("--kind", help="filter to one kind (mechanism / supplement / claim / ...)")
    orph.add_argument("--blocking", action="store_true", help="only assessment-blocking orphans (mechanisms + supplements)")
    orph.add_argument("--demand", action="store_true", help="also flag interventions whose links resolve but no real assessment reaches them (demand-unreachable)")
    orph.add_argument("--plans-dir", help="override plans root for --demand (default: $FMDB_PLANS_DIR or ~/fm-plans)")
    orph.add_argument("--json", action="store_true", help="machine-readable output (for the dashboard)")
    orph.add_argument("-v", "--verbose", action="store_true", help="show all, not just first 15 per kind")
    orph.set_defaults(func=cmd_orphans)

    rf = sub.add_parser("remedy-feature", help="pin/unpin a home remedy so the assessment force-includes it past the size-cap when in scope")
    rf.add_argument("slug", help="home remedy slug (e.g. jatamansi-brahmi-sleep-tea)")
    rf.add_argument("--off", action="store_true", help="un-pin instead of pin")
    rf.set_defaults(func=cmd_remedy_feature)

    rfl = sub.add_parser("remedies-featured", help="list home remedies currently pinned (featured=True)")
    rfl.set_defaults(func=cmd_remedies_featured)

    bl = sub.add_parser("backlog-list", help="list catalogue-additions backlog")
    bl.add_argument("--status", choices=["open", "added", "rejected", "all"], default="open")
    bl.add_argument("--kind", help="filter to one kind (topic / mechanism / ...)")
    bl.add_argument("--search", help="case-insensitive substring filter on name")
    bl.add_argument("--limit", type=int, default=50)
    bl.set_defaults(func=cmd_backlog_list)

    bs = sub.add_parser("backlog-show", help="show full record for one backlog item")
    bs.add_argument("id")
    bs.set_defaults(func=cmd_backlog_show)

    bc = sub.add_parser("backlog-clean",
                        help="heuristic auto-reject obvious noise from open backlog (sentences, prose, > 5 words)")
    bc.add_argument("--apply", action="store_true",
                    help="without this, dry-run only")
    bc.set_defaults(func=cmd_backlog_clean)

    bp = sub.add_parser("backlog-promote",
                        help="promote a backlog item to a stub catalogue YAML and mark it as added")
    bp.add_argument("id")
    bp.add_argument("--slug", help="custom slug (defaults to slugified name)")
    bp.add_argument("--display-name", help="custom display name (defaults to backlog name)")
    bp.add_argument("--kind", choices=list(_STUB_KIND_DIR),
                    help="override the backlog item's kind (the miner sometimes misclassifies)")
    bp.add_argument("--force", action="store_true", help="overwrite existing file")
    bp.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    bp.set_defaults(func=cmd_backlog_promote)

    br = sub.add_parser("backlog-reject", help="mark a backlog item as rejected")
    br.add_argument("id")
    br.add_argument("--note", help="why")
    br.set_defaults(func=cmd_backlog_reject)

    ba = sub.add_parser("backlog-attach",
        help="attach a backlog item to an existing entity (as claim / alias / notes) instead of creating a new entity")
    ba.add_argument("id")
    ba.add_argument("--mode", required=True, choices=["claim", "alias", "notes"],
                    help="claim: new Claim linked to target | alias: append to target.aliases (topic/mech/symptom only) | notes: append to target.notes_for_coach (supplement only)")
    ba.add_argument("--target-kind", required=True, choices=list(_TARGET_KIND_DIR),
                    help="kind of the entity to attach to")
    ba.add_argument("--target-slug", required=True,
                    help="slug of the existing entity to attach to")
    ba.add_argument("--slug",
                    help="custom slug for the new claim (claim mode only; defaults to slugified backlog name)")
    ba.add_argument("--evidence-tier",
                    choices=["strong", "plausible_emerging", "fm_specific_thin", "confirm_with_clinician"],
                    help="evidence tier for the new claim (default: fm_specific_thin)")
    ba.add_argument("--force", action="store_true",
                    help="overwrite an existing claim file (claim mode only)")
    ba.add_argument("--note", help="status_note recorded on the backlog row")
    ba.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    ba.set_defaults(func=cmd_backlog_attach)
    sub.add_parser("list", help="list all supplements").set_defaults(func=cmd_list)
    sub.add_parser("sources", help="list all sources").set_defaults(func=cmd_sources)
    sub.add_parser("topics", help="list all topics").set_defaults(func=cmd_topics)
    sub.add_parser("claims", help="list all claims").set_defaults(func=cmd_claims)
    sub.add_parser("mechanisms", help="list all mechanisms").set_defaults(func=cmd_mechanisms)
    sub.add_parser("symptoms", help="list all symptoms").set_defaults(func=cmd_symptoms)
    sub.add_parser("cooking-adjustments", help="list all cooking adjustments").set_defaults(func=cmd_cooking_adjustments)
    sub.add_parser("home-remedies", help="list all home remedies").set_defaults(func=cmd_home_remedies)
    sub.add_parser("tissue-salts", help="list all Schüssler / biochemic tissue salts").set_defaults(func=cmd_tissue_salts)

    show = sub.add_parser("show", help="show one supplement")
    show.add_argument("slug")
    show.set_defaults(func=cmd_show)

    show_src = sub.add_parser("show-source", help="show one source")
    show_src.add_argument("id")
    show_src.set_defaults(func=cmd_show_source)

    show_topic = sub.add_parser("show-topic", help="show one topic")
    show_topic.add_argument("slug")
    show_topic.set_defaults(func=cmd_show_topic)

    show_claim = sub.add_parser("show-claim", help="show one claim")
    show_claim.add_argument("slug")
    show_claim.set_defaults(func=cmd_show_claim)

    show_mech = sub.add_parser("show-mechanism", help="show one mechanism")
    show_mech.add_argument("slug")
    show_mech.set_defaults(func=cmd_show_mechanism)

    show_sym = sub.add_parser("show-symptom", help="show one symptom")
    show_sym.add_argument("slug")
    show_sym.set_defaults(func=cmd_show_symptom)

    show_ca = sub.add_parser("show-cooking-adjustment", help="show one cooking adjustment")
    show_ca.add_argument("slug")
    show_ca.set_defaults(func=cmd_show_cooking_adjustment)

    show_hr = sub.add_parser("show-home-remedy", help="show one home remedy")
    show_hr.add_argument("slug")
    show_hr.set_defaults(func=cmd_show_home_remedy)

    show_ts = sub.add_parser("show-tissue-salt", help="show one tissue salt")
    show_ts.add_argument("slug")
    show_ts.set_defaults(func=cmd_show_tissue_salt)

    ex_list = sub.add_parser("exercises", help="list all exercises (capacity-building movement)")
    ex_list.add_argument("--modality", help="filter: strength | flexibility | balance | cardiovascular | mind_body | daily_activity | pacing")
    ex_list.set_defaults(func=cmd_exercises)
    show_ex = sub.add_parser("show-exercise", help="show one exercise")
    show_ex.add_argument("slug")
    show_ex.set_defaults(func=cmd_show_exercise)

    sub.add_parser("somatic-practices", help="list all somatic practices (resets)").set_defaults(func=cmd_somatic_practices)
    sub.add_parser("somatic-maps", help="list all somatic maps (emotional readings)").set_defaults(func=cmd_somatic_maps)
    show_sp = sub.add_parser("show-somatic-practice", help="show one somatic practice")
    show_sp.add_argument("slug")
    show_sp.set_defaults(func=cmd_show_somatic_practice)
    show_sm = sub.add_parser("show-somatic-map", help="show one somatic map")
    show_sm.add_argument("slug")
    show_sm.set_defaults(func=cmd_show_somatic_map)

    sub.add_parser("protocols", help="list all FM protocols").set_defaults(func=cmd_protocols)
    show_pr = sub.add_parser("show-protocol", help="show one protocol")
    show_pr.add_argument("slug")
    show_pr.set_defaults(func=cmd_show_protocol)

    sub.add_parser("drug-depletions", help="list all drug-nutrient depletion records").set_defaults(func=cmd_drug_depletions)
    show_dd = sub.add_parser("show-drug-depletion", help="show one drug-depletion record")
    show_dd.add_argument("slug")
    show_dd.set_defaults(func=cmd_show_drug_depletion)

    sub.add_parser("titration-protocols", help="list all supplement titration schedules").set_defaults(func=cmd_titration_protocols)
    show_tp = sub.add_parser("show-titration-protocol", help="show one titration schedule")
    show_tp.add_argument("slug")
    show_tp.set_defaults(func=cmd_show_titration_protocol)

    sub.add_parser("lab-tests", help="list all lab tests with FM-optimal + conventional ranges").set_defaults(func=cmd_lab_tests)
    show_lt = sub.add_parser("show-lab-test", help="show one lab test")
    show_lt.add_argument("slug")
    show_lt.set_defaults(func=cmd_show_lab_test)

    sub.add_parser("lab-panels", help="list all curated FM lab panels").set_defaults(func=cmd_lab_panels)
    show_lp = sub.add_parser("show-lab-panel", help="show one lab panel")
    show_lp.add_argument("slug")
    show_lp.set_defaults(func=cmd_show_lab_panel)

    ing = sub.add_parser("ingest", help="extract candidates from a document")
    ing.add_argument("path", help="path to document (.md, .txt, ...)")
    ing.add_argument("--source-id", required=True, help="canonical source id (slug)")
    ing.add_argument("--source-title", help="human title (defaults to source-id)")
    ing.add_argument(
        "--source-type", required=True,
        choices=["internal_skill", "peer_reviewed_paper", "textbook",
                 "clinical_guideline", "expert_consensus", "book", "website",
                 "llm_synthesis", "other"],
    )
    ing.add_argument(
        "--source-quality", default="moderate", choices=["high", "moderate", "low"],
    )
    ing.add_argument("--url")
    ing.add_argument("--doi")
    ing.add_argument("--internal-path")
    ing.add_argument("--author", action="append", help="repeatable")
    ing.add_argument("--year", type=int)
    ing.add_argument("--instructions", help="extra hints to the extractor")
    ing.add_argument(
        "--extractor", default=None,
        help="stub|anthropic (defaults to FMDB_EXTRACTOR env or 'stub')",
    )
    ing.add_argument(
        "--updated-by", default=os.environ.get("FMDB_USER", "unknown"),
        help="author tag for staged entries",
    )
    ing.set_defaults(func=cmd_ingest)

    rev = sub.add_parser("review", help="list staged batches or show one")
    rev.add_argument("batch_id", nargs="?")
    rev.set_defaults(func=cmd_review)

    app = sub.add_parser("approve", help="promote staged batch to canonical")
    app.add_argument("batch_id")
    app.add_argument("--only", help="ENTITY/SLUG to approve a single file")
    app.add_argument("--update", action="store_true",
                     help="smart-merge into existing canonical (union lists, prefer non-empty new scalars; bumps version)")
    app.add_argument("--overwrite", action="store_true",
                     help="REPLACE existing canonical wholesale (destructive; bumps version). Prefer --update.")
    app.set_defaults(func=cmd_approve)

    rej = sub.add_parser("reject", help="discard staged batch or single file")
    rej.add_argument("batch_id")
    rej.add_argument("--only", help="ENTITY/SLUG to reject a single file")
    rej.set_defaults(func=cmd_reject)

    aud = sub.add_parser("audit", help="show recent audit log entries")
    aud.add_argument("-n", type=int, default=20)
    aud.set_defaults(func=cmd_audit)

    # ---- client commands ----
    cn = sub.add_parser("client-new", help="create a new client record")
    cn.add_argument("client_id", help="opaque id (lowercase-hyphen)")
    cn.add_argument("--display-name", help="for coach reference; can be a pseudonym")
    cn.add_argument("--intake-date", required=True, help="YYYY-MM-DD")
    cn.add_argument("--dob", help="date of birth YYYY-MM-DD (preferred; auto-derives age-band)")
    cn.add_argument("--age-band", default="", help="e.g. 45-50 (legacy; derived from --dob if not set)")
    cn.add_argument("--sex", required=True, choices=["F", "M", "other"])
    cn.add_argument("--condition", action="append", help="active condition (repeatable)")
    cn.add_argument("--medication", action="append", help="current medication (repeatable)")
    cn.add_argument("--allergy", action="append", help="known allergy (repeatable)")
    cn.add_argument("--goal", action="append", help="client goal (repeatable)")
    cn.add_argument("--notes", help="freeform")
    cn.add_argument("--mobile", help="mobile number (used for duplicate detection)")
    cn.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    cn.set_defaults(func=cmd_client_new)

    cs = sub.add_parser("client-show", help="show one client")
    cs.add_argument("client_id")
    cs.set_defaults(func=cmd_client_show)

    sub.add_parser("client-list", help="list all clients").set_defaults(func=cmd_client_list)

    ce = sub.add_parser("client-edit", help="open client YAML in $EDITOR")
    ce.add_argument("client_id")
    ce.set_defaults(func=cmd_client_edit)

    # ---- prospect commands ----
    ps = sub.add_parser(
        "prospects-sweep",
        help="park non-signed-up people who have gone quiet (dry-run by default)",
    )
    ps.add_argument(
        "--apply", action="store_true",
        help="actually move directories (default is a dry run)",
    )
    ps.add_argument(
        "--quiet-days", type=int, default=prospects.PROSPECT_QUIET_DAYS,
        help=f"days of silence before parking (default {prospects.PROSPECT_QUIET_DAYS})",
    )
    ps.set_defaults(func=cmd_prospects_sweep)

    sub.add_parser(
        "prospects-list", help="list everyone currently parked in prospects/"
    ).set_defaults(func=cmd_prospects_list)

    rr = sub.add_parser(
        "roster-review",
        help="list signed_up records with no intake and no plan (report only)",
    )
    rr.add_argument(
        "--quiet-days", type=int, default=prospects.PROSPECT_QUIET_DAYS,
        help=f"ignore records touched within N days (default {prospects.PROSPECT_QUIET_DAYS})",
    )
    rr.set_defaults(func=cmd_roster_review)

    pr = sub.add_parser(
        "prospects-restore", help="move a parked person back into clients/ (they signed up)"
    )
    pr.add_argument("client_id")
    pr.set_defaults(func=cmd_prospects_restore)

    # ---- renewal commands ----
    rs = sub.add_parser(
        "renewal-sweep",
        help="lapse clients whose plan ended and was never renewed (dry-run by default)",
    )
    rs.add_argument("--apply", action="store_true", help="actually write (default is a dry run)")
    rs.add_argument(
        "--grace-days", type=int, default=renewals.RENEWAL_GRACE_DAYS,
        help=f"days after plan end before lapsing (default {renewals.RENEWAL_GRACE_DAYS})",
    )
    rs.add_argument("--verbose", action="store_true", help="also show who was left alone, and why")
    rs.set_defaults(func=cmd_renewal_sweep)

    cra = sub.add_parser("client-reactivate", help="undo a lapse (engagement_status -> signed_up)")
    cra.add_argument("client_id")
    cra.set_defaults(func=cmd_client_reactivate)

    # ---- plan commands ----
    pn = sub.add_parser("plan-new", help="create a new draft plan")
    pn.add_argument("client_id")
    pn.add_argument("slug", help="plan slug, e.g. cl-12345-2026-04-29-peri-foundations")
    pn.add_argument("--start", help="plan start date YYYY-MM-DD (default: today)")
    pn.add_argument("--weeks", type=int, default=8)
    pn.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    pn.set_defaults(func=cmd_plan_new)

    pl = sub.add_parser("plan-list", help="list plans (filterable)")
    pl.add_argument("--client", help="filter by client_id")
    pl.add_argument("--status", help="filter by status")
    pl.set_defaults(func=cmd_plan_list)

    ps = sub.add_parser("plan-show", help="show one plan")
    ps.add_argument("slug")
    ps.set_defaults(func=cmd_plan_show)

    pe = sub.add_parser("plan-edit", help="open plan YAML in $EDITOR")
    pe.add_argument("slug")
    pe.add_argument("--force", action="store_true",
                    help="allow editing non-draft plans (NOT recommended)")
    pe.set_defaults(func=cmd_plan_edit)

    pc = sub.add_parser("plan-check", help="run deterministic plan checks against catalogue")
    pc.add_argument("slug")
    pc.set_defaults(func=cmd_plan_check)

    pac = sub.add_parser(
        "plan-ai-check",
        help="run AI sanity check (coherence/client-fit/translation/completeness)",
    )
    pac.add_argument("slug")
    pac.add_argument(
        "--save", dest="save", action="store_true", default=True,
        help="persist result to plan.ai_sanity_check (default)",
    )
    pac.add_argument(
        "--no-save", dest="save", action="store_false",
        help="print result but don't write to disk",
    )
    pac.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    pac.set_defaults(func=cmd_plan_ai_check)

    pas = sub.add_parser("plan-add-supplement", help="add a supplement to a draft plan")
    pas.add_argument("slug", help="plan slug")
    pas.add_argument("supplement_slug")
    pas.add_argument("--form")
    pas.add_argument("--dose")
    pas.add_argument("--timing")
    pas.add_argument("--take-with-food")
    pas.add_argument("--duration-weeks", type=int)
    pas.add_argument("--titration")
    pas.add_argument("--rationale")
    pas.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    pas.set_defaults(func=cmd_plan_add_supplement)

    pat = sub.add_parser("plan-add-topic", help="add a topic to a draft plan's assessment")
    pat.add_argument("slug")
    pat.add_argument("topic_slug")
    pat.add_argument("--contributing", action="store_true",
                     help="add to contributing_topics instead of primary_topics")
    pat.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    pat.set_defaults(func=cmd_plan_add_topic)

    pasy = sub.add_parser("plan-add-symptom", help="add a symptom to a draft plan")
    pasy.add_argument("slug")
    pasy.add_argument("symptom_slug")
    pasy.add_argument("--monitor", action="store_true",
                      help="add to tracking.symptoms_to_monitor instead of presenting_symptoms")
    pasy.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    pasy.set_defaults(func=cmd_plan_add_symptom)

    psub = sub.add_parser("plan-submit", help="draft → ready_to_publish (requires plan-check clean)")
    psub.add_argument("slug")
    psub.add_argument("--reason", default="")
    psub.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    psub.set_defaults(func=cmd_plan_submit)

    ppub = sub.add_parser("plan-publish", help="ready_to_publish → published (irreversible)")
    ppub.add_argument("slug")
    ppub.add_argument("--reason", default="")
    ppub.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    ppub.add_argument("--no-menu", action="store_true",
                      help="do not build the daily menu + recipes (default: build them)")
    ppub.set_defaults(func=cmd_plan_publish)

    prev = sub.add_parser("plan-revoke", help="published → revoked (requires reason)")
    prev.add_argument("slug")
    prev.add_argument("--reason", required=True, help="why this plan is being revoked")
    prev.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    prev.set_defaults(func=cmd_plan_revoke)

    psup = sub.add_parser("plan-supersede",
                          help="publish a new plan that replaces an old one (new plan must have supersedes=<old> set)")
    psup.add_argument("slug", help="slug of the NEW plan (must be ready_to_publish + supersedes set)")
    psup.add_argument("--reason", default="")
    psup.add_argument("--updated-by", default=os.environ.get("FMDB_USER", "shivani"))
    psup.add_argument("--no-menu", action="store_true",
                      help="do not build the daily menu + recipes (default: build them)")
    psup.set_defaults(func=cmd_plan_supersede)

    pdf = sub.add_parser("plan-diff", help="textual diff between two plans (current versions)")
    pdf.add_argument("slug_a")
    pdf.add_argument("slug_b")
    pdf.set_defaults(func=cmd_plan_diff)

    prn = sub.add_parser("plan-render",
                         help="render a client-facing plan as markdown or standalone HTML")
    prn.add_argument("slug")
    prn.add_argument("--format", choices=["markdown", "html"], default="markdown")
    prn.add_argument("-o", "--output", help="write to file instead of stdout")
    prn.set_defaults(func=cmd_plan_render)

    pd = sub.add_parser("plan-delete", help="delete a draft plan (irreversible)")
    pd.add_argument("slug")
    pd.add_argument("--yes", action="store_true", help="skip confirmation")
    pd.set_defaults(func=cmd_plan_delete)

    # ---- mindmap link / mine ----
    mml = sub.add_parser(
        "mindmap-link",
        help="resolve MindMap node labels against the catalogue alias index",
    )
    mml.add_argument("slug", nargs="?", help="mindmap slug (omit if --all)")
    mml.add_argument("--all", action="store_true", help="run against every mindmap")
    mml.add_argument("--apply", action="store_true",
                     help="write updated YAML back to disk (default is dry-run)")
    mml.add_argument("--dry-run", action="store_true",
                     help="explicit dry-run flag (default behavior; ignored if --apply set)")
    mml.set_defaults(func=cmd_mindmap_link)

    csl = sub.add_parser(
        "claim-symptom-link",
        help="propose Claim.linked_to_symptoms from claim statement text",
    )
    csl.add_argument("--apply", action="store_true",
                     help="write updated YAML back to disk (default is dry-run)")
    csl.add_argument("-v", "--verbose", action="store_true",
                     help="print every proposed claim, not just a sample of 20")
    csl.set_defaults(func=cmd_claim_symptom_link)

    mmm = sub.add_parser(
        "mindmap-mine",
        help="mine unlinked MindMap nodes for catalogue-backlog candidates",
    )
    mmm.add_argument("--add-to-backlog", action="store_true",
                     help="enqueue all candidates into _backlog.yaml")
    mmm.set_defaults(func=cmd_mindmap_mine)

    args = p.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
