"""Tests for bounded, explainable anomaly detection."""
from intelligence.anomaly import assess_posts

NOW = 1_800_000_000_000


def test_price_deviation_requires_six_category_comparables():
    posts = {
        f"p{i}": {"type": "Dealer", "uid": f"u{i}", "category": "Food",
                  "product": f"Product {i}", "targetPriceValue": 1000,
                  "created": NOW - 1000}
        for i in range(6)
    }
    posts["outlier"] = {"type": "Dealer", "uid": "sellerX", "category": "Food",
                        "product": "Product X", "targetPriceValue": 100000,
                        "created": NOW - 1000}
    result = assess_posts(posts, NOW)
    row = next(x for x in result["anomalies"] if x["postId"] == "outlier")
    assert "PRICE_DEVIATION" in {s["code"] for s in row["signals"]}


def test_listing_burst_and_invalid_timestamp_are_explained():
    posts = {
        f"p{i}": {"uid": "sellerX", "type": "Buyer", "category": "Food",
                  "product": f"Item {i}", "location": "Mal", "created": NOW - 1000}
        for i in range(9)
    }
    posts["badtime"] = {"uid": "sellerY", "type": "Buyer", "category": "Food",
                        "product": "Other", "location": "Mal", "created": "bad"}
    result = assess_posts(posts, NOW)
    codes = {signal["code"] for row in result["anomalies"] for signal in row["signals"]}
    assert "ACCOUNT_LISTING_BURST" in codes
    assert "INVALID_TIMESTAMP" in codes
    assert result["automatedAction"] is False


def test_repeated_similar_listings_by_same_user_are_flagged():
    posts = {
        "one": {"uid": "sellerX", "category": "Food", "product": "Rice 25kg",
                "location": "Mal", "created": NOW - 1000},
        "two": {"uid": "sellerX", "category": "Food", "product": "Rice 25 kg",
                "location": "Mal", "created": NOW - 500},
        "other": {"uid": "sellerY", "category": "Food", "product": "Rice 25kg",
                  "location": "Mal", "created": NOW - 500},
    }
    result = assess_posts(posts, NOW)
    flagged = {x["postId"] for x in result["anomalies"]}
    assert {"one", "two"}.issubset(flagged)
    assert "other" not in flagged


def test_anomaly_assessment_is_bounded_and_empty_input_is_safe():
    result = assess_posts({}, NOW)
    assert result["anomalies"] == []
    assert result["sampledPosts"] == 0
    assert "do not prove fraud" in result["disclaimer"]
