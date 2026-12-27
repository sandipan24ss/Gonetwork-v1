"""Explainable group-buy opportunity ranking; recommendations never change a group's terms."""
import math
import re


def _tokens(value):
    return set(re.findall(r"[a-z0-9]+", str(value or "").casefold()))


def _similarity(left, right):
    a, b = _tokens(left), _tokens(right)
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def _location_score(left, right):
    a = str(left or "").casefold().strip()
    b = str(right or "").casefold().strip()
    if not a or not b:
        return 0.5
    if a == b:
        return 1.0
    return 0.7 if a.split(",")[-1].strip() == b.split(",")[-1].strip() else 0.0


def _price_score(target, candidate):
    try:
        a, b = float(target), float(candidate)
        if not math.isfinite(a) or not math.isfinite(b) or a <= 0 or b <= 0:
            return 0.5
        return max(0.0, 1.0 - abs(a - b) / max(a, b))
    except (TypeError, ValueError, OverflowError):
        return 0.5


def rank_opportunities(target, groups, now_ms, demand_count=0, limit=10):
    """Rank open, non-expired groups using product/location/price/readiness signals."""
    ranked = []
    for group_id, group in (groups.items() if isinstance(groups, dict) else []):
        if not isinstance(group, dict) or group.get("status") != "open":
            continue
        try:
            deadline = int(group.get("deadline") or 0)
            current = int(group.get("memberCount") or 0)
            minimum = int(group.get("minMembers") or 2)
            maximum = int(group.get("maxMembers") or 1000)
            price = float(group.get("targetPriceValue"))
        except (TypeError, ValueError, OverflowError):
            continue
        if deadline <= now_ms or current >= maximum or minimum < 2 or maximum < minimum or not math.isfinite(price) or price <= 0:
            continue
        product = _similarity(target.get("product"), group.get("product"))
        if product < 0.25:
            continue
        location = _location_score(target.get("location"), group.get("location"))
        price_fit = _price_score(target.get("price"), price)
        remaining = max(0, minimum - current)
        urgency = max(0.0, min(1.0, 1.0 - (deadline - now_ms) / (30 * 86_400_000)))
        readiness = 1.0 - min(1.0, remaining / max(1, minimum))
        score = 0.55 * product + 0.20 * location + 0.15 * price_fit + 0.10 * readiness
        ranked.append({
            "id": str(group_id), "product": str(group.get("product") or "")[:80],
            "location": str(group.get("location") or "")[:80],
            "targetPrice": price, "memberCount": current, "minMembers": minimum,
            "maxMembers": maximum, "membersNeeded": remaining, "deadline": deadline,
            "score": round(score * 100, 1), "signals": {
                "productSimilarity": round(product, 3), "locationFit": round(location, 3),
                "priceFit": round(price_fit, 3), "readiness": round(readiness, 3),
                "deadlineUrgency": round(urgency, 3),
            },
        })
    ranked.sort(key=lambda row: (-row["score"], row["membersNeeded"], row["deadline"]))
    suggested_min = max(2, min(10, int(demand_count or 0) + 1))
    return {
        "opportunities": ranked[:max(1, min(int(limit or 10), 20))],
        "suggestedMinimumMembers": suggested_min,
        "demandSample": max(0, int(demand_count or 0)),
        "method": "55% product fit, 20% location fit, 15% price fit, 10% group readiness",
        "disclaimer": "A ranking aid only; prices, discounts and group terms are not changed.",
    }
