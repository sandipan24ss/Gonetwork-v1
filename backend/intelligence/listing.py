"""Versioned multi-stage listing verification. Advisory signals require human review."""
import difflib
import math
import statistics

import core
from . import rules

SAMPLE_LIMIT = 500
PIPELINE_VERSION = 2


def _normal(value):
    return " ".join(str(value or "").casefold().split())


def _product_similarity(left, right):
    return difflib.SequenceMatcher(None, _normal(left), _normal(right)).ratio()


def _price_outlier(clean, store):
    """Only compare against at least five similar advertised dealer prices."""
    try:
        price = float(clean.get("price"))
    except (TypeError, ValueError, OverflowError):
        return False, 0
    if not math.isfinite(price) or price <= 0:
        return False, 0
    product = clean.get("product")
    category = _normal(clean.get("category"))
    prices = []
    recent = store.recent("posts", SAMPLE_LIMIT)
    for post in (recent.values() if isinstance(recent, dict) else []):
        if not isinstance(post, dict) or post.get("type") != "Dealer":
            continue
        if _normal(post.get("category")) != category:
            continue
        if _product_similarity(product, post.get("product")) < 0.85:
            continue
        try:
            value = float(post.get("targetPriceValue"))
        except (TypeError, ValueError, OverflowError):
            continue
        if math.isfinite(value) and value > 0:
            prices.append(value)
    if len(prices) < 5:
        return False, len(prices)
    median = statistics.median(prices)
    return price < median * 0.2 or price > median * 5, len(prices)


def verify_listing(store, clean, listing_type="Buyer", dealer_approved=False, exclude_post_id=None):
    """Run deterministic, duplicate, content and advertised-price checks on normalized data.

    Hard rule failures reject the listing. Ambiguous duplicate or extreme price signals are
    advisory and set review_required; they are never proof of wrongdoing.
    """
    decision = rules.evaluate_listing(clean, listing_type, dealer_approved)
    if not decision.allowed:
        return {
            "status": "rejected", "checks": {"rules": False, "dealerEligibility": False,
            "duplicate": False, "contentQuality": False, "priceOutlier": False},
            "flags": [{"code": decision.code, "reason": decision.reason}],
            "checkedAt": core.now_ms(), "version": PIPELINE_VERSION,
            "stages": ["rules"],
        }

    duplicate = False
    product = _normal(clean.get("product"))
    location = _normal(clean.get("location"))
    category = _normal(clean.get("category"))
    recent = store.recent("posts", SAMPLE_LIMIT)
    for post_id, post in (recent.items() if isinstance(recent, dict) else []):
        if post_id == exclude_post_id or not isinstance(post, dict):
            continue
        if _normal(post.get("category")) != category or _normal(post.get("location")) != location:
            continue
        if _product_similarity(product, post.get("product")) >= 0.92:
            duplicate = True
            break

    details = _normal(clean.get("details"))
    content_quality = len(details) >= 10 and len(set(details.split())) >= 3
    price_outlier, price_sample = _price_outlier(clean, store)
    dealer_ok = listing_type != "Dealer" or dealer_approved is True

    flags = []
    if duplicate:
        flags.append({"code": "POSSIBLE_DUPLICATE", "reason": "A very similar listing exists in the same category and location."})
    if not content_quality:
        flags.append({"code": "LOW_INFORMATION_DETAILS", "reason": "Add a clearer description with useful product details."})
    if price_outlier:
        flags.append({"code": "PRICE_OUTLIER", "reason": "The advertised price is far outside the sampled comparable dealer prices; verify it."})

    status = "review_required" if flags else "passed"
    return {
        "status": status,
        "checks": {
            "rules": True, "dealerEligibility": dealer_ok, "duplicate": not duplicate,
            "contentQuality": content_quality, "priceOutlier": not price_outlier,
        },
        "flags": flags,
        "checkedAt": core.now_ms(),
        "version": PIPELINE_VERSION,
        "stages": ["rules", "dealer_eligibility", "duplicate_detection", "content_quality", "price_outlier"],
        "sample": {"posts": len(recent) if isinstance(recent, dict) else 0,
                   "comparableDealerPrices": price_sample},
        "disclaimer": "Automated checks are advisory. Review flags are not proof of fraud or misconduct.",
    }
