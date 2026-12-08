"""Shared deterministic nutrient engine for the recipe library.

Reads fm-database/data/_ingredient_nutrients.yaml (canonical ingredient ->
per-100g macro/micro values + densities, IFCT 2017 / USDA reference basis)
and computes per-serving nutrients for a recipe dict by parsing its
ingredients' qty/unit into grams. No AI calls — same inputs, same outputs.

Used by:
  - compute-recipe-nutrients.py   (backfill / on-demand CLI)
  - approve-recipe-candidate.py   (recipe-inbox approval gate)

Written-back keys on a recipe (see compute_recipe_nutrients):
  nutrients_per_serving:  {kcal, protein_g, carbs_g, fat_g, fibre_g,
                           iron_mg, calcium_mg, magnesium_mg, zinc_mg,
                           potassium_mg, folate_ug, b12_ug, vit_d_ug,
                           vit_c_mg, omega3_mg}
  nutrient_coverage_pct:  share of estimated ingredient mass (water excluded)
                          that matched the table — below LOW_COVERAGE the
                          rich_in tags are withheld. Unmatched lines are
                          SIZED (see UNKNOWN_ENTRY), not flat-rated, so a
                          heavy missing ingredient actually shows up here
  rich_in:                per-serving threshold badges (see RICH_IN_THRESHOLDS)
  nutrient_basis:         "ingredient_table_v1"
  nutrients_computed_at:  ISO date

kcal_per_serving is what the client app multiplies by the menu portion for a
meal's calories (meal-macros.ts mealKcal), so it must be THIS figure:
apply_to_recipe keeps kcal_per_serving / approx_kcal_per_serving / kcal_total
/ protein_g in step with nutrients_per_serving wherever a recipe carries them
(8 Dec 2026 — 119 recipes still showed a stale June ai_haiku figure, e.g.
vegetable paniyaram at 61 kcal a serving against 303 from its own
ingredients). fm-database/tests/test_recipe_kcal_consistency.py pins it.
"""
from __future__ import annotations

import re
from datetime import date
from pathlib import Path
from typing import Any

import yaml

SCRIPTS_DIR = Path(__file__).resolve().parent
FMDB_ROOT = SCRIPTS_DIR.parent.parent / "fm-database"
TABLE_PATH = FMDB_ROOT / "data" / "_ingredient_nutrients.yaml"

NUTRIENT_KEYS = [
    "kcal", "protein_g", "carbs_g", "fat_g", "fibre_g",
    "iron_mg", "calcium_mg", "magnesium_mg", "zinc_mg", "potassium_mg",
    "folate_ug", "b12_ug", "vit_d_ug", "vit_c_mg", "omega3_mg",
]

# Per-serving thresholds for a rich_in badge (~15-20% of adult daily need).
RICH_IN_THRESHOLDS = {
    "protein": ("protein_g", 12),
    "fibre": ("fibre_g", 5),
    "iron": ("iron_mg", 3),
    "calcium": ("calcium_mg", 150),
    "magnesium": ("magnesium_mg", 70),
    "zinc": ("zinc_mg", 2),
    "potassium": ("potassium_mg", 500),
    "folate": ("folate_ug", 80),
    "b12": ("b12_ug", 0.6),
    "vitamin-c": ("vit_c_mg", 20),
    "vitamin-d": ("vit_d_ug", 2),
    "omega-3": ("omega3_mg", 500),
}

LOW_COVERAGE = 70.0  # % matched mass below which rich_in is withheld

# An ingredient the table does not carry is still SIZED, against this stand-in,
# so the coverage denominator gets its real mass. Flat-rating every unmatched
# line at 30 g made coverage a near-meaningless number in both directions: a
# missing DOMINANT ingredient barely dented it (1.5 cup of untabled atta
# counted as 30 g, so a paratha with no flour in the table still reported 92%
# coverage and kept its rich_in badges), while a missing pinch of spice was
# penalised as though it were 30 g of food.
UNKNOWN_ENTRY: dict = {"category": "other", "density": {}}
UNSIZEABLE_GRAMS = 30.0  # genuinely cannot estimate — qty/unit give nothing


def load_thresholds() -> tuple[dict, float]:
    """rich_in thresholds + the coverage floor, from the shared table.

    They live in `_ingredient_nutrients.yaml` `_meta` so the TypeScript side can
    read the SAME numbers when it recomputes a per-client adapted recipe, rather
    than carrying a hand-copied second set that drifts. The literals above stay
    as the fallback for a table that predates the block.
    """
    try:
        meta = (yaml.safe_load(TABLE_PATH.read_text(encoding="utf-8")) or {}).get("_meta") or {}
        t = meta.get("rich_in_thresholds")
        lc = meta.get("low_coverage_pct")
        if isinstance(t, dict) and t:
            parsed = {k: (v["field"], float(v["min"])) for k, v in t.items()}
            return parsed, float(lc) if lc is not None else LOW_COVERAGE
    except Exception:
        pass
    return RICH_IN_THRESHOLDS, LOW_COVERAGE

# ---------------------------------------------------------------- normalize

_PREP_WORDS = (
    r"(finely |coarsely |freshly |roughly |thinly )?"
    r"(chopped|grated|diced|sliced|minced|cubed|melted|peeled|ground|crushed|"
    r"shredded|julienned|torn|beaten|whisked|soaked|sprouted|steamed|boiled|"
    r"cooked|roasted|toasted|powdered|juiced|halved|quartered|pitted|deseeded|"
    r"seeded|cored|trimmed|washed|rinsed|drained|packed|heaped|heaping|mashed|"
    r"pureed|blanched|cleaned|sectioned|slit|dissolved.*|cut.*|in batons|"
    r"about.*|plus.*|for garnish|for serving|for topping|for cooking|"
    r"for frying|for drizzling|for soaking|for steaming|to bind|to thicken|"
    r"well rinsed|no stems|crumbled)"
)

_DROP_SEGMENT = re.compile(
    rf"({_PREP_WORDS}|to taste|optional|as needed|as named|room temperature|"
    rf"at room temperature|warmed?|cold|extra|divided|white|hemp seeds|"
    rf"orange zest|.*bunch|.*block|if using)( .*)?"
)


def normalize_item(item: str) -> str:
    """Collapse a free-text ingredient line to a matchable phrase."""
    s = str(item or "").strip().lower()
    m = re.match(r"^for [^:]+:\s*(.+)$", s)
    if m:
        s = m.group(1)
    s = re.sub(r"\([^)]*\)", "", s)
    s = re.sub(
        r"^[\d\s/.\-¼½¾–]+(tsp|tbsp|cups?|inch(es)?|cloves?|pinch(es)?|g\b|oz\b)?\s+",
        "", s,
    )
    parts = [p.strip() for p in s.split(",")]
    keep = [parts[0]]
    for p in parts[1:]:
        if not _DROP_SEGMENT.fullmatch(p):
            keep.append(p)
    s = ", ".join(keep)
    # "A, B, or C milk" constructions: the trailing noun distributes across the
    # alternatives — "almond, sunflower, or cow's milk" is a MILK, not almonds.
    if re.search(r"\bmilks?\b", s) and "coconut milk" not in s and "buttermilk" not in s:
        for alt in re.split(r"\s+or\s+|,", s):
            if re.search(r"\bmilks?\b", alt):
                s = alt.strip()
                break
    # sprouted mung in any phrasing ("whole green mung beans, sprouted") is the
    # hydrated sprout, not the dry bean — 7x lighter per cup
    if "sprout" in str(item).lower() and re.search(r"\bmo?ong|mung\b", s):
        return "sprouted mung beans"
    s = re.split(r"\s+or\s+|\s*/\s*", s)[0]
    s = re.split(r"\s+and\s+", s)[0]
    s = re.sub(r"^(?:a\s+)?pinch(?:es)?\s+(?:of\s+)?", "", s)
    s = re.sub(r"^(?:a\s+)?few\s+", "", s)
    s = re.sub(r"\s+", " ", s).strip(" ,.-+")
    return s


# ------------------------------------------------------------------ matcher

class NutrientTable:
    def __init__(self, path: Path = TABLE_PATH):
        raw = yaml.safe_load(path.read_text()) or {}
        self.entries: dict[str, dict] = {
            k: v for k, v in raw.items() if not k.startswith("_")
        }
        self.alias_index: dict[str, str] = {}
        for key, spec in self.entries.items():
            self.alias_index.setdefault(key.replace("-", " "), key)
            for a in spec.get("aliases") or []:
                self.alias_index.setdefault(str(a).lower(), key)
        # longest-first so "coconut sugar" wins over "coconut"
        self.sorted_aliases = sorted(self.alias_index, key=len, reverse=True)
        self._scanner_cache: "re.Pattern[str] | None" = None
        self._match_res: "list[tuple[str, re.Pattern[str]]] | None" = None

    def match(self, norm: str) -> str | None:
        if norm in self.alias_index:
            return self.alias_index[norm]
        # word-boundary substring, tolerant of a trailing plural s/es. The
        # patterns are compiled once: rebuilding ~2,000 of them per call
        # overflowed re's own cache and made a full-library recompute ~20 s.
        if self._match_res is None:
            self._match_res = [
                (a, re.compile(rf"(?<![a-z]){re.escape(a)}(?:e?s)?(?![a-z])"))
                for a in self.sorted_aliases if len(a) >= 4
            ]
        for a, rx in self._match_res:
            if rx.search(norm):
                return self.alias_index[a]
        return None

    #  An alias that names MORE THAN ONE food. The table carries 27 of these —
    #  `kale` has the literal alias "kale, swiss chard leaves", `sweet-potato`
    #  has "cubed sweet potatoes, white potatoes" — pasted in from ingredient
    #  lines rather than authored as spellings of one food.
    #
    #  They are harmless to `match`, which only ever returns one key anyway,
    #  and they are poison to `match_all`: being the longest thing that matches,
    #  they claim the whole span and the second food inside them never surfaces.
    #  A hypothyroid client's cabbage disappeared inside carrot's "shredded
    #  carrots, cabbage" exactly that way.
    #
    #  The test is structural, not a blocklist: a real compound food name
    #  ("sweet potato", "black pepper") never contains a comma or a standalone
    #  and/or. That matters — a rule like "drop any alias containing another
    #  key's alias" would also drop "sweet potato" for containing "potato",
    #  which is the specificity `match_all` exists to protect.
    _MULTI_FOOD_ALIAS = re.compile(r",|\b(?:and|or|plus)\b")

    # One alternation over every usable alias, LONGEST FIRST. Python's `re`
    # takes the first alternative that matches at a position, so ordering by
    # length is what makes the longest alias win there — the same preference
    # `match` gets from its longest-first loop.
    @property
    def _scanner(self):
        if self._scanner_cache is None:
            usable = [
                a for a in self.sorted_aliases
                if len(a) >= 4 and not self._MULTI_FOOD_ALIAS.search(a)
            ]
            self._scanner_cache = re.compile(
                r"(?<![a-z])(" + "|".join(re.escape(a) for a in usable) + r")(?:e?s)?(?![a-z])"
            )
        return self._scanner_cache

    def match_all(self, text: str) -> set[str]:
        """EVERY food named in a text, one key per MENTION.

        `match` answers "which food is this text?" — one key, longest alias
        wins. That is right for a nutrient line, which is exactly one food.
        It is wrong wherever a text can name SEVERAL foods: a dish string
        "Ragi roti" is both a millet and a wheat flatbread, and returning only
        the winner silently dropped the other. `food_cautions.py` screened
        whole dish names through `match` and lost a Hashimoto's client's ragi
        that way.

        The fix is one key per MENTION, not one key per text — longest-wins
        per mention is itself load-bearing and MUST survive:

          * "foxtail millet" is `millet-foxtail`, never also `millet-generic`.
            Foxtail is deliberately uncautioned for goitrogens (see
            `_food_cautions.yaml`); letting the bare word "millet" fire
            alongside it re-flags the one millet that is the safe substitute.
          * "sweet potato" is `sweet-potato`, never also `potato`.

        `finditer` over a longest-first alternation gives exactly that: matches
        are non-overlapping, and at each position the longest alias wins. So a
        mention is consumed by its most specific name and the generic one
        cannot also claim it.
        """
        out: set[str] = set()
        s = str(text or "").lower()
        if not s.strip():
            return out
        if s in self.alias_index:
            out.add(self.alias_index[s])
        for m in self._scanner.finditer(s):
            out.add(self.alias_index[m.group(1)])
        return out


# --------------------------------------------------------------- qty parser

_FRACTIONS = {"¼": 0.25, "½": 0.5, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3}


def parse_qty(qty: Any) -> float | None:
    """'1' -> 1.0, '8-10' -> 9.0, '1 1/2' -> 1.5, 'to taste' -> 0."""
    if qty is None:
        return None
    if isinstance(qty, (int, float)):
        return float(qty)
    s = str(qty).strip().lower()
    if not s:
        return None
    if s in ("to taste", "as needed", "a little", "little", "optional"):
        return 0.0
    if s in ("a few", "few"):
        return 3.0
    for ch, val in _FRACTIONS.items():
        s = s.replace(ch, f" {val} ")
    # "1½" became "1 0.5" above — a whole number plus a vulgar fraction is a
    # sum. Without this "1½ cups besan" read as 1 cup.
    s = re.sub(r"(?<![\d.])(\d+)\s+(0\.\d+)", lambda m: str(int(m.group(1)) + float(m.group(2))), s)
    s = s.replace("–", "-").replace("—", "-")
    s = re.sub(r"\s*-\s*", "-", s).strip()
    m = re.match(r"^(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)$", s)
    if m:
        return (float(m.group(1)) + float(m.group(2))) / 2
    m = re.match(r"^(\d+)\s+(\d+)/(\d+)$", s)
    if m:
        return float(m.group(1)) + float(m.group(2)) / float(m.group(3))
    m = re.match(r"^(\d+)/(\d+)$", s)
    if m:
        return float(m.group(1)) / float(m.group(2))
    m = re.match(r"^(\d+(?:\.\d+)?)", s)
    if m:
        return float(m.group(1))
    if "half" in s:
        return 0.5
    return None


_EMBEDDED_QTY = re.compile(
    r"^\s*([\d/.\s\-–¼½¾⅓⅔]*[\d¼½¾⅓⅔][\d/.\s\-–¼½¾⅓⅔]*)\s*"
    r"(tsp|tbsp|cups?|g|kg|ml|oz|lb|pinch(?:es)?|inch(?:es)?|cloves?|leaves)?\s+(.+)$"
)


def extract_embedded_qty(raw_item: str) -> tuple[str, str] | None:
    """Some recipes carry the amount inside the item string with no qty/unit
    fields — e.g. {'item': '3 eggs'} or {'item': '1 tsp coconut oil'}.
    Returns (qty, unit) when the leading amount parses, else None."""
    m = _EMBEDDED_QTY.match(str(raw_item or ""))
    if m:
        return m.group(1).strip(), (m.group(2) or "").strip()
    # The amount can also come AFTER the food — "Kodo millet, 100 g",
    # "Moong dal, whole — 1/2 cup", "apple, medium 1 (150 g)". Only a number
    # WITH a unit counts here, so "juice of 1 lime" is left alone.
    t = _TRAILING_QTY.search(str(raw_item or ""))
    if t:
        return t.group(1).strip(), t.group(2).strip()
    return None


_TRAILING_QTY = re.compile(
    r"(?<![\w/.])(\d+(?:\.\d+)?(?:\s+\d+/\d+|/\d+)?|[¼½¾⅓⅔])\s*"
    r"(tsp|tbsp|cups?|g|kg|ml|oz|lb)(?![a-z])"
)


_SIZE_FACTORS = {"small": 0.7, "medium": 1.0, "large": 1.4}

# fixed gram weights for fuzzy units (per unit)
_FUZZY_UNIT_GRAMS = {
    "pinch": 0.3, "pinches": 0.3, "pinch each": 0.3,
    "dash": 0.5,
    "squeeze": 5.0,
    "sprig": 1.0, "sprigs": 1.0, "few sprigs": 1.0,
    "wedge": 10.0, "wedges": 10.0, "few wedges": 10.0,
    "cube": 10.0, "cubes": 10.0,
    "ring": 10.0, "rings": 10.0,
    "stalk": 40.0, "stalks": 40.0,
    "clove": 3.0, "cloves": 3.0,
    "drizzle": 5.0, "small drizzle": 5.0,
    "batch": 0.0,
}


def _cup_grams(entry: dict, norm_item: str = "") -> float:
    d = (entry.get("density") or {})
    # Same idea as piece_g_by_alias: peanut butter is filed under `peanuts`
    # (so a peanut screen still sees it) but a cup of it weighs 258 g, not 146.
    by_alias = d.get("cup_g_by_alias") or {}
    for alias in sorted(by_alias, key=len, reverse=True):
        if re.search(rf"(?<![a-z]){re.escape(alias)}(?:e?s)?(?![a-z])", norm_item):
            return float(by_alias[alias])
    g = d.get("g_per_cup")
    return float(g) if g else 120.0


def _piece_grams(entry: dict, category: str, norm_item: str = "") -> float:
    d = (entry.get("density") or {})
    # One entry can hold foods of very different piece sizes: `onion` carries
    # spring onion and shallot as aliases (they must stay onion for the
    # allium / raw-onion screens), but a spring onion is ~15 g, not a 110 g
    # onion — "3 spring onions" was read as a third of a kilo of onion.
    by_alias = d.get("piece_g_by_alias") or {}
    for alias in sorted(by_alias, key=len, reverse=True):
        if re.search(rf"(?<![a-z]){re.escape(alias)}(?:e?s)?(?![a-z])", norm_item):
            return float(by_alias[alias])
    g = d.get("g_per_piece")
    if g:
        return float(g)
    # a "piece" of a nut or spice is grams, not a 50g chunk — "10 almonds"
    # must not read as half a kilo of almonds
    return {
        "vegetable": 100.0, "fruit": 130.0, "leafy": 50.0,
        "nut_seed": 2.0, "spice": 1.0, "herb": 2.0, "dried_fruit": 10.0,
        "oil_fat": 5.0, "sweetener": 5.0,
    }.get(category, 30.0)


def ingredient_grams(qty: Any, unit: Any, entry: dict, norm_item: str) -> float | None:
    """Best-effort grams for one ingredient row. None = cannot estimate."""
    q = parse_qty(qty)
    unit_s = str(unit or "").strip().lower()
    # units like "eggs or 1 cup beans" / "chilies (or 1/4 tsp cayenne)" are
    # noun echoes with an alternative baked in — keep the first alternative
    unit_s = re.sub(r"\([^)]*\)", "", unit_s)
    unit_s = re.split(r"\s+or\s+", unit_s)[0].strip()
    # spelled-out units: "2 tablespoon" fell through to the noun-echo branch
    # and was read as 2 PIECES (60 g of wine in a soup, 8 x 30 g of soba)
    unit_s = re.sub(r"^heaping\s+", "", unit_s)
    unit_s = re.sub(r"^tablespoons?\b", "tbsp", unit_s)
    unit_s = re.sub(r"^teaspoons?\b", "tsp", unit_s)
    unit_s = re.sub(r"^ounces?\b", "oz", unit_s)
    unit_s = re.sub(r"^quarts\b", "quart", unit_s)
    category = entry.get("category", "other")
    cup = _cup_grams(entry, norm_item)

    # unit strings that carry their own quantity semantics
    if unit_s in ("to taste",):
        return 0.0
    if unit_s in _FUZZY_UNIT_GRAMS:
        return (q if q not in (None, 0) else 1.0) * _FUZZY_UNIT_GRAMS[unit_s]
    if "handful" in unit_s:
        base = 20.0 if category in ("leafy", "herb") else 30.0
        if "small" in unit_s:
            base *= 0.6
        return (q if q not in (None, 0) else 1.0) * base
    if "leaves" in unit_s or unit_s == "leaf" or "leaf" in unit_s:
        per_leaf = (entry.get("density") or {}).get("g_per_leaf") or 0.5
        return (q if q not in (None, 0) else 5.0) * float(per_leaf)
    if "bunch" in unit_s:
        return (q if q not in (None, 0) else 1.0) * (75.0 if category in ("herb", "leafy") else 100.0)

    if q is None:
        if unit_s == "":
            # No amount anywhere ("salt", "ghee to cook", garnish rows):
            # one piece when countable, else a modest category default.
            d = entry.get("density") or {}
            if d.get("g_per_piece") or d.get("piece_g_by_alias"):
                return _piece_grams(entry, category, norm_item)
            return {
                "spice": 2.0, "herb": 3.0, "oil_fat": 5.0, "condiment": 5.0,
                "sweetener": 5.0, "liquid": 0.0, "leafy": 10.0,
                "nut_seed": 10.0, "dairy": 20.0, "protein": 50.0,
                "vegetable": 30.0, "fruit": 30.0,
            }.get(category, 20.0)
        return None
    if q == 0:
        return 0.0

    # compound units like "tbsp + 2 tsp", "tbsp plus 1 tsp" — approximate up
    if "tbsp" in unit_s and "tsp" in unit_s:
        return q * cup / 16 + 2 * cup / 48
    if unit_s.startswith("tsp"):
        return q * cup / 48
    if unit_s.startswith("tbsp"):
        return q * cup / 16
    if unit_s.startswith("cup"):
        packed = 1.2 if "packed" in unit_s else 1.0
        return q * cup * packed
    if unit_s in ("g", "gram", "grams", "gm"):
        return q
    if unit_s in ("kg",):
        return q * 1000
    if unit_s in ("ml",):
        return q  # ~1 g/ml for the liquids in this library
    if unit_s in ("l", "litre", "liter"):
        return q * 1000
    if unit_s == "oz" or "oz" in unit_s:
        return q * 28.35
    if unit_s == "lb":
        return q * 453.6
    if unit_s == "quart":
        return q * 4 * cup
    if "inch" in unit_s:
        return q * 6.0  # fresh ginger / turmeric root per inch
    if unit_s == "head":
        return q * 400.0
    if unit_s in ("part", "parts"):
        return q * cup / 48  # spice-mix proportions: read one part as one tsp
    if unit_s in _SIZE_FACTORS:
        return q * _piece_grams(entry, category, norm_item) * _SIZE_FACTORS[unit_s]
    if unit_s in ("piece", "pieces", "whole", "") or unit_s.startswith("whole "):
        return q * _piece_grams(entry, category, norm_item)
    # unit is itself a noun echo ("lemon", "lime", "almonds", "eggs...") —
    # treat as pieces of the matched entry
    if re.fullmatch(r"[a-z' \-]+", unit_s):
        size = next((f for w, f in _SIZE_FACTORS.items() if w in unit_s), 1.0)
        return q * _piece_grams(entry, category, norm_item) * size
    return None


def parse_servings(val: Any) -> float:
    q = parse_qty(val)
    if q and q > 0:
        return q
    return 2.0


# ------------------------------------------------------------------ compute

def compute_recipe_nutrients(recipe: dict, table: NutrientTable) -> dict:
    """Returns {per_serving, coverage_pct, rich_in, unmatched, notes}."""
    totals = {k: 0.0 for k in NUTRIENT_KEYS}
    matched_mass = 0.0
    total_mass = 0.0
    unmatched: list[str] = []
    notes: list[str] = []
    # Per-ingredient-line record. The totals above are a plain linear sum over
    # these, so anything that REMOVES a line (a per-client adaptation that leaves
    # the onion out) can re-derive the totals exactly by subtraction — without a
    # second copy of the matcher in another language. See recipe-nutrients.ts.
    lines: list[dict] = []

    # Steeped-and-strained drinks (jeera water, digestive teas): the seeds and
    # herbs are discarded, only a water-soluble fraction is consumed. Count
    # spices/herbs at 20% so a fennel tea doesn't score like a fennel snack.
    is_strained_drink = "drink" in (recipe.get("meal_type") or []) and any(
        "strain" in str(s).lower() for s in recipe.get("steps") or []
    )

    servings = parse_servings(recipe.get("servings"))

    for idx, ing in enumerate(recipe.get("ingredients") or []):
        if not isinstance(ing, dict):
            continue
        raw = str(ing.get("item", ""))
        norm = normalize_item(raw)
        if not norm:
            continue
        qty, unit = ing.get("qty"), ing.get("unit")
        if qty in (None, "") and unit in (None, ""):
            embedded = extract_embedded_qty(raw)
            if embedded:
                qty, unit = embedded
        key = table.match(norm)
        if key is None:
            unmatched.append(raw)
            # Size it against UNKNOWN_ENTRY anyway: the mass is what coverage
            # is measured against, and we know "1.5 cup" of SOMETHING even when
            # we don't know what. Nutrients stay zero — only the denominator
            # moves, so coverage reports the real size of the gap.
            grams = ingredient_grams(qty, unit, UNKNOWN_ENTRY, norm)
            if grams is None:
                grams = UNSIZEABLE_GRAMS
            total_mass += grams
            lines.append({"i": idx, "key": None, "g": float(grams)})
            continue
        entry = table.entries[key]
        if key in ("water", "broth"):
            # zero-nutrient carriers — keep out of the coverage denominator
            lines.append({"i": idx, "key": key, "g": 0.0})
            continue
        grams = ingredient_grams(qty, unit, entry, norm)
        if grams is None:
            notes.append(f"could not size: {raw!r}")
            total_mass += UNSIZEABLE_GRAMS
            unmatched.append(raw)
            lines.append({"i": idx, "key": None, "g": UNSIZEABLE_GRAMS})
            continue
        total_mass += grams
        matched_mass += grams
        factor = 1.0
        if is_strained_drink and entry.get("category") in ("spice", "herb"):
            factor = 0.2
        # Sabzi/soup templates measure "2 cups moong" as COOKED volume — more
        # than ~100g of DRY legume per serving is not a real home recipe, so
        # reinterpret the cups as cooked legume (≈0.34x nutrients per gram).
        if (
            entry.get("category") == "dal_legume"
            and entry.get("basis") == "dry"
            and str(unit or "").strip().lower().startswith("cup")
            and grams / servings > 100
        ):
            factor *= 0.34
            notes.append(f"read as cooked volume: {raw!r}")
        per100 = entry.get("per_100g") or {}
        for k in NUTRIENT_KEYS:
            totals[k] += float(per100.get(k) or 0.0) * grams * factor / 100.0
        # Mass and nutrients use DIFFERENT grams: coverage counts the whole
        # ingredient, while the strained-drink / cooked-volume rules discount
        # what is actually absorbed. Both are recorded — `g` is the mass that
        # goes into coverage, `f` the factor applied to the nutrients — so a
        # consumer never has to know which rule fired, only how to multiply.
        # Full precision, deliberately: the consumer re-derives per-serving
        # figures that are then ROUNDED to 1dp, so a 4th-decimal difference in
        # the grams is enough to tip a value across a rounding boundary and
        # make the two sides disagree.
        line = {"i": idx, "key": key, "g": float(grams)}
        if factor != 1.0:
            line["f"] = float(factor)
        lines.append(line)

    per_serving = {}
    for k in NUTRIENT_KEYS:
        v = totals[k] / servings
        per_serving[k] = round(v, 1) if v < 100 else round(v)

    coverage = 100.0 * matched_mass / total_mass if total_mass > 0 else 0.0
    coverage = round(coverage, 1)

    rich_in = []
    thresholds, low_coverage = load_thresholds()
    if coverage >= low_coverage:
        for tag, (field, threshold) in thresholds.items():
            if per_serving.get(field, 0) >= threshold:
                rich_in.append(tag)

    if per_serving["kcal"] > 1500:
        notes.append("kcal/serving > 1500 — check qty parsing")

    return {
        "per_serving": per_serving,
        "coverage_pct": coverage,
        "rich_in": rich_in,
        "unmatched": unmatched,
        "notes": notes,
        "lines": lines,
        "servings": servings,
    }


def apply_to_recipe(recipe: dict, result: dict) -> None:
    """Mutate recipe dict with the computed block (order-preserving append)."""
    recipe["nutrients_per_serving"] = result["per_serving"]
    recipe["nutrient_coverage_pct"] = result["coverage_pct"]
    recipe["rich_in"] = result["rich_in"]
    recipe["nutrient_basis"] = "ingredient_table_v1"
    recipe["nutrients_computed_at"] = date.today().isoformat()
    # The per-line breakdown the per-client adaptation subtracts from.
    recipe["nutrient_lines"] = result["lines"]
    recipe["nutrient_servings"] = result["servings"]
    sync_kcal_fields(recipe)


def sync_kcal_fields(recipe: dict) -> None:
    """Make the recipe's other calorie / protein fields agree with
    nutrients_per_serving. Only fields the recipe already carries are touched
    (an approx-only recipe does not gain a kcal_per_serving the app would
    start reading). kcal_total = per serving x servings."""
    ps = recipe.get("nutrients_per_serving") or {}
    if "kcal" not in ps:
        return
    k = int(round(float(ps["kcal"])))
    if "kcal_per_serving" in recipe and recipe["kcal_per_serving"] != k:
        recipe["kcal_per_serving"] = k
        recipe["kcal_computed_at"] = date.today().isoformat()
    if "kcal_per_serving" in recipe:
        recipe["kcal_basis"] = "ingredient_table_v1"
    if "approx_kcal_per_serving" in recipe:
        recipe["approx_kcal_per_serving"] = k
    if "kcal_total" in recipe:
        recipe["kcal_total"] = int(round(k * parse_servings(recipe.get("servings"))))
    if "protein_g" in recipe and "protein_g" in ps:
        recipe["protein_g"] = ps["protein_g"]
