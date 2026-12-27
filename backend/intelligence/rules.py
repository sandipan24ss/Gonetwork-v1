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


def evaluate_group(min_members, max_members, days, price):
    """Deterministic group-buy constraints after request fields are normalised."""
    try:
        minimum, maximum, duration = int(min_members), int(max_members), int(days)
        amount = float(price)
    except (TypeError, ValueError, OverflowError):
        return RuleResult(False, "INVALID_GROUP", "Group-buy settings are invalid.")
    if minimum < 2 or maximum < minimum or maximum > 1000:
        return RuleResult(False, "INVALID_MEMBER_RANGE", "Member limits must be between 2 and 1,000.")
    if duration < 1 or duration > 30:
        return RuleResult(False, "INVALID_DURATION", "Group-buy duration must be between 1 and 30 days.")
    if not math.isfinite(amount) or amount <= 0:
        return RuleResult(False, "INVALID_PRICE", "A valid target price is required.")
    return RuleResult(True)


def evaluate_dealer_eligibility(dealer_record):
    """Return the authoritative database-backed dealer eligibility decision."""
    row = dealer_record if isinstance(dealer_record, dict) else {}
    if row.get("status") != "approved" or row.get("verified") is not True:
        return RuleResult(False, "DEALER_NOT_APPROVED", "Dealer approval is required.")
    return RuleResult(True)
