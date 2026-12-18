"""Kitchen swaps that need a product carry a client-facing buy link (18 Dec 2026)."""
from pathlib import Path

import yaml

from fmdb.models import CookingAdjustment

DATA = Path(__file__).resolve().parents[1] / "data" / "cooking_adjustments"


def _load(slug):
    return CookingAdjustment(**yaml.safe_load((DATA / f"{slug}.yaml").read_text()))


def test_product_swaps_have_https_buy_links():
    for slug in ("potassium-enriched-salt-swap", "hibiscus-roselle-tea-for-bp", "natural-cocoa-not-dutch-processed"):
        ca = _load(slug)
        assert ca.buy_links, slug
        assert all(l.url.startswith("https://") and l.label for l in ca.buy_links), slug


def test_potassium_salt_names_the_raas_and_kidney_stop():
    text = " ".join(_load("potassium-enriched-salt-swap").cautions).lower()
    for word in ("kidney", "telmisartan", "ramipril", "spironolactone"):
        assert word in text, word
