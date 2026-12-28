"""Explainable platform anomaly detection for admin triage; no automatic enforcement."""
import difflib
import math
import statistics
import re
from collections import Counter, defaultdict

SAMPLE_LIMIT = 500
RESULT_LIMIT = 50
DAY_MS = 86_400_000


def _normal(value):
    return " ".join(re.findall(r"[a-z0-9]+", str(value or "").casefold()))


def _similar(left, right):
    a, b = _normal(left), _normal(right)
    return bool(a and b) and difflib.SequenceMatcher(None, a, b).ratio() >= 0.90


def _price(value):
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) and number > 0 else None


def assess_posts(posts, now_ms):
    """Find unusual listing patterns in a bounded recent snapshot."""
    rows = [(str(k), v) for k, v in (posts.items() if isinstance(posts, dict) else [])
            if isinstance(v, dict)][:SAMPLE_LIMIT]
    dealer_prices = []
    recent_by_user = Counter()
    for post_id, row in rows:
        price = _price(row.get("targetPriceValue"))
        category = _normal(row.get("category"))
        if row.get("type") == "Dealer" and price is not None and category:
            dealer_prices.append((post_id, category, _normal(row.get("product")), price))
        try:
            created = int(row.get("created"))
        except (TypeError, ValueError, OverflowError):
            continue
        uid = row.get("uid")
        if isinstance(uid, str) and uid and 0 <= now_ms - created <= DAY_MS:
            recent_by_user[uid] += 1

    anomalies = []
    for post_id, row in rows:
        signals = []
        category = _normal(row.get("category"))
        price = _price(row.get("targetPriceValue"))
        if price is not None and row.get("type") == "Dealer":
            product = _normal(row.get("product"))
            comparable = [
                peer_price for peer_id, peer_category, peer_product, peer_price in dealer_prices
                if peer_id != post_id and peer_category == category
                and _similar(product, peer_product)
            ]
            if len(comparable) >= 6:
                median = statistics.median(comparable)
                if median > 0 and (price > median * 5 or price < median * 0.2):
                    signals.append({"code": "PRICE_DEVIATION", "peerCount": len(comparable)})
        uid = row.get("uid")
        if isinstance(uid, str) and recent_by_user.get(uid, 0) >= 9:
            signals.append({"code": "ACCOUNT_LISTING_BURST", "count24h": recent_by_user[uid]})
        try:
            created = int(row.get("created"))
            if created <= 0 or created > now_ms + 5 * 60 * 1000:
                signals.append({"code": "UNUSUAL_TIMESTAMP"})
        except (TypeError, ValueError, OverflowError):
            signals.append({"code": "INVALID_TIMESTAMP"})
        if signals:
            anomalies.append({"postId": post_id, "uid": uid if isinstance(uid, str) else None,
                              "signals": signals, "priority": "high" if len(signals) >= 2 else "review"})

    by_user = defaultdict(list)
    for post_id, row in rows:
        uid = row.get("uid")
        if isinstance(uid, str) and uid:
            by_user[uid].append((post_id, row))
    repeated_ids = set()
    for entries in by_user.values():
        for i, (left_id, left) in enumerate(entries):
            for right_id, right in entries[i + 1:]:
                if (_normal(left.get("category")) == _normal(right.get("category"))
                        and _normal(left.get("location")) == _normal(right.get("location"))
                        and _similar(left.get("product"), right.get("product"))):
                    repeated_ids.update((left_id, right_id))
    by_id = {key: row for key, row in rows}
    existing = {item["postId"]: item for item in anomalies}
    for post_id in repeated_ids:
        item = existing.get(post_id)
        if item:
            item["signals"].append({"code": "REPEATED_SIMILAR_LISTINGS"})
            item["priority"] = "high"
        else:
            item = {"postId": post_id, "uid": by_id[post_id].get("uid"),
                    "signals": [{"code": "REPEATED_SIMILAR_LISTINGS"}], "priority": "review"}
            anomalies.append(item)

    anomalies.sort(key=lambda item: (item["priority"] != "high", -len(item["signals"]), item["postId"]))
    return {
        "anomalies": anomalies[:RESULT_LIMIT], "anomalyCount": len(anomalies),
        "sampledPosts": len(rows), "sampleLimit": SAMPLE_LIMIT, "resultLimit": RESULT_LIMIT,
        "confidence": "medium" if len(rows) >= 100 else "low", "automatedAction": False,
        "disclaimer": "Anomaly signals identify unusual patterns for human review; they do not prove fraud or misconduct.",
    }
