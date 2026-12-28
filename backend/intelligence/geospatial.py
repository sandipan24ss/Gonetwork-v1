"""Privacy-preserving market clusters over opted-in nearby discovery cells."""

VALID_GEOHASH = set("0123456789bcdefghjkmnpqrstuvwxyz")


def cluster_market(posts, locations, min_users=3, max_clusters=25):
    """Aggregate recent listings by coarse geohash cell; never return user IDs or coordinates."""
    clusters = {}
    post_rows = posts.values() if isinstance(posts, dict) else posts if isinstance(posts, list) else []\n    for post in post_rows:
        if not isinstance(post, dict):
            continue
        uid = post.get("uid")
        location = locations.get(uid) if isinstance(uid, str) else None
        if not isinstance(location, dict) or location.get("consent") is not True:
            continue
        geohash = location.get("geohash")
        if not isinstance(geohash, str) or len(geohash) < 3 or any(ch not in VALID_GEOHASH for ch in geohash):
            continue
        cell = geohash[:3]
        row = clusters.setdefault(cell, {
            "users": set(), "buyerDemand": 0, "dealerSupply": 0,
            "listings": 0, "categories": {},
        })
        row["users"].add(uid)
        row["listings"] += 1
        kind = str(post.get("type") or "Buyer").strip().lower()
        if kind == "dealer":
            row["dealerSupply"] += 1
        else:
            row["buyerDemand"] += 1
        category = str(post.get("category") or "").strip()[:60]
        if category:
            row["categories"][category] = row["categories"].get(category, 0) + 1

    results = []
    for cell, row in clusters.items():
        user_count = len(row["users"])
        if user_count < min_users:
            continue
        categories = sorted(row["categories"].items(), key=lambda item: (-item[1], item[0]))[:3]
        results.append({
            "cell": cell,
            "userCount": user_count,
            "listingCount": row["listings"],
            "buyerDemand": row["buyerDemand"],
            "dealerSupply": row["dealerSupply"],
            "demandSupplyGap": row["buyerDemand"] - row["dealerSupply"],
            "topCategories": [{"category": name, "count": count} for name, count in categories],
        })
    results.sort(key=lambda item: (-item["userCount"], -item["listingCount"], item["cell"]))
    return {
        "clusters": results[:max_clusters],
        "count": min(len(results), max_clusters),
        "privacy": {"minimumDistinctUsers": min_users, "coordinatesReturned": False, "userIdsReturned": False},
        "sampledListings": len(posts) if isinstance(posts, (list, dict)) else 0,
    }
