"""Every programme plan carries its movement as catalogue exercises.

The client app gives an exercise a guided player (steps, video, the dose for the
client's level) only when the practice links it by slug in `exercises`. A
practice that just DESCRIBES a catalogue exercise in prose reaches the client as
a line of text, with no player, no level ladder and no suitability screen.

cl-911, 7 Dec 2026: the plan's "Movement session" was linked and live, but
"Wall sit for your blood pressure" was written as a plain practice
(`exercises: []`), so the one exercise aimed at his blood pressure had no player
and was never screened. The coach's rule: exercises are part of every plan we
build, automatically.

Two checks, used by plan-check and by the chat assessment gate:
  - a programme plan with no movement session at all;
  - a practice whose NAME is a catalogue exercise but which links none.

Only multi-word names and aliases match, against the practice name only, so
"Squat" or "Bridge" in a sentence never trips it. Measured on the in-care roster
(7 Dec 2026): one hit, the cl-911 wall sit.
"""
from __future__ import annotations

import re
from typing import Any, Iterable

# Starting a reason with this in the assessment's synthesis_notes is how the
# author says "no movement in this plan, on purpose" (bed-bound, post-op, the
# client's doctor has stopped exercise). Anything else needs a session.
NO_MOVEMENT_MARKER = "no movement session:"


def _g(obj: Any, key: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _words(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(s or "").lower()).strip()


def exercise_names(exercises: Iterable[Any]) -> list[tuple[str, str]]:
    """(name, slug) pairs worth matching: the slug as words and every alias,
    multi-word only, longest first so "single leg floor bridge" beats "bridge"."""
    out: dict[str, str] = {}
    for e in exercises or []:
        slug = str(_g(e, "slug") or "")
        if not slug:
            continue
        for n in [slug, *(_g(e, "aliases") or [])]:
            w = _words(n)
            if len(w.split()) >= 2:
                out.setdefault(w, slug)
    return sorted(out.items(), key=lambda kv: -len(kv[0]))


def prose_exercise(practice_name: str, names: list[tuple[str, str]]) -> str | None:
    """The catalogue slug a practice's name describes, or None."""
    text = f" {_words(practice_name)} "
    for n, slug in names:
        if f" {n} " in text:
            return slug
    return None


def unlinked_practices(practices: Iterable[Any], exercises: Iterable[Any]) -> list[tuple[str, str]]:
    """(practice name, slug) for each practice that names a catalogue exercise
    but links none. Practices that already carry exercises or a somatic
    practice are left alone: they have their player."""
    names = exercise_names(exercises)
    hits: list[tuple[str, str]] = []
    for p in practices or []:
        if _g(p, "exercises") or _g(p, "somatic_practice"):
            continue
        name = str(_g(p, "name") or "")
        slug = prose_exercise(name, names)
        if slug:
            hits.append((name, slug))
    return hits


def check_plan_exercises(plan: Any, catalogue: Any, findings: list, Finding: Any) -> None:
    """plan-check: WARNING for a programme plan with no movement session, and
    for each practice that describes a catalogue exercise without linking it.
    Maintenance plans are light-touch by design and carry no session."""
    if _g(plan, "is_maintenance"):
        return
    practices = list(_g(plan, "lifestyle_practices") or [])
    exercises = list(getattr(catalogue, "exercises", None) or [])
    if not any(_g(p, "exercises") for p in practices):
        findings.append(Finding(
            "WARNING", "lifestyle_practices", "exercises",
            ("This plan has no movement session. Every programme plan carries one: "
             "add catalogue exercises (author-assessment `exercise_suggestions`, or a "
             "practice with `exercises`) so the client gets the guided player."),
        ))
    if not exercises:
        return
    for name, slug in unlinked_practices(practices, exercises):
        findings.append(Finding(
            "WARNING", "lifestyle_practices", "exercises.exercise",
            (f"Practice {name!r} describes the catalogue exercise {slug!r} in text "
             "only, so the client gets no player, no level and no suitability screen. "
             f"Link it: exercises: [{{exercise: {slug}, level: <rung>}}], or move it "
             "into the Movement session."),
            target=slug,
        ))
