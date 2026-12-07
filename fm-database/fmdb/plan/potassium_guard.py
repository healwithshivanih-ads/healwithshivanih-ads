"""Who must NOT be given extra potassium — one answer for every surface.

High-BP clients get a potassium-forward diet (dal, greens, vegetables, fruit,
curd) and, when it is safe, a daily glass of fresh coconut water. Extra
potassium is dangerous when the kidney cannot clear it, so three things are
held back from a GUARDED client: daily coconut water (or a drink built on it),
low-sodium (potassium chloride) salt, and potassium supplements. Ordinary
potassium foods in normal amounts stay.

A client is guarded when any of these is true:
  * the record names kidney disease or high potassium (the shared condition
    concepts in `_condition_terms.yaml`, so spellings and cleared entries work
    as they do everywhere else);
  * they take a medicine that raises potassium: an ACE inhibitor or ARB, or a
    potassium-sparing diuretic (matched through `drug_match`, never by hand);
  * their latest eGFR is under 45, or latest blood potassium is above 5.0.

Read by the assessment briefing (client_ctx.potassium_guard), the author gate
(assess/author_gate.py) and plan-check (plan/checker.py). Do not hand-roll a
second copy of these rules on any surface: import this.
"""
from __future__ import annotations

import re
from types import SimpleNamespace
from typing import Any

from ..drug_match import match_drugs
from .supplement_clash import active_medications, condition_clashes

# drug_depletions slugs whose medicines hold on to potassium.
POTASSIUM_RAISING_DRUGS = {"ace-inhibitors-arbs", "potassium-sparing-diuretics"}

EGFR_FLOOR = 45.0       # under this, potassium restriction is usual (KDIGO G3b+)
POTASSIUM_CEILING = 5.0  # mmol/L; above this, no potassium-raising changes

# What a guarded client must not be given. Matched on folded text.
COCONUT_WATER = re.compile(r"coconut[\s-]*water|nariyal[\s-]*pani|naariyal[\s-]*pani|tender[\s-]*coconut", re.I)
SALT_SUBSTITUTE = re.compile(
    r"low[\s-]*sodium[\s-]*salt|salt[\s-]*substitute|potassium[\s-]*chloride|"
    r"\blona\b|saltwise|lite[\s-]*salt|tata[\s-]*salt[\s-]*lite",
    re.I,
)
POTASSIUM_SUPPLEMENT_SLUGS = {"potassium", "high-dose-potassium", "magnesium-electrolyte-blend"}

# A mention inside a "don't" sentence is guidance, not a recommendation.
_NEGATED = re.compile(
    r"\b(no|not|never|avoid|avoiding|skip|skipping|without|instead of|unless|"
    r"rather than|hold off|cut out|stop|leave out)\b",
    re.I,
)


def _get(obj: Any, key: str) -> Any:
    if isinstance(obj, dict):
        return obj.get(key)
    return getattr(obj, key, None)


def _num(v: Any) -> float | None:
    try:
        return float(str(v).strip().lstrip("<>").strip())
    except (TypeError, ValueError):
        return None


def _latest_marker(client: Any, name: str) -> float | None:
    """lab_markers holds one row per marker (the latest build)."""
    for m in _get(client, "lab_markers") or []:
        if str(_get(m, "marker_name") or "").strip().lower() == name:
            return _num(_get(m, "value"))
    return None


def potassium_guard(client: Any, drugs: list[dict]) -> list[str]:
    """Reasons this client is guarded; empty when extra potassium is fine.

    `client` is a Client model or a client.yaml dict (with current_medications
    / active_conditions / medical_history / lab_markers). `drugs` is
    supplement_clash.drug_records(catalogue).
    """
    if client is None:
        return []
    if isinstance(client, dict):
        # The shared matchers read attributes; a client.yaml dict lists
        # medicines under either key.
        client = SimpleNamespace(
            active_conditions=client.get("active_conditions") or [],
            medical_history=client.get("medical_history") or [],
            known_allergies=client.get("known_allergies") or [],
            current_medications=[*(client.get("current_medications") or []),
                                 *(client.get("medications") or [])],
            lab_markers=client.get("lab_markers") or [],
        )
    reasons: list[str] = []

    # Soft readings (tentative, or past history) guard too: holding back a glass
    # of coconut water costs little, and the coach can clear the record.
    for hit in condition_clashes(["chronic kidney disease", "hyperkalemia"], client):
        tag = " (to confirm)" if hit["soft"] else ""
        reasons.append(f"Record: {hit['record']}{tag}")

    seen: set[str] = set()
    for med in active_medications(client):
        for d in match_drugs(med, drugs):
            if d["slug"] in POTASSIUM_RAISING_DRUGS and med not in seen:
                seen.add(med)
                reasons.append(f"Takes {med} ({d['drug_name']}), which raises potassium")

    egfr = _latest_marker(client, "egfr")
    if egfr is not None and egfr < EGFR_FLOOR:
        reasons.append(f"eGFR {egfr:g} (under {EGFR_FLOOR:g})")
    k = _latest_marker(client, "potassium")
    if k is not None and k > POTASSIUM_CEILING:
        reasons.append(f"Potassium {k:g} (above {POTASSIUM_CEILING:g})")
    return reasons


def recommends(text: str, pattern: re.Pattern[str]) -> bool:
    """True when some sentence names the item with no "don't" word BEFORE it.

    "Coconut water instead of soda" recommends it; "not tablets or low-sodium
    salt" and "skip the coconut water" do not.
    """
    for sentence in re.split(r"(?<=[.;!?])\s+|\n+", text or ""):
        for m in pattern.finditer(sentence):
            if not _NEGATED.search(sentence[: m.start()]):
                return True
    return False


def check_plan_potassium(plan: Any, client: Any, catalogue: Any, findings: list, Finding: Any) -> None:
    """plan-check: a guarded client's plan must not add daily coconut water,
    low-sodium salt or a potassium supplement.

    CRITICAL where the plan clearly adds it (a nutrition `add` line, a remedy
    built on coconut water, a potassium supplement); WARNING for prose in the
    practices, which can be a "don't" the matcher misreads. The coach clears a
    doctor-approved exception with `plan ack`.
    """
    if client is None:
        return
    from .supplement_clash import drug_records

    reasons = potassium_guard(client, drug_records(catalogue))
    if not reasons:
        return
    why = "; ".join(reasons)
    tail = (f"This client must not be given extra potassium ({why}). Keep ordinary "
            "potassium foods; drop it, or ack this finding if their doctor has cleared it.")

    nutrition = getattr(plan, "nutrition", None)
    for line in getattr(nutrition, "add", None) or []:
        if recommends(line, COCONUT_WATER):
            findings.append(Finding("CRITICAL", "nutrition", "add",
                                    f"Coconut water added ({line[:70]!r}). {tail}", target="coconut water"))
        if recommends(line, SALT_SUBSTITUTE):
            findings.append(Finding("CRITICAL", "nutrition", "add",
                                    f"Low-sodium salt added ({line[:70]!r}). {tail}", target="low-sodium salt"))

    remedies = {r.slug: r for r in getattr(catalogue, "home_remedies", []) or []}
    for slug in getattr(nutrition, "home_remedies", None) or []:
        r = remedies.get(slug)
        text = " ".join(str(getattr(r, f, "") or "") for f in ("display_name", "preparation")) if r else ""
        if COCONUT_WATER.search(text) or COCONUT_WATER.search(slug.replace("-", " ")):
            findings.append(Finding("CRITICAL", "nutrition", "home_remedies",
                                    f"Home remedy {slug!r} is built on coconut water. {tail}", target=slug))
    for cr in getattr(nutrition, "custom_remedies", None) or []:
        text = f"{cr.name} {cr.ingredients} {cr.preparation}"
        if COCONUT_WATER.search(text) or SALT_SUBSTITUTE.search(text):
            findings.append(Finding("CRITICAL", "nutrition", "custom_remedies",
                                    f"Custom remedy {cr.name!r} uses coconut water or low-sodium salt. {tail}",
                                    target=cr.name))

    for item in getattr(plan, "supplement_protocol", None) or []:
        if getattr(item, "supplement_slug", "") in POTASSIUM_SUPPLEMENT_SLUGS:
            findings.append(Finding("CRITICAL", "supplement_protocol", "supplement_slug",
                                    f"Potassium supplement {item.supplement_slug!r}. {tail}",
                                    target=item.supplement_slug))

    for p in getattr(plan, "lifestyle_practices", None) or []:
        text = f"{p.name}. {p.details}"
        if recommends(text, COCONUT_WATER) or recommends(text, SALT_SUBSTITUTE):
            findings.append(Finding("WARNING", "lifestyle_practices", "details",
                                    f"{p.name!r} seems to recommend coconut water or low-sodium salt. {tail}",
                                    target=p.name))
