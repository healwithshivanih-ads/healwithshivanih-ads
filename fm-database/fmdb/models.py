import re
from datetime import date
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .enums import (
    CautionKind,
    CautionSeverity,
    CookingAdjustmentCategory,
    DepletionSeverity,
    Dosha,
    DoseUnit,
    DrugClass,
    ExerciseBodyRegion,
    ExerciseCautionSeverity,
    ExerciseImpact,
    ExerciseIntensityTier,
    ExerciseModality,
    ExercisePosition,
    ImplicationConfidence,
    MovementPattern,
    MuscleGroup,
    EntityStatus,
    EvidenceTier,
    HomeRemedyCategory,
    InteractionType,
    RemedyRoute,
    LabPanelCategory,
    MechanismCategory,
    ProtocolCategory,
    Rasa,
    SafetyStatus,
    MotionShape,
    SomaticBodyRegion,
    SomaticCategory,
    SomaticPosition,
    SomaticSensitivity,
    SomaticTargetKind,
    SourceQuality,
    SourceType,
    SupplementCategory,
    SupplementForm,
    SymptomCategory,
    SymptomSeverity,
    TakeWithFood,
    Timing,
    TissueSaltCategory,
    Vipaka,
    Virya,
    SuitableSex,
    LifeStage,
    CyclePhase,
)


class DoseRange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    min: float
    max: float
    unit: DoseUnit


class SupplementInteraction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slug: str
    type: InteractionType
    hours: Optional[int] = None
    reason: Optional[str] = None


class FoodInteraction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    food_slug: str
    type: InteractionType
    hours: Optional[int] = None
    reason: Optional[str] = None


class MedicationInteraction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    medication: str
    type: InteractionType
    reason: Optional[str] = None


class Contraindications(BaseModel):
    model_config = ConfigDict(extra="forbid")
    conditions: list[str] = Field(default_factory=list)
    medications: list[str] = Field(default_factory=list)
    life_stages: list[str] = Field(default_factory=list)


class Interactions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    with_supplements: list[SupplementInteraction] = Field(default_factory=list)
    with_foods: list[FoodInteraction] = Field(default_factory=list)
    with_medications: list[MedicationInteraction] = Field(default_factory=list)


class SourceCitation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    quote: Optional[str] = None
    location: Optional[str] = None


class MindMapNode(BaseModel):
    """A node in a hand-curated MindMap tree. Recursive — nodes can have
    children that are themselves nodes."""
    model_config = ConfigDict(extra="forbid")

    label: str
    children: list["MindMapNode"] = Field(default_factory=list)
    # Optional bridge to another catalogue entity — when set, the renderer
    # makes this node clickable / re-centerable.
    linked_kind: Optional[str] = None    # topic | mechanism | symptom | supplement | claim | cooking_adjustment | home_remedy | protocol | lab_test | lab_panel
    linked_slug: Optional[str] = None
    notes: str = ""                       # coach-facing detail surfaced on hover/click


class MindMap(BaseModel):
    """A hand-curated mind map representing one clinical condition viewed
    from multiple lenses (anatomy, root causes, presentation, treatment, etc.).

    Distinct from the auto-generated catalogue-graph mind maps — those derive
    from cross-reference links; these are intentionally authored trees that
    capture clinical thinking at a level the bare catalogue can't.

    Stored at data/mindmaps/<slug>.yaml.
    """
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    description: str = ""
    aliases: list[str] = Field(default_factory=list)
    related_topics: list[str] = Field(default_factory=list)
    related_mechanisms: list[str] = Field(default_factory=list)
    tree: list[MindMapNode]                # top-level branches
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


# Allow the recursive children field to resolve
MindMapNode.model_rebuild()


class ProductLink(BaseModel):
    """Where a client can buy what a kitchen swap needs (a salt, a tea, a cocoa).
    Shown on the client's "In the kitchen" card; label is what they read."""
    model_config = ConfigDict(extra="forbid")
    label: str
    url: str
    note: Optional[str] = None


class CookingAdjustment(BaseModel):
    """A swap or technique change in cooking — cookware, oil, water, prep method."""
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    aliases: list[str] = Field(default_factory=list)
    category: CookingAdjustmentCategory
    summary: str
    benefits: list[str] = Field(default_factory=list)
    swap_from: list[str] = Field(default_factory=list)   # what this REPLACES
    how_to_use: str = ""
    cautions: list[str] = Field(default_factory=list)
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_mechanisms: list[str] = Field(default_factory=list)
    sources: list[SourceCitation] = Field(default_factory=list)
    buy_links: list[ProductLink] = Field(default_factory=list)  # client-facing "where to buy"
    evidence_tier: EvidenceTier
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class HomeRemedy(BaseModel):
    """A traditional / Ayurvedic / kitchen remedy — churans, infused waters, teas, kashayams."""
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    aliases: list[str] = Field(default_factory=list)
    category: HomeRemedyCategory
    # How the remedy is used — internal (eaten/drunk) vs external (applied to
    # the body). Orthogonal to category. Defaults to internal so existing
    # entries (teas/waters/churans/juices) load unchanged; external remedies
    # (oil massage, nasya, oil pulling, eyewash, steam, soaks, pastes) set this.
    route: RemedyRoute = RemedyRoute.internal
    summary: str
    indications: list[str] = Field(default_factory=list)         # symptom slugs or topic slugs
    contraindications: list[str] = Field(default_factory=list)   # free-text condition descriptors
    # ── Dosha suitability (Ayurveda safety/matching key) ──────────────────────
    # Many traditional remedies are dosha-specific: a heating kapha-clearing
    # tea (cinnamon/trikatu) is good FOR kapha but AGGRAVATES pitta. These
    # structured tags let the plan checker flag a remedy whose aggravates_dosha
    # intersects the client's current imbalance (vikruti), and let the
    # suggester rank remedies by the client's dosha. Empty = dosha-neutral /
    # not yet tagged (no flag fires). Populated from the remedy's prose
    # (summary / indications / contraindications already state the dosha).
    balances_dosha: list[Dosha] = Field(default_factory=list)    # doshas this remedy pacifies/suits
    aggravates_dosha: list[Dosha] = Field(default_factory=list)  # doshas this remedy can worsen
    # ── Demographic suitability (hard gates for client-facing surfaces) ───────
    # suitable_sex: who the remedy is FOR (default any). suitable_stages:
    # non-empty = ONLY for these life stages (a menstrual-cramps tea is
    # [menstruating, perimenopausal]; a morning-sickness drink is [pregnancy]).
    # avoid_in: hard safety exclusions regardless of indications — a client
    # whose stage matches avoid_in must never be offered the remedy (the
    # free-text contraindications stay as the human-readable layer; this is
    # the machine-enforceable one). Defaults keep all existing entries valid.
    suitable_sex: SuitableSex = SuitableSex.any
    suitable_stages: list[LifeStage] = Field(default_factory=list)
    avoid_in: list[LifeStage] = Field(default_factory=list)
    # ── Full Ayurvedic energetics (parity with Supplement) ────────────────────
    # The balances/aggravates_dosha tags above are the functional matching key;
    # these capture WHY (dravyaguna). All optional / empty = not yet tagged, so
    # existing remedies load unchanged. virya (heating/cooling) is the most
    # decisive and is consistent with the dosha tags (heating → aggravates pitta,
    # balances vata/kapha; cooling → the reverse).
    rasa: list[Rasa] = Field(default_factory=list)               # taste(s) — shad rasa
    virya: Optional[Virya] = None                                # heating/cooling potency
    vipaka: Optional[Vipaka] = None                              # post-digestive effect
    prabhava: str = ""                                           # special action not explained by rasa/virya/vipaka
    ayurvedic_actions: list[str] = Field(default_factory=list)   # karma — e.g. dipana, carminative, nervine
    preparation: str = ""
    typical_dose: str = ""                                       # free-text (varies wildly)
    duration: str = ""                                            # free-text suggested duration
    timing_notes: str = ""
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_mechanisms: list[str] = Field(default_factory=list)
    # ── Coach curation: exempt from the assessment size-cap ───────────────────
    # The assess subgraph caps home remedies (MAX_HOME_REMEDIES) and ranks by
    # evidence tier, so a thin-evidence remedy the coach deliberately authored
    # can be crowded out for every client (see `fmdb orphans --demand`). Setting
    # featured=True force-includes this remedy WHENEVER it is in scope for the
    # assessment (its links match the selected topics/mechanisms) — the coach's
    # explicit clinical override, NOT an evidence-tier inflation. Out-of-scope
    # remedies are never injected, so this can't put a sleep tea in a diabetes
    # plan. Keep the pinned set small; every pinned in-scope remedy adds tokens.
    featured: bool = False
    # ── Standing daily ritual (catalogue-driven morning-ritual engine) ─────────
    # daily_ritual=True marks this remedy as an opt-in STANDING daily ritual the
    # app-menu generator (scripts/morning_rituals.py) may append to a client's
    # plan.nutrition.custom_remedies when it is in scope AND passes every gate
    # (>=1 indication match, contraindications / avoid_in / suitable_sex clear,
    # diet flags clear). This REPLACES the old hardcoded 5-ritual list — adding a
    # new tea/drink ritual is now a pure data operation. Default False so the
    # ~230 existing remedies are never auto-surfaced. ritual_priority breaks ties
    # when more rituals match than the per-client cap allows (lower = preferred;
    # e.g. warm ghee water = 1, figs = 5).
    daily_ritual: bool = False
    ritual_priority: int = 100
    # Ritual-only exclusion tokens for the morning-ritual engine. Each token is
    # EITHER a computed client diet/metabolic flag (vegan, dairy_free, metabolic,
    # fatty_liver, dyslipidemia, weight_loss) — checked against the client's
    # computed flags — OR a condition keyword (e.g. reflux, acidity, cystitis),
    # substring-matched against the client's topics/conditions. If any fires the
    # ritual is withheld. (Life-stage exclusions use the structured avoid_in
    # field; suitable_sex handles sex. This covers the diet + condition gates the
    # model has no other structured home for.)
    ritual_avoid: list[str] = Field(default_factory=list)
    # Coach-only: why a safety field was set, in the coach's terms. Never shown
    # to a client.
    notes_for_coach: str = ""
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class TissueSalt(BaseModel):
    """A Schüssler / biochemic tissue salt (cell salt) — a low-potency mineral
    preparation (typically 6X / D6) used as a gentle adjunct in the biochemic
    tradition. Covers the canonical 12 core cell salts, the extended
    supplementary salts, and India's pre-mixed Bio-Combination (BC 1–28) tablets.

    NOT functional-medicine evidence — the biochemic system is traditional /
    empirical. Every entry is tiered fm_specific_thin (🟠) and framed as an
    optional gentle adjunct, never a prescription or a substitute for care. The
    suggester only ever picks FROM this catalogue (subgraph-bound) so client
    letters can never invent a salt or an indication.

    Stored at data/tissue_salts/<slug>.yaml.
    """
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str                                            # e.g. "Calcium Fluoride (No. 1)"
    aliases: list[str] = Field(default_factory=list)             # "Calc Fluor", "Schüssler Salt No. 1", "Cell Salt 1", "Ferr Phos"
    category: TissueSaltCategory
    salt_number: Optional[int] = None                            # 1–12 core, 13+ supplementary, or the BC number
    mineral_compound: str = ""                                   # e.g. "Calcium fluoride (CaF₂)"
    standard_potency: str = ""                                   # e.g. "6X (D6)" — single salts; "3X / 6X" for some BC
    tissue_affinity: list[str] = Field(default_factory=list)     # tissues traditionally associated (elastic fibres, bone surface, etc.)
    # Traditional / biochemic indications — coaching-framed, descriptive ("traditionally
    # used to support …"), never diagnostic. The suggester surfaces these as optional
    # adjuncts only.
    key_indications: list[str] = Field(default_factory=list)
    facial_signs: list[str] = Field(default_factory=list)        # Antlitzanalyse facial-diagnosis cues (educational layer)
    typical_use: str = ""                                        # tablet terms — "3–4 tabs 6X dissolved under the tongue, 2–4×/day"
    combines_with: list[str] = Field(default_factory=list)       # other tissue_salt slugs commonly paired
    component_salts: list[str] = Field(default_factory=list)     # for BC formulas: the single tissue_salt slugs inside
    cautions: list[str] = Field(default_factory=list)            # lactose base, evidence caveat, not-a-substitute, etc.
    india_brands: list[str] = Field(default_factory=list)        # SBL, Dr. Reckeweg, Schwabe, Bakson, …
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_symptoms: list[str] = Field(default_factory=list)
    notes_for_coach: str = ""
    notes_for_client: str = ""
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class ProtocolPhase(BaseModel):
    """One phase of a multi-phase protocol (e.g. 5R: Remove → Replace → Reinoculate → Repair → Rebalance)."""
    model_config = ConfigDict(extra="forbid")

    name: str                                            # e.g. "Remove" / "Phase 1: Foundation"
    weeks: Optional[int] = None                          # weeks this phase typically runs
    summary: str = ""                                    # 1-2 sentence overview
    key_actions: list[str] = Field(default_factory=list) # bullet points of what to do


class Protocol(BaseModel):
    """A structured FM protocol — 5R, AIP, Whole30, weight-loss reset, adrenal recovery, etc.
    A coach picks ONE protocol when their pattern matches the indications and uses it as the
    spine of a 4–12 week plan. Protocols are catalogue-level (curated by Shivani); a Plan
    references a Protocol via Plan.attached_protocols (slug list).
    """
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    aliases: list[str] = Field(default_factory=list)
    category: ProtocolCategory
    summary: str                                                  # 1-3 sentences — what this protocol DOES
    indications: list[str] = Field(default_factory=list)          # when to use (free text or symptom/topic slugs)
    contraindications: list[str] = Field(default_factory=list)    # when NOT to use
    typical_duration_weeks: Optional[int] = None                  # total length end-to-end
    phases: list[ProtocolPhase] = Field(default_factory=list)     # multi-phase protocols
    key_steps: list[str] = Field(default_factory=list)            # for simple/single-phase protocols
    foods_to_emphasise: list[str] = Field(default_factory=list)
    foods_to_remove: list[str] = Field(default_factory=list)
    supplements_typically_used: list[str] = Field(default_factory=list)  # supplement slugs
    expected_outcomes: list[str] = Field(default_factory=list)
    cautions: list[str] = Field(default_factory=list)
    # ---- Sequencing (FM-physician thinking) ----
    # prerequisites: complete these protocols FIRST. e.g. weight-loss-metabolic-reset
    # has prerequisite [adrenal-recovery-protocol] when client has HPA dysregulation —
    # fasting + restriction worsen cortisol if adrenal isn't reset first.
    prerequisites: list[str] = Field(default_factory=list)
    # recommended_followup: protocols to consider AFTER this one is complete.
    # e.g. 5R → cycle-sync-protocol (gut healing first, then hormone optimisation).
    recommended_followup: list[str] = Field(default_factory=list)
    # incompatible_with: NEVER combine with these protocols simultaneously.
    # Restrictive elimination diets shouldn't stack (AIP + weight-loss = both
    # caloric deficit + nutrient deficit). Coach picks one.
    incompatible_with: list[str] = Field(default_factory=list)
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_mechanisms: list[str] = Field(default_factory=list)
    linked_to_symptoms: list[str] = Field(default_factory=list)
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier
    notes_for_coach: str = ""
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class NutrientDepletion(BaseModel):
    """One nutrient a drug depletes / impairs absorption of."""
    model_config = ConfigDict(extra="forbid")

    nutrient: str                                                # e.g. "B12", "magnesium", "CoQ10"
    severity: DepletionSeverity = DepletionSeverity.moderate
    mechanism: str = ""                                          # 1-line mechanism (gastric acid suppression, etc.)
    monitoring_recommendation: str = ""                          # what lab + how often
    typical_supplement_dose: str = ""                            # if standard-of-care to supplement


class ConditionImplication(BaseModel):
    """A diagnosis implied by the presence of this medication.

    Captures "this drug almost always means the client has X" so the
    intake handler can auto-populate active_conditions and Assess /
    SOAP can surface "implied diagnoses" when no explicit session
    driver exists yet.

    Example (cromolyn): label="Histamine intolerance / MCAS",
    confidence=high, topic_slug="histamine-intolerance-mcas".
    """
    model_config = ConfigDict(extra="forbid")

    label: str                                                # human-readable diagnosis label
    confidence: ImplicationConfidence = ImplicationConfidence.moderate
    rationale: str = ""                                       # 1-2 sentences why this drug implies this dx
    topic_slug: Optional[str] = None                          # canonical topic — links into catalogue when present


class ProtocolCaution(BaseModel):
    """A constraint on the FM protocol implied by this medication.

    Drives plan-check (warns when supplement_protocol / meal plan / lab
    orders violate the constraint) and meal-plan generator (binds the
    `item` text as a hard constraint in the AI prompt).

    `item` is a free-text string for v1 (e.g. "Aged cheese, fermented
    foods, leftover meat, wine, kombucha"). v2 may lift this to
    catalogue slugs once coverage patterns are clearer.
    """
    model_config = ConfigDict(extra="forbid")

    kind: CautionKind
    item: str                                                 # what to avoid / prefer / monitor (free text)
    severity: CautionSeverity = CautionSeverity.warning
    reason: str = ""                                          # 1-line WHY — surfaced in plan-check findings


class DrugDepletion(BaseModel):
    """A medication and the nutrients it depletes / interferes with.

    Surfaced in the client Overview as auto-flags when a client lists a
    matching medication. Coach sees: which nutrients to monitor, what to
    supplement, what timing-separations matter (e.g. levothyroxine 4h
    apart from calcium / iron).

    Lookup: when client.current_medications contains an entry, we match
    case-insensitively against drug_name + drug_aliases. A single drug-
    class entry (e.g. "ppi") can declare aliases for ALL members of that
    class so coaches don't need a record per brand.
    """
    model_config = ConfigDict(extra="forbid")

    slug: str
    drug_name: str                                               # canonical e.g. "Levothyroxine"
    drug_aliases: list[str] = Field(default_factory=list)        # brand names + abbreviations
    drug_class: DrugClass
    summary: str = ""                                            # 1-2 sentences for context
    depletes: list[NutrientDepletion] = Field(default_factory=list)
    # ── v0.74: drug → likely diagnosis + protocol constraints ──
    # When client.current_medications matches this drug, the intake handler
    # adds each condition_implication.label to active_conditions and the
    # plan-check / meal-plan generator consult protocol_cautions.
    condition_implications: list[ConditionImplication] = Field(default_factory=list)
    protocol_cautions: list[ProtocolCaution] = Field(default_factory=list)
    timing_separations: list[str] = Field(default_factory=list)  # "Take 4h apart from calcium / iron / coffee"
    contraindicated_supplements: list[str] = Field(default_factory=list)  # supplement slugs to AVOID with this drug
    monitoring_labs: list[str] = Field(default_factory=list)     # e.g. "B12 every 6 months", "homocysteine annually"
    coach_notes: str = ""
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_mechanisms: list[str] = Field(default_factory=list)
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class TitrationStep(BaseModel):
    """One row of the supplement titration schedule. Doses are INTEGER counts of
    the product unit (capsule / tablet / scoop) — India coaches can't compound
    custom mg amounts; titration must work within whole-product increments.
    """
    model_config = ConfigDict(extra="forbid")

    week: int                                                    # 1-indexed, week from start
    morning: int = 0                                             # # of units
    midday: int = 0
    evening: int = 0
    bedtime: int = 0
    notes: str = ""                                              # e.g. "with food", "if no GI symptoms"


class TitrationProtocol(BaseModel):
    """A multi-week ramp schedule for a supplement, expressed as integer counts
    of commercially-available product units (vitaone / amazon / iherb).

    Why this matters: in India, FM coaches don't have access to compounding
    pharmacies. Titration has to use whole capsules / tablets / scoops at known
    strengths. Ashwagandha comes in 300mg or 600mg caps; can't titrate from 0
    to 600mg in 50mg steps. The schedule respects this constraint.

    Multiple titration protocols may exist for the same Supplement when the
    indication / target dose / pacing differs (e.g. ashwagandha for adrenal
    recovery vs ashwagandha for thyroid support — different ramps).
    """
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    supplement_slug: str                                         # Supplement entity reference
    purpose: str                                                 # 1-2 sentences — why titrate / when to use
    indications: list[str] = Field(default_factory=list)         # symptom slugs / topic slugs / free-text triggers
    contraindications: list[str] = Field(default_factory=list)
    product_strength: str                                        # e.g. "300mg per capsule", "400mg per tablet", "5g per scoop"
    available_at: list[str] = Field(default_factory=list)        # e.g. ["vitaone", "amazon-india", "iherb"]
    target_dose_label: str                                       # human-readable target — "600mg/day"
    target_total_per_day: str = ""                               # parseable total — "600mg" / "1500mg" / "10g"
    schedule: list[TitrationStep] = Field(default_factory=list)
    splittable: bool = False                                     # capsule can be opened + halved (powder inside)
    cautions: list[str] = Field(default_factory=list)
    monitoring: list[str] = Field(default_factory=list)          # what coach should watch for / labs
    notes_for_coach: str = ""
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_mechanisms: list[str] = Field(default_factory=list)
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class LabSexBand(BaseModel):
    """One sex's reference band for a LabTest whose usual range differs by sex
    (haematocrit, haemoglobin, RBC count, uric acid). Optional FM-optimal pair
    only where the catalogue states one for that sex."""
    model_config = ConfigDict(extra="forbid")

    conventional_low: Optional[float] = None
    conventional_high: Optional[float] = None
    fm_optimal_low: Optional[float] = None
    fm_optimal_high: Optional[float] = None


class LabTest(BaseModel):
    """A single lab biomarker with both conventional + FM-optimal ranges.
    Reusable across many LabPanels. Surfaced in the client UI when
    interpreting uploaded lab values — coach can show 'TSH 4.2 — within
    lab's 0.4–4.5 normal but FM-optimal is 1.0–2.0' side-by-side.
    """
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str                                            # short — "TSH"
    full_name: str                                               # full — "Thyroid Stimulating Hormone"
    aliases: list[str] = Field(default_factory=list)             # alt names + abbreviations
    units: str                                                   # "mIU/L", "ng/mL", "%"
    sample_type: str = ""                                        # "blood", "urine", "saliva", "stool"
    # Conventional reference range (lab's printed range)
    conventional_low: Optional[float] = None
    conventional_high: Optional[float] = None
    # FM-optimal range (functional medicine target)
    fm_optimal_low: Optional[float] = None
    fm_optimal_high: Optional[float] = None
    # Sex-specific bands (8 Dec 2026, cl-911: a man's haematocrit 47.3% read
    # "above 36-46", the FEMALE band). When set, the client app picks the band
    # by client.sex and shows NO range when the client's sex has no band here.
    # The flat fields above stay for the coach-side readers.
    ranges_by_sex: dict[Literal["male", "female"], LabSexBand] = Field(default_factory=dict)
    # When values fall outside optimal but within conventional, FM still flags
    interpretation_low: str = ""                                 # what low values mean clinically
    interpretation_high: str = ""                                # what high values mean clinically
    when_to_order: str = ""                                      # FM indications
    fasting_required: bool = False
    typical_cost_inr: Optional[int] = None                       # rough cost for India context
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_mechanisms: list[str] = Field(default_factory=list)
    # Added 2026-07-28: supplements/mechanisms/lab-tests/symptoms were
    # referencing symptoms with nowhere to put it (e.g. red-clover ->
    # hot-flashes, magnesium-serum -> muscle-cramps), so the links sat in
    # linked_to_topics and never resolved. Optional + default-empty, so
    # every existing file loads unchanged under extra="forbid".
    linked_to_symptoms: list[str] = Field(default_factory=list)
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier
    notes_for_coach: str = ""
    # Client-app visibility gate. Default True = shown in the client-facing
    # Lab Vault. Set False for markers too sensitive/alarming to surface in a
    # self-serve client app (tumour markers, disease-propensity scores, DXA
    # fat composition, cardiac-injury / infectious / psych-drug levels) — those
    # stay coach-only. Coach-side surfaces ignore this flag and show everything.
    client_visible: bool = True
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class LabPanel(BaseModel):
    """A pre-curated FM lab panel — collection of LabTests for a clinical
    scenario (Hashimoto workup, perimenopause workup, general FM baseline,
    etc.). Coach picks one in /assess or client intake to scaffold lab
    orders without manually picking each test.

    A `general_wellness` panel is the baseline FM 'first appointment'
    workup for clients with vague goals (weight loss, energy, prevention)
    and no specific complaint — gives the coach a comprehensive
    starting picture.
    """
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    category: LabPanelCategory
    summary: str                                                 # 1-3 sentences — what this panel reveals
    indications: list[str] = Field(default_factory=list)         # when to order
    tests: list[str] = Field(default_factory=list)               # LabTest slugs (core panel)
    optional_tests: list[str] = Field(default_factory=list)      # LabTest slugs (add-on / context-dependent)
    fasting_required: bool = False
    estimated_cost_inr: Optional[int] = None                     # rough panel cost in INR
    typical_turnaround_days: Optional[int] = None
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_mechanisms: list[str] = Field(default_factory=list)
    notes_for_coach: str = ""
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class Symptom(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    aliases: list[str] = Field(default_factory=list)
    category: SymptomCategory
    severity: SymptomSeverity = SymptomSeverity.common
    description: str
    when_to_refer: str = ""
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_mechanisms: list[str] = Field(default_factory=list)
    # Added 2026-07-28: supplements/mechanisms/lab-tests/symptoms were
    # referencing symptoms with nowhere to put it (e.g. red-clover ->
    # hot-flashes, magnesium-serum -> muscle-cramps), so the links sat in
    # linked_to_topics and never resolved. Optional + default-empty, so
    # every existing file loads unchanged under extra="forbid".
    linked_to_symptoms: list[str] = Field(default_factory=list)
    notes_for_coach: str = ""
    sources: list[SourceCitation] = Field(default_factory=list)
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class Mechanism(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    aliases: list[str] = Field(default_factory=list)
    category: MechanismCategory
    summary: str
    upstream_drivers: list[str] = Field(default_factory=list)
    downstream_effects: list[str] = Field(default_factory=list)
    related_mechanisms: list[str] = Field(default_factory=list)
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_symptoms: list[str] = Field(default_factory=list)
    notes_for_coach: str = ""
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class Claim(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str
    statement: str
    evidence_tier: EvidenceTier
    rationale: str
    coaching_translation: str = ""
    out_of_scope_notes: str = ""
    caveats: list[str] = Field(default_factory=list)
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_mechanisms: list[str] = Field(default_factory=list)
    # Symptoms this claim speaks to directly (e.g. a carpal-tunnel claim that
    # belongs on hand-numbness). Symptoms are the coach's primary selection
    # surface, so this is a real retrieval edge — build_subgraph walks it.
    linked_to_symptoms: list[str] = Field(default_factory=list)
    linked_to_supplements: list[str] = Field(default_factory=list)
    sources: list[SourceCitation] = Field(default_factory=list)
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class Topic(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    aliases: list[str] = Field(default_factory=list)
    summary: str
    common_symptoms: list[str] = Field(default_factory=list)
    red_flags: list[str] = Field(default_factory=list)
    related_topics: list[str] = Field(default_factory=list)
    key_mechanisms: list[str] = Field(default_factory=list)
    coaching_scope_notes: str = ""
    clinician_scope_notes: str = ""
    notes_for_coach: str = ""
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class Source(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    title: str
    source_type: SourceType
    quality: SourceQuality
    authors: list[str] = Field(default_factory=list)
    year: Optional[int] = None
    publisher: Optional[str] = None
    url: Optional[str] = None
    internal_path: Optional[str] = None
    doi: Optional[str] = None
    notes: str = ""
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("id")
    @classmethod
    def _id_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"id must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"id has malformed hyphens: {v!r}")
        return v


class Supplement(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    # Alternate names / regional synonyms — used by the alias-aware validator
    # so `linked_to_supplements: methi` resolves to the canonical `fenugreek`
    # supplement, and `linked_to_supplements: bacopa-monnieri` resolves to
    # `brahmi`. Same pattern as topics / mechanisms / symptoms.
    aliases: list[str] = Field(default_factory=list)
    category: SupplementCategory
    forms_available: list[SupplementForm]
    typical_dose_range: dict[str, DoseRange]
    timing_options: list[Timing]
    take_with_food: TakeWithFood = TakeWithFood.optional
    contraindications: Contraindications = Field(default_factory=Contraindications)
    interactions: Interactions = Field(default_factory=Interactions)
    # Pregnancy / lactation safety overlay — drives auto-flag in the plan
    # editor + client overview when the client's PregnancyStatus indicates
    # any contraindication / caution. Default `unknown` is conservative —
    # coach treats unknown supplements as caution until catalogue is updated.
    pregnancy_safety: SafetyStatus = SafetyStatus.unknown
    lactation_safety: SafetyStatus = SafetyStatus.unknown
    pregnancy_safety_note: str = ""                              # 1-2 sentence rationale
    # ── Ayurvedic energetics (dravyaguna) ──────────────────────────────────
    # Captured from Ayurvedic materia medica (e.g. The Yoga of Herbs). Lets the
    # suggester match a herb's energetics to the client's dosha/vikruti and the
    # plan checker flag a heating herb for a pitta client — the same structured
    # approach as HomeRemedy.balances_dosha. All optional; empty/None = not yet
    # tagged (no flag fires), so the 351 existing supplements load unchanged.
    rasa: list[Rasa] = Field(default_factory=list)               # taste(s) — shad rasa
    virya: Optional[Virya] = None                                # heating/cooling potency
    vipaka: Optional[Vipaka] = None                              # post-digestive effect
    prabhava: str = ""                                           # special action not explained by rasa/virya/vipaka
    balances_dosha: list[Dosha] = Field(default_factory=list)    # doshas this herb pacifies/suits
    aggravates_dosha: list[Dosha] = Field(default_factory=list)  # doshas this herb can worsen
    ayurvedic_actions: list[str] = Field(default_factory=list)   # karma — e.g. diaphoretic, nervine, expectorant
    # ── Cycle-phase affinity ───────────────────────────────────────────────
    # Phases of the menstrual cycle where this supplement is specifically
    # emphasised (seed cycling, luteal B6/magnesium, menstrual iron...).
    # Empty = phase-neutral (the overwhelming default). This is EMPHASIS for
    # the suggester/checker, never a gate — mirrors the pregnancy_safety
    # overlay pattern above. Tag only where a canonical claim backs it
    # (cycle-syncing-{menstrual,follicular,ovulatory,luteal}-phase-supplements)
    # and cite it in linked_to_claims.
    cycle_phases: list[CyclePhase] = Field(default_factory=list)
    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_mechanisms: list[str] = Field(default_factory=list)
    # Added 2026-07-28: supplements/mechanisms/lab-tests/symptoms were
    # referencing symptoms with nowhere to put it (e.g. red-clover ->
    # hot-flashes, magnesium-serum -> muscle-cramps), so the links sat in
    # linked_to_topics and never resolved. Optional + default-empty, so
    # every existing file loads unchanged under extra="forbid".
    linked_to_symptoms: list[str] = Field(default_factory=list)
    linked_to_claims: list[str] = Field(default_factory=list)
    # Combination-product consolidation — slugs of the individual supplement
    # compounds this single entry replaces in one pill. Lets the AI suggester
    # recommend ONE combo entry (e.g. a methylated B-complex) instead of
    # splitting a protocol into 4+ separate items, improving client adherence.
    # Empty for ordinary single-compound supplements, so existing entries load
    # unchanged. Each slug should resolve (canonical or alias) to another
    # supplement in the catalogue.
    consolidates: list[str] = Field(default_factory=list)
    notes_for_coach: str = ""
    notes_for_client: str = ""
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v

    @field_validator("typical_dose_range")
    @classmethod
    def _dose_keys_are_known_forms(cls, v: dict[str, DoseRange]) -> dict[str, DoseRange]:
        valid = {f.value for f in SupplementForm}
        for key in v:
            if key not in valid:
                raise ValueError(f"unknown supplement form in typical_dose_range: {key!r}")
        return v


class SomaticStep(BaseModel):
    """One timed step inside a somatic practice.

    `action` is a free-text verb captured verbatim from the source, NOT an
    enum. The whole point of collecting these is to discover empirically which
    motion shapes the library actually needs — constraining it to a guessed
    enum at extraction time would destroy the evidence. Clustering happens
    downstream and writes SomaticPractice.motion_shape.
    """
    model_config = ConfigDict(extra="forbid")

    label: str                                    # "Push", "Breathe in", "Let warmth build"
    cue: str                                      # what the client is told, in their language
    secs: Optional[int] = None                    # None for untimed / self-paced steps
    action: str = ""                              # expand | hold | shrink | press | release | tap | circle | rest | observe | …


class EmotionalRoot(BaseModel):
    """One emotional pattern associated with a symptom in the source material.

    This is an ASSOCIATION recorded from a source, never a causal claim. How
    (and whether) it reaches a client is governed by SomaticMap.sensitivity
    plus the client's own mind-body depth setting.
    """
    model_config = ConfigDict(extra="forbid")

    pattern: str                                  # short name — "Swallowed anger"
    note: str = ""                                # the fuller description, coach-voiced


class SomaticPractice(BaseModel):
    """A reusable somatic reset — a short, bounded body-based exercise.

    One practice serves many symptoms (a neck-shoulder drop is prescribed for
    tension headache AND trapezius tension AND stiff neck), which is why this
    is its own entity rather than a field on a symptom.

    Stored at data/somatic_practices/<slug>.yaml.
    """
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    aliases: list[str] = Field(default_factory=list)
    category: SomaticCategory
    body_region: SomaticBodyRegion = SomaticBodyRegion.whole_body
    position: SomaticPosition = SomaticPosition.any_position
    summary: str = ""
    why_it_works: str = ""                                       # the physiological rationale, coach-facing
    steps: list[SomaticStep] = Field(default_factory=list)
    reps: Optional[int] = None                                   # rounds/repetitions, when the source specifies
    duration_seconds: Optional[int] = None                       # total session length when known
    # ---- objective facts used to CLUSTER motion shapes downstream ----------
    # Recorded by the extractor; motion_shape itself is written by the
    # clustering pass, never guessed at extraction time.
    bilateral: bool = False                                      # alternates left/right
    timed: bool = True                                           # False = behavioural protocol, not a timed session
    equipment: list[str] = Field(default_factory=list)
    motion_shape: Optional[MotionShape] = None                   # ASSIGNED DOWNSTREAM by the clustering pass
    # -----------------------------------------------------------------------
    contraindications: list[str] = Field(default_factory=list)
    sensitivity: SomaticSensitivity = SomaticSensitivity.general
    linked_to_symptoms: list[str] = Field(default_factory=list)
    linked_to_topics: list[str] = Field(default_factory=list)
    notes_for_coach: str = ""
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier = EvidenceTier.fm_specific_thin
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class AlsoConsider(BaseModel):
    """Practical adjuncts that accompany a somatic map.

    Supplement / home-remedy entries MUST resolve to existing catalogue slugs —
    this source is not authorised to mint new supplements. Anything that has no
    catalogue home goes in `practical` as free text.
    """
    model_config = ConfigDict(extra="forbid")

    supplements: list[str] = Field(default_factory=list)
    home_remedies: list[str] = Field(default_factory=list)
    cooking_adjustments: list[str] = Field(default_factory=list)
    practical: list[str] = Field(default_factory=list)


class SomaticMap(BaseModel):
    """The emotional / somatic reading attached to one symptom or topic.

    Carries the emotional roots, the client-facing reframe, the reflective
    question, and a pointer to the somatic practice that goes with it.

    SAFETY MODEL — two axes, both must permit before anything reaches a client:
      * this entity's `sensitivity` (how risky the framing is), and
      * the client's own mind-body depth setting (how much they can hold).
    `coach_only_note`, when set, is an absolute bar on auto-surfacing
    regardless of either axis.

    `differential_note` is mandatory in spirit: these are associations layered
    ON TOP of a physiological workup, never a replacement for one.

    Stored at data/somatic_maps/<slug>.yaml.
    """
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str
    target_kind: SomaticTargetKind
    target_slug: str                                             # an existing symptom or topic slug
    sensitivity: SomaticSensitivity = SomaticSensitivity.general
    emotional_roots: list[EmotionalRoot] = Field(default_factory=list)
    reframe: str = ""                                            # client-facing, belief-level
    inquiry_question: str = ""                                   # the one reflective question
    somatic_practice: str = ""                                   # somatic_practice slug
    # "Also consider" resolves to EXISTING catalogue entries wherever possible —
    # never mint a new supplement from this source.
    also_consider: AlsoConsider = Field(default_factory=AlsoConsider)
    pattern_signals: list[str] = Field(default_factory=list)     # what makes this reading plausible in a given client
    differential_note: str = ""                                  # the physiological drivers that must be excluded first
    coach_only_note: str = ""                                    # set → never auto-surface, whatever the depth setting
    notes_for_coach: str = ""
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier = EvidenceTier.fm_specific_thin
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v


class ExerciseLevel(BaseModel):
    """One rung of an exercise's own difficulty ladder.

    Modelled on the Otago manual's Table 4, where a single exercise (say "one
    leg stand") exists at several levels that differ only in support and dose:
    10 seconds holding a chair, then 10 seconds with no hold, then 30 seconds
    with no hold. Splitting those into three catalogue entries would triple the
    library and lose the fact that they are one movement being progressed.

    Ordered easiest-first in `Exercise.levels`. Progression BETWEEN exercises
    (sit-to-stand → goblet squat) uses `easier_variant` / `harder_variant`
    instead.
    """
    model_config = ConfigDict(extra="forbid")

    level: str                                    # the source's own label: "A".."D", "1".."3"
    prescription: str                             # client-facing dose: "10 repetitions, holding a chair"
    reps: Optional[int] = None
    sets: Optional[int] = None
    hold_seconds: Optional[int] = None
    support: str = ""                             # "two hands on a bench" | "one hand" | "none" | "walking aid"
    note: str = ""


class ExerciseCaution(BaseModel):
    """One condition-specific restriction on an exercise.

    Structured rather than a flat string list because severity carries the
    safety model (see ExerciseCautionSeverity) and because `modification` is
    what makes a caution actionable. `condition` is matched against the client
    record by keyword, the same way `fmdb/plan/contra_screen.py` already screens
    somatic-practice contraindications — so phrase it with the word a client
    record would actually contain ("osteoporosis", not "fragile bones").
    """
    model_config = ConfigDict(extra="forbid")

    condition: str                                # "osteoporosis", "uncontrolled hypertension", "post-exertional malaise"
    # The other words a client record might carry for the same thing. NOT
    # decoration — the first screen run against the real roster found the PEM
    # block firing for nobody, because the one client it exists for has
    # "Long-COVID" in his conditions and nothing anywhere says "post-exertional
    # malaise". A safety flag keyed to vocabulary the records do not use is an
    # absent safety flag. Every alias-aware lookup in this catalogue exists for
    # the same reason; this is that pattern applied to cautions.
    condition_aliases: list[str] = Field(default_factory=list)
    severity: ExerciseCautionSeverity
    reason: str                                   # why — coach-facing, one sentence
    modification: str = ""                        # what to do instead. Required when severity is `caution`.

    @staticmethod
    def _normalise(s: str) -> str:
        """Lowercase and collapse every non-alphanumeric run to a single space.

        So "Long-COVID", "long covid" and "long_covid" are one term. Without
        this, an author has to enumerate separator variants by hand, and the
        first one they forget is a caution that silently stops firing — which is
        how this went wrong once already.
        """
        return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()

    def matches(self, text: str) -> bool:
        """Does this caution apply to a client whose record reads `text`?

        Substring match over separator-normalised text, across the condition and
        its aliases. Crude on purpose: it is the same shape the plan checker and
        drug matcher use, and over-matching a caution costs a coach one glance
        while under-matching one costs a client an injury.
        """
        hay = self._normalise(text)
        if not hay:
            return False
        return any(term in hay for term in
                   (self._normalise(t) for t in [self.condition, *self.condition_aliases]) if term)


class Exercise(BaseModel):
    """One capacity-building movement a client can do on their own.

    CAPACITY, not regulation — strength, stamina, balance, bone, mobility. A
    movement whose goal is nervous-system regulation belongs in
    SomaticPractice; the two libraries may hold the same movement under
    different intent.

    NOT A PROGRAMME. An Exercise is one movement with its own progression
    ladder. Assembling several into a week is the plan's job, so that the same
    entry can serve an 80-year-old at level A and a 45-year-old at level D.

    SAFETY MODEL. The boolean axes (`spinal_flexion`, `overhead`, …) exist so a
    screen can reason about a client's body WITHOUT the author having had to
    anticipate that client. Listing "avoid if osteoporosis" on every relevant
    entry is the version of this that rots: the day a new bone-loading rule
    arrives, every entry needs re-reading. A flag saying "this movement flexes
    the loaded spine" stays true forever, and the rule lives in one place.

    Stored at data/exercises/<slug>.yaml.
    """
    model_config = ConfigDict(extra="forbid")

    slug: str
    display_name: str                             # coach-facing, may be clinical
    # Client-facing name. The catalogue has a recorded defect where the app
    # showed a client the clinical display_name ("Gastrocolic Rhythm"), so this
    # exists from the start. Consumers must read `name_for_client`, never
    # `display_name`, when rendering to a client.
    client_name: str = ""
    # The one-line description the CLIENT reads. `summary` is COACH-facing and
    # routinely says so: "the single most transferable movement in the
    # catalogue, and the one the 30-second chair stand test measures" reached a
    # real client's phone. Ten of 56 summaries name the catalogue, a source
    # (Otago, LIFTMOR), a clinical test, or a consequence nobody should read
    # about themselves ("what converts weakness into dependence").
    #
    # Same split as display_name / client_name, for the same reason. Empty is
    # allowed: the app falls back to `summary` ONLY when that summary is clean,
    # and otherwise shows nothing — a missing line is better than a leak.
    client_summary: str = ""
    aliases: list[str] = Field(default_factory=list)

    modality: ExerciseModality
    intensity_tier: ExerciseIntensityTier = ExerciseIntensityTier.beginner
    position: ExercisePosition = ExercisePosition.standing
    equipment: list[str] = Field(default_factory=list)

    summary: str = ""                             # one line, coach-facing
    why_it_works: str = ""                        # the physiological rationale, coach-facing
    setup: list[str] = Field(default_factory=list)   # getting into position
    steps: list[str] = Field(default_factory=list)   # the movement itself, ordered, client-facing
    levels: list[ExerciseLevel] = Field(default_factory=list)   # easiest first
    frequency: str = ""                           # "3x/week with a rest day between"
    builds: list[str] = Field(default_factory=list)  # "leg strength", "bone density", "standing balance"

    # The biomechanical shapes this movement expresses (a burpee is
    # squat + push + jump) and what gets stronger. These are the axes session
    # BALANCE reasons over — "three pushes and no hinge" is invisible in the
    # summaries but explicit here. muscles_worked is what strengthens;
    # joint_stress (below) is what might hurt. Different questions.
    movement_patterns: list[MovementPattern] = Field(default_factory=list)
    muscles_worked: list[MuscleGroup] = Field(default_factory=list)

    # Progression BETWEEN entries. Both are exercise slugs; the validator warns
    # on an unresolved one, and errors if an entry points at itself.
    easier_variant: Optional[str] = None
    harder_variant: Optional[str] = None

    # ---- safety axes: objective properties of the MOVEMENT, not of a client --
    loads_spine: bool = False                     # axial/compressive load through the spine
    spinal_flexion: bool = False                  # bending forward — the vertebral-osteoporosis red line
    loaded_spinal_rotation: bool = False          # twisting under load — the other one
    overhead: bool = False                        # arms above the head: cervical, shoulder, BP
    impact: ExerciseImpact = ExerciseImpact.none
    # 0 none … 3 high (single-leg, unsupported, eyes closed). Recorded at the
    # entry's HARDEST level, so a screen reading it errs toward caution rather
    # than clearing someone on the entry-level form and handing them level D.
    balance_demand: int = 0
    requires_floor_transfer: bool = False         # must get down to and up off the floor
    joint_stress: list[ExerciseBodyRegion] = Field(default_factory=list)
    cautions: list[ExerciseCaution] = Field(default_factory=list)
    # When this should stop being a coaching prescription and become someone
    # else's. Free text, coach-facing: "supervised gym programme", "physiotherapy
    # assessment first". Non-empty does NOT mean never prescribe — it means say so.
    refer_out: list[str] = Field(default_factory=list)

    # ── Cycle-phase fit ────────────────────────────────────────────────────
    # cycle_phases_avoid: phases where this entry works AGAINST a menstruating
    # client's physiology — canonically high-intensity cardio / high-impact
    # work in the luteal phases, where elevated resting cortisol flips intense
    # training toward fat storage and muscle wasting (claim
    # cycle-aligned-exercise-by-phase, fm_specific_thin — hence WARNING-level
    # emphasis downstream, never a hard block; strength training stays fine
    # all cycle). cycle_phases_favoured: phases where this entry is a
    # particularly good fit (restorative work in menstrual/late_luteal).
    # Both empty = phase-neutral, so all existing YAML loads unchanged.
    # NEVER tag modality=pacing entries — pacing is an energy envelope, not
    # an intensity, and must survive every filter (see ExerciseModality).
    cycle_phases_avoid: list[CyclePhase] = Field(default_factory=list)
    cycle_phases_favoured: list[CyclePhase] = Field(default_factory=list)

    linked_to_topics: list[str] = Field(default_factory=list)
    linked_to_symptoms: list[str] = Field(default_factory=list)
    notes_for_coach: str = ""
    sources: list[SourceCitation] = Field(default_factory=list)
    evidence_tier: EvidenceTier = EvidenceTier.fm_specific_thin
    version: int = 1
    status: EntityStatus = EntityStatus.active
    updated_at: date
    updated_by: str

    @property
    def name_for_client(self) -> str:
        """The name to show a client. Never render `display_name` to a client."""
        return self.client_name.strip() or self.display_name

    @field_validator("slug")
    @classmethod
    def _slug_format(cls, v: str) -> str:
        if not v or not all(c.isalnum() or c == "-" for c in v) or not v.islower():
            raise ValueError(f"slug must be lowercase ascii alphanumeric with hyphens, got {v!r}")
        if v.startswith("-") or v.endswith("-") or "--" in v:
            raise ValueError(f"slug has malformed hyphens: {v!r}")
        return v

    @field_validator("balance_demand")
    @classmethod
    def _balance_demand_range(cls, v: int) -> int:
        if not 0 <= v <= 3:
            raise ValueError(f"balance_demand must be 0-3, got {v}")
        return v
