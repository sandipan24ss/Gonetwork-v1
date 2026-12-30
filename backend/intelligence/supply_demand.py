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


def _wilson_interval(successes, total, z=1.96):
    """95% Wilson score interval for an observed binary share, returned as percentages."""
    if total <= 0:
        return None
    proportion = successes / total
    z2 = z * z
    denominator = 1 + z2 / total
    centre = (proportion + z2 / (2 * total)) / denominator
    margin = (z * ((proportion * (1 - proportion) / total + z2 / (4 * total * total)) ** 0.5)
              / denominator)
    return [round(max(0.0, centre - margin) * 100, 1),
            round(min(1.0, centre + margin) * 100, 1)]


def _change_pct(current, previous):
    if previous == 0:
        return 0.0 if current == 0 else None
    return round((current - previous) / previous * 100, 1)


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
    current_total = demand_now + supply_now
    demand_share = round(demand_now / current_total * 100, 1) if current_total else None
    return {
        "windowDays": 30,
        "current": {"buyerDemandListings": demand_now, "dealerSupplyListings": supply_now},
        "previous": {"buyerDemandListings": demand_before, "dealerSupplyListings": supply_before},
        "trends": {"demand": _trend(demand_now, demand_before), "supply": _trend(supply_now, supply_before)},
        "longitudinalComparison": {
            "demandDelta": demand_delta,
            "supplyDelta": supply_delta,
            "demandChangePct": _change_pct(demand_now, demand_before),
            "supplyChangePct": _change_pct(supply_now, supply_before),
        },
        "observedCurrentMix": {
            "buyerDemandSharePct": demand_share,
            "buyerDemandShare95WilsonCI": _wilson_interval(demand_now, current_total),
            "interpretation": "95% Wilson interval for the buyer share of current sampled buyer/dealer listings; it is not an interval for future demand.",
        },
        "directionalNext30DayEstimate": {
            "buyerDemandListings": projected_demand,
            "dealerSupplyListings": projected_supply,
            "gap": gap,
        },
        "balance": balance,
        "sampleCount": sample_count,
        "sampleLimit": SAMPLE_LIMIT,
        "confidence": confidence,
        "method": "Counts buyer and dealer listings in two rolling 30-day windows, then extends the observed change one window forward. Current mix uncertainty uses a 95% Wilson score interval for the observed buyer share.",
        "disclaimer": "Demand means buyer posts and supply means dealer listings, not units sold, inventory, orders or completed transactions. This is a lightweight directional estimate, not a statistical or guaranteed forecast.",
    }
