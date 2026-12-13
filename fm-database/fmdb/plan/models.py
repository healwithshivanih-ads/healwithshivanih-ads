"""Pydantic models for Client and Plan.

Lives in fmdb/plan/ rather than fmdb/models.py because the storage location,
audit trail, and PHI handling are different from catalogue entities.

Design choices:
- Single-author model (per Shivani 2026-04-29). No clinician sign-off.
  The `evidence_tier: confirm_with_clinician` tag in catalogue entries is
  the surface where the AI sanity check warns against authoring without
  clinician input.
- Practices and tracking habits are FREEFORM strings in v1, NOT entity
  references. Promote to entities only after observing duplication across
  multiple plans (same philosophy as nutrition.add).
- Supplements, topics, mechanisms, symptoms, cooking_adjustments,
  home_remedies are ALL referenced by slug — validator cross-checks
  these against the catalogue at sanity-check time.
"""

from __future__ import annotations

import sys

from datetime import date, datetime
from typing import Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..enums import EntityStatus, PlanStatus, ReferralUrgency


# ---------------------------------------------------------------------------
# Client
# ---------------------------------------------------------------------------


class Measurements(BaseModel):
    """Bio measurements at intake (legacy flat snapshot — kept for backward compat).
    New code should write to Client.measurements_log instead."""
    model_config = ConfigDict(extra="forbid")

    height_cm: Optional[float] = None
    weight_kg: Optional[float] = None
    waist_cm: Optional[float] = None
    hip_cm: Optional[float] = None
    resting_heart_rate: Optional[int] = None       # bpm
    blood_pressure_systolic: Optional[int] = None  # mmHg
    blood_pressure_diastolic: Optional[int] = None # mmHg
    measured_on: Optional[date] = None             # when these were taken
    notes: str = ""

    # ---- computed properties (no extra input needed) ----

    @property
    def bmi(self) -> Optional[float]:
        if self.height_cm and self.weight_kg and self.height_cm > 0:
            h_m = self.height_cm / 100
            return round(self.weight_kg / (h_m * h_m), 1)
        return None

    @property
    def waist_hip_ratio(self) -> Optional[float]:
        if self.waist_cm and self.hip_cm and self.hip_cm > 0:
            return round(self.waist_cm / self.hip_cm, 2)
        return None

    def bmr_mifflin_st_jeor(self, age_years: int, sex: str) -> Optional[float]:
        """Basal Metabolic Rate via Mifflin-St Jeor (kcal/day).

        Men:   10*W + 6.25*H - 5*age + 5
        Women: 10*W + 6.25*H - 5*age - 161
        Other: average of the two
        """
        if not (self.height_cm and self.weight_kg and age_years):
            return None
        base = 10 * self.weight_kg + 6.25 * self.height_cm - 5 * age_years
        if sex == "M":
            return round(base + 5, 0)
        if sex == "F":
            return round(base - 161, 0)
        return round(base - 78, 0)  # midpoint for "other"


class MeasurementEntry(BaseModel):
    """A dated measurement snapshot for time-series tracking.
    Stored in Client.measurements_log — one entry per measurement event."""
    model_config = ConfigDict(extra="forbid")

    date: str                                       # YYYY-MM-DD
    weight_kg: Optional[float] = None
    waist_cm: Optional[float] = None
    hip_cm: Optional[float] = None
    height_cm: Optional[float] = None
    blood_pressure_systolic: Optional[int] = None
    blood_pressure_diastolic: Optional[int] = None
    resting_heart_rate: Optional[int] = None
    notes: str = ""


class TimelineEvent(BaseModel):
    """A key event in the client's personal health timeline.
    Used by the AI to understand when things started and what triggered them."""
    model_config = ConfigDict(extra="forbid")

    year: Optional[int] = None                     # approximate year if exact date unknown
    date: Optional[str] = None                     # YYYY-MM or YYYY-MM-DD if known
    event: str                                      # description of the event
    category: str = "life_event"
    # category values: symptom_onset | life_event | treatment | diagnosis
    #                  stress | recovery | surgery | medication_change


# ── Intake form repeaters (v0.72) ─────────────────────────────────────────────
# Used by the v2 intake form's contraception history + pregnancies repeaters.
# All fields Optional so client.yaml round-trips cleanly when only partial data
# is captured (which is most clients).

class ContraceptionEntry(BaseModel):
    """A single hormonal contraception / IUD / implant entry on the
    client's intake — used to reconstruct lifetime hormonal exposure."""
    model_config = ConfigDict(extra="forbid")

    type: str = ""                  # combined pill / progesterone-only pill / hormonal IUD /
                                    # copper IUD / implant / depo / patch / vaginal ring /
                                    # barrier / none
    started_year: Optional[int] = None
    stopped_year: Optional[int] = None     # None means "still on it"
    side_effects: list[str] = Field(default_factory=list)


class PregnancyEntry(BaseModel):
    """A single pregnancy entry on the client's intake. Each pregnancy is its
    own row so we capture per-pregnancy complications (preeclampsia in one,
    GDM in another, etc.)."""
    model_config = ConfigDict(extra="forbid")

    year: Optional[int] = None
    outcome: str = ""                # live birth / miscarriage / termination / stillbirth
    complications: list[str] = Field(default_factory=list)  # gestational diabetes /
                                     # pre-eclampsia / gestational hypertension / hyperemesis /
                                     # postpartum thyroiditis / postpartum depression / anaemia / other
    birth_type: str = ""             # vaginal / C-section / forceps / N/A
    breastfeeding_months: Optional[int] = None


class MedicationCategoryEntry(BaseModel):
    """A structured entry for the v2 intake form's "Have you ever taken X?"
    layered medication prompts (GLP-1s, PPIs, NSAIDs, hormonal contraception,
    thyroid meds, psych meds, biologics, statins/BP/diabetes).

    The chip on the form picks the bucket; this captures the details that
    expand under the chip.
    """
    model_config = ConfigDict(extra="forbid")

    name: str = ""                   # which drug (Ozempic, Pantoprazole, etc.)
    dose: str = ""                   # free text
    started: str = ""                # "2 years ago" / "since 2021" / etc.
    still_taking: Optional[bool] = None
    side_effects: str = ""           # free text


class IntakeInsightHypothesis(BaseModel):
    """A single FM-driver hypothesis derived by Haiku from the structured
    intake. Surfaced in the IntakeInsightsCard on the client overview AND
    fed to downstream AI calls (assess / rework / letter / sanity check)
    so they all see the same starter map."""
    model_config = ConfigDict(extra="forbid")

    driver: str                      # short label, e.g. "post-antibiotic dysbiosis"
    confidence: float = 0.5          # 0-1
    reasoning: str = ""              # one sentence


class IntakeRootCause(BaseModel):
    """Fix B 2026-05-23 — the ROOT CAUSE of the client's clinical picture.

    FM philosophy: instead of stacking 4 protocols to "fix" 10 conditions
    in parallel, identify the upstream driver and frame the rest as
    downstream effects that will improve as the root is addressed.

    For Maya Iyer (Hashimoto's + PCOS + IR + IBS-D + migraine + Vit D
    deficiency + IDA + anxiety + eczema + perimenstrual mood) the AI
    would identify e.g. "HPT-axis dysregulation driving systemic
    inflammation and metabolic disruption" as the root — with PCOS, IR,
    eczema, perimenstrual mood, and migraine all flowing downstream.

    Letters and plans then lead with the root and frame everything else
    as "these will improve as we address X" rather than parallel-treat
    every condition.

    Optional — older intake_insights records without this section still
    load cleanly via the default. Coach can also override the AI's pick
    via coach_notes_for_ai which flows back through downstream calls.
    """
    model_config = ConfigDict(extra="forbid")

    label: str                       # one-line root: "HPT-axis dysregulation driving …"
    reasoning: str = ""              # 2-4 sentences: WHY this is the root
    downstream_effects: list[str] = Field(default_factory=list)
    # ↑ List of conditions/symptoms framed as flowing FROM the root.
    #   e.g. ["PCOS — likely improves as thyroid stabilises",
    #         "IBS-D — gut-brain axis cascade from chronic inflammation",
    #         "Perimenstrual migraine — hormone-cycle-modulated"]
    confidence: float = 0.5          # 0-1


class IntakeInsights(BaseModel):
    """AI-generated clinical summary of the structured intake. Generated once
    by Haiku after intake submission, refreshed on demand by the coach via the
    🔄 Refresh button in IntakeInsightsCard. Lives on Client.intake_insights.

    The four lists are deliberately small (3-5 items each) — this is the
    map, not the full picture. Coach reads it in 90 seconds before a session.

    coach_notes_for_ai is editable by the coach without regenerating the AI
    summary — corrections / additions flow into every downstream AI call
    (assess / rework / letter / sanity check).
    """
    model_config = ConfigDict(extra="forbid")

    generated_at: datetime
    model: str = "claude-haiku-4-5"
    # Fix B 2026-05-23 — root_cause is the new FM-philosophy section.
    # Older intake_insights records have this as None; the renderer
    # falls back to the existing top_hypotheses[0] when absent so no
    # historical data needs to be regenerated.
    root_cause: IntakeRootCause | None = None
    patterns: list[str] = Field(default_factory=list)            # 3-5 specific FM patterns
    red_flags: list[str] = Field(default_factory=list)           # protocol-gating concerns
    top_hypotheses: list[IntakeInsightHypothesis] = Field(default_factory=list)
    verify_in_session: list[str] = Field(default_factory=list)   # questions for first call
    coach_notes_for_ai: str = ""                                 # editable; flows into downstream AI


class FivePillarsAssessment(BaseModel):
    """Quick baseline assessment of the five foundational health pillars.
    These are assessed at intake and updated at each session.
    Ratings: 1=very poor, 5=excellent."""
    # extra="ignore" — older intake submissions wrote `stress` and
    # `movement_days` (since renamed to `stress_level` and
    # `movement_days_per_week` in the form serializer). Without this,
    # loading those legacy sessions fails Pydantic and breaks the
    # whole client view ("Failed to fetch" on the Plan tab).
    model_config = ConfigDict(extra="ignore")

    # Pillar 1: Sleep
    sleep_hours: Optional[float] = None            # average hours per night
    sleep_quality: Optional[int] = None            # 1-5
    sleep_issues: str = ""                         # night waking, insomnia, snoring, etc.

    # Pillar 2: Stress / nervous system
    stress_level: Optional[int] = None             # 1-5 (1=low, 5=very high)
    stress_type: str = ""                          # fight/flight (anxious) | freeze (exhausted/numb) | mixed

    # Pillar 3: Movement
    movement_days_per_week: Optional[int] = None
    movement_type: str = ""                        # walking, gym, yoga, sedentary, etc.
    movement_intensity: str = ""                   # light | moderate | intense

    # Pillar 4: Nutrition quality (overall, not specific diet)
    nutrition_quality: Optional[int] = None        # 1-5

    # Pillar 5: Connection / relationships / purpose
    connection_quality: Optional[int] = None       # 1-5
    connection_notes: str = ""                     # isolation, strong support, work-life balance, etc.

    notes: Optional[str] = ""


class MenopauseRatingScale(BaseModel):
    """The standard 11-item Menopause Rating Scale (Hauser/Schneider/Heinemann).
    Captured per check-in for peri/postmenopausal clients as a validated,
    repeatable alternative to raw symptom-count tracking. Each item scored
    0 (none) - 4 (very severe). A session's score is only valid (see
    fm-database-web src/lib/fmdb/mrs-score.ts computeMrsScore) once all 11
    items are answered — a partial subset isn't a defined MRS score."""
    model_config = ConfigDict(extra="ignore")

    # Somato-vegetative subscale
    hot_flashes_sweating: Optional[int] = None       # 0-4
    heart_discomfort: Optional[int] = None           # 0-4
    sleep_problems: Optional[int] = None             # 0-4
    joint_muscular_discomfort: Optional[int] = None  # 0-4

    # Psychological subscale
    depressive_mood: Optional[int] = None            # 0-4
    irritability: Optional[int] = None                # 0-4
    anxiety: Optional[int] = None                     # 0-4
    physical_mental_exhaustion: Optional[int] = None  # 0-4

    # Urogenital subscale
    sexual_problems: Optional[int] = None             # 0-4
    bladder_problems: Optional[int] = None            # 0-4
    vaginal_dryness: Optional[int] = None              # 0-4


class DiscoverySummaryPoint(BaseModel):
    """One titled point in the discovery Starting Map — a root-cause hypothesis
    or a foundational change. Orientation only (no doses, no protocol)."""
    model_config = ConfigDict(extra="ignore")  # tolerant: read by Python AND js-yaml

    title: str = ""
    note: str = ""


class DiscoverySummarySupplement(BaseModel):
    """One coach-decided supplement surfaced in the discovery Starting Map — the
    deliberate, per-client exception to the "no protocol" rule. Capped at 2 by
    convention (enforced in the authoring UI + save action, not the model) so a
    one-time consult never turns into a de-facto free protocol. Only ever
    populated when the coach judges a finding significant enough to name (e.g.
    a clear deficiency) — default is zero."""
    model_config = ConfigDict(extra="ignore")

    supplement_slug: str = ""   # optional catalogue link, for a buy-link lookup later
    name: str = ""              # client-facing display name
    dose: str = ""              # kept simple/generic — this is a starting nudge, not a titrated protocol
    timing: str = ""
    why: str = ""               # one-line, plain-language reason


class DiscoverySummary(BaseModel):
    """The consult-tier "Your Starting Map" artifact, authored by the coach after
    the discovery call and shown read-only in the discovery app. Deliberately
    orientation-only — carries NO protocol, with ONE coach-decided exception:
    `included_supplements` (0-2, see DiscoverySummarySupplement). The client app
    renders it via parseDiscoverySummary (client-app.ts); the snake_case keys
    here are its contract. See docs/DISCOVERY_TIER_SPEC.md."""
    model_config = ConfigDict(extra="ignore")

    headline: str = ""
    hypotheses: list[DiscoverySummaryPoint] = Field(default_factory=list)
    foundational_changes: list[DiscoverySummaryPoint] = Field(default_factory=list)
    journey_preview: list[str] = Field(default_factory=list)
    included_supplements: list[DiscoverySummarySupplement] = Field(default_factory=list)


class FoundingGift(BaseModel):
    """The Foundation session a Sequoya founding member has gifted (one per
    founder). Lives on the FOUNDER's record; everything about how the gift is
    going lives on the recipient's GiftedFoundationSession. See
    fm-database-web/src/lib/fmdb/founding.ts for the rules."""
    model_config = ConfigDict(extra="ignore")

    recipient_client_id: str = ""
    issued_on: Optional[date] = None
    expires_on: Optional[date] = None


class GiftedFoundationSession(BaseModel):
    """A Foundation session this client RECEIVED as a founding member's gift —
    the /foundation/<token> page shows a gift card instead of the pay step and
    no Razorpay order is ever created. Joining Sequoya within 7 days of
    call_2_on earns the usual ₹12,000 credit. Projected to Fly (the page and
    the pay route read it there)."""
    model_config = ConfigDict(extra="ignore")

    gifted_by: str = ""            # founder's client_id
    gifted_by_name: str = ""       # founder's first name, for the gift card
    issued_on: Optional[date] = None
    expires_on: Optional[date] = None
    call_1_on: Optional[date] = None   # intake-history call held
    call_2_on: Optional[date] = None   # lab-review call held — anchors the 7-day credit
    joined_on: Optional[date] = None   # joined Sequoya


class BpTracking(BaseModel):
    """The coach's ask for a morning and an evening blood pressure for a set
    number of days. Only the switch: readings live in _bp.<host>.jsonl. Shape
    owned by fm-database-web/src/lib/fmdb/bp-tracking.ts."""
    model_config = ConfigDict(extra="ignore")

    id: str
    start: date
    days: int = Field(ge=1, le=60)
    status: Literal["active", "ended"] = "active"
    started_at: Optional[datetime] = None
    ended_at: Optional[datetime] = None


class QuestionnaireAsk(BaseModel):
    """A follow-up questionnaire the coach asked one client to fill in. Only the
    ask: answers live in _questionnaires.<host>.jsonl. Shape owned by
    fm-database-web/src/lib/fmdb/questionnaires.ts."""
    model_config = ConfigDict(extra="ignore")

    id: str
    kind: Literal["phq9"]
    status: Literal["open", "stopped"] = "open"
    asked_at: Optional[datetime] = None


class FoodDiary(BaseModel):
    """The coach's time-boxed photo food diary for this client
    (docs/FOOD_DIARY_PLAN.md). The coach starts it on the Record tab; while it
    runs the client app shows a "Food diary · Day N of M" card. The photos and
    entries themselves live in clients/<id>/_food_diary.<host>.jsonl and
    files/diary/, not here — this is only the switch.

    Projected to Fly (app-staging-action.py _APP_CLIENT_KEYS) minus `focus`,
    which is the coach's own note. Shape owned by
    fm-database-web/src/lib/fmdb/food-diary.ts::FoodDiaryConfig."""
    model_config = ConfigDict(extra="ignore")

    id: str
    start: date
    days: int = Field(ge=1, le=14)
    focus: Optional[str] = None
    status: Literal["active", "ended"] = "active"
    started_at: Optional[datetime] = None
    ended_at: Optional[datetime] = None
    reviewed_at: Optional[datetime] = None
    # What the client card shows (§5b). None = default: balance marks on
    # unless the client is "gentle" (anxiety / SSRI-benzo / ED risk), grams
    # off. Grams are never shown to a gentle client whatever this says.
    show_balance: Optional[bool] = None
    show_grams: Optional[bool] = None


#: The values TypeScript writes today. Documentation, not enforcement — see
#: Client.engagement_status for why this is not an Enum.
KNOWN_ENGAGEMENT_STATUSES = ("pending", "signed_up", "declined", "lapsed")


class BodyAgeReportEntry(BaseModel):
    """One body age report made for a person (fmdb/report/build.py::Report.record).

    `extra="allow"` so a field added to the report later never breaks loading."""

    model_config = ConfigDict(extra="allow")

    report_no: str
    kind: str                                  # "standard" | "deeper"
    sample_date: date
    report_date: date
    body_age: Optional[float] = None
    age_at_sample: Optional[int] = None
    outcome: Optional[str] = None              # nothing | self | foundation | doctor_only
    segment: Optional[str] = None
    tags: list[str] = Field(default_factory=list)
    next_test: Optional[date] = None
    credit_until: Optional[date] = None
    files_dir: Optional[str] = None


class InterestSignal(BaseModel):
    """One thing a prospect has shown they care about (2026-10-21).

    Written by the coach app (lib/fmdb/interests.ts): booking-form answers,
    the discovery call, or the coach tagging by hand. `concern` is one of the
    fixed ids in lib/fmdb/concerns.ts::CONCERN_IDS (kept a str here so a new
    id never breaks loading). Append-only: the coach removing a concern sets
    `dismissed` rather than deleting, so nothing automatic re-adds it.
    """

    model_config = ConfigDict(extra="allow")

    concern: str
    source: str = ""
    at: Optional[date] = None
    detail: Optional[str] = None
    dismissed: bool = False


class LabPretest(BaseModel):
    """Pre-test answers for ONE blood draw, stored as `pretest` on that draw's
    lab snapshot (`Client.health_snapshots[].pretest`).

    Each answer names something done before the draw that distorts markers
    (see fmdb/assess/lab_confounders.py): an answer of True lowers confidence
    on the markers it affects. None means "not asked / not known" and changes
    nothing. The coach records these on the lab-upload panel; the Thyrocare
    booking flow sends the client the instructions but stores no answers.
    """
    model_config = ConfigDict(extra="forbid")

    illness_3w: Optional[bool] = None          # cold / flu / fever / infection / vaccine, 3 weeks before
    illness_note: str = ""                     # what and when ("cold, 10 days before")
    paracetamol_48h: Optional[bool] = None
    alcohol_48h: Optional[bool] = None
    hard_exercise_72h: Optional[bool] = None   # weights, a long run, a new class
    biotin_72h: Optional[bool] = None          # hair/skin/nail or B-complex supplements
    high_dose_vitamin_d: Optional[bool] = None # weekly 60k IU sachets, bolus doses
    # Hormone route matters: oral oestrogen (HRT pill or the combined pill)
    # raises CRP and SHBG; transdermal and vaginal routes do not.
    hormone_route: Optional[Literal[
        "none", "oral_estrogen", "ocp", "transdermal_estrogen",
        "vaginal_estrogen", "progestogen_only", "other",
    ]] = None
    creatine: Optional[bool] = None
    fasted: Optional[bool] = None              # a true 8-12 h fast
    cycle_day: Optional[int] = Field(default=None, ge=1, le=60)
    no_cycle: Optional[bool] = None            # post-menopause / no periods / not applicable
    notes: str = ""
    recorded_at: Optional[str] = None          # ISO datetime
    recorded_by: Optional[str] = None


class Client(BaseModel):
    """Minimal client record. Lives at ~/fm-plans/clients/<client_id>.yaml.

    Privacy-conscious by default:
    - `client_id` is opaque (e.g. "cl-12345"); not the legal name.
    - `age_band` rather than exact birthdate (5-year band, e.g. "45-50").
    - `display_name` is optional and intended for a coach's eyes only —
      can be a pseudonym.
    """
    # `extra="allow"` (was "ignore" until 2026-07-05) — historically this was
    # "forbid", but every new surface that wrote into client.yaml
    # (uploadReportAction's external_reports list, intake form's evolving
    # sections, etc.) tripped the validator and crashed assess loads. "ignore"
    # let us ship features without race-coupling the model, but it silently
    # DROPS any field the model doesn't declare on every write-back — this is
    # how `engagement_status` (a TS-only field, never declared here, set by
    # the Engagement picker / createClient / discovery-tier resolver) vanished
    # from a real client's record the moment generate-draft.py or
    # generate-intake-insights.py did a load_client -> write_client round-trip.
    # "allow" keeps unknown fields as extras and re-emits them on
    # model_dump(), so a Python-side write that only touches one field (e.g.
    # ayurveda_assessment) no longer erases every TS-only field it doesn't
    # know about. The validator still warns on truly-unknown fields elsewhere.
    model_config = ConfigDict(extra="allow")

    client_id: str
    display_name: str = ""              # for coach's reference; can be pseudonym

    # Whether this person has actually signed up. DECLARED HERE ON PURPOSE.
    #
    # It was written only by TypeScript and never declared, which is exactly
    # how it "vanished from a real client's record" under extra="ignore" (see
    # the note above). extra="allow" stopped the bleeding, but an undeclared
    # field is invisible to every Python surface: nothing validates it,
    # nothing defaults it, and no reader can see that it exists. It decides
    # who is a client, so it belongs in the model.
    #
    # A plain str, NOT an Enum, and that is deliberate. The live values are
    # signed_up (16), pending (4), declined (1) — a stricter type would have
    # to be exactly right on day one, and a value it did not know would raise
    # on load and take the client's whole record down with it. TypeScript
    # owns the vocabulary and is still adding to it. A field that fails
    # closed on an unrecognised string is worse than one that carries it.
    # KNOWN_ENGAGEMENT_STATUSES below is documentation and a lint target,
    # never a gate.
    engagement_status: str = ""
    #: Date the renewal sweep marked this client lapsed. Cleared on reactivation.
    #: Declared (unlike engagement_status' vocabulary) because only Python writes it.
    lapsed_on: Optional[date] = None
    #: Resolved lifecycle state, stamped nightly by the renewal sweep from
    #: fmdb.plan.lifecycle (mirror of lib/fmdb/lifecycle.ts). READ-ONLY cache:
    #: the resolver is the truth; this is so chat/grep can see it.
    lifecycle: str = ""
    lifecycle_since: Optional[date] = None
    assigned_coach: str = ""            # coach name, e.g. "Shivani" — populates client-facing copy dynamically
    intake_date: date
    date_of_birth: Optional[date] = None   # preferred; used to compute exact age
    age_band: str = ""                  # legacy / derived from DOB; kept for backward compat
    sex: str                            # F | M | other
    active_conditions: list[str] = Field(default_factory=list)
    # How much of the mind-body layer this client can be shown UNSUPERVISED.
    #
    # The second of the two gating axes described on SomaticMap. The first is
    # the entry's own `sensitivity`; this one is the person. Both must permit,
    # and `coach_only_note` overrides both.
    #
    # Deliberately defaults to None, and None means NOTHING is shown: a client
    # reads "your body may be holding what you won't put down" without a coach
    # in the room only because Shivani decided they could. Absent consent is
    # not consent.
    #
    #   None / "off"   — no mind-body content in the app (default)
    #   "resets_only"  — the guided practices, but never the emotional reading
    #   "full"         — practices plus the client-safe reads
    mind_body_depth: Optional[str] = None
    #: Map slugs opened for THIS client by name. The only route past
    #: `coach_only` — deliberately per-client, so a decision made for one
    #: person cannot leak to another.
    mind_body_shared: list[str] = Field(default_factory=list)
    medical_history: list[str] = Field(default_factory=list)  # past diagnoses, in-remission conditions, surgeries, prior dx with current status
    current_medications: list[str] = Field(default_factory=list)
    # v2.4 — supplements split from medications so the AI doesn't confuse
    # OTC vitamins/herbs with prescription drugs (e.g. when checking
    # contraindications or building the supplement protocol).
    current_supplements: list[str] = Field(default_factory=list)
    known_allergies: list[str] = Field(default_factory=list)
    # Milk-protein ALLERGY vs LACTOSE intolerance (2026-10-23). Asked on the
    # intake only when milk / dairy / lactose appears in the allergies or the
    # foods-to-avoid answer. Raw answers (storage keys in fmdb/plan/dairy.py):
    #   dairy_reaction_symptoms — bloating_gas | loose_stools | stomach_cramps |
    #     nausea | hives_rash | itching_mouth_throat | swelling |
    #     wheezing_breathless | vomiting | eczema_flare
    #   dairy_reaction_timing — within_minutes | within_2_hours | several_hours | not_sure
    #   tolerates_curd / _paneer / _ghee — "yes" | "no" | "unsure"
    # dairy_reaction_type is DERIVED at submit (derive_dairy_reaction_type) or
    # set by the coach (source "coach", never overwritten by a re-submit):
    #   lactose_intolerance | milk_protein_allergy | unsure.
    # Read through fmdb.plan.dairy.resolve_dairy, never directly.
    dairy_reaction_symptoms: list[str] = Field(default_factory=list)
    dairy_reaction_timing: str = ""
    tolerates_curd: str = ""
    tolerates_paneer: str = ""
    tolerates_ghee: str = ""
    dairy_reaction_type: Optional[str] = None
    dairy_reaction_source: Optional[str] = None   # "intake" | "coach"
    goals: list[str] = Field(default_factory=list)
    notes: str = ""
    # Dietary preferences — used when generating the client-facing meal plan letter
    dietary_preference: str = ""   # Vegetarian | Non-vegetarian | Vegan | Eggetarian | Pescatarian | Other
    # Whether a vegetarian-spectrum client accepts supplements that may
    # contain animal-derived ingredients — fish-oil omega-3, gelatin
    # capsule shells, collagen, cod-liver oil, bovine-derived actives.
    # Asked at intake ONLY when dietary_preference is veg / eggetarian /
    # vegan / jain. Values: "yes" | "no" | "unsure" | "" (not asked).
    # Consumed by: plan checker (suppresses the animal-supplement WARNING
    # when "yes"), the supplement-protocol builder, and the letter
    # generator (so it never recommends fish oil to a "no" client).
    animal_derived_supplements_ok: str = ""
    foods_to_avoid: str = ""       # Free form: "brinjal, bitter gourd, raw onion"
    non_negotiables: str = ""      # Things they won't give up: "morning chai, weekly mutton"
    reported_triggers: str = ""    # n=1 observations: "gluten triggers bloating; afternoon coffee → poor sleep"
    # How structured the client wants her meal plan to be. Some clients
    # cook from feel and find 7-day tables prescriptive; others need the
    # structure to comply. Coach sets at intake or after first call.
    #   detailed   = 7-day Mon-Sun tables (canonical, most structured)
    #   principles = do's/don'ts + categories + portions + 5 ideas per slot
    #   hybrid     = principles FIRST, then a single sample week table
    # Default "detailed": every client gets the full daily menu (and the
    # recipes built from it) unless the coach chooses otherwise (7 Dec 2026 —
    # a "hybrid" default left cl-911 with no menu and no recipes in the app).
    meal_plan_style: str = "detailed"
    # Coach-set pause on weekly AI generation for this client — the menu draft
    # AND the recipe pack that follows it.
    #
    # Distinct from the DORMANCY pause (app-engagement.ts), which is automatic,
    # inferred from app opens, and lifts itself the moment the client returns.
    # That one asks "has she disappeared?". This one is about a client who is
    # very much present but does not need fresh content written every week, so
    # nothing should ever clear it but the coach.
    #
    # A paused client keeps everything already on disk: the app falls back to
    # her last loaded week, so she stays FROZEN on her current menu rather than
    # seeing an empty one, and recipes already written keep rendering. This
    # stops NEW ones being generated (and the AI calls that write them).
    weekly_generation_paused: bool = False
    # Per-client weight loss goal — set once, applies to ALL meal-plan
    # letters automatically (initial, phase letters 3-4 / 5-6 / etc).
    # When enabled, render-client-letter.py reads this to compute calorie
    # targets + portion control. Without it, meal plans are
    # weight-loss-naive. Sparse: not present on every client.
    #
    # Shape:
    #   weight_loss:
    #     enabled: true | false
    #     starting_weight_kg: 80.0
    #     starting_date: '2026-05-06'
    #     goal_kg: 6.0                     # total to lose
    #     goal_target_date: '2026-08-01'   # by when
    #     pace: slow | moderate | faster
    #     activity_level: sedentary | light | moderate | active
    #     exercise_current: str            # what they currently do
    #     exercise_open_to: str            # what they'd consider
    #     exercise_days_per_week: int
    #     exercise_limitations: str        # e.g. "knee pain (left)"
    #     notes_for_coach: str             # coach-only context
    #     week_overrides:                  # sparse: most clients have []
    #       - weeks: [4, 5]                # week numbers in protocol
    #         mode: maintenance | deeper_deficit | skip
    #         kcal_offset: -200            # only for deeper_deficit
    #         reason: 'Australia travel'
    weight_loss: Optional[dict] = None
    # v2.5 — per-client letter preferences. Some clients refuse supplements,
    # others don't want the exercise plan, others just need the consolidated
    # all-in-one. Default: consolidated only (the most common ship). Coach
    # toggles per-letter via the profile editor; Communicate's send-package
    # surface reads this to decide which letter cards to render.
    # Allowed values match LetterType: consolidated | meal_plan |
    # supplement_plan | lifestyle_guide | exercise_plan.
    letter_types_active: list[str] = Field(
        default_factory=lambda: ["consolidated"]
    )
    city: str = ""                 # e.g. "Mumbai", "Chennai" — used for seasonal/regional meal planning
    country: str = ""              # e.g. "India", "UK" — used for seasonal produce and recipes
    timezone: Optional[str] = None  # IANA tz (e.g. "America/New_York") — client app "today" + reminder clock; unset ⇒ IST
    # Which front the client app (/app/<token>) renders. "v2" = the new Sequoya
    # shell (sq-app.tsx); unset = today's app. A plain string on purpose: any
    # other value reads as "today's app" rather than failing the load. The one
    # place that decides is fm-database-web/src/lib/fmdb/app-shell.ts, which
    # ALSO requires an in-programme (ACTIVE) client. Projected to Fly
    # (app-staging-action.py _APP_CLIENT_KEYS). Test client only before
    # 2 Jan 2027: the new front carries the embargoed programme name.
    app_shell: Optional[str] = None
    # Grams of protein / carbs / fat / fibre on the new app's menu
    # (src/lib/fmdb/meal-macros.ts). Unset = on, except for a "gentle" client
    # (food-diary-balance.ts diaryGentle), who is off unless set true. The
    # coach's switch on the client overview. Projected to Fly.
    app_nutrients: Optional[bool] = None
    # Courses the coach has given this client in their own app (new front),
    # e.g. [{slug: calm-gut, started_on: '2026-11-22'}]. Free for a client in
    # care; listening data goes to clients/<id>/course-<slug>.json. The coach's
    # switch on the client overview; read by
    # fm-database-web/src/lib/fmdb/client-courses.ts. Projected to Fly.
    courses: Optional[list[dict]] = None
    # Results the coach has released to the client's app (new front, step 5).
    # A date (YYYY-MM-DD) once the coach presses "Share results"; unset means
    # body age and lab numbers stay off the client's app and every results
    # question goes to the coach. The note is shown above the numbers.
    results_shared_on: Optional[str] = None
    results_shared_note: Optional[str] = None
    # Progress the coach has released to the client's app (Your progress).
    # A date (YYYY-MM-DD) once she presses "Share progress": the app shows a
    # snapshot up to that day, with the note on top. Unset = the app says the
    # first look comes at a review. progress_hide_weight leaves weight out of
    # the view (e.g. an eating-disorder history). progress-view.ts reads them.
    progress_shared_on: Optional[str] = None
    progress_shared_note: Optional[str] = None
    progress_hide_weight: Optional[bool] = None
    # Daily nutrient targets (fm-database-web/scripts/day_targets.py).
    # carb_level: "glycaemic" | "standard" | a share the coach types (0.2-0.65);
    # unset = no carb target shown. fibre_g: a coach-typed fibre figure that
    # replaces the default (e.g. for SIBO). day_targets: DERIVED, written only
    # into the Fly staging copy by app-staging-action.py — never hand-edited.
    carb_level: Optional[Union[str, float]] = None
    fibre_g: Optional[int] = None
    day_targets: Optional[dict] = None
    # Alcohol answer in the app (fm-database-web/scripts/alcohol_risk.py).
    # alcohol_ok: the coach's own call, true / false, wins over the markers.
    # alcohol_risk: DERIVED, written only into the Fly staging copy.
    alcohol_ok: Optional[bool] = None
    alcohol_risk: Optional[bool] = None
    mobile_number: Optional[str] = None   # for duplicate-check; stored hashed or partial if needed
    email: Optional[str] = None           # client email — used by "Send to client" feature
    next_contact_date: Optional[str] = None  # YYYY-MM-DD follow-up reminder date
    family_history: Optional[str] = None  # hereditary diseases / family health history
    # Lab home-collection address the client enters when booking tests in-app —
    # saved to the record so future lab orders pre-fill it (no re-typing).
    collection_address: Optional[str] = None
    collection_pincode: Optional[str] = None

    # ── Archive (declutter inactive records) ──────────────────────────────────
    # Coach-triggered soft-archive for clients who didn't sign up / renew (e.g.
    # a prospect who never converted, or a declined discovery). Archived clients
    # drop off the dashboard triage AND the default /clients-v2 roster; they
    # remain fully intact on disk and reappear under the "🗄 Archived" filter,
    # from where the coach can unarchive them at any time. Never auto-set —
    # the dashboard only SUGGESTS candidates; the coach confirms each archive.
    archived: bool = False
    archived_at: Optional[str] = None      # ISO timestamp when archived
    archived_reason: Optional[str] = None  # e.g. "declined" | "no sign-up (21d)" | free text

    # ── Maintenance / plan end-game (graduation → paid maintenance tier) ──────
    # After the 12-week protocol, a client can move to a hands-free paid
    # maintenance tier (₹2,000/mo, prepaid 6-month blocks). These four fields
    # are the ONLY persistent state for that tier; the app-state resolver
    # (fm-database-web/src/lib/fmdb/app-mode.ts) derives MAINTENANCE / GRACE /
    # LIBRARY from them at request time. See docs/PLAN_END_GAME_SPEC.md.
    #   none   = never on maintenance (default; resolver uses plan dates only)
    #   active = paid_through >= today  → MAINTENANCE
    #   lapsed = past paid_through      → GRACE (15d) then LIBRARY
    # paid_through is the truth the resolver keys off; status is a coarse label.
    maintenance_status: Optional[str] = None          # none | active | lapsed
    maintenance_started_on: Optional[date] = None     # first day on the tier
    maintenance_paid_through: Optional[date] = None    # drives MAINTENANCE/GRACE/LIBRARY
    maintenance_term_months: int = 6                   # prepaid block length

    # ── Client-facing intake form (tokenised public link) ─────────────────────
    # Coach generates a one-time token, WhatsApps the link /intake/<token>,
    # client fills the form, submission merges payload into this client.yaml
    # and appends a [source: client_intake_form] quick_note session.
    # Stable per-client token for the companion app (/app/<app_token>).
    # Unlike letter_token (per-plan), this never changes — the same URL works
    # after a plan supersedes. Written by the Next.js app-token Server Action.
    app_token: Optional[str] = None
    app_token_created_at: Optional[datetime] = None

    intake_token: Optional[str] = None              # URL-safe random token
    intake_token_expires_at: Optional[datetime] = None
    intake_form_draft: Optional[dict] = None        # in-progress payload, save-per-section
    intake_submitted_at: Optional[datetime] = None  # set on final submit; token revoked after
    # First time the public form page rendered for this token. Lets coach
    # tell at-a-glance whether the client has opened the link at all.
    intake_first_opened_at: Optional[datetime] = None
    # Last time the form draft auto-saved. Distinct from intake_submitted_at:
    # this advances on every per-section save while the client is still
    # filling. Used by IntakeStatusCard to show "Last touched 3 hours ago".
    intake_form_draft_saved_at: Optional[datetime] = None
    # Coach-opt-in flag for the daily auto-reminder cron. Default False —
    # legacy clients onboarded before the intake form existed (e.g., manual
    # creates, or clients who never need to fill it) are left alone. The
    # "📨 Send intake form" button auto-enables this when generating a
    # token; coach can toggle off via UI. The cron in
    # /api/cron/intake-reminders filters on this flag.
    intake_reminder_enabled: bool = False
    intake_reminders_sent_at: list[str] = Field(default_factory=list)
    intake_last_submitted_at: Optional[datetime] = None  # Path A — bumps on every re-submit
    # When the coach was last emailed that this intake came in. Purely a
    # send-once marker for _notify_coach_intake_submit — nothing reads it for
    # clinical purposes. Kept on the client (not a side log) so the dedup
    # travels with the record and survives a restart.
    intake_submit_notified_at: Optional[datetime] = None
    intake_finalised_at: Optional[datetime] = None      # coach-locked, no more edits

    # ── v0.75 two-stage intake state ──────────────────────────────────────────
    # The intake form is gated by stage:
    #   pre_discovery  →  short ~14-field form for the discovery call prep
    #   full           →  current 3693-line full intake, unlocked post-signup
    # The same /intake/<token> URL serves both — server-side routes based on
    # whether intake_full_unlocked_at is set.
    intake_full_unlocked_at: Optional[datetime] = None  # coach flips after signup
    # Coach-visible discovery journey markers — independent of the binary
    # form gate above. Set manually via buttons on the client Overview.
    discovery_session_completed_at: Optional[datetime] = None
    discovery_lab_pack_sent_at: Optional[datetime] = None
    # Anchor for the consult-tier upgrade-credit window. Set when the coach
    # issues the read-only "discovery" app link; re-booking a fresh discovery
    # call overwrites it (resets the clock). Day-granular on purpose — it
    # serialises to YYYY-MM-DD, which the TS resolver (discovery-tier.ts) reads
    # to compute credit_live vs credit_expired off a 15-day window. See
    # docs/DISCOVERY_TIER_SPEC.md.
    discovery_call_date: Optional[date] = None
    # The day of the PAID ₹999 short (triage) call. Its presence is the ₹999
    # credit toward the Foundation session (charged ₹11,001 instead of ₹12,000
    # — foundationPriceFor in foundation-orders.ts). A FREE discovery call sets
    # nothing. Set by the coach via "Which call did they have?"
    # (recordDiscoveryCallAction). Projected to Fly for the pay route.
    triage_call_date: Optional[date] = None
    # Set by ochre-funnel's ₹999 payment notice (/api/handover/triage-paid):
    # when the ₹999 cleared, and its Razorpay id. Either this OR
    # triage_call_date is the ₹999 credit. Paying is NOT having had the call,
    # so the follow-up emails still wait for the call itself.
    triage_paid_at: Optional[datetime] = None
    triage_payment_id: Optional[str] = None
    # ── Body age report (a blood test + written report, sold on its own) ─────
    # A report buyer is stored like a prospect: no sign-up, no plan, so the one
    # lifecycle resolver reads them as `prospect` and never as in care.
    # body_age_report_kind + body_age_report_date are the credit toward the
    # Foundation session (the report fee comes off for 14 days after the report
    # date: foundationPriceFor in foundation-orders.ts). Projected to Fly for
    # the pay route. Written by scripts/body-age-report.py.
    body_age_report_kind: Optional[str] = None       # "standard" | "deeper"
    body_age_report_date: Optional[date] = None
    # One entry per report made: what it concluded, the tags for matching
    # reading, and where its files are. Coach-side only; never projected.
    body_age_reports: list[BodyAgeReportEntry] = Field(default_factory=list)
    # Who to market to and how. "longevity_customer" = a report buyer whose
    # report offered no session (steady, or small things to work on alone).
    segment: Optional[str] = None
    # ── Sequoya "Founding 20" (launch Jan 2027) ──────────────────────────────
    # founding_member drives the "Founding member" mark in the client app (it
    # IS projected to Fly). founding_splus_rate_inr is the locked Sequoya+
    # rate — PRIVATE: never add it to app-staging-action.py _APP_CLIENT_KEYS,
    # never render it client-side. founding_gift = the one Foundation session
    # this founder has gifted; gifted_foundation_session = one this client
    # received. Rules: fm-database-web/src/lib/fmdb/founding.ts.
    founding_member: bool = False
    founding_joined_on: Optional[date] = None
    founding_splus_rate_inr: Optional[int] = None
    founding_gift: Optional[FoundingGift] = None
    gifted_foundation_session: Optional[GiftedFoundationSession] = None
    # Coach-started photo food diary (docs/FOOD_DIARY_PLAN.md). Projected to
    # Fly minus `focus`. See FoodDiary.
    food_diary: Optional[FoodDiary] = None
    bp_tracking: Optional[BpTracking] = None
    questionnaire_ask: Optional[QuestionnaireAsk] = None
    # The coach-authored Starting Map shown in the consult-tier app after the
    # discovery call. Authored on /analyse/discovery (post-results stage). The
    # client app reads it via parseDiscoverySummary. Optional — pre-call clients
    # have none and the app renders graceful placeholders.
    discovery_summary: Optional[DiscoverySummary] = None

    # ── v0.72 structured intake form fields ───────────────────────────────────
    # ~60 new fields captured by the v2 intake form, organised by section
    # (matching docs/INTAKE_FORM_DESIGN_BRIEF.md). All Optional / default-empty
    # so client.yaml files pre-v0.72 load cleanly. Free strings throughout
    # (per coach decision 2026-05-14) — AI handles variant spellings, easier
    # to add chip options without migrations. See IntakeInsights for the
    # AI-summarised view of all this fed to downstream calls.

    # Section 2 — Who you are
    weight_highest_adult: Optional[float] = None     # kg
    weight_lowest_adult: Optional[float] = None      # kg
    weight_trend_current: str = ""        # stable / gaining slowly / losing slowly /
                                          # fluctuating / recently changed sharply
    weight_change_trigger: str = ""       # free text, only when trend = sharp change
    work_pattern: list[str] = Field(default_factory=list)   # chip multi

    # v2.3 body composition today (intake). Both unit variants accepted —
    # client fills whichever is natural. Coach normalises to metric in the
    # measurements block during a session.
    height_cm: Optional[float] = None
    height_ft: Optional[float] = None
    height_in: Optional[float] = None
    weight_now_kg: Optional[float] = None
    weight_now_lb: Optional[float] = None
    waist_cm: Optional[float] = None
    waist_in: Optional[float] = None
    hip_cm: Optional[float] = None
    hip_in: Optional[float] = None
    bp_systolic: Optional[int] = None
    bp_diastolic: Optional[int] = None

    # Section 5 — Family history (specific conditions chip group)
    family_specific_conditions: list[str] = Field(default_factory=list)

    # Section 6 — Medical history (COVID + vaccines)
    covid_history: list[str] = Field(default_factory=list)
    covid_long_symptoms: list[str] = Field(default_factory=list)
    covid_vaccine_history: list[str] = Field(default_factory=list)
    covid_vaccine_brand: list[str] = Field(default_factory=list)
    covid_vaccine_reactions: list[str] = Field(default_factory=list)
    covid_vaccine_reaction_detail: str = ""

    # Section 7 — Medications (layered category buckets — each is a list of
    # entries because the client may have been on multiple drugs in the
    # bucket over time)
    glp1_medications: list[MedicationCategoryEntry] = Field(default_factory=list)
    acid_suppressants: list[MedicationCategoryEntry] = Field(default_factory=list)
    nsaids_daily: list[MedicationCategoryEntry] = Field(default_factory=list)
    antibiotics_last_12mo: list[MedicationCategoryEntry] = Field(default_factory=list)
    hormonal_contraception_hrt: list[MedicationCategoryEntry] = Field(default_factory=list)
    thyroid_medication: list[MedicationCategoryEntry] = Field(default_factory=list)
    psych_medications: list[MedicationCategoryEntry] = Field(default_factory=list)
    biologics_immunosuppressants: list[MedicationCategoryEntry] = Field(default_factory=list)
    statins_bp_diabetes: list[MedicationCategoryEntry] = Field(default_factory=list)

    # Section 8 — Eating patterns
    postprandial_pattern: list[str] = Field(default_factory=list)
    cold_heat_tolerance: str = ""

    # Section 10 — Sleep + energy (extension of existing fields + five_pillars)
    time_to_fall_asleep: str = ""         # under 15 min / 15-30 / 30-60 / 60+
    wake_time_pattern: list[str] = Field(default_factory=list)
    snore_or_apnoea: str = ""             # no / sometimes / often / diagnosed / CPAP
    restless_legs: str = ""
    sleep_tracker_owned: list[str] = Field(default_factory=list)
    cgm_owned: str = ""                   # yes-current / yes-past / no / interested
    energy_crashes: list[str] = Field(default_factory=list)
    caffeine_dependency: str = ""
    morning_state: str = ""

    # Section 11 — Body systems (deeper subsections)
    bristol_stool_typical: list[int] = Field(default_factory=list)   # 1-7, multi
    bowel_frequency_per_day: Optional[int] = None
    bowel_pattern: list[str] = Field(default_factory=list)
    bowel_historical: str = ""
    hair_loss_pattern: str = ""
    hair_texture_change: str = ""
    hair_other: list[str] = Field(default_factory=list)
    nail_signs: list[str] = Field(default_factory=list)
    acne_pattern: list[str] = Field(default_factory=list)
    skin_signs: list[str] = Field(default_factory=list)
    pain_locations: list[str] = Field(default_factory=list)   # body-map region slugs (dev-built)
    headache_type: list[str] = Field(default_factory=list)
    pain_pattern: list[str] = Field(default_factory=list)
    pain_quality: list[str] = Field(default_factory=list)
    belly_fat_pattern: str = ""
    histamine_signals: list[str] = Field(default_factory=list)
    chemical_sensitivity: list[str] = Field(default_factory=list)
    # Tolerance-decline signal — things the client used to handle that now
    # bother them (coffee/alcohol/fatty food/scents/meds). A Phase I/II
    # biotransformation capacity-decline clue; feeds detectLiverDetoxAdvisory.
    tolerance_changes: list[str] = Field(default_factory=list)
    oral_signs: list[str] = Field(default_factory=list)
    eye_signs: list[str] = Field(default_factory=list)

    # Section 12 — Periods (women only) — depth fields + repeaters
    period_pain_severity: Optional[int] = None       # 1-10 slider
    period_pain_impact: str = ""
    pmdd_signs: str = ""
    contraception_history: list[ContraceptionEntry] = Field(default_factory=list)
    pregnancies: list[PregnancyEntry] = Field(default_factory=list)
    repro_diagnoses: list[str] = Field(default_factory=list)
    perimenopause_inventory: list[str] = Field(default_factory=list)
    # Day-0 Menopause Rating Scale from the client intake form (women whose
    # cycle status is peri/postmenopausal, or still menstruating at 40+).
    # Dated by intake_submitted_at. Same 11 keys as Session.mrs; the trend
    # card plots it as the first point.
    mrs_baseline: Optional[MenopauseRatingScale] = None
    # Intimate / urinary health (women only) — yeast / microbiome / dryness
    vaginal_signs: list[str] = Field(default_factory=list)
    vaginal_yeast_frequency: str = ""

    # Section 14 — Environment (sun + vit D + grounding)
    sun_exposure_daily: str = ""
    sunscreen_use: str = ""
    vit_d_supplement: str = ""
    barefoot_outdoors: str = ""

    # Section 16 — Readiness (labs + confidence)
    recent_labs_done: list[str] = Field(default_factory=list)
    recent_labs_when: str = ""
    willing_to_share_labs: str = ""
    willing_to_test_further: str = ""
    readiness_confidence: Optional[int] = None       # 1-10 slider

    # ── v0.75.2 Tier 1 screening (joints / standing / recovery / mould) ──
    # New "Movement, joints, standing" section (between Body and Cycle).
    # Catches the MCAS-POTS-EDS / long-COVID / mould-CIRS family on intake
    # rather than 6 months in. All optional / default-empty so older
    # client.yaml files load cleanly.
    beighton_self_score: list[str] = Field(default_factory=list)
    beighton_supplemental: list[str] = Field(default_factory=list)
    hr_devices_owned: list[str] = Field(default_factory=list)
    lean_test_supine_hr: str = ""        # bpm (string; client may not have a device)
    lean_test_standing_hr: str = ""      # bpm
    lean_test_symptoms: list[str] = Field(default_factory=list)
    pem_screen: list[str] = Field(default_factory=list)
    mould_exposure: list[str] = Field(default_factory=list)
    large_fish_frequency: str = ""       # never / rarely / weekly / multiple_weekly

    # ── v0.75.5 Tier 2 screening (ACE-lite / STOP-BANG / Endometriosis) ──
    # ACE-lite: 5 chips for adverse childhood experiences + current
    # hypervigilance patterns. Coach reads patterns, never asks for an
    # explicit ACE score. Drives HPA-axis framing + trauma-informed
    # protocol cautions.
    # STOP-BANG: extends `snore_or_apnoea` with the rest of the STOP-BANG
    # criteria. Apnoea is radically underdiagnosed in women.
    # Endometriosis: women-only. Avg diagnostic delay 7-10 years; coach
    # surfaces from intake.
    ace_signals: list[str] = Field(default_factory=list)
    stop_bang_signals: list[str] = Field(default_factory=list)
    endometriosis_signals: list[str] = Field(default_factory=list)

    # ── v0.75.3 — coach-led physical exam findings (in-session, on Zoom) ──
    # Append-only list of structured findings the coach captures during
    # the session (Beighton verify /9 score, NASA lean test HR series,
    # future: orthostatic vitals trends, in-session tongue / nail / skin
    # observations). Each entry has a `kind` so the SOAP Objective block
    # can show the most-recent of each type. Trend is preserved for
    # rechecks. Free-shape dict to keep schema flexible — the React
    # panels enforce structure on write.
    physical_exam_findings: list[dict] = Field(default_factory=list)

    # AI-generated summary of the structured intake. Lives on disk so every
    # downstream AI call (assess / rework / letter / sanity check) reads the
    # same map without re-generating it. Coach can edit coach_notes_for_ai
    # without regenerating the rest; full regeneration via the 🔄 Refresh
    # button on IntakeInsightsCard. See scripts/generate-intake-insights.py.
    intake_insights: Optional[IntakeInsights] = None

    # ── Ayurveda layer (opt-in per client) ────────────────────────────────────
    # Master switch. False = nothing Ayurveda surfaces anywhere — the editor
    # section hides, the suggester skips constitution scoring, the dosha-quiz
    # intake section is suppressed, and the letter block is never injected.
    # Default False so every legacy / non-Ayurveda client is untouched (same
    # pattern as intake_reminder_enabled). Coach flips this on the profile.
    ayurveda_enabled: bool = False
    # Decoupled from ayurveda_enabled: whether the client's intake form
    # collects the ~12-item dosha self-assessment (lifelong constitution
    # baseline). Default False so legacy clients are untouched; `client-new`
    # writes True for every NEW client, so the dosha questions are gathered
    # up front by default with a coach opt-out (Overview → Plan modules →
    # Ayurveda). Gathering the data does NOT switch on the Ayurveda
    # plan/letter/AI layer — that stays ayurveda_enabled's job.
    collect_dosha_quiz: bool = False
    # Prakruti — the client's lifelong constitution. Stable across plans, so it
    # lives on the Client (set once, coach-confirmed) not on each Plan.
    # Freeform per project convention, e.g. "Pitta-Vata".
    ayurveda_constitution: str = ""
    ayurveda_constitution_notes: str = ""   # how it was assessed / coach reasoning
    # Client-filled dosha self-assessment quiz answers (LIFELONG frame — "have
    # you always been…"). dict so the intake form owns the question list and we
    # add/remove items with no schema migration (same pattern as
    # intake_form_draft). Each value is the dosha the client picked:
    # "vata" | "pitta" | "kapha". Keys are the quiz item keys (see the shared
    # DOSHA_QUIZ constant). Empty until the quiz is completed.
    dosha_self_assessment: dict = Field(default_factory=dict)
    dosha_self_assessment_completed_at: Optional[datetime] = None
    # Latest AI constitution read — overwritten each assess pass (mirrors
    # rework_suggestion). Free dict so the shape can evolve without migration.
    # Stable structure emitted by the suggester:
    #   {assessed_at, model, assessment_method ("self_assessment+intake"),
    #    vata_score, pitta_score, kapha_score (0-100, ~sum 100),
    #    prakruti_label, vikruti_label,
    #    vikruti_doshas: ["pitta"],        # structured — drives checker mismatch flag
    #    agni_state ("sama"|"vishama"|"tikshna"|"manda"),
    #    ama_present (bool), ama_note,
    #    confidence ("low"|"moderate"|"high"),
    #    evidence: [{trait, dosha, observation, source_field}]}
    ayurveda_assessment: Optional[dict] = None

    # ── Optional plan modules / layers (opt-in per client) ─────────────────────
    # Extensible checklist of optional layers the coach wants woven into THIS
    # client's plan, so nothing is missed when authoring. Stores the enabled
    # module ids (registry lives in fm-database-web/src/lib/fmdb/plan-modules.ts).
    # The two already-wired layers — Ayurveda (ayurveda_enabled) and meal-plan
    # type (meal_plan_style) — keep their own dedicated fields above/below and
    # are NOT duplicated here; this list carries the newer modules
    # (e.g. "schussler_salts", "peptides"). Default-empty so every existing
    # client loads untouched. Read downstream as client.get("plan_modules").
    plan_modules: list[str] = Field(default_factory=list)

    # Home-remedy slugs this client has said no to (e.g. "soaked-chia-water").
    # The morning-ritual engine is append-only: it re-adds any in-scope ritual
    # that is not on the plan, so removing a ritual from a plan is undone at the
    # next weekly menu unless the refusal is recorded here. Read by
    # fm-database-web/scripts/morning_rituals.py as client.get("declined_remedies").
    # A dedicated list on purpose: foods_to_avoid is prose with negations
    # ("curd and ghee are fine") and cannot be token-matched safely.
    declined_remedies: list[str] = Field(default_factory=list)

    # ── Location / CRM ────────────────────────────────────────────────────────
    address_line1: str = ""              # street address
    address_line2: str = ""              # apartment, suite, landmark
    state: str = ""                      # state / province / region
    pincode: str = ""                    # postal / ZIP code

    # ── FM Intake — deeper clinical picture ───────────────────────────────────
    # These go beyond the basic conditions list to capture the clinical context
    # the AI needs to reason accurately about root causes.
    digestion_notes: str = ""            # bowel frequency/consistency, bloating timing, reflux, burping
    sleep_notes: str = ""                # timing, quality, night waking (3am = cortisol/blood sugar), dreams
    energy_pattern: str = ""             # morning vs afternoon vs evening energy; crashes; second wind
    menstrual_notes: str = ""            # cycle length, PMS symptoms/timing, pain, flow, mood shifts (women)

    # ── Pre-discovery intake — the three questions that open the first call ───
    # The short pre-discovery form (pre-discovery-form.tsx) asks these before
    # the client has signed up. They were collected and then dropped: the form
    # posted them, `_apply_submit`'s allowlist had no entry for any of the
    # three, and the only surviving copy was the raw payload buried in the
    # audit session's `ai_analysis.raw_intake_payload`. cl-007 and cl-022 both
    # typed real clinical detail here in 2026 that never reached their record
    # (found 2026-08-19). `retrospective-tier1.ts` had ALREADY been written to
    # read `client.chief_complaint` in five places and was silently reading
    # undefined every time.
    chief_complaint: str = ""            # "what brings you here" — the client's own framing
    when_last_well: str = ""             # onset anchor for the IFM timeline ("End of Feb 2026")
    top_symptoms: str = ""               # the client's own ranked symptom list, free text

    # ── Cycle sync (women clients) ─────────────────────────────────────
    # Used by the plan generator to phase-sync nutrition + movement.
    # cycle_status drives behaviour: 'menstruating' → use LMP + length to
    # compute current phase; 'perimenopausal' → flag as irregular,
    # phase-compute with low confidence; 'postmenopausal' → skip phase,
    # use stable post-meno protocols; 'not_applicable' → ignore entirely.
    cycle_status: Optional[str] = None      # menstruating | perimenopausal | postmenopausal | not_applicable
    last_menstrual_period: Optional[date] = None  # ISO date of LMP — period START (Day 1)
    last_period_end_date: Optional[date] = None   # last day of real flow (not spotting)
    cycle_length_days: Optional[int] = None       # typical cycle length, default 28 if unset
    cycle_regularity: Optional[str] = None        # regular | irregular | very_irregular
    last_cycle_ask_sent: Optional[date] = None    # date the WhatsApp cycle-date check was last sent
    menopause_started: Optional[str] = None       # freeform (e.g. "2019" or "around age 51")

    # Pregnancy / lactation status — drives supplement safety overlay.
    # Coach updates as the client's status changes. Values mirror
    # fmdb.enums.PregnancyStatus.
    pregnancy_status: Optional[str] = None
    pregnancy_due_date: Optional[date] = None     # if pregnant — for trimester transitions
    lactation_started: Optional[date] = None      # if lactating — for tapering plans

    stress_response: str = ""            # fight/flight (anxious, wired) vs freeze (exhausted, numb) vs mixed
    childhood_history: str = ""          # antibiotic use, gut infections, trauma, ACEs, chronic childhood illness
    toxic_exposures: str = ""            # mold, heavy metals, chemical exposures, long-term medication history
    what_has_worked: str = ""            # past interventions (diet, supplements, lifestyle) that helped
    what_hasnt_worked: str = ""          # things tried that made no difference or worsened symptoms

    # Lifestyle exposures — smoking / tobacco + alcohol (structured)
    smoking_status: str = ""             # never / former / current / chew / prefer-not
    smoking_detail: str = ""             # rough amount + duration (free text)
    alcohol_intake: str = ""             # none / occasional / weekly / most-days / prefer-not

    # Current mental-health care (sensitively framed, optional)
    current_mental_health_care: str = ""  # no / therapist / psychiatrist / both / prefer-not

    # ── Five pillars baseline ─────────────────────────────────────────────────
    five_pillars: Optional[FivePillarsAssessment] = None

    # ── Health timeline ───────────────────────────────────────────────────────
    # Structured timeline of key events — when did things start, what triggered them.
    # This is often the single most diagnostic piece of information in an FM intake.
    timeline_events: list[TimelineEvent] = Field(default_factory=list)

    # ── Measurements ──────────────────────────────────────────────────────────
    # measurements_log: time-series (one entry per measurement event)
    # measurements: legacy flat snapshot (kept for backward compat — do not remove)
    measurements_log: list[MeasurementEntry] = Field(default_factory=list)
    measurements: Measurements = Field(default_factory=Measurements)
    photo_filename: Optional[str] = None    # filename relative to client dir; populated after dir restructure (next turn)
    lab_markers: list[dict] = Field(default_factory=list)  # computed FM ratios from most recent lab analysis
    lab_markers_date: Optional[str] = None
    # Holistic read built from lab_markers by fmdb/assess/lab_synthesis.py:
    # {version, systems[], patterns[], confounders{}}. Coach-only.
    lab_synthesis: Optional[dict] = None
    # Longitudinal health data snapshots — one entry per appointment/data-entry event.
    # Each dict: {date, source, measurements:{...}, lab_values:[{test_name,value,unit}],
    #             medications:[str], conditions:[str]}
    health_snapshots: list[dict] = Field(default_factory=list)
    # Most recent AI plan-rework suggestion (overwritten on each new event).
    # Shape: {generated_at, triggered_by, benefit_pct (0-100), confidence,
    #         rationale, suggested_changes: [...], dismissed_at?, snoozed_until?}
    rework_suggestion: Optional[dict] = None

    # ── 2-stage handover from ochre-followup (the funnel app) ──────────────
    # Added 2026-05-15 as part of the clean-boundary design. State machine:
    #
    #   prospect ── handover/programme-signup ──▶ programme_active
    #                                                  │
    #                            ┌─────────────────────┴─────────────────────┐
    #                            ▼                                            ▼
    #                       paused (coach-set)                  completed (12wk wrap)
    #                                                                         ▼
    #                                                                     dropped
    #
    # Every outbound cron/webhook checks lifecycle_state — see
    # docs/HANDOVER_SPEC.md for the full contract with ochre-followup.
    #
    # `prospect` clients exist in fm-coach as read-only data; nothing
    # outbound fires for them. ochre-followup still owns marketing until
    # programme payment lands, at which point /api/handover/programme-signup
    # flips to `programme_active` + fires the onboarding kit.
    lifecycle_state: str = "programme_active"   # back-compat default for manually-created clients

    # ── Interest tracking (2026-10-21) ──────────────────────────────────────
    # What a prospect has shown interest in, so follow-ups can send them the
    # video or guide that matches. See lib/fmdb/interests.ts.
    interests: list[InterestSignal] = Field(default_factory=list)
    # They asked not to get "thought of you" content emails. Follow-ups about
    # a call they had are separate and governed by the follow-up's own Stop.
    marketing_opt_out: bool = False
    marketing_opt_out_at: Optional[datetime] = None
    #: Why: "coach" (dashboard button) or "replied by email: <their phrase>".
    marketing_opt_out_source: Optional[str] = None
    handover_source: Optional[str] = None       # "ochre-followup" | "legacy-manual" | None
    handover_received_at: Optional[datetime] = None
    discovery_completed_at: Optional[datetime] = None
    discovery_call_notes: str = ""               # free-form text from ochre's discovery
    programme_started_at: Optional[datetime] = None
    programme_payment_id: Optional[str] = None

    version: int = 1
    status: EntityStatus = EntityStatus.active
    created_at: datetime
    updated_at: datetime
    updated_by: str

    def exact_age(self) -> Optional[int]:
        """Compute exact age in years from date_of_birth. Returns None if DOB not set."""
        if not self.date_of_birth:
            return None
        from datetime import date as _date
        today = _date.today()
        dob = self.date_of_birth
        age = today.year - dob.year
        if (today.month, today.day) < (dob.month, dob.day):
            age -= 1
        return age

    def cycle_context(self, on_date: Optional[date] = None) -> Optional[dict]:
        """Compute the cycle context for the plan generator — today's by
        default, or for an arbitrary ``on_date`` (the weekly menu drafter
        computes one per day of the target week, which can straddle a phase
        boundary).

        Returns a dict like:
          {
            'status': 'menstruating' | 'perimenopausal' | 'postmenopausal',
            'phase': 'menstrual' | 'follicular' | 'ovulatory'
                     | 'early_luteal' | 'late_luteal'
                     | 'postmenopausal' | None,
            'cycle_day': int | None,         # 1-based day of current cycle
            'cycle_length': int,              # 28 default
            'days_until_next_period': int | None,
            'days_since_lmp': int | None,     # raw distance — stale-LMP guard
            'regularity': str | None,
            'confidence': 'high' | 'low',     # low for perimenopausal / no-LMP
                                              # / irregular / stale LMP
            'note': str,                      # human-readable summary
          }
        Returns None when status is None / 'not_applicable' or sex isn't F.

        Stale-LMP guard: cycle_day is a modulo of days-since-LMP, so a
        months-old LMP silently wraps into a plausible-looking cycle day.
        When the LMP is more than two cycle lengths old, confidence drops to
        'low' and the note says why — phase-keyed behaviour downstream must
        gate on confidence == 'high', so a stale date softens copy instead of
        confidently mis-phasing the client.

        NOTE: pregnancy_status is NOT consulted here — callers applying phase
        logic must check Client.pregnancy_status / lactation_started first.
        """
        if (self.sex or "").upper() not in ("F", "FEMALE"):
            return None
        status = (self.cycle_status or "").strip().lower()
        if not status or status == "not_applicable":
            return None

        cycle_len = int(self.cycle_length_days or 28)
        regularity = self.cycle_regularity or "regular"

        if status == "postmenopausal":
            return {
                "status": "postmenopausal",
                "phase": "postmenopausal",
                "cycle_day": None,
                "cycle_length": cycle_len,
                "days_until_next_period": None,
                "days_since_lmp": None,
                "regularity": None,
                "confidence": "high",
                "note": "Post-menopause — stable protocol (phytoestrogens, blood sugar, strength training, gut for oestrogen recycling).",
            }

        if not self.last_menstrual_period:
            # Status set but LMP missing — flag as low-confidence.
            return {
                "status": status,
                "phase": None,
                "cycle_day": None,
                "cycle_length": cycle_len,
                "days_until_next_period": None,
                "days_since_lmp": None,
                "regularity": regularity,
                "confidence": "low",
                "note": "Cycle status known but no LMP date captured — ask coach to update.",
            }

        from datetime import date as _date
        today = on_date or _date.today()
        days_since_lmp = (today - self.last_menstrual_period).days
        if days_since_lmp < 0:
            return None  # LMP is in the future (data error)

        cycle_day = (days_since_lmp % cycle_len) + 1   # 1-based
        days_until_next = cycle_len - cycle_day + 1
        stale_lmp = days_since_lmp > cycle_len * 2

        # Phase windows (28-day cycle by default; scale linearly for other lengths)
        # using fractional thresholds so a 32-day cycle still maps cleanly.
        f = cycle_day / cycle_len
        if cycle_day <= 5:
            phase = "menstrual"
        elif f <= 0.45:
            phase = "follicular"
        elif f <= 0.55:
            phase = "ovulatory"
        elif f <= 0.78:
            phase = "early_luteal"
        else:
            phase = "late_luteal"

        confidence = (
            "low"
            if status == "perimenopausal" or regularity != "regular" or stale_lmp
            else "high"
        )

        phase_notes = {
            "menstrual": "Iron-rich foods (red meat / lentils / dates / blackstrap molasses), gentle movement, magnesium glycinate at night, more rest.",
            "follicular": "Lighter fresher meals, protein for steady energy, HIIT and strength training fine, fermented foods welcome.",
            "ovulatory": "Anti-inflammatory bias (curcumin, leafy greens), high-intensity training fine, light + bright meals, cruciferous veg for E2 clearance.",
            "early_luteal": "Complex carbs return (sweet potato, ragi), B6 + magnesium for PMS prevention, moderate movement.",
            "late_luteal": "Blood-sugar stability paramount — protein every meal, no fasting, restorative movement only (yoga, walks), reduce refined carbs.",
        }

        note = phase_notes.get(phase, "")
        if stale_lmp:
            note = (
                f"LMP is {days_since_lmp} days old (> 2 cycles) — phase is an "
                f"extrapolation. Refresh the period start date before leaning "
                f"on phase guidance. " + note
            )

        return {
            "status": status,
            "phase": phase,
            "cycle_day": cycle_day,
            "cycle_length": cycle_len,
            "days_until_next_period": days_until_next,
            "days_since_lmp": days_since_lmp,
            "regularity": regularity,
            "confidence": confidence,
            "note": note,
        }

    def estimated_age(self) -> Optional[int]:
        """Best-effort age: exact from DOB if available, midpoint of age_band otherwise."""
        exact = self.exact_age()
        if exact is not None:
            return exact
        try:
            parts = self.age_band.replace("–", "-").split("-")
            if len(parts) == 2:
                lo, hi = int(parts[0]), int(parts[1])
                return (lo + hi) // 2
            return int(self.age_band)
        except Exception:
            return None

    def age_display(self) -> str:
        """Human-readable age string for display."""
        if self.date_of_birth:
            age = self.exact_age()
            return f"{self.date_of_birth.isoformat()} (age {age})" if age is not None else str(self.date_of_birth)
        return self.age_band or "—"

    @field_validator("client_id")
    @classmethod
    def _id_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"client_id must be lowercase alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"client_id has malformed hyphens: {v!r}")
        return v


# ---------------------------------------------------------------------------
# Plan sub-models
# ---------------------------------------------------------------------------


class HypothesizedDriver(BaseModel):
    """Coach's hypothesis: this mechanism is likely driving this client's picture."""
    model_config = ConfigDict(extra="forbid")
    mechanism: str                       # mechanism slug
    reasoning: str                       # why this is in play for this client
    # v0.72: free-text phrases citing the intake observations that justified
    # this hypothesis. Populated by the suggester / rework AI when intake
    # data drove the inference. Coach can edit / remove freely. See
    # IntakeInsights for the upstream summary the AI references.
    intake_evidence: list[str] = Field(default_factory=list)


class PrescribedExercise(BaseModel):
    """One catalogue exercise as prescribed to ONE client, at ONE level.

    The catalogue entry owns the movement — its steps, its cautions, its whole
    A-to-D ladder. This owns only what is true of this client today: which rung
    they are on, and anything the coach wants said about it for them alone.

    `level` is a label from the entry's own `levels` list ("A".."D", "1".."3"),
    not an index — the source's labels are what the coach and the client both
    see, and an index silently points at the wrong rung the moment a level is
    inserted. None means the entry has no ladder (a mobility drill, or a pacing
    entry, which is forbidden from having levels at all).
    """
    model_config = ConfigDict(extra="forbid")

    exercise: str                        # Exercise slug — must resolve in the catalogue
    level: Optional[str] = None          # label from Exercise.levels[].level
    note: str = ""                       # coach's per-client modification
    # How often THIS exercise is done, when it differs from the session's own
    # cadence. Empty means "same as the session", which is the common case.
    #
    # WHY THIS FIELD EXISTS. A session is not one rhythm. The Otago strength work
    # is three days a week — the days between are when tendon actually rebuilds —
    # while the walk inside the same session is daily. Without somewhere to put
    # that, the schedule ends up written as English inside `note` ("3 days a
    # week"), where nothing validates it, nothing counts it, and the app cannot
    # tell the client which day is which. That is exactly what happened on the
    # first real session authored here, within an hour of the feature existing.
    #
    # Free text on purpose, like PracticeItem.cadence, which it mirrors: real
    # cadences are "daily", "3x/week", "on the strength days", "every other day".
    # An enum would be wrong before there is a season of real ones to look at.
    cadence: str = ""


class PracticeItem(BaseModel):
    """Freeform lifestyle practice (sunlight, breathwork, walks, screen-cutoff)."""
    model_config = ConfigDict(extra="forbid")
    name: str                            # freeform — promote to Practice entity later if dup
    cadence: str                         # daily | nightly | weekly | mid-morning | etc.
    details: str = ""
    # What the CLIENT reads, in the coach's own words. When empty the app falls
    # back to scrubbing `details` — which works, but is a guess: it picks the
    # first sentence that survives clientification, and a rationale that opens
    # with a lab readout or a safety caveat gets mined for whatever reads most
    # like prose. That is the wrong text to hand someone who asked "what is
    # this actually doing for me?".
    #
    # Set it and it wins outright. Write it for the person, not the chart: no
    # marker values, no drug names, no promises, no diagnosis — what it is for,
    # in a sentence or two they would recognise as being about them.
    client_note: str = ""
    intake_evidence: list[str] = Field(default_factory=list)  # v0.72 — see HypothesizedDriver
    # Optional link to a catalogue somatic_practice. When set, the client app
    # resolves the practice BY SLUG and renders its real timed steps, instead of
    # pattern-matching the free-text name (which silently degrades a specific
    # practice into a generic one — a gastrocolic-rhythm prescription rendering
    # as a plain 4-in/6-out breathing session, losing the hand pressure that IS
    # the practice). Leave None for ordinary freeform practices.
    somatic_practice: Optional[str] = None
    # How the client app treats this practice. None = decided automatically
    # from the wording (fm-database-web/src/lib/fmdb/practice-kind.ts):
    #   "daily"     — a tick on Today, counted in the day's ring
    #   "weekly"    — N times a week; offered on its days, never counted against
    #                 a day it was not due
    #   "as_needed" — a tool for a moment (EFT, a reset); lives in Practices
    #   "guideline" — a standing rule ("one coffee, before noon"). Shown as
    #                 guidance, asked about in the weekly check-in, never ticked.
    # Set it only to correct the automatic call.
    app_kind: Optional[Literal["daily", "weekly", "as_needed", "guideline"]] = None
    # Which layer of the plan this practice belongs to. 1 (or None) is the
    # foundation the client starts with; higher numbers open later in the plan,
    # roughly every three weeks. The plan stays whole either way — this only
    # controls WHEN a practice appears in the client app.
    #
    # WHY: a plan with fourteen practices, seven of them needing a stopped
    # moment in the day, arrived all at once on day one. Nobody has seven spare
    # stopped moments; a client does one and feels behind on six. Staging keeps
    # the whole protocol and makes it survivable.
    #
    # None means phase 1, so every plan written before this existed behaves
    # exactly as it did. Coach sets it in the plan editor; the seeding is only
    # a suggestion. See fm-database-web/src/lib/fmdb/practice-phasing.ts.
    phase: Optional[int] = None
    # Which of THIS plan's drivers or topics this practice is here to work on —
    # mechanism slugs from hypothesized_drivers, or topic slugs from
    # primary/contributing_topics. Free-text practices are deliberately not
    # catalogue entities, so without this there is nothing joining "Abhyanga —
    # warm sesame oil self-massage" to `hpa-axis-dysregulation`, and staging has
    # to fall back to the order the coach happened to type them in.
    #
    # Drives WHICH practices make the plan's first phase: the foundation should
    # be the ones serving the top-ranked driver, not the ones written first.
    # On Hariharan's plan the gastrocolic-rhythm practice serves driver 4 of 4
    # (altered-gi-motility) while the HPA-axis cluster serves driver 1 — an
    # ordering nothing in the plan could previously see.
    #
    # Empty means untagged, which is safe: staging falls back to coach order,
    # exactly as it behaved before this field existed.
    addresses: list[str] = Field(default_factory=list)
    # When non-empty, THIS PRACTICE ROW IS AN EXERCISE SESSION: an ordered list
    # of catalogue exercises done together, in this order, at this cadence.
    #
    # WHY A SESSION AND NOT ONE ROW PER EXERCISE. Otago is a programme, not
    # eight independent habits — a warm-up, then balance work, then strength,
    # three times a week. Split across eight practice rows it stops being one
    # thing the client sits down to do. Worse, `practice-load.ts` counts rows:
    # the roster median is 7 practices and 2 dedicated moments, so eight
    # exercise rows would read as eight more stopped moments and flag every
    # exercise client as overloaded — when it is one slot, three times a week.
    # As a session it costs exactly what it costs: one dedicated moment.
    #
    # Order is the coach's, and it is clinical: a warm-up placed after the
    # strength work is not the same prescription. Nothing sorts this list.
    #
    # Empty on every practice written before this existed, so they all behave
    # exactly as they did.
    exercises: list[PrescribedExercise] = Field(default_factory=list)


class CustomRemedy(BaseModel):
    """A bespoke kitchen remedy authored for ONE client (not a catalogue slug):
    a digestive churan blended for their symptoms, a vegetable juice, a tea, an
    infused water, etc. Rendered in the letter's 'Drinks & digestives' section
    when present. Standard catalogue remedies still go in home_remedies (slugs)."""
    model_config = ConfigDict(extra="forbid")
    name: str
    kind: str = ""            # churan | tea | juice | infused_water | decoction | other
    ingredients: str = ""     # kitchen-spice ingredients + rough quantities
    preparation: str = ""     # how to make it
    timing: str = ""          # when / how often to take
    reason: str = ""          # coach rationale (why this, for this client)


class EatingOutSituation(BaseModel):
    """One place a client eats away from home, and what to do there.

    Every string is CLIENT-FACING and printed verbatim in the app, so each
    line is written for THIS client: it never names a food on their leave-out
    list as a thing to choose, and never a food outside their diet.
    """
    model_config = ConfigDict(extra="forbid")
    where: str                                   # the card's heading: "At a restaurant"
    # Words a client might type for it ("italian", "pasta", "pizza"). The app
    # already knows the common ones (restaurant, hotel, buffet, airport,
    # wedding, party, ordering in); list only what is particular to this card.
    keywords: list[str] = Field(default_factory=list)
    choose: list[str] = Field(default_factory=list)   # "Dal, sabzi, and rice or jowar roti"
    skip: list[str] = Field(default_factory=list)     # "Naan, paneer and cream gravies"
    note: str = ""                                    # one optional closing line


class EatingOutGuide(BaseModel):
    """What this client does when they eat away from home.

    Written WITH the plan (write-plan step 4c), for the whole plan or for one
    section of it — a 5R protocol's Remove weeks call for a different guide
    from its Repair weeks. The app's ask box answers "I'm at a restaurant,
    what do I order" from this, at once and at no cost, so nobody waits a day
    for the coach before a meal. plan-check refuses a plan without one.

    Leave from_week and to_week unset for a guide that covers the whole plan.
    With several guides, the app shows the one whose weeks hold the client's
    current plan week, and falls back to a whole-plan guide.
    """
    model_config = ConfigDict(extra="forbid")
    label: str = ""                              # "Remove phase" — "" for the whole plan
    from_week: Optional[int] = None              # plan week, 1-based, inclusive
    to_week: Optional[int] = None
    rules: list[str] = Field(default_factory=list)    # hold anywhere: "Vegetables first"
    situations: list[EatingOutSituation] = Field(default_factory=list)
    # What to do about a food the plan does not mention, when the client has
    # to decide now: "If it is not on your list, choose the plainest cooked
    # dish on the menu and tell me afterwards." Client-facing.
    not_on_list: str = ""


class NutritionPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pattern: str = ""                    # short label like "gentle anti-inflammatory"
    add: list[str] = Field(default_factory=list)             # freeform foods to add
    reduce: list[str] = Field(default_factory=list)          # freeform foods to reduce
    meal_timing: str = ""
    cooking_adjustments: list[str] = Field(default_factory=list)  # CookingAdjustment slugs
    home_remedies: list[str] = Field(default_factory=list)        # HomeRemedy slugs
    # Per-client handling for an assigned remedy, keyed by its slug. The
    # catalogue record is shared across every client, so anything true of THIS
    # client only lives here: "serve warm with cardamom and a little ghee to
    # counter its dry-light quality" (Vata-vikruti), "add 1/4 tsp ashwagandha
    # from week 5". Rendered on the client's remedy card beneath the catalogue
    # preparation.
    #
    # This field exists because that detail used to be written as a SEPARATE
    # freeform lifestyle_practice, which prescribed the same drink twice and
    # buried the app's swap-option framing (cl-005, 2026-07). Keys may name a
    # slug from home_remedies OR from ayurveda.remedies — one map serves both,
    # since the app unions those lists anyway.
    home_remedy_notes: dict[str, str] = Field(default_factory=dict)
    custom_remedies: list[CustomRemedy] = Field(default_factory=list)  # bespoke per-client
    # Coach-pinned recipes for THIS client's plan (slugs from data/_recipes/).
    # The meal-plan letter surfaces these FIRST as "coach-selected", then fills
    # with the dosha/season/diet-matched library — and the AI stays FREE to
    # compose other dishes too. The recipe library is a preferred palette, never
    # a restriction. Default empty so existing plans load unchanged.
    recipes: list[str] = Field(default_factory=list)              # Recipe slugs (data/_recipes/)


class AyurvedaSection(BaseModel):
    """Optional Ayurvedic layer on a Plan. Present only when the client has
    ayurveda_enabled=True AND the coach/AI has authored it (Plan.ayurveda is
    None otherwise — section never renders).

    The client's constitution (prakruti) lives on the Client; this holds the
    per-plan, changeable parts — the current imbalance (vikruti), the balancing
    focus, dosha-aware diet, daily routine (dinacharya), and the remedies
    chosen for THIS phase. Recomputed each plan/recheck.

    Scope: lifestyle-coaching only. No bhasmas (metal/mineral ash), no
    panchakarma (vaman / virechan / basti / rakta moksha), no gem/metal/colour
    therapy — those need a qualified vaidya and were deliberately excluded from
    the catalogue ingest (see the Lad source YAMLs' scope notes).
    """
    model_config = ConfigDict(extra="forbid")

    current_imbalance: str = ""       # vikruti — "Pitta-aggravated, mild ama"
    balancing_focus: str = ""         # client-facing one-liner — "Cool Pitta, kindle steady agni"
    dietary_guidance: str = ""        # six-tastes / qualities bias, freeform prose
    dinacharya: list[PracticeItem] = Field(default_factory=list)       # daily routine; reuse PracticeItem
    remedies: list[str] = Field(default_factory=list)                  # HomeRemedy slugs — checker dosha-matches these
    custom_remedies: list[CustomRemedy] = Field(default_factory=list)  # bespoke per-client; reuse CustomRemedy
    seasonal_note: str = ""           # ritucharya — seasonal adjustment for now
    coach_notes: str = ""             # private working notes — NOT client-facing


class TissueSaltItem(BaseModel):
    """One Schüssler / biochemic tissue-salt recommendation on a plan.

    salt_slug references a TissueSalt catalogue entry — a core cell salt
    (e.g. 'mag-phos') or an India Bio-Combination (e.g. 'bio-combination-15').
    """
    model_config = ConfigDict(extra="forbid")
    salt_slug: str                    # TissueSalt catalogue slug
    reason: str = ""                  # why this salt for this client (coach / AI rationale)
    typical_use: str = ""             # dosing note; falls back to the catalogue's typical_use when blank
    intake_evidence: list[str] = Field(default_factory=list)  # intake observations that drove this pick


class TissueSaltsSection(BaseModel):
    """Optional Schüssler / biochemic tissue-salt layer on a Plan. Present only
    when the client has 'schussler_salts' in plan_modules AND the coach/AI has
    authored it (Plan.tissue_salts is None otherwise — section never renders).

    Gentle adjunct only: every referenced salt is evidence_tier fm_specific_thin
    in the catalogue and framed as an optional support, never a prescription.
    The suggester only ever proposes salts that exist in the tissue_salt
    catalogue (subgraph-bound) so letters can't invent one.
    """
    model_config = ConfigDict(extra="forbid")
    overview: str = ""                # client-facing intro / framing one-liner
    salts: list[TissueSaltItem] = Field(default_factory=list)
    coach_notes: str = ""             # private working notes — NOT client-facing


class CoachRecommendation(BaseModel):
    """A free-form, off-catalogue product / remedy tip the coach wants the
    client to see in the app — e.g. 'Aquaphor for dry lips'. NOT a supplement
    (no dosing schedule) and NOT catalogue-bound; just a quick personal pick
    with an optional buy link. Surfaced in the client app's tips section."""
    model_config = ConfigDict(extra="forbid")
    title: str                        # the product / remedy ("Aquaphor")
    for_what: str = ""                # what it's for ("dry, cracked lips")
    note: str = ""                    # how to use / why ("dab on at bedtime")
    buy_url: str = ""                 # optional purchase link


class EducationModule(BaseModel):
    """A topic / mechanism / claim the coach plans to teach this client."""
    model_config = ConfigDict(extra="forbid")
    target_kind: str                     # "topic" | "mechanism" | "claim"
    target_slug: str
    client_facing_summary: str = ""      # what the coach will actually say


class SupplementItem(BaseModel):
    """A specific supplement entry in the plan."""
    model_config = ConfigDict(extra="forbid")
    supplement_slug: str
    form: str = ""
    dose: str = ""                       # freeform — "200-400 mg" or "1 tsp"
    timing: str = ""
    take_with_food: str = ""
    duration_weeks: Optional[int] = None
    # Protocol week this supplement is introduced (1-indexed). Default 1 =
    # starts immediately. Phased protocols (5R: Remove→Replace→Reinoculate
    # →Repair) introduce supplements at later weeks — e.g. probiotics at
    # week 3, L-glutamine at week 5. The client-facing shopping list shows
    # ALL supplements at once (so she orders in one trip) but badges each
    # with its start week; the daily schedule tags each row "from Week N".
    # A supplement is active from start_week through start_week +
    # duration_weeks. Backward-compatible: every existing plan reads as
    # start_week 1.
    start_week: int = 1
    titration: str = ""
    coach_rationale: str = ""            # why for this client
    # How long this is safe to continue, and what governs that — coach-facing.
    # Especially load-bearing on a MAINTENANCE plan, where supplements run
    # long-term and "when do we stop / recheck this?" must be explicit. Two
    # shapes, per the item:
    #   lab-gated     — "Continue until ferritin ~50-70, then step to dietary;
    #                    recheck at the 6-monthly labs."
    #   timeframe     — "Foundational — safe long-term; reconfirm the dose at
    #                    each 6-monthly review."
    # Empty is allowed (backward-compatible); the maintenance generator is told
    # to populate it for every supplement it keeps.
    review_basis: str = ""

    # What the CLIENT reads, in the coach's own words. When empty the app falls
    # back to scrubbing `coach_rationale` — which works, but is a guess: it picks the
    # first sentence that survives clientification, and a rationale that opens
    # with a lab readout or a safety caveat gets mined for whatever reads most
    # like prose. That is the wrong text to hand someone who asked "what is
    # this actually doing for me?".
    #
    # Set it and it wins outright. Write it for the person, not the chart: no
    # marker values, no drug names, no promises, no diagnosis — what it is for,
    # in a sentence or two they would recognise as being about them.
    client_note: str = ""
    # She already has it, so show no order button. Without this the matcher links
    # whatever covers the slug: Shweta's Becosules resolved to a different B-vitamin
    # product she should not buy.
    no_buy_link: bool = False
    intake_evidence: list[str] = Field(default_factory=list)  # v0.72 — see HypothesizedDriver
    # Per-supplement display + buy-link overrides (2026-05-19). When the
    # supplement_slug points at a brand (vitaone-omega-3) but the actual
    # product the client should buy is different (e.g. Dhanishta needs
    # algae-derived omega-3, not VitaOne fish oil), coach sets these on
    # the plan entry to override the brand name + buy URL in the
    # supplement schedule + shopping list. Falls back to catalogue
    # lookup when null. See render-client-letter.py:
    #   _build_supplement_schedule_html (display_name)
    #   _build_complete_shopping_list_html (buy_link)
    display_name: Optional[str] = None
    buy_link: Optional[str] = None


class LabOrderItem(BaseModel):
    """A lab test the coach is asking the client to obtain through their clinician.

    `test` is freeform for v1 — will become a slug when the LabTest entity
    type is built (per CLAUDE.md roadmap).

    `kind` distinguishes:
      - "new"    — coach hasn't seen this on a prior report; order it fresh.
      - "repeat" — already on file; this is a follow-up re-check at
                   `due_in_weeks` weeks from the session date.
    The AI synthesis surfaces this distinction so the Plan tab doesn't
    show 15 "new orders" that are really 3 new + 12 re-checks of existing
    labs."""
    model_config = ConfigDict(extra="forbid")
    test: str
    reason: str = ""
    kind: Optional[str] = None  # "new" | "repeat"
    due_in_weeks: Optional[int] = None
    intake_evidence: list[str] = Field(default_factory=list)  # v0.72 — see HypothesizedDriver


class ReferralItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    to: str                              # role/specialty (e.g. "menopause-certified clinician")
    reason: str
    urgency: ReferralUrgency = ReferralUrgency.routine


class TrackingHabit(BaseModel):
    """Something the client tracks daily/weekly/etc. Freeform in v1."""
    model_config = ConfigDict(extra="forbid")
    name: str
    cadence: str


class Tracking(BaseModel):
    model_config = ConfigDict(extra="forbid")
    habits: list[TrackingHabit] = Field(default_factory=list)
    symptoms_to_monitor: list[str] = Field(default_factory=list)   # symptom slugs
    recheck_questions: list[str] = Field(default_factory=list)


class CatalogueSnapshot(BaseModel):
    """Pin the catalogue version this plan was authored against."""
    model_config = ConfigDict(extra="forbid")
    git_sha: Optional[str] = None        # set if available; nullable so dev plans don't fail
    snapshot_date: date


class StatusEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    state: PlanStatus
    by: str
    at: datetime
    reason: str = ""


# ---------------------------------------------------------------------------
# Plan
# ---------------------------------------------------------------------------


class UploadedFileRef(BaseModel):
    """A pointer to a file that was uploaded during a session.
    The file itself lives at ~/fm-plans/clients/<client_id>/files/<filename>.
    """
    model_config = ConfigDict(extra="forbid")
    filename: str
    kind: str                   # "lab_report" | "food_journal" | "photo" | "other"
    uploaded_at: datetime
    notes: str = ""


class ChatTurn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str                   # "user" | "assistant"
    content: str
    at: Optional[datetime] = None


class Session(BaseModel):
    """A single coach-client touchpoint. Captures the inputs (symptoms,
    topics, files, measurements) and the AI output (analysis + chat) at
    a moment in time. Sessions are append-only — once saved, never edited.

    Stored at ~/fm-plans/clients/<client_id>/sessions/<session_id>.yaml
    """
    # Older session YAMLs (intake-form sessions written before this model
    # tightened) carry top-level `version` / `updated_at` / `updated_by`
    # fields. Switch to `ignore` so loads stay silent instead of spewing
    # ValidationWarnings on every assess run.
    model_config = ConfigDict(extra="ignore")

    session_id: str             # e.g. "cl-001-2026-04-29-001"
    client_id: str
    date: date
    created_at: datetime

    # Inputs
    selected_symptoms: list[str] = Field(default_factory=list)
    selected_topics: list[str] = Field(default_factory=list)
    presenting_complaints: str = ""           # free-text intake / what client said today
    uploaded_files: list[UploadedFileRef] = Field(default_factory=list)
    measurements_snapshot: Optional["Measurements"] = None     # bio AT session time

    # AI output (if Analyze was run)
    ai_analysis: dict = Field(default_factory=dict)            # full synthesize() output
    chat_log: list[ChatTurn] = Field(default_factory=list)
    api_usage: dict = Field(default_factory=dict)              # tokens, cost

    # Outcome
    generated_plan_slug: Optional[str] = None
    coach_notes: str = ""
    five_pillars: Optional[FivePillarsAssessment] = None
    mrs: Optional[MenopauseRatingScale] = None
    next_session_planned: Optional[date] = None

    # External reports the coach asked the client to bring back. Late-arriving
    # reports (genetics, GI-MAP, DUTCH, blood panels) get linked back to this
    # session via FunctionalTestRecord.linked_session_id and
    # HealthSnapshot.linked_session_id so the session view shows everything
    # ordered together.
    # Common values: blood_panel_basic | blood_panel_advanced | thyroid_full |
    #                gi_map | dutch_complete | genetics | food_sensitivity | other
    expected_reports: list[str] = Field(default_factory=list)

    # Lab markers the coach selected at this session (discovery / check-in) for
    # the client to get tested. Structured so the lab requisition reads a clean
    # list instead of re-parsing the "[Requested labs: …]" block out of
    # coach_notes — that free-text round-trip shattered names with internal
    # commas (e.g. "Morning Cortisol (8am, fasting)" → two broken entries).
    # Older sessions predating this field carry the list only in coach_notes;
    # readers fall back to a parenthesis-aware parse for those.
    requested_labs: list[str] = Field(default_factory=list)

    @field_validator("session_id")
    @classmethod
    def _id_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"session_id must be lowercase alphanumeric with hyphens, got {v!r}")
        return v


class ClientFitItem(BaseModel):
    """The record that one item of a plan was tested against THIS client.

    A protocol is a template. Shweta (cl-906, Nov 2026) was given digestive
    enzymes because the 5R "Replace" step lists them: nothing in her record
    showed she lacked enzymes, she has daily reflux, and she is allergic to
    mushrooms and yeast while the capsule is mould-fermented. Each item now
    has to answer both questions below before a plan can leave draft, whoever
    authored it (template, AI draft, chat, rework). See fmdb/plan/client_fit.py.
    """
    model_config = ConfigDict(extra="forbid")
    # A supplement slug from supplement_protocol, or an attached protocol's
    # slug for the protocol taken as a whole (its foods, phases and cautions).
    item: str
    decision: Literal["keep", "change", "drop"] = "keep"
    # What in THIS client's record says she needs it. "The protocol lists it"
    # is exactly the answer this field exists to refuse.
    client_evidence: str = ""
    # What in her record could make it go wrong, and what was done about it.
    risk_check: str = ""


class MaintenanceException(BaseModel):
    """The coach's recorded decision to let ONE maintenance plan go past the
    light-touch rules (more than three supplements, or one the programme plan
    did not carry). Without it those are CRITICAL in plan-check and a FAIL in
    launch-check; with it they are a WARNING / LOOK naming this reason, so the
    exception is visible to every later reader instead of silently allowed.
    Added 10 Dec 2026 for cl-022 (new supplements after her 10 Dec retest)."""
    model_config = ConfigDict(extra="forbid")

    reason: str                           # why this client, in the coach's terms
    approved_by: str = ""                 # who decided (the coach)
    approved_on: Optional[date] = None


class Plan(BaseModel):
    """A specific client's plan, assembled from catalogue entities + client context."""
    model_config = ConfigDict(extra="forbid")

    slug: str                            # plan id, e.g. "cl-12345-2026-04-29-peri-foundations"
    schema_version: int = 1
    client_id: str                       # references Client.client_id
    # True when this plan IS a maintenance plan (the lighter post-graduation
    # framework), not a full active protocol. Set by the maintenance generator.
    # The app renders the lighter framing off the client's maintenance mode, but
    # this marker is what distinguishes "a maintenance plan" from "a full plan a
    # maintenance client happens to be on" — the dashboard guard flags the latter.
    is_maintenance: bool = False
    # Set only when the coach decides this maintenance plan may break the
    # light-touch supplement rules (see MaintenanceException). Never carried to
    # a successor: each plan's exception is its own decision.
    maintenance_exception: Optional[MaintenanceException] = None

    # plan period
    plan_period_start: date
    plan_period_weeks: int
    plan_period_recheck_date: date

    # ── Effective start dates (delivery-to-adoption lag) ──────────────────
    # Coaches send the plan; clients don't start immediately. Empirically:
    # meal plan starts ~3 days after delivery, supplements ~1 week (they
    # have to order them, receive them, then build the habit).
    # Coach sets these when the client tells her, otherwise the
    # `effective_*_start()` helpers below fall back to plan_period_start +
    # the default delay. Recheck date should be computed off the effective
    # meal-plan start, not the plan_period_start, so the 12-week window
    # actually covers 12 weeks of doing-the-thing.
    meal_plan_started_on: Optional[date] = None
    supplements_started_on: Optional[date] = None

    # ── Client-facing start-date confirmation (tokenised public link) ──────
    # Coach clicks "Get client confirm link" on the plan editor → generates a
    # tokenised /start/<token> URL that the client opens to confirm or change
    # their meal_plan_started_on. See start-date-action.py shim + the
    # /start/[token] route. Same pattern as Client.intake_token but lives
    # on the Plan because the confirmation is per-plan.
    start_confirmation_token: Optional[str] = None
    start_confirmation_expires_at: Optional[datetime] = None
    start_confirmation_used_at: Optional[datetime] = None

    # ── Public letter link (tokenised /letter/<token> URL) ────────────────
    # Minted by the letter-generation flow so the client can open the
    # phone-friendly consolidated letter without auth. Written by the
    # Next.js letter pipeline; declared here so plan-check (which loads
    # plans through this Pydantic model with extra="forbid") doesn't choke.
    letter_token: Optional[str] = None
    letter_token_created_at: Optional[datetime] = None
    # 7-char public short code for the letter link (/l/<code> → /letter/<token>),
    # written by the Next.js letter-token Server Action. Declared here so
    # plan-check + the Python letter pipeline (extra="forbid") don't choke.
    letter_short_code: Optional[str] = None
    # Coach-authored note shown to the client as a "Plan updated" banner in the
    # companion app when the plan slug changes. E.g. "Added melatonin; adjusted
    # protein timing based on your feedback." Cleared at the next publish.
    client_update_note: Optional[str] = None

    # ── Structured app content (Option A, 2026-06-12) ─────────────────────
    # THE source of truth for the client app's menu. Letters used to be
    # parsed for week tables; that made a derived artifact a source of
    # truth and forced coach edits into an overrides patch-layer. Now:
    #   app_menu = {
    #     "is_sample": bool,                # hybrid plans: one example week
    #     "weeks": [{"week": N, "day_dates": [str|None]*7,
    #                "days": [{"slots": [{"slot": str, "dish": str}]}]*7}],
    #     "synced_from": str,               # provenance: letter file / manual
    #     "synced_at": iso,
    #   }
    # Written by the Next.js loader's one-time self-migration (parsed from
    # the issued letters), refreshed automatically when a new meal letter
    # is SENT, and edited directly by the coach's app-preview meal grid.
    # Plain dict (not sub-models) — the TS side owns the shape.
    app_menu: Optional[dict] = None
    # Live-amendment log for published plans. Published plans stay the
    # immutable BASELINE for audit; post-publish coach edits (meal swaps,
    # remedy changes, dose tweaks) append one entry here:
    #   {"at": iso, "by": str, "field": str, "summary": str}
    # so "what changed since publish" is always answerable.
    amendments: list[dict] = Field(default_factory=list)
    # Next week's AUTO-DRAFTED menu awaiting coach review (weekly cadence,
    # 2026-06-12). Written by scripts/generate-week-menu.py (cron or
    # coach-triggered); the coach reviews it in the Plan-tab studio and
    # Approve merges it into app_menu (+ client_update_note from
    # change_note). Shape:
    #   {"week": N, "days": [...same as app_menu...], "change_note": str,
    #    "generated_at": iso, "inputs_summary": str}
    app_menu_pending: Optional[dict] = None
    # "Principle plan" flag: True = an eating-framework-only plan that is
    # EXCLUDED from automatic weekly-menu drafting (no app_menu_pending is
    # generated for it). Set by the coach via a plan amendment. Declared here
    # so plan-check (extra="forbid") + the Python pipeline don't choke on plans
    # the Next.js side wrote it onto.
    no_weekly_menu: bool = False
    # ISO timestamp (JS-written, e.g. '2026-07-01T08:44:45.064Z') stamped by the
    # Next.js app whenever client-facing plan content changes (menu edits, remedy
    # swaps) so the companion app can surface a "recently updated" signal without
    # diffing. String (not datetime) to round-trip the raw JS value untouched.
    # Declared so plan-check (extra="forbid") doesn't choke.
    app_content_updated_at: Optional[str] = None

    # ── Plan end-game content (graduation → maintenance) ───────────────────
    # Generated once at graduation; rendered by the client app in MAINTENANCE
    # (and teased in LIBRARY). Plain dicts — the TS/Python generators own the
    # shape. See docs/PLAN_END_GAME_SPEC.md + PLAN_END_GAME_BUILD_CHECKLIST.md.
    #
    # back_on_track_plan: the self-serve "flare reset" card built from the
    #   client's own tolerated foods/remedies. Client-safe scrubbed (no drug
    #   brands / labs / "titrate"); carries mandatory red-flag triggers.
    #     {"generated_at": iso, "reset_days": int, "foods": [...],
    #      "remedies": [...], "dos": [...], "donts": [...],
    #      "off_ramp": str, "red_flags": [...]}
    # monthly_cards: cached monthly do's & don'ts, keyed "YYYY-MM" so the same
    #   month never regenerates.
    #     {"2026-07": {"generated_at": iso, "dos": [...], "donts": [...],
    #                  "season": str, "source": "haiku" | "fallback"}}
    # NOTE: Plan is extra="forbid" — never write a plan carrying these to disk
    # until the field is deployed to Fly too (Mutagen syncs ~/fm-plans → Fly;
    # an older Fly build would reject the plan on load). First write is P3.
    back_on_track_plan: Optional[dict] = None
    monthly_cards: Optional[dict] = None

    # ---- assessment (coach) ----
    primary_topics: list[str] = Field(default_factory=list)         # topic slugs
    contributing_topics: list[str] = Field(default_factory=list)    # topic slugs
    presenting_symptoms: list[str] = Field(default_factory=list)    # symptom slugs
    hypothesized_drivers: list[HypothesizedDriver] = Field(default_factory=list)

    # ---- coach-authored sections ----
    lifestyle_practices: list[PracticeItem] = Field(default_factory=list)
    nutrition: NutritionPlan = Field(default_factory=NutritionPlan)
    # Eating-out guide(s) for this client — see EatingOutGuide. Top level, NOT
    # under `nutrition`: the web plan editor writes the whole nutrition object
    # back from its form and would silently drop a field it does not render.
    eating_out: list[EatingOutGuide] = Field(default_factory=list)
    education: list[EducationModule] = Field(default_factory=list)

    # ---- Ayurveda layer (optional; gated by Client.ayurveda_enabled) ----
    # None = no Ayurveda section. Renders into consolidated + lifestyle_guide
    # letters when present AND the client has ayurveda_enabled=True. Constitution
    # (prakruti) is read from the Client; this carries the per-plan content.
    ayurveda: Optional[AyurvedaSection] = None

    # ---- Tissue-salt layer (optional; gated by 'schussler_salts' in Client.plan_modules) ----
    # None = no tissue-salt section. Renders into consolidated + lifestyle_guide
    # letters + the client app when present AND the client has 'schussler_salts'
    # in plan_modules. Salts reference the tissue_salt catalogue (subgraph-bound).
    tissue_salts: Optional[TissueSaltsSection] = None

    # ---- Coach's quick picks — free-form off-catalogue product/remedy tips
    # ("Aquaphor for dry lips"). Surfaced in the client app's tips section.
    # Default-empty so existing plans load unchanged. ----
    coach_recommendations: list[CoachRecommendation] = Field(default_factory=list)

    # ---- prescriptive (coach for now; AI sanity-check warns on confirm_with_clinician) ----
    supplement_protocol: list[SupplementItem] = Field(default_factory=list)
    lab_orders: list[LabOrderItem] = Field(default_factory=list)
    referrals: list[ReferralItem] = Field(default_factory=list)

    # ---- tracking ----
    tracking: Tracking = Field(default_factory=Tracking)

    # ---- attached resources (Resource slugs from ~/fm-resources/) ----
    # Surfaced in the client-facing render and intended to travel with the
    # plan as a handout bundle. Coach attaches via the 📎 Resources tab.
    attached_resources: list[str] = Field(default_factory=list)

    # ---- attached protocols (Protocol slugs from fm-database/data/protocols/) ----
    # The structured FM playbooks the coach committed to (5R / AIP / etc.)
    # picked from AI suggestions in /assess. Drives meal plan / supplement /
    # exercise / lifestyle letter generation — protocol's foods_to_emphasise,
    # foods_to_remove, supplements_typically_used, phases, and cautions are
    # injected into the letter prompts as binding constraints.
    attached_protocols: list[str] = Field(default_factory=list)
    # One row per item tested against this client. Never carried to a
    # successor: a new phase is tested afresh against who she is by then.
    client_fit: list[ClientFitItem] = Field(default_factory=list)

    # ---- provenance ----
    status: PlanStatus = PlanStatus.draft
    status_history: list[StatusEvent] = Field(default_factory=list)
    catalogue_snapshot: CatalogueSnapshot
    ai_sanity_check: dict = Field(default_factory=dict)    # filled by `plan check` command
    notes_for_coach: str = ""                              # private working notes
    # ── Outcome tracking (Phase 1) ─────────────────────────────────────────
    # Captured at plan publish time. Anchors "what was this client like
    # BEFORE this plan?" so downstream delta computation can attribute
    # changes (lab movements, symptom resolution, weight changes) to the
    # interventions in this plan rather than to free-floating "they just
    # got better".
    # Shape (free dict — Pydantic doesn't enforce the inner schema; the
    # capture function in transitions.py emits a stable structure):
    #   {
    #     "captured_at": "2026-05-16T..."  (ISO timestamp),
    #     "plan_period_start": "2026-05-16",
    #     "lab_markers": [{"marker_name", "value", "unit", "flag",
    #                       "reference_range"}, ...],
    #     "measurements": {"weight_kg", "height_cm", "waist_cm",
    #                       "blood_pressure_systolic", ...},
    #     "presenting_symptoms": ["fatigue", "brain-fog", ...],
    #     "active_conditions": ["hashimotos", "postmenopausal", ...],
    #     "five_pillars": {...}  (most recent if within 30d),
    #     "source_snapshot_date": "2026-04-30"  (the source
    #                       client.lab_markers_date used for labs),
    #   }
    # Empty dict for plans published before this field landed.
    baseline_snapshot: dict = Field(default_factory=dict)
    version: int = 1
    created_at: datetime
    updated_at: datetime
    updated_by: str
    supersedes: Optional[str] = None     # slug of plan this replaces (if any)

    # ── Defaults for the delivery-to-adoption lag ──────────────────────────
    # If the coach didn't capture the actual start date, the helpers below
    # fall back to plan_period_start + these defaults. Empirically observed
    # by Shivani 2026-05-14: clients take 2-3 days to start the meal plan
    # (need to grocery shop, prep) and ~1 week to start supplements (have
    # to be ordered, delivered, then habit-built).
    MEAL_PLAN_DEFAULT_DELAY_DAYS: int = 3
    SUPPLEMENTS_DEFAULT_DELAY_DAYS: int = 7
    # Travel extension (coach 2026-07-05) — mirrors plan-timing.ts. Genuine
    # travel/illness pauses the protocol clock instead of moving Day-1: paused
    # days are added to the recheck (capped) and excluded from the week counter.
    # Fully derived from client.weight_loss.week_overrides, never persisted.
    TRAVEL_EXTENSION_CAP_DAYS: int = 14
    WEIGHT_LOSS_REENTRY_BUFFER_DAYS: int = 6

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"plan slug must be lowercase alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"plan slug has malformed hyphens: {v!r}")
        return v

    def effective_meal_plan_start(self) -> date:
        """Date the client actually started (or is assumed to have started)
        the meal plan. Coach-asserted value wins; otherwise plan_period_start
        + MEAL_PLAN_DEFAULT_DELAY_DAYS."""
        if self.meal_plan_started_on:
            return self.meal_plan_started_on
        from datetime import timedelta
        return self.plan_period_start + timedelta(days=self.MEAL_PLAN_DEFAULT_DELAY_DAYS)

    def effective_supplements_start(self) -> date:
        """Date the client actually started supplements. Coach-asserted
        value wins; otherwise plan_period_start + SUPPLEMENTS_DEFAULT_DELAY_DAYS."""
        if self.supplements_started_on:
            return self.supplements_started_on
        from datetime import timedelta
        return self.plan_period_start + timedelta(days=self.SUPPLEMENTS_DEFAULT_DELAY_DAYS)

    def effective_recheck_date(
        self,
        overrides: "Optional[list]" = None,
        weight_loss_enabled: bool = False,
    ) -> date:
        """Computed recheck date based on EFFECTIVE meal-plan start, not the
        plan-period-start. This is what the dashboard, calendar, and coach
        nudges should use — the 12-week protocol window should give the
        client 12 weeks of actually doing the thing, not 12 weeks counting
        from the day the letter was emailed.

            effective_meal_plan_start + plan_period_weeks × 7

        ⚠ THE DEFAULTS ARE TRAVEL-BLIND, AND THAT IS THE TRAP. Call this with no
        arguments and you get start + weeks×7 — the date the plan WOULD have
        ended if the client never paused. For anyone who has travelled that is
        simply the wrong date, and nothing about the return value says so.

        This bit on 2026-08-20. cl-004 paused 15 days in Australia, so her real
        recheck is 18 Aug; a bare `effective_recheck_date()` said 4 Aug, which
        made her look 16 days past her window when she was 2 days into it. A
        "bug" was reported in the app's mode resolver on the strength of it.
        The resolver was right; the caller was travel-blind.

        So: if you are deciding ANYTHING about where a client stands — is the
        plan over, are they in review, should a nudge fire — pass `overrides`.
        Use the bare call only for display of the scheduled date.

        The app's own state resolution does NOT come through here at all: it
        uses effectiveRecheckDate() in plan-timing.ts, which reads the same
        overrides. Two implementations, one rule — keep them in lockstep.

        Note: the stored `plan_period_recheck_date` field stays as the
        originally-scheduled date (audit / legacy display); coach-facing
        UI should call this method to get the live one.

        `overrides` is the client's weight_loss.week_overrides list (dicts with
        date_from/date_to/mode/context); when supplied, genuine travel/illness
        windows push the recheck out (capped 14d). `weight_loss_enabled` adds a
        6-day post-travel weigh-in buffer. Mirrors effectiveRecheckDate() in
        plan-timing.ts.
        """
        from datetime import timedelta
        start = self.effective_meal_plan_start()
        base = start + timedelta(weeks=self.plan_period_weeks)
        ext = _travel_extension_days(overrides, start, base, self.TRAVEL_EXTENSION_CAP_DAYS)
        recheck = base + timedelta(days=ext)
        if weight_loss_enabled:
            ret = _latest_travel_return(overrides, start, recheck)
            if ret is not None:
                buffered = ret + timedelta(days=self.WEIGHT_LOSS_REENTRY_BUFFER_DAYS)
                if buffered > recheck:
                    recheck = buffered
        return recheck


# ── Travel-extension helpers (module-level; mirror plan-timing.ts) ───────────
# Kept OUT of the pydantic model body: leading-underscore data attrs become
# ModelPrivateAttr and `cls.CONST` on annotated fields returns FieldInfo, so
# class-attr helpers broke. Module scope sidesteps pydantic entirely.
_EXTENDING_CONTEXTS = frozenset({"travel", "illness"})
_EXTENDING_MODES = frozenset({"maintenance", "skip"})


def _parse_override_ymd(v):
    """Coerce a YAML date_from/date_to (str 'YYYY-MM-DD' or date) → date | None."""
    if v is None:
        return None
    if isinstance(v, date):
        return v
    try:
        return datetime.fromisoformat(str(v)[:10]).date()
    except Exception:
        return None


def _is_pausing_override(o) -> bool:
    """True when a week_overrides entry is a genuine travel/illness pause that
    should extend the plan. deeper_deficit / festival / plateau_break never do."""
    if not isinstance(o, dict) or o.get("cancelled"):
        return False
    if o.get("context") not in _EXTENDING_CONTEXTS:
        return False
    return (o.get("mode") or "maintenance") in _EXTENDING_MODES


def _travel_extension_days(overrides, win_start: date, win_end: date, cap: int) -> int:
    """Inclusive paused days from qualifying overrides overlapping
    [win_start, win_end], capped at `cap`."""
    if not overrides or win_end < win_start:
        return 0
    total = 0
    for o in overrides:
        if not _is_pausing_override(o):
            continue
        f = _parse_override_ymd(o.get("date_from"))
        t = _parse_override_ymd(o.get("date_to"))
        if f is None or t is None or t < f:
            continue
        s = max(f, win_start)
        e = min(t, win_end)
        if e >= s:
            total += (e - s).days + 1
    return min(total, cap)


def _latest_travel_return(overrides, win_start: date, win_end: date):
    """Latest date_to among qualifying overrides overlapping the window, or None."""
    if not overrides:
        return None
    latest = None
    for o in overrides:
        if not _is_pausing_override(o):
            continue
        f = _parse_override_ymd(o.get("date_from"))
        t = _parse_override_ymd(o.get("date_to"))
        if f is None or t is None or t < f:
            continue
        if min(t, win_end) < max(f, win_start):
            continue
        if latest is None or t > latest:
            latest = t
    return latest
