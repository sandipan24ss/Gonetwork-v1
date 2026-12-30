"""Directional supply-demand prediction from bounded buyer and dealer listing history."""
import re

SAMPLE_LIMIT = 500
DAY_MS = 86_400_000
WINDOW_MS = 30 * DAY_MS


def _similarity(left, right):
    a = set(re.findall(r"[a-z0-9]+", str(left or "").casefold()))
    b = set(re.findall(r"[a-z0-9]+", str(right or "").casefold()))
    return len(a & b) / len(a | b) if a and b else 0.0


def _trend(current, previous):
    if current > previous:
        return "rising"
    if current < previous:
        return "cooling"
    return "steady"


def predict(posts, category=None, product=None, location=None, now_ms=0):
    """Compare listing-side buyer demand and dealer supply; not completed transactions."""
    demand_now = demand_before = supply_now = supply_before = 0
    sample_count = 0
    rows = posts.values() if isinstance(posts, dict) else posts if isinstance(posts, list) else []
    for post in rows:
        if not isinstance(post, dict):
            continue
        if category and str(post.get("category") or "").casefold() != str(category).casefold():
            continue
        if product and _similarity(product, post.get("product")) < 0.25:
            continue
        if location and str(post.get("location") or "").casefold() != str(location).casefold():
            continue
        try:
            age = now_ms - int(post.get("created") or 0)
        except (TypeError, ValueError, OverflowError):
            continue
        if age < 0 or age >= WINDOW_MS * 2:
            continue
        dealer = post.get("type") == "Dealer"
        if age < WINDOW_MS:
            if dealer:
                supply_now += 1
            else:
                demand_now += 1
        else:
            if dealer:
                supply_before += 1
            else:
                demand_before += 1
        sample_count += 1

    demand_delta = demand_now - demand_before
    supply_delta = supply_now - supply_before
    projected_demand = max(0, demand_now + demand_delta)
    projected_supply = max(0, supply_now + supply_delta)
    gap = projected_demand - projected_supply
    if projected_demand == 0 and projected_supply == 0:
        balance = "insufficient_activity"
    elif projected_demand > projected_supply * 1.2:
        balance = "potential_supply_shortage"
    elif projected_supply > projected_demand * 1.2:
        balance = "potential_supply_surplus"
    else:
        balance = "roughly_balanced"

    confidence = "high" if sample_count >= 40 else "medium" if sample_count >= 10 else "low"
    return {
        "windowDays": 30,
        "current": {"buyerDemandListings": demand_now, "dealerSupplyListings": supply_now},
        "previous": {"buyerDemandListings": demand_before, "dealerSupplyListings": supply_before},
        "trends": {"demand": _trend(demand_now, demand_before), "supply": _trend(supply_now, supply_before)},
        "directionalNext30DayEstimate": {
            "buyerDemandListings": projected_demand,
            "dealerSupplyListings": projected_supply,
            "gap": gap,
        },
        "balance": balance,
        "sampleCount": sample_count,
        "sampleLimit": SAMPLE_LIMIT,
        "confidence": confidence,
        "method": "Counts buyer and dealer listings in two rolling 30-day windows, then extends the observed change one window forward.",
        "disclaimer": "Demand means buyer posts and supply means dealer listings, not units sold, inventory, orders or completed transactions. This is a lightweight directional estimate, not a statistical or guaranteed forecast.",
    }
