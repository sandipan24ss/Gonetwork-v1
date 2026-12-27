"""Bounded market intelligence based only on existing GoNetwork records."""
import math
import statistics
from collections import Counter

SAMPLE_LIMIT = 500
DAY_MS = 86_400_000


def _tokens(value):
    import re
    return set(re.findall(r"[a-z0-9]+", str(value or "").casefold()))


def _product_fit(query, candidate):
    a, b = _tokens(query), _tokens(candidate)
    return len(a & b) / len(a | b) if a and b else 0.0


def _finite_price(value):
    try:
        number = float(value)
        return number if math.isfinite(number) and number > 0 else None
    except (TypeError, ValueError, OverflowError):
        return None


def price_intelligence(posts, product, category=None, location=None):
    """Summarise advertised dealer prices; never represent them as completed sale prices."""
    rows = []
    for post_id, post in (posts.items() if isinstance(posts, dict) else []):
        if not isinstance(post, dict) or post.get("type") != "Dealer":
            continue
        if category and str(post.get("category") or "").casefold() != str(category).casefold():
            continue
        if _product_fit(product, post.get("product")) < 0.25:
            continue
        price = _finite_price(post.get("targetPriceValue"))
        if price is None:
            continue
        place = str(post.get("location") or "")
        location_match = bool(location and place.casefold() == str(location).casefold())
        rows.append({"id": str(post_id), "price": price, "location": place[:80],
                     "locationMatch": location_match})
    if not rows:
        return {"sampleCount": 0, "median": None, "average": None, "low": None, "high": None,
                "pricePosition": "unknown", "confidence": "low",
                "note": "No comparable advertised dealer prices were found in the sampled listings."}
    values = sorted(row["price"] for row in rows)
    median = statistics.median(values)
    quartile_low = values[max(0, int((len(values) - 1) * 0.25))]
    quartile_high = values[min(len(values) - 1, int((len(values) - 1) * 0.75))]
    return {
        "sampleCount": len(values), "median": round(median, 2),
        "average": round(statistics.mean(values), 2),
        "low": round(quartile_low, 2), "high": round(quartile_high, 2),
        "pricePosition": "below_sample_median" if len(values) >= 2 and values[0] < median
                         else "at_or_above_sample_median",
        "locationSampleCount": sum(1 for row in rows if row["locationMatch"]),
        "confidence": "high" if len(values) >= 20 else "medium" if len(values) >= 5 else "low",
        "note": "Advertised listing prices only; not verified transaction prices or guaranteed market value.",
    }


def demand_forecast(posts, category=None, product=None, location=None, now_ms=0):
    """Simple directional demand estimate from buyer posts in two rolling 30-day windows."""
    recent_count = previous_count = 0
    sample_count = 0
    for post in (posts.values() if isinstance(posts, dict) else []):
        if not isinstance(post, dict) or post.get("type") == "Dealer":
            continue
        if category and str(post.get("category") or "").casefold() != str(category).casefold():
            continue
        if product and _product_fit(product, post.get("product")) < 0.25:
            continue
        if location and str(post.get("location") or "").casefold() != str(location).casefold():
            continue
        try:
            age = now_ms - int(post.get("created") or 0)
        except (TypeError, ValueError, OverflowError):
            continue
        if 0 <= age < 30 * DAY_MS:
            recent_count += 1
            sample_count += 1
        elif 30 * DAY_MS <= age < 60 * DAY_MS:
            previous_count += 1
            sample_count += 1
    change = recent_count - previous_count
    if change > 0:
        trend = "rising"
    elif change < 0:
        trend = "cooling"
    else:
        trend = "steady"
    projected = max(0, recent_count + change)
    return {
        "recent30Days": recent_count, "previous30Days": previous_count,
        "direction": trend, "directionalNext30DayEstimate": projected,
        "sampleCount": sample_count,
        "confidence": "medium" if sample_count >= 20 else "low",
        "method": "Recent 30-day buyer-post count plus the change from the previous 30 days.",
        "disclaimer": "A lightweight directional estimate from a bounded listing sample, not a statistical or guaranteed forecast.",
    }


def dealer_trust_assessment(uid, dealer, posts, reports):
    """Explainable operational signals; not a guarantee of honesty, quality or transaction safety."""
    owned = {
        str(key): row for key, row in (posts.items() if isinstance(posts, dict) else [])
        if isinstance(row, dict) and row.get("uid") == uid
    }
    review_ids = {
        key for key, row in owned.items()
        if row.get("verificationStatus") == "review_required"
    }
    report_rows = [
        row for row in (reports.values() if isinstance(reports, dict) else [])
        if isinstance(row, dict) and row.get("status") == "open"
        and str(row.get("postId") or "") in owned
    ]
    score = 50
    signals = []
    if isinstance(dealer, dict) and dealer.get("status") == "approved" and dealer.get("verified") is True:
        score += 20
        signals.append({"code": "verified_dealer", "effect": 20, "count": 1})
    if owned:
        passed = sum(1 for row in owned.values() if row.get("verificationStatus") == "passed")
        if passed:
            effect = min(15, passed * 3)
            score += effect
            signals.append({"code": "passed_listing_checks", "effect": effect, "count": passed})
    if review_ids:
        effect = -min(20, len(review_ids) * 5)
        score += effect
        signals.append({"code": "review_required_listings", "effect": effect, "count": len(review_ids)})
    if report_rows:
        effect = -min(25, len(report_rows) * 8)
        score += effect
        signals.append({"code": "open_reports", "effect": effect, "count": len(report_rows)})
    score = max(0, min(100, score))
    return {
        "uid": uid, "score": score, "signals": signals,
        "sampledListings": len(owned), "sampleLimit": SAMPLE_LIMIT,
        "confidence": "medium" if len(owned) >= 10 else "low",
        "verified": bool(isinstance(dealer, dict) and dealer.get("status") == "approved" and dealer.get("verified") is True),
        "disclaimer": "This is an explainable operational review indicator, not a guarantee of dealer trustworthiness. Open reports are unverified allegations and require human review.",
    }
