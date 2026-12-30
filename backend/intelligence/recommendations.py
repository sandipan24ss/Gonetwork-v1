"""Deterministic, explainable listing recommendations from explicit interests and filters."""
import math

SAMPLE_LIMIT = 500
MAX_SEEDS = 20
MAX_RESULTS = 12
MAX_AGE_MS = 90 * 86_400_000


def _tokens(value):
    import re
    return set(re.findall(r"[a-z0-9]+", str(value or "").casefold()))


def _similarity(left, right):
    a, b = _tokens(left), _tokens(right)
    return len(a & b) / len(a | b) if a and b else 0.0


def _rows(posts):
    if isinstance(posts, dict):
        return [(str(key), row) for key, row in posts.items() if isinstance(row, dict)]
    if isinstance(posts, list):
        return [(str(row.get("id") or index), row) for index, row in enumerate(posts) if isinstance(row, dict)]
    return []


def recommend(uid, posts, filters=None, now_ms=0):
    """Rank public listings; return only safe card fields and explainable match reasons."""
    if not isinstance(uid, str) or not uid:
        raise ValueError("A valid user is required.")
    filters = filters if isinstance(filters, dict) else {}
    query_product = str(filters.get("product") or "").strip()[:80]
    query_category = str(filters.get("category") or "").strip()[:60]
    query_location = str(filters.get("location") or "").strip()[:80]
    # Firebase map iteration order is not a stable ranking contract. Sort by ID first,
    # then choose the most recent seeds with an ID tie-breaker.
    rows = sorted(_rows(posts), key=lambda item: item[0])
    seeds = [
        (post_id, post) for post_id, post in rows
        if isinstance(post.get("interests"), dict)
        and bool(post["interests"].get(uid))
    ]
    def seed_order(item):
        try:
            created = int(item[1].get("created") or 0)
        except (TypeError, ValueError, OverflowError):
            created = 0
        return created, item[0]
    seeds = sorted(seeds, key=seed_order)[-MAX_SEEDS:]
    seed_products = [post.get("product", "") for _, post in seeds if post.get("product")]
    seed_categories = [str(post.get("category") or "").casefold() for _, post in seeds if post.get("category")]
    seed_locations = [str(post.get("location") or "").casefold() for _, post in seeds if post.get("location")]
    if query_product:
        seed_products.append(query_product)
    if query_category:
        seed_categories.append(query_category.casefold())
    if query_location:
        seed_locations.append(query_location.casefold())
    if not (seed_products or seed_categories or seed_locations):
        return {
            "items": [], "seedCount": 0, "sampledListings": len(rows),
            "method": "Content-based ranking from the account's saved interests or explicit search filters.",
            "note": "Show interest in listings or provide a product, category, or location to receive recommendations.",
        }

    seed_ids = {post_id for post_id, _ in seeds}
    ranked = []
    for post_id, post in rows:
        if post_id in seed_ids or post.get("uid") == uid:
            continue
        product = str(post.get("product") or "")
        category = str(post.get("category") or "")
        location = str(post.get("location") or "")
        if not product or not category:
            continue
        try:
            created = int(post.get("created") or 0)
        except (TypeError, ValueError, OverflowError):
            continue
        age = now_ms - created
        if created <= 0 or age < 0 or age > MAX_AGE_MS:
            continue

        product_fit = max((_similarity(product, seed) for seed in seed_products), default=0.0)
        category_fit = 1.0 if category.casefold() in seed_categories else 0.0
        location_fit = 1.0 if location.casefold() in seed_locations else 0.0
        freshness = max(0.0, 1.0 - age / MAX_AGE_MS)
        score = round(100 * (
            0.35 * product_fit + 0.30 * category_fit +
            0.20 * location_fit + 0.15 * freshness
        ), 1)
        reasons = []
        if product_fit >= 0.25:
            reasons.append("similar_product")
        if category_fit:
            reasons.append("category_match")
        if location_fit:
            reasons.append("location_match")
        if freshness >= 0.5:
            reasons.append("recent_listing")
        if not (product_fit >= 0.25 or category_fit or location_fit) or score < 12:
            continue
        price_value = post.get("targetPriceValue")
        try:
            price_number = float(price_value)
            if not math.isfinite(price_number) or price_number <= 0:
                price_number = None
        except (TypeError, ValueError, OverflowError):
            price_number = None
        interests = post.get("interests") if isinstance(post.get("interests"), dict) else {}
        safe_post = {
            "id": post_id, "uid": str(post.get("uid") or ""),
            "author": str(post.get("author") or "GoNetwork user")[:60],
            "type": str(post.get("type") or "Buyer"),
            "verified": post.get("verified") is True,
            "product": product[:80], "category": category[:60],
            "location": location[:80], "details": str(post.get("details") or "")[:500],
            "targetPrice": str(post.get("targetPrice") or "")[:40],
            "targetPriceValue": price_number, "created": created,
            "interestCount": len(interests), "interestedByMe": bool(interests.get(uid)),
        }
        ranked.append({"post": safe_post, "score": score, "reasons": reasons})

    ranked.sort(key=lambda item: (
        -item["score"], -item["post"]["created"], item["post"]["id"]
    ))
    return {
        "items": ranked[:MAX_RESULTS], "seedCount": len(seeds),
        "sampledListings": len(rows),
        "method": "Content-based ranking: product similarity 35%, category 30%, location 20%, listing freshness 15%.",
        "note": "Recommendations are explainable matches from a bounded listing sample, not predictions of quality or guaranteed relevance.",
    }
