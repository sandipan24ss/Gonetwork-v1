"""Listing verification pipeline. Duplicate signals require review, not automatic punishment."""
import core
from . import rules


def verify_listing(store, clean, listing_type="Buyer", dealer_approved=False, exclude_post_id=None):
    decision = rules.evaluate_listing(clean, listing_type, dealer_approved)
    if not decision.allowed:
        return {"status": "rejected", "checks": {"rules": False},
                "flags": [{"code": decision.code, "reason": decision.reason}]}

    duplicate = False
    product = str(clean.get("product") or "").casefold().strip()
    location = str(clean.get("location") or "").casefold().strip()
    # Keep the first version bounded; later we can move this to a dedicated indexed search.
    recent = store.recent("posts", 300)
    for post_id, post in (recent.items() if isinstance(recent, dict) else []):
        if post_id == exclude_post_id or not isinstance(post, dict):
            continue
        if str(post.get("product") or "").casefold().strip() == product and str(post.get("location") or "").casefold().strip() == location:
            duplicate = True
            break

    return {
        "status": "review_required" if duplicate else "passed",
        "checks": {"rules": True, "dealerEligibility": listing_type != "Dealer" or dealer_approved is True,
                   "duplicate": duplicate},
        "flags": [{"code": "POSSIBLE_DUPLICATE", "reason": "A similar recent listing exists."}] if duplicate else [],
        "checkedAt": core.now_ms(),
        "version": 1,
    }
