"""One reader for "does this client have high blood pressure?".

Why this exists (15 Dec 2026). A blood pressure reading lives in four places
on a client record, depending on who wrote it:

  - `bp_systolic` / `bp_diastolic`               the intake form's own fields
  - `measurements.blood_pressure_*`              the intake auto-capture snapshot
  - `measurements_log[].blood_pressure_*`        the time series the coach adds to
  - `health_snapshots[].measurements.*`          readings filed with a lab report

Each check read one of them, or none. Sumita (cl-912) wrote 140/90 on her
intake; it landed in `measurements`, and the aldosterone + renin screen stayed
silent in the assessment gate (it only read diagnoses and topics) and in the
launch check (it only read `bp_systolic`). Her lab list went out without the
test. Every check that asks "high BP?" now asks here.

The cut-off is 140/90, the clinic-reading line for hypertension, and the same
line launch_check already used. One reading is enough to screen: aldosterone +
renin is a screening test, and the client's doctor confirms the diagnosis.
"""
from __future__ import annotations

import re
from typing import Any, Optional

HIGH_SYSTOLIC = 140
HIGH_DIASTOLIC = 90

# Topic slugs that mean "this plan is about blood pressure". A plan topic
# alone does not make a client high-BP (launch_check keeps that distinction:
# see has_record_concept); the assessment gate counts it because a topic in
# play is the assessment's own claim about this client.
BP_TOPICS = frozenset({
    "hypertension", "essential-hypertension", "high-renin-essential-hypertension",
    "low-renin-essential-hypertension", "normal-renin-essential-hypertension",
    "blood-pressure-management",
})

_ALDO = re.compile(r"aldosterone|renin", re.I)


def _num(v: Any) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def bp_readings(client: Optional[dict]) -> list[tuple[float, float, str]]:
    """Every BP reading on the record as (systolic, diastolic, where)."""
    c = client or {}
    out: list[tuple[float, float, str]] = []

    def take(src: Any, sys_key: str, dia_key: str, where: str) -> None:
        if not isinstance(src, dict):
            return
        s, d = _num(src.get(sys_key)), _num(src.get(dia_key))
        if s or d:
            out.append((s, d, where))

    take(c, "bp_systolic", "bp_diastolic", "intake form")
    m = c.get("measurements") or {}
    take(m, "blood_pressure_systolic", "blood_pressure_diastolic",
         f"measurements {m.get('measured_on') or ''}".strip() if isinstance(m, dict) else "measurements")
    for e in c.get("measurements_log") or []:
        if isinstance(e, dict):
            take(e, "blood_pressure_systolic", "blood_pressure_diastolic", f"measurements log {e.get('date') or ''}".strip())
    for snap in c.get("health_snapshots") or []:
        if isinstance(snap, dict):
            take(snap.get("measurements"), "blood_pressure_systolic", "blood_pressure_diastolic",
                 f"health snapshot {snap.get('date') or ''}".strip())
    return out


def high_bp_reading(client: Optional[dict]) -> Optional[str]:
    """Evidence for the highest reading at or above 140/90, or None."""
    high = [(s, d, w) for s, d, w in bp_readings(client) if s >= HIGH_SYSTOLIC or d >= HIGH_DIASTOLIC]
    if not high:
        return None
    s, d, where = max(high, key=lambda r: (r[0], r[1]))
    return f"BP {s:g}/{d:g} ({where})"


def aldo_renin_on_file(client: Optional[dict]) -> bool:
    """An aldosterone or renin result already sits on the record."""
    c = client or {}
    for m in c.get("lab_markers") or []:
        if isinstance(m, dict) and _ALDO.search(str(m.get("marker_name") or "")):
            return True
    for snap in c.get("health_snapshots") or []:
        if not isinstance(snap, dict):
            continue
        for lv in snap.get("lab_values") or []:
            if isinstance(lv, dict) and _ALDO.search(str(lv.get("test_name") or "")):
                return True
    return False


def names_aldo_renin(text: str) -> bool:
    return bool(_ALDO.search(text or ""))
