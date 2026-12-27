"""Deterministic, side-effect-free rules used by GoNetwork workflows."""
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class RuleResult:
    allowed: bool
    code: str = "OK"
    reason: str = ""


def evaluate_listing(clean, listing_type="Buyer", dealer_approved=False):
    """Validate already-normalised listing data; never trusts browser-supplied role flags."""
    if not isinstance(clean, dict):
        return RuleResult(False, "INVALID_LISTING", "Listing data is invalid.")
    for field, code, reason in (
        ("product", "PRODUCT_REQUIRED", "Product name is required."),
        ("category", "CATEGORY_REQUIRED", "Category is required."),
        ("location", "LOCATION_REQUIRED", "Location is required."),
        ("details", "DETAILS_REQUIRED", "Listing details are required."),
    ):
        if not clean.get(field):
            return RuleResult(False, code, reason)
    if listing_type == "Dealer" and dealer_approved is not True:
        return RuleResult(False, "DEALER_NOT_APPROVED", "Dealer approval is required.")
    price = clean.get("price")
    if (
        not isinstance(price, (int, float))
        or isinstance(price, bool)
        or (isinstance(price, float) and not math.isfinite(price))
        or price <= 0
    ):
        return RuleResult(False, "INVALID_PRICE", "A valid price is required.")
    return RuleResult(True)
