"""Deterministic validation gate for assessment suggestions — ONE fence, BOTH authors.

WHY THIS EXISTS
---------------
An assessment can be authored two ways:

  1. `synthesize()` — the paid API path. Its guardrails live in a 47-rule SYSTEM
     prompt and a subgraph slug whitelist. A prompt is a *request*: the model has
     violated it in production (Manju's off-catalogue `circadian-rhythm-disruption`
     mechanism blocked publishing; Archana's rework re-ordered a vitamin D she'd
     had done 5 days earlier, plus six duplicate oestrogen-metabolite orders).
  2. Chat-authored (`manual_suggestions`) — the $0 path. Built as a trust-the-coach
     escape hatch: schema-validated only. No slug whitelist, no contraindication
     scan, no drug-caution check, no labs-on-file dedup.

So the expensive path had guardrails that could be ignored, and the cheap path had
almost none. This module turns those rules into CODE, which is a fact rather than a
request, and runs the same battery over both authors' output.

CONTRACT
--------
`validate(suggestions, cat=…, client=…, subgraph=…)` → GateReport with
`hard_failures` (block the write) and `warnings` (persist, but surface).

Hard failures are things that are objectively checkable and clinically unsafe or
structurally broken. Warnings are heuristics that false-positive — they inform,
never block. Nothing in here scores clinical *reasoning*; that stays with the
coach, plan-check, and the plan editor, exactly as on the API path.

The gate is PURE and deterministic: no network, no model, no clock dependence.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any, Optional

from fmdb.plan.supplement_clash import (
    active_medications,
    condition_clashes,
    drug_records,
    load_concepts,
    medication_clashes,
)

# ── Severity-bearing finding ─────────────────────────────────────────────────


@dataclass
class GateFinding:
    severity: str          # "HARD" | "WARN"
    section: str           # e.g. "supplement_suggestions"
    code: str              # machine-readable, e.g. "unknown_slug"
    message: str           # coach-readable, says what to DO
    target: str = ""       # the offending slug / test name, when there is one

    def line(self) -> str:
        tag = "✗ HARD" if self.severity == "HARD" else "⚠ WARN"
        loc = f" [{self.target}]" if self.target else ""
        return f"  {tag} {self.section}.{self.code}{loc}: {self.message}"


@dataclass
class GateReport:
    hard_failures: list = field(default_factory=list)
    warnings: list = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.hard_failures

    def as_dict(self) -> dict:
        return {
            "ok": self.ok,
            "hard_failures": [f.__dict__ for f in self.hard_failures],
            "warnings": [f.__dict__ for f in self.warnings],
        }

    def render(self) -> str:
        out = []
        if self.hard_failures:
            out.append(f"{len(self.hard_failures)} HARD failure(s) — assessment NOT saved:")
            out += [f.line() for f in self.hard_failures]
        if self.warnings:
            out.append(f"{len(self.warnings)} warning(s) — saved, review these:")
            out += [f.line() for f in self.warnings]
        if not out:
            out.append("Gate clean — 0 hard failures, 0 warnings.")
        return "\n".join(out)


# ── Heuristic tables ─────────────────────────────────────────────────────────

# Phrases that mean nothing to a specific client. The API SYSTEM prompt calls
# this the BANNED-GENERIC rule; here it is a warning because prose matching
# false-positives (a phrase can be legitimate inside a longer specific sentence).
_BANNED_GENERIC = (
    "eat a balanced diet", "drink plenty of water", "get enough sleep",
    "reduce stress", "exercise regularly", "eat healthy", "stay hydrated",
    "in moderation", "listen to your body", "everything in moderation",
    "as tolerated",
)

# Renal / urate markers that suppress the protein push (project protein rule).
_RENAL_NEEDLES = ("uric acid", "creatinine", "egfr", "bun", "urea")

# Text that signals a protein *push* rather than a neutral mention.
_PROTEIN_PUSH = ("protein", "whey", "high-protein", "high protein")

_VALID_CONTINUE = {"new", "continue", "adjust", "stop"}

# Words that carry no allergen meaning. Real client.yaml files hold entries like
# "none", "no known drug allergies", "mild dairy intolerance" — scanning those
# verbatim would match supplement names on the filler, not the allergen.
_ALLERGY_STOPWORDS = {
    "none", "nil", "nka", "nkda", "n/a", "not", "known", "unknown", "denies",
    "allergy", "allergies", "allergic", "intolerance", "intolerant",
    "sensitivity", "sensitive", "reaction", "reactions", "drug", "drugs",
    "food", "foods", "medication", "medications", "mild", "moderate", "severe",
    "seasonal", "history", "reported", "the", "and", "with", "any",
    # Provenance + symptom words. Real entries carry their evidence with them
    # ("Brinjal (itchy tongue since childhood)", "Dairy (reported as an
    # allergy — acne flare)"), and every word in that parenthetical was
    # becoming an allergen to scan supplement names for. This check raises a
    # HARD failure that refuses to save the assessment, so a false match is
    # expensive and the noise words are worth naming.
    "confirmed", "since", "childhood", "child", "kid", "adult", "slight",
    "towards", "toward", "flare", "flares", "flared", "acne", "itchy",
    "itching", "tongue", "skin", "eczema", "rash", "rashes", "hives",
    "swelling", "bloating", "nausea", "cramps", "diarrhoea", "diarrhea",
    "constipation", "headache", "migraine", "suspected", "possible",
    "confirmed", "avoid", "avoids", "only", "small", "large", "amounts",
}

# 3+ chars so "no" / "to" never become allergens; hyphens kept so "tree-nut"
# survives as one token.
_ALLERGY_WORD = re.compile(r"[a-z][a-z-]{2,}")

# Free-text life-stage contraindications are hedged and dose-conditional in the
# real catalogue ("pregnancy (supplement dose probably safe…)"), so these are
# matched loosely and reported as WARN. The structured pregnancy_safety /
# lactation_safety enums are what earn a HARD block.
_PREGNANCY_NEEDLES = ("pregnan",)
_LACTATION_NEEDLES = ("lactat", "breastfeed", "breast-feed", "nursing")


def _norm(s: Any) -> str:
    return str(s or "").strip().lower()


def _resolve(idx: dict, slug: Any) -> Optional[str]:
    """Alias-aware slug resolution. Returns the canonical slug or None."""
    return idx.get(_norm(slug))


# Milk-protein supplements, matched on slug + display name (hyphens → spaces).
# "milk thistle" is a herb, not dairy.
_DAIRY_SUPPLEMENT = re.compile(
    r"\b(?:whey|casein|caseinate|lactoferrin|colostrum|dairy|beta lactoglobulin|blg"
    r"|milk protein)\b|\bmilk\b(?! thistle)"
)


def _allergen_tokens(client: dict) -> set:
    """Allergen words worth scanning supplement names for.

    Reuses the plan-checker's negation guard so "no nut allergy" does not
    register 'nut' as an allergen — the same false-positive class it was
    written for on the dietary side.
    """
    from fmdb.plan.allergies import resolve_allergies
    from fmdb.plan.checker import _is_negated

    # Resolver, not the raw lists: "None" is a screened negative, not an
    # allergen, and tokenising it produced the junk token "none" to scan
    # supplement names for.
    _, raw = resolve_allergies(client)
    tokens: set = set()
    for entry in raw:
        low = _norm(entry)
        if not low:
            continue
        for m in _ALLERGY_WORD.finditer(low):
            word = m.group(0).strip("-")
            if len(word) < 3 or word in _ALLERGY_STOPWORDS:
                continue
            if _is_negated(low, m.start(), m.end()):
                continue
            tokens.add(word)
    return tokens


def _life_stage_flags(client: dict) -> tuple:
    """(is_pregnant, is_lactating) from the client's structured fields.

    Substring matching is wrong here — 'not_pregnant' contains 'pregnant' and
    'postpartum_not_lactating' contains 'lactating'.
    """
    status = _norm(client.get("pregnancy_status"))
    pregnant = status.startswith("pregnant")
    lactating = status == "lactating" or bool(client.get("lactation_started"))
    return pregnant, lactating


# ── Main entry point ─────────────────────────────────────────────────────────


def validate(
    suggestions: Any,
    *,
    cat: Any = None,
    client: Optional[dict] = None,
    subgraph: Optional[dict] = None,
    drug_context: Optional[dict] = None,
) -> GateReport:
    """Run the full battery.

    suggestions : dict | AssessSuggestions — the payload about to be persisted.
    cat         : fmdb.validator.Loaded — catalogue, for alias-aware slug checks.
    client      : client.yaml as a dict — meds, conditions, labs on file.
    subgraph    : build_subgraph() output — for the off-subgraph WARNING only.
                  Off-subgraph-but-real is a warning, not a failure: the coach
                  legitimately knows things the subgraph walk didn't surface.
    drug_context: _collect_drug_context() output — protocol_cautions.
    """
    rep = GateReport()

    # ---- 1. Schema (HARD) — everything downstream assumes this shape --------
    payload: dict
    try:
        from fmdb.assess.results import AssessSuggestions

        if hasattr(suggestions, "model_dump"):
            payload = suggestions.model_dump()
        else:
            payload = AssessSuggestions.model_validate(suggestions or {}).model_dump()
    except Exception as e:  # noqa: BLE001 — any validation error is a hard fail
        rep.hard_failures.append(GateFinding(
            "HARD", "schema", "invalid",
            f"payload does not satisfy AssessSuggestions: {type(e).__name__}: {e}. "
            "Fix the shape and resubmit.",
        ))
        return rep  # nothing else is meaningful on a malformed payload

    _check_slugs(rep, payload, cat, subgraph)
    _check_supplements(rep, payload, cat, client, drug_context)
    _check_allergies(rep, payload, cat, client)
    _check_labs(rep, payload, client)
    _check_protein(rep, payload, client)
    _check_bp_screen(rep, payload, client)
    _check_potassium(rep, payload, cat, client)
    _check_movement(rep, payload, cat)
    _check_prose(rep, payload)
    _check_numbers(rep, payload)
    return rep


# ── 2. Slug integrity ────────────────────────────────────────────────────────


def _check_slugs(rep: GateReport, payload: dict, cat: Any, subgraph: Optional[dict]) -> None:
    """Every catalogue reference must resolve (alias-aware). Unknown → HARD,
    because an unknown slug becomes a CRITICAL plan-check finding that blocks
    publishing (the Manju failure). Real-but-off-subgraph → WARN only."""
    if cat is None:
        rep.warnings.append(GateFinding(
            "WARN", "slugs", "catalogue_unavailable",
            "catalogue not loaded — slug integrity NOT verified this run.",
        ))
        return

    from fmdb.validator import _resolve_index

    idx = {
        "topic": _resolve_index(cat.topics),
        "mechanism": _resolve_index(cat.mechanisms),
        "symptom": _resolve_index(cat.symptoms),
        "supplement": _resolve_index(cat.supplements),
        "protocol": _resolve_index(getattr(cat, "protocols", []) or []),
        "cooking_adjustment": _resolve_index(getattr(cat, "cooking_adjustments", []) or []),
        "home_remedy": _resolve_index(getattr(cat, "home_remedies", []) or []),
        "tissue_salt": _resolve_index(getattr(cat, "tissue_salts", []) or []),
    }

    # Slugs the subgraph actually offered — used for the softer warning.
    sub_slugs: set = set()
    if subgraph:
        for v in subgraph.values():
            if isinstance(v, list):
                for item in v:
                    if isinstance(item, dict) and item.get("slug"):
                        sub_slugs.add(_norm(item["slug"]))

    # (section, kind, list-of-slug-extractor)
    targets = [
        ("likely_drivers", "mechanism",
         [d.get("mechanism_slug") for d in payload.get("likely_drivers") or []]),
        ("topics_in_play", "topic",
         [t.get("topic_slug") for t in payload.get("topics_in_play") or []]),
        ("additional_symptoms_to_screen", "symptom",
         [s.get("symptom_slug") for s in payload.get("additional_symptoms_to_screen") or []]),
        ("supplement_suggestions", "supplement",
         [s.get("supplement_slug") for s in payload.get("supplement_suggestions") or []]),
        ("suggested_protocols", "protocol",
         [p.get("protocol_slug") for p in payload.get("suggested_protocols") or []]),
    ]
    nutrition = payload.get("nutrition_suggestions") or {}
    if isinstance(nutrition, dict):
        targets.append(("nutrition_suggestions", "cooking_adjustment",
                        list(nutrition.get("cooking_adjustment_slugs") or [])))
        targets.append(("nutrition_suggestions", "home_remedy",
                        list(nutrition.get("home_remedy_slugs") or [])))

    ts = payload.get("tissue_salts")
    if isinstance(ts, dict):
        targets.append(("tissue_salts", "tissue_salt",
                        [s.get("salt_slug") for s in (ts.get("salts") or [])]))

    # Slugs the author already declared as "not in the catalogue yet" — the API
    # path is told to route these to catalogue_additions_suggested instead of
    # inventing them, so honour that here rather than double-punishing.
    declared_new = {
        _norm(c.get("name")) for c in payload.get("catalogue_additions_suggested") or []
    }

    for section, kind, slugs in targets:
        for slug in slugs:
            if not slug:
                continue
            canonical = _resolve(idx[kind], slug)
            if canonical is None:
                if _norm(slug) in declared_new:
                    rep.warnings.append(GateFinding(
                        "WARN", section, "new_catalogue_entity",
                        f"{slug!r} is not in the catalogue but IS declared in "
                        "catalogue_additions_suggested — it will be dropped from the "
                        f"draft plan until a {kind} entry exists.",
                        target=str(slug),
                    ))
                else:
                    rep.hard_failures.append(GateFinding(
                        "HARD", section, "unknown_slug",
                        f"{slug!r} does not resolve to any catalogue {kind} "
                        "(alias-aware). Use a real slug, or add it to "
                        "catalogue_additions_suggested. An unknown slug becomes a "
                        "CRITICAL plan-check finding and blocks publishing.",
                        target=str(slug),
                    ))
            elif sub_slugs and _norm(canonical) not in sub_slugs:
                rep.warnings.append(GateFinding(
                    "WARN", section, "off_subgraph",
                    f"{slug!r} is a real catalogue {kind} but was not in the "
                    "subgraph offered for this assessment — fine if deliberate, "
                    "but check it belongs to this client's picture.",
                    target=str(slug),
                ))


# ── 3. Supplement safety ─────────────────────────────────────────────────────


def _clash_record(client: dict) -> SimpleNamespace:
    """client.yaml as a dict, in the shape the shared matcher reads."""
    return SimpleNamespace(
        active_conditions=client.get("active_conditions") or [],
        medical_history=client.get("medical_history") or [],
        known_allergies=client.get("known_allergies") or [],
        current_medications=[
            *(client.get("current_medications") or []),
            *(client.get("medications") or []),
        ],
    )


def _report_clashes(
    rep: GateReport,
    slug: Any,
    supp: Any,
    record: SimpleNamespace,
    concepts: tuple,
    meds: list,
    drugs: list,
) -> None:
    """Same answer as check_plan (plan/supplement_clash.py). HARD refuses the write,
    so only a FIRM hit may reach it; a soft hit is a question and stays a WARN."""
    for hit in condition_clashes(supp.contraindications.conditions, record, concepts):
        message = (
            f"{slug!r}: the catalogue lists {hit['contraindication']!r} and the "
            f"client's record says {hit['record']!r}."
        )
        if hit["soft"]:
            rep.warnings.append(GateFinding(
                "WARN", "supplement_suggestions", "contraindication_to_check",
                f"{message} Check whether it applies to them.",
                target=str(slug),
            ))
        else:
            rep.hard_failures.append(GateFinding(
                "HARD", "supplement_suggestions", "contraindicated_condition",
                f"{message} Remove it or mark it stop.",
                target=str(slug),
            ))

    for hit in medication_clashes(supp, meds, drugs):
        hard = hit["blocking"] and not hit["soft"] and not hit["unnamed"]
        contraindicated = hit["kind"] == "contraindicated"
        finding = GateFinding(
            "HARD" if hard else "WARN",
            "supplement_suggestions",
            "contraindicated_medication" if contraindicated else "medication_interaction",
            f"{slug!r} and the client's medication {hit['med']!r}: "
            + (
                f"the catalogue lists {hit['term']!r}."
                if contraindicated
                else f"{hit['term']}: {hit['reason'] or hit['kind']}"
            )
            + (" Find out which drug it is." if hit["unnamed"] else ""),
            target=str(slug),
        )
        (rep.hard_failures if hard else rep.warnings).append(finding)


def _check_supplements(
    rep: GateReport,
    payload: dict,
    cat: Any,
    client: Optional[dict],
    drug_context: Optional[dict],
) -> None:
    """Contraindications, med interactions, drug-caution avoid_supplement, and
    the continue_or_change enum (a bad value silently un-does a de-prescribing
    instruction — see the cl-022 ashwagandha inversion)."""
    supps = payload.get("supplement_suggestions") or []
    if not supps:
        return

    # 3a. continue_or_change enum — checkable without any catalogue.
    for s in supps:
        val = _norm(s.get("continue_or_change") or "new")
        if val not in _VALID_CONTINUE:
            rep.hard_failures.append(GateFinding(
                "HARD", "supplement_suggestions", "bad_continue_or_change",
                f"continue_or_change={s.get('continue_or_change')!r} is not one of "
                f"{sorted(_VALID_CONTINUE)}. 'stop' is what keeps a de-prescribed "
                "item OUT of the protocol — a wrong value silently turns it into a "
                "prescription.",
                target=str(s.get("supplement_slug") or ""),
            ))

    # 3b. Catalogue-driven safety.
    if cat is not None and client:
        from fmdb.validator import _resolve_index

        supp_idx = _resolve_index(cat.supplements)
        by_slug = {getattr(x, "slug", ""): x for x in cat.supplements}
        record = _clash_record(client)
        concepts = load_concepts()
        meds = active_medications(record)
        drugs = drug_records(cat)
        pregnant, lactating = _life_stage_flags(client)

        for s in supps:
            slug = s.get("supplement_slug")
            canonical = _resolve(supp_idx, slug)
            supp = by_slug.get(canonical) if canonical else None
            if supp is None:
                continue  # unknown slug already reported as HARD in _check_slugs

            contra = getattr(supp, "contraindications", None)
            # Taking something OFF is the right answer to a clash, never a refusal.
            if _norm(s.get("continue_or_change")) != "stop":
                _report_clashes(rep, slug, supp, record, concepts, meds, drugs)

            for stage in (getattr(contra, "life_stages", []) or []):
                low_stage = _norm(stage)
                hit = (pregnant and any(n in low_stage for n in _PREGNANCY_NEEDLES)) or (
                    lactating and any(n in low_stage for n in _LACTATION_NEEDLES)
                )
                if hit:
                    rep.warnings.append(GateFinding(
                        "WARN", "supplement_suggestions", "contraindicated_life_stage",
                        f"{slug!r} lists life-stage contraindication {stage!r} and this "
                        "client is in that stage. Check the dose caveat before keeping it.",
                        target=str(slug),
                    ))

            preg_safety = _norm(getattr(getattr(supp, "pregnancy_safety", None), "value", ""))
            if pregnant and preg_safety == "contraindicated":
                rep.hard_failures.append(GateFinding(
                    "HARD", "supplement_suggestions", "pregnancy_contraindicated",
                    f"{slug!r} is catalogue-tagged pregnancy_safety: contraindicated and "
                    "this client is pregnant. Remove it.",
                    target=str(slug),
                ))
            lact_safety = _norm(getattr(getattr(supp, "lactation_safety", None), "value", ""))
            if lactating and lact_safety == "contraindicated":
                rep.hard_failures.append(GateFinding(
                    "HARD", "supplement_suggestions", "lactation_contraindicated",
                    f"{slug!r} is catalogue-tagged lactation_safety: contraindicated and "
                    "this client is lactating. Remove it.",
                    target=str(slug),
                ))

            tier = _norm(getattr(getattr(supp, "evidence_tier", None), "value", ""))
            if tier in ("confirm_with_clinician", "fm_specific_thin") and not _norm(
                s.get("evidence_tier_caveat")
            ):
                rep.warnings.append(GateFinding(
                    "WARN", "supplement_suggestions", "missing_tier_caveat",
                    f"{slug!r} is catalogue tier {tier!r} but carries no "
                    "evidence_tier_caveat — the client-facing text should say so.",
                    target=str(slug),
                ))

    # 3c. Drug cautions — an avoid_supplement caution is a hard constraint.
    for m in ((drug_context or {}).get("matched") or []):
        for caution in (m.get("protocol_cautions") or []):
            if _norm(caution.get("kind")) != "avoid_supplement":
                continue
            item = _norm(caution.get("item"))
            if not item:
                continue
            for s in supps:
                slug = _norm(s.get("supplement_slug"))
                if not slug:
                    continue
                if item in slug or slug in item:
                    sev = _norm(caution.get("severity"))
                    is_hard = sev in ("critical", "warning")
                    bucket = rep.hard_failures if is_hard else rep.warnings
                    bucket.append(GateFinding(
                        "HARD" if is_hard else "WARN",
                        "supplement_suggestions", "drug_caution_avoid_supplement",
                        f"{s.get('supplement_slug')!r} is flagged avoid_supplement "
                        f"({sev or 'unspecified'}) by the client's medication "
                        f"{m.get('drug_name') or m.get('drug_slug')!r}: "
                        f"{caution.get('reason') or 'see drug catalogue'}",
                        target=str(s.get("supplement_slug") or ""),
                    ))


# ── 3b. Allergen scan ────────────────────────────────────────────────────────


def _check_allergies(rep: GateReport, payload: dict, cat: Any, client: Optional[dict]) -> None:
    """Nothing consulted `known_allergies` before this: a suggestion could name
    the exact substance on the client's allergy list and pass clean.

    Matching is word-boundary on the supplement's slug + display_name only. A
    literal name collision is objectively decidable, so it is HARD; derivation
    allergens (shellfish-sourced glucosamine) are deliberately out of scope
    rather than guessed at.
    """
    if not client:
        return
    supps = payload.get("supplement_suggestions") or []
    if not supps:
        return

    # An empty allergy list used to mean this check returned silently, and the
    # assessment passed looking screened. On the live roster that was every
    # client but one, so the HARD block below had never fired and could not.
    # Say so instead: WARN, not HARD, because a missing screen is the coach's
    # to close and must not block authoring an otherwise-sound assessment.
    from fmdb.plan.allergies import resolve_allergies

    status, _items = resolve_allergies(client)
    if status == "unknown":
        rep.warnings.append(GateFinding(
            "WARN", "supplement_suggestions", "allergies_not_screened",
            f"{len(supps)} supplement(s) suggested, but this client has no allergy "
            "screen on record — the allergen check below could not run. Ask at the "
            "next contact and record it (an explicit 'no known allergies' counts).",
        ))

    # Dairy is judged by fmdb.plan.dairy, not by the word scan: "Milk" on the
    # allergy list scanned as the token "milk" never matched
    # protein-whey-isolate (so whey passed for a milk-allergic client) and DID
    # match milk-thistle. A milk-protein allergy — or a dairy word with no type
    # recorded — blocks every milk-protein supplement; lactose intolerance
    # blocks none of them (whey isolate is fine).
    from fmdb.plan.dairy import is_dairy_term, resolve_dairy, treats_as_allergy

    dairy = resolve_dairy(client)
    tokens = {t for t in _allergen_tokens(client) if not is_dairy_term(t)}
    if not tokens and not treats_as_allergy(dairy):
        return

    by_slug: dict = {}
    supp_idx: dict = {}
    if cat is not None:
        from fmdb.validator import _resolve_index

        supp_idx = _resolve_index(cat.supplements)
        by_slug = {getattr(x, "slug", ""): x for x in cat.supplements}

    for s in supps:
        slug = s.get("supplement_slug")
        if not slug:
            continue
        canonical = _resolve(supp_idx, slug) if supp_idx else None
        supp = by_slug.get(canonical) if canonical else None
        text = _norm(slug).replace("-", " ")
        if supp is not None:
            text += " " + _norm(getattr(supp, "display_name", "")).replace("-", " ")

        if treats_as_allergy(dairy) and _DAIRY_SUPPLEMENT.search(text):
            which = ("a milk-protein allergy" if dairy["kind"] == "milk_protein_allergy"
                     else "a dairy reaction of unconfirmed type (treated as a milk-protein "
                          "allergy until the coach confirms it)")
            rep.hard_failures.append(GateFinding(
                "HARD", "supplement_suggestions", "client_allergy",
                f"{slug!r} is a milk-protein product and this client has {which}. "
                "Use a pea / rice / yeast protein instead.",
                target=str(slug),
            ))
            continue

        for tok in sorted(tokens):
            word = tok.replace("-", " ")
            patterns = [word]
            # "nuts" must still hit "nut oil"; the -ss guard keeps "moss" whole.
            if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
                patterns.append(word[:-1])
            if any(re.search(r"\b" + re.escape(p) + r"\b", text) for p in patterns):
                rep.hard_failures.append(GateFinding(
                    "HARD", "supplement_suggestions", "client_allergy",
                    f"{slug!r} matches the client's known allergy {tok!r}. Remove it or "
                    "pick a different source.",
                    target=str(slug),
                ))
                break


# ── 4. Lab orders ────────────────────────────────────────────────────────────


def _check_labs(rep: GateReport, payload: dict, client: Optional[dict]) -> None:
    """Never re-order a marker already on file as if it were new. The API path
    did exactly this on Archana (vitamin D, 5 days old). A repeat is legitimate —
    but it must be declared `kind: "repeat"` so downstream dedup can see it."""
    labs = payload.get("lab_followups") or []
    if not labs:
        return

    # The intra-payload dedup below is client-independent, so it must NOT sit
    # behind the labs-on-file guards: a client with no labs yet is exactly the
    # one most likely to receive a big first-order list, and the 6x
    # oestrogen-metabolite bug would have sailed straight through.
    on_file: set = set()
    for snap in (client or {}).get("health_snapshots") or []:
        if not isinstance(snap, dict):
            continue
        for lv in snap.get("lab_values") or []:
            if isinstance(lv, dict) and lv.get("test_name"):
                on_file.add(_norm(lv["test_name"]))
    for m in (client or {}).get("lab_markers") or []:
        if isinstance(m, dict) and m.get("marker_name"):
            on_file.add(_norm(m["marker_name"]))

    # Duplicate orders within the payload itself (the 6x oestrogen-metabolite bug).
    seen: set = set()
    for lab in labs:
        test = _norm(lab.get("test"))
        if not test:
            continue
        if test in seen:
            rep.hard_failures.append(GateFinding(
                "HARD", "lab_followups", "duplicate_order",
                f"{lab.get('test')!r} is listed more than once. Order it once.",
                target=str(lab.get("test") or ""),
            ))
            continue
        seen.add(test)

        if not on_file:
            continue  # nothing to compare against — dedup above still ran

        if _norm(lab.get("kind")) == "repeat":
            continue  # explicitly a re-check — fine

        # The danger this check guards against is re-ordering (and re-billing) a
        # marker the author DIDN'T REALISE was already on file. An author who
        # wrote "repeat"/"recheck" in the test name has plainly realised — that's
        # a labelling slip, not a clinical error, so warn instead of blocking.
        # The structured `kind` field is what downstream dedup actually reads, so
        # the warning still asks for it.
        declared_repeat = bool(
            re.search(r"\b(repeat|recheck|re-check|re-test|retest|follow-?up)\b", test)
        )
        for name in on_file:
            # 4+ chars avoids the "if"/"MMA" false-positive trap.
            if len(name) >= 4 and (name in test or test in name):
                if declared_repeat:
                    rep.warnings.append(GateFinding(
                        "WARN", "lab_followups", "repeat_not_structured",
                        f"{lab.get('test')!r} reads as a repeat of {name!r} (already on "
                        'file) but has no kind: "repeat". Downstream dedup reads the '
                        "structured field, not the name — set it.",
                        target=str(lab.get("test") or ""),
                    ))
                else:
                    rep.hard_failures.append(GateFinding(
                        "HARD", "lab_followups", "already_on_file",
                        f"{lab.get('test')!r} matches {name!r}, already on file for this "
                        "client. Either cite the existing value in your reasoning, or "
                        'mark it kind: "repeat" if a re-check is genuinely intended.',
                        target=str(lab.get("test") or ""),
                    ))
                break


# ── 4b. High blood pressure → aldosterone + renin ─────────────────────────


_BP_TOPICS = {
    "hypertension", "essential-hypertension", "high-renin-essential-hypertension",
    "low-renin-essential-hypertension", "normal-renin-essential-hypertension",
}
_ALDO = re.compile(r"aldosterone|renin", re.I)
_WHITE_COAT = re.compile(r"white[\s-]*coat", re.I)


def _has_high_bp(payload: dict, client: Optional[dict]) -> bool:
    """High BP on the record (the shared condition concept, so 'HTN' spellings
    and cleared entries behave as everywhere else) or a BP topic in play.
    White-coat hypertension alone is not high blood pressure."""
    for t in payload.get("topics_in_play") or []:
        if isinstance(t, dict) and t.get("topic_slug") in _BP_TOPICS:
            return True
    if not client:
        return False
    for hit in condition_clashes(["hypertension"], _clash_record(client)):
        if not _WHITE_COAT.search(str(hit.get("record") or "")):
            return True
    return False


def _check_bp_screen(rep: GateReport, payload: dict, client: Optional[dict]) -> None:
    """Every client with high BP is screened with aldosterone + renin
    (Endocrine Society 2025: screen everyone with hypertension for primary
    aldosteronism). A WARNING, not a block: the coach may already have the
    result from elsewhere, or the client's doctor may be doing it."""
    if not _has_high_bp(payload, client):
        return
    for lab in payload.get("lab_followups") or []:
        if _ALDO.search(str((lab or {}).get("test") or "")):
            return
    # The client's doctor is doing it: a referral that names it counts.
    for ref in payload.get("referral_triggers") or []:
        if _ALDO.search(str((ref or {}).get("reason") or "")):
            return
    for m in (client or {}).get("lab_markers") or []:
        if isinstance(m, dict) and _ALDO.search(str(m.get("marker_name") or "")):
            return
    for snap in (client or {}).get("health_snapshots") or []:
        if not isinstance(snap, dict):
            continue
        for lv in snap.get("lab_values") or []:
            if isinstance(lv, dict) and _ALDO.search(str(lv.get("test_name") or "")):
                return
    rep.warnings.append(GateFinding(
        "WARN", "lab_followups", "bp_aldosterone_renin_missing",
        "This client has high blood pressure and no aldosterone/renin result on file. "
        'Add {test: "Aldosterone + Renin", kind: "new"} with a reason that states the '
        "9-10 am draw (2 h up, 15 min seated, usual salt, no licorice for 4 weeks), or "
        "name it in the GP referral if their doctor is doing it.",
        target="Aldosterone + Renin",
    ))


# ── 4c. High blood pressure → salt + potassium foods, with the guard ──────


_SALT = re.compile(r"\bsalt\b|sodium|namak", re.I)


def _nutrition_text(payload: dict) -> str:
    n = payload.get("nutrition_suggestions") or {}
    if not isinstance(n, dict):
        return ""
    return "\n".join([str(n.get("pattern") or ""), *map(str, n.get("add") or []),
                      *map(str, n.get("reduce") or []), str(n.get("rationale") or "")])


def _check_potassium(rep: GateReport, payload: dict, cat: Any, client: Optional[dict]) -> None:
    """High-BP clients get salt guidance and potassium foods; a GUARDED client
    (kidneys, high potassium, a potassium-raising medicine: plan/potassium_guard.py)
    is never given daily coconut water, low-sodium salt or a potassium supplement.

    HARD only where the payload clearly ADDS the item (a nutrition `add` line, a
    remedy built on coconut water, a potassium supplement). Prose elsewhere can be
    a "don't" the matcher misreads, so it is a WARN."""
    from fmdb.plan.potassium_guard import (
        COCONUT_WATER, POTASSIUM_SUPPLEMENT_SLUGS, SALT_SUBSTITUTE, potassium_guard, recommends,
    )

    guard = potassium_guard(client, drug_records(cat) if cat is not None else []) if client else []
    nutrition = payload.get("nutrition_suggestions") or {}
    adds = list(nutrition.get("add") or []) if isinstance(nutrition, dict) else []

    if _has_high_bp(payload, client) and not _SALT.search(_nutrition_text(payload)):
        food = ("ordinary potassium foods only (this client is potassium-guarded)"
                if guard else "potassium foods every day and one glass of fresh coconut water")
        rep.warnings.append(GateFinding(
            "WARN", "nutrition_suggestions", "bp_salt_potassium_missing",
            "This client has high blood pressure and the nutrition advice says nothing "
            "about salt. Add salt under 5 g a day counting hidden salt (pickles, papad, "
            f"namkeen, kala namak) and {food}.",
        ))

    if not guard:
        return
    why = "; ".join(guard)

    def hard(section: str, what: str, target: str) -> None:
        rep.hard_failures.append(GateFinding(
            "HARD", section, "potassium_guarded",
            f"{what} for a client who must not be given extra potassium ({why}). "
            "Keep ordinary potassium foods; drop the daily coconut water, low-sodium "
            "salt and potassium supplements, or say the doctor has cleared it.",
            target=target,
        ))

    for line in adds:
        if recommends(str(line), COCONUT_WATER):
            hard("nutrition_suggestions", f"Coconut water added ({str(line)[:70]!r})", "coconut water")
        if recommends(str(line), SALT_SUBSTITUTE):
            hard("nutrition_suggestions", f"Low-sodium salt added ({str(line)[:70]!r})", "low-sodium salt")

    remedies = {r.slug: r for r in getattr(cat, "home_remedies", []) or []} if cat is not None else {}
    for slug in (nutrition.get("home_remedy_slugs") or []) if isinstance(nutrition, dict) else []:
        r = remedies.get(slug)
        text = " ".join(str(getattr(r, f, "") or "") for f in ("display_name", "preparation")) if r else str(slug)
        if COCONUT_WATER.search(text) or COCONUT_WATER.search(str(slug).replace("-", " ")):
            hard("nutrition_suggestions", f"Home remedy {slug!r} is built on coconut water", str(slug))

    for s in payload.get("supplement_suggestions") or []:
        slug = _norm(s.get("supplement_slug"))
        if slug in POTASSIUM_SUPPLEMENT_SLUGS and _norm(s.get("continue_or_change")) != "stop":
            hard("supplement_suggestions", f"Potassium supplement {slug!r}", slug)

    for ls in payload.get("lifestyle_suggestions") or []:
        text = f"{ls.get('name') or ''}. {ls.get('details') or ''}"
        if recommends(text, COCONUT_WATER) or recommends(text, SALT_SUBSTITUTE):
            rep.warnings.append(GateFinding(
                "WARN", "lifestyle_suggestions", "potassium_guarded_prose",
                f"{ls.get('name')!r} seems to recommend coconut water or low-sodium salt, "
                f"and this client must not be given extra potassium ({why}).",
                target=str(ls.get("name") or ""),
            ))


# ── 5. Protein rule ──────────────────────────────────────────────────────────


def _protein_suppressed(client: dict) -> bool:
    """Mirror of generate-week-menu.py's rule, kept in lockstep deliberately."""
    try:
        from protein_logic import calc_protein_target  # type: ignore

        t = calc_protein_target(client)
        if t and t.get("suppressed"):
            return True
    except Exception:  # pragma: no cover — protein_logic lives in scripts/
        pass
    for m in client.get("lab_markers") or []:
        if not isinstance(m, dict):
            continue
        if _norm(m.get("flag")) == "high" and any(
            n in _norm(m.get("marker_name")) for n in _RENAL_NEEDLES
        ):
            return True
    return False


def _check_protein(rep: GateReport, payload: dict, client: Optional[dict]) -> None:
    """Never push protein on a renal/urate-flagged client (project rule)."""
    if not client or not _protein_suppressed(client):
        return

    nutrition = payload.get("nutrition_suggestions") or {}
    adds = list(nutrition.get("add") or []) if isinstance(nutrition, dict) else []
    for a in adds:
        low = _norm(a)
        if any(p in low for p in _PROTEIN_PUSH):
            rep.hard_failures.append(GateFinding(
                "HARD", "nutrition_suggestions", "protein_on_renal_flag",
                "this client has a renal/urate marker flagged high — protein must be "
                f"kept MODERATE, not pushed. Offending line: {str(a)[:90]!r}",
            ))
    for s in payload.get("supplement_suggestions") or []:
        if "whey" in _norm(s.get("supplement_slug")) or "protein" in _norm(
            s.get("supplement_slug")
        ):
            rep.hard_failures.append(GateFinding(
                "HARD", "supplement_suggestions", "protein_on_renal_flag",
                "protein supplement suggested for a client with a renal/urate marker "
                "flagged high. Remove it unless a clinician has cleared it.",
                target=str(s.get("supplement_slug") or ""),
            ))


# ── 5b. Movement is part of every plan (cl-911, 7 Dec 2026) ─────────────────


def _check_movement(rep: GateReport, payload: dict, cat: Any) -> None:
    """Exercises are built into every plan, automatically (coach rule).

    HARD when `exercise_suggestions` is empty, unless synthesis_notes says why
    with "No movement session: <reason>" (bed-bound, post-op, the doctor has
    stopped exercise). WARN for a lifestyle suggestion whose name IS a catalogue
    exercise: as a lifestyle line it reaches the client as text, with no player,
    no level and no suitability screen. cl-911's wall sit went out that way."""
    from fmdb.plan.exercise_links import NO_MOVEMENT_MARKER, exercise_names, prose_exercise

    if not (payload.get("exercise_suggestions") or []):
        if NO_MOVEMENT_MARKER not in _norm(payload.get("synthesis_notes")):
            rep.hard_failures.append(GateFinding(
                "HARD", "exercise_suggestions", "no_movement_session",
                "Every plan carries a movement session. Pick 4-8 from the briefing's "
                "exercise_options (already screened for this client), in session order. "
                "If movement genuinely has no place in this plan, start a line of "
                "synthesis_notes with 'No movement session:' and the reason.",
            ))
    exercises = list(getattr(cat, "exercises", None) or []) if cat is not None else []
    if not exercises:
        return
    names = exercise_names(exercises)
    for l in payload.get("lifestyle_suggestions") or []:
        slug = prose_exercise(str((l or {}).get("name") or ""), names)
        if slug:
            rep.warnings.append(GateFinding(
                "WARN", "lifestyle_suggestions", "exercise_as_prose",
                f"{(l or {}).get('name')!r} is the catalogue exercise {slug!r}. Put it in "
                "exercise_suggestions (with its cadence) so the client gets the guided "
                "player, the right level and the suitability screen, not a line of text.",
                target=slug,
            ))


# ── 6. Prose quality (warnings only) ─────────────────────────────────────────


def _check_prose(rep: GateReport, payload: dict) -> None:
    """Generic filler in client-facing text. WARN, never HARD — a phrase can be
    legitimate inside a longer, specific sentence, so this false-positives."""
    fields = []
    for s in payload.get("supplement_suggestions") or []:
        fields.append(("supplement_suggestions", s.get("rationale")))
    for l in payload.get("lifestyle_suggestions") or []:
        fields.append(("lifestyle_suggestions", l.get("details") or l.get("name")))
    for e in payload.get("education_framings") or []:
        fields.append(("education_framings", e.get("client_facing_summary")))
    nutrition = payload.get("nutrition_suggestions") or {}
    if isinstance(nutrition, dict):
        for a in (nutrition.get("add") or []):
            fields.append(("nutrition_suggestions", a))

    for section, text in fields:
        low = _norm(text)
        if not low:
            continue
        for phrase in _BANNED_GENERIC:
            if phrase in low:
                rep.warnings.append(GateFinding(
                    "WARN", section, "banned_generic",
                    f"generic filler {phrase!r} — say something true of THIS client "
                    "instead. Offending text: " + str(text)[:80],
                ))
                break


# ── 7. Numeric sanity (warnings only) ────────────────────────────────────────


def _check_numbers(rep: GateReport, payload: dict) -> None:
    """The schema types these as int/float, so `confidence_pct: 900` validates
    clean and renders as a 900% confidence bar. WARN not HARD: an out-of-range
    number is a display bug, not a clinical hazard, and the coach may still want
    the rest of the assessment saved."""
    # (section, id_field, num_field, low, high) — high=None means unbounded.
    ranges = [
        ("topics_in_play", "topic_slug", "confidence_pct", 0, 100),
        ("suggested_protocols", "protocol_slug", "fit_percent", 0, 100),
        ("supplement_suggestions", "supplement_slug", "duration_weeks", 1, None),
        ("lab_followups", "test", "due_in_weeks", 0, None),
    ]
    for section, id_field, num_field, low, high in ranges:
        for item in payload.get(section) or []:
            if not isinstance(item, dict):
                continue
            val = item.get(num_field)
            if val is None or isinstance(val, bool) or not isinstance(val, (int, float)):
                continue
            if val < low or (high is not None and val > high):
                bound = f"{low}–{high}" if high is not None else f"≥ {low}"
                rep.warnings.append(GateFinding(
                    "WARN", section, "out_of_range",
                    f"{num_field}={val!r} is outside the sane range ({bound}). "
                    "Downstream UI renders this verbatim.",
                    target=str(item.get(id_field) or ""),
                ))
