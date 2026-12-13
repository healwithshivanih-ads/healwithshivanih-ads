"""Throwaway sandbox of synthetic test clients for the launch-check agent run.

Takes ONE real in-care client as the template (their published plan, menu,
grocery list, recipe pack and lab order) and lays it onto each synthetic
profile in ``tests/fixtures/launch_profiles.yaml``, in a NEW plans root that
is never ``~/fm-plans``. A local ``next dev`` pointed at that root
(``FMDB_PLANS_DIR=<out>``) then serves each profile's client app, so the
launch check and the agents read what a client of that profile would see,
without touching a real client, faking an app open, or sending anything.

PHI: the template client's name, contact details, free-text notes, goals,
medicines, conditions, allergies and intake narrative are scrubbed before the
profile's own (synthetic) values go on. Lab values the profile names are
replaced; the rest stay as numbers with no identity attached. The test
``test_launch_sandbox.py`` pins the scrub.

$0: pure file copying, no API call. The sandbox lives in a scratch folder and
is deleted when the run ends.
"""

from __future__ import annotations

import hashlib
import re
import shutil
from datetime import date
from pathlib import Path
from typing import Any, Optional

import yaml

PROFILES_FILE = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "launch_profiles.yaml"

# Top-level plans-root files the app reads that carry no client PHI.
SHARED_FILES = (
    "supplement_links.yaml",
    "supplement_brand_map.yaml",
    "supplement-sources.yaml",
    "message_templates.yaml",
)

# Template client fields that identify the person or carry their own words.
# Value = what the field is reset to before the profile is applied.
SCRUB: dict[str, Any] = {
    "display_name": "Test Client",
    "mobile_number": None,
    "email": None,
    "date_of_birth": None,
    "city": "",
    "state": "",
    "pincode": "",
    "collection_address": None,
    "collection_pincode": None,
    "notes": "",
    "goals": [],
    "active_conditions": [],
    "medical_history": [],
    "current_medications": [],
    "current_supplements": [],
    "known_allergies": [],
    "family_history": "",
    "family_specific_conditions": [],
    "foods_to_avoid": "",
    "non_negotiables": "",
    "reported_triggers": "",
    "digestion_notes": "",
    "sleep_notes": "",
    "energy_pattern": "",
    "menstrual_notes": "",
    "chief_complaint": "",
    "when_last_well": "",
    "top_symptoms": "",
    "stress_response": "",
    "childhood_history": "",
    "toxic_exposures": "",
    "what_has_worked": "",
    "what_hasnt_worked": "",
    "smoking_detail": "",
    "timeline_events": [],
    "measurements_log": [],
    "photo_filename": None,
    "discovery_summary": None,
    "discovery_call_notes": "",
    "food_diary": None,
    "bp_tracking": None,
    "questionnaire_ask": None,
    "interests": [],
    "mind_body_shared": [],
    "intake_token": None,
    "intake_short_code": None,
    "intake_form_draft": None,
    "programme_payment_id": None,
    "triage_payment_id": None,
    "handover_source": None,
    "dairy_reaction_type": None,
    "dairy_reaction_source": None,
    "dairy_reaction_symptoms": [],
    "tolerates_curd": "",
    "tolerates_paneer": "",
    "tolerates_ghee": "",
    "pregnancy_status": None,
    "pregnancy_due_date": None,
    "lactation_started": None,
    "cycle_status": None,
    "maintenance_status": None,
    "maintenance_started_on": None,
    "maintenance_paid_through": None,
    "results_shared_note": None,
    "updated_by": "launch-sandbox",
}

# Narrative blocks whose SHAPE the app needs but whose words are the client's
# story: every string inside is replaced, keys and numbers kept.
NARRATIVE_BLOCKS = ("intake_insights", "five_pillars", "ayurveda_constitution_read")
_KEEP_STRING_KEYS = {"generated_at", "model", "key", "status", "flag", "panel", "unit", "date", "version"}


def _token(*parts: str) -> str:
    return hashlib.sha256("|".join(parts).encode()).hexdigest()[:32]


def _blank_strings(obj: Any, text: str, key: str = "") -> Any:
    if isinstance(obj, dict):
        return {k: _blank_strings(v, text, k) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_blank_strings(v, text, key) for v in obj]
    if isinstance(obj, str) and obj and key not in _KEEP_STRING_KEYS:
        return text
    return obj


def _fold(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(s).lower()).strip()


def _set_labs(markers: list, labs: dict) -> list:
    out = [dict(m) for m in markers or []]
    for name, spec in (labs or {}).items():
        spec = spec if isinstance(spec, dict) else {"value": spec}
        hit = next((m for m in out if _fold(m.get("marker_name", "")) == _fold(name)), None) or next(
            (m for m in out if _fold(m.get("marker_name", "")).startswith(_fold(name))), None)
        if hit is None:
            hit = {"marker_name": name, "unit": "", "reference_range": "", "panel": "", "computed": False}
            out.append(hit)
        hit["value"] = spec["value"]
        hit["flag"] = spec.get("flag", hit.get("flag", ""))
        hit["fm_interpretation"] = f"{name} {spec['value']}: synthetic test value"
    return out


# Keys that hold contact or payment details wherever they appear (lab orders
# carry the collection address, phone and Razorpay ids).
_CONTACT_KEYS = re.compile(r"^(phone|mobile.*|email|address|full_name|pincode|notes|razorpay_.*|.*_payment_id)$")


def _scrub_contact(obj: Any, key: str = "") -> Any:
    if isinstance(obj, dict):
        return {k: (None if _CONTACT_KEYS.match(str(k)) and not isinstance(v, (dict, list)) else _scrub_contact(v, k))
                for k, v in obj.items()}
    if isinstance(obj, list):
        return [_scrub_contact(v, key) for v in obj]
    return obj


def _replace_names(obj: Any, names: list[str], to: str) -> Any:
    if isinstance(obj, dict):
        return {k: _replace_names(v, names, to) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_replace_names(v, names, to) for v in obj]
    if isinstance(obj, str):
        for n in names:
            obj = re.sub(rf"\b{re.escape(n)}\b", to, obj, flags=re.I)
        return obj
    return obj


def scrub_client(template: dict, profile: dict) -> dict:
    """The template client.yaml with its PHI removed and the profile applied."""
    tname = str(template.get("display_name") or "")
    names = [p for p in re.split(r"\s+", tname) if len(p) >= 3]
    c = _replace_names(dict(template), names, "the client")
    c.update({k: (list(v) if isinstance(v, list) else v) for k, v in SCRUB.items() if k in c})
    summary = f"Synthetic test profile ({profile.get('risk', '?')} risk): {profile.get('summary', '').strip()}"
    for k in NARRATIVE_BLOCKS:
        if c.get(k):
            c[k] = _blank_strings(c[k], summary)
    # The holistic lab read describes the template's results; rebuilt per
    # client by the app's own pipeline, so it is dropped rather than kept stale.
    if "lab_synthesis" in c:
        c["lab_synthesis"] = None
    c["lab_markers"] = _set_labs(template.get("lab_markers") or [], profile.get("labs") or {})
    c.update(profile.get("client") or {})
    c["client_id"] = profile["id"]
    c["app_token"] = _token("launch-sandbox", profile["id"])
    c["notes"] = (c.get("notes") or summary)
    c["archived"] = False
    return c


def build(template_root: Path, template_id: str, out: Path, profiles: Optional[list[dict]] = None,
          plan_slug: Optional[str] = None) -> list[dict]:
    """Write the sandbox plans root at ``out``. Returns one dict per profile:
    id, name, risk, moment, summary, app_token, plan_slug."""
    template_root = Path(template_root)
    out = Path(out)
    if out.resolve() == template_root.resolve() or (out / "clients" / template_id).exists():
        raise ValueError("refusing to build a sandbox inside the real plans root")
    profiles = profiles if profiles is not None else yaml.safe_load(PROFILES_FILE.read_text())["profiles"]

    tdir = template_root / "clients" / template_id
    tclient = yaml.safe_load((tdir / "client.yaml").read_text())
    tname = str(tclient.get("display_name") or "")
    names = [p for p in re.split(r"\s+", tname) if len(p) >= 3]

    if plan_slug:
        tplan_path = next(template_root.glob(f"published/{plan_slug}*.yaml"))
    else:
        cands = sorted(p for p in template_root.glob("published/*.yaml")
                       if (yaml.safe_load(p.read_text()) or {}).get("client_id") == template_id)
        if not cands:
            raise LookupError(f"{template_id} has no published plan to use as the template")
        tplan_path = cands[-1]
    tplan = yaml.safe_load(tplan_path.read_text())
    tslug = str(tplan["slug"])

    (out / "clients").mkdir(parents=True, exist_ok=True)
    (out / "published").mkdir(exist_ok=True)
    for name in SHARED_FILES:
        if (template_root / name).exists():
            shutil.copy2(template_root / name, out / name)

    made = []
    for prof in profiles:
        cid = prof["id"]
        first = str((prof.get("client") or {}).get("display_name", "Test")).split()[-1]
        cdir = out / "clients" / cid
        cdir.mkdir(parents=True, exist_ok=True)
        client = scrub_client(tclient, prof)
        (cdir / "client.yaml").write_text(yaml.safe_dump(client, sort_keys=False, allow_unicode=True))

        slug = tslug.replace(template_id, cid)
        for n in names:
            slug = re.sub(re.escape(n.lower()), "test", slug)
        plan = _replace_names(tplan, names, first)
        plan.update({
            "slug": slug, "client_id": cid,
            "letter_token": _token("launch-sandbox-letter", cid),
            "letter_short_code": None,
            "notes_for_coach": f"Sandbox copy of {template_id}'s plan on a synthetic profile. Not a real plan.",
            "baseline_snapshot": {},
            "updated_by": "launch-sandbox",
        })
        plan.update(prof.get("plan") or {})
        (out / "published" / f"{slug}-v1.yaml").write_text(yaml.safe_dump(plan, sort_keys=False, allow_unicode=True))

        for sub in ("meal-plans", "orders"):
            src = tdir / sub
            if not src.is_dir():
                continue
            (cdir / sub).mkdir(exist_ok=True)
            for f in src.iterdir():
                if f.name.startswith("_") or not f.is_file():
                    continue
                text = f.read_text(encoding="utf-8").replace(tslug, slug).replace(template_id, cid)
                if f.suffix in (".yaml", ".yml"):
                    text = yaml.safe_dump(_scrub_contact(yaml.safe_load(text)), sort_keys=False, allow_unicode=True)
                for n in names:
                    text = re.sub(rf"\b{re.escape(n)}\b", first, text, flags=re.I)
                (cdir / sub / f.name.replace(tslug, slug)).write_text(text, encoding="utf-8")

        made.append({"id": cid, "name": client["display_name"], "risk": prof.get("risk"),
                     "moment": prof.get("moment", "launch"), "summary": prof.get("summary", "").strip(),
                     "app_token": client["app_token"], "plan_slug": slug})
    (out / "_launch_sandbox.yaml").write_text(yaml.safe_dump(
        {"template": template_id, "built": date.today().isoformat(), "profiles": made},
        sort_keys=False, allow_unicode=True))
    return made
