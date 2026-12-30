from intelligence import recommendations


def _post(uid, product, category="Food", location="Mal", created=900, interests=None):
    return {
        "uid": uid, "author": uid, "type": "Buyer", "product": product,
        "category": category, "location": location, "details": "Looking for this item.",
        "targetPrice": "₹100", "targetPriceValue": 100, "created": created,
        "interests": interests or {},
    }


def test_recommendations_rank_similar_category_and_location_matches():
    posts = {
        "seed": _post("seller1", "Rice 25kg", interests={"viewer1": True}),
        "best": _post("seller2", "Rice 25 kg", created=990),
        "category": _post("seller3", "Wheat", created=995),
        "other": _post("seller4", "Laptop", category="Electronics", location="Delhi", created=999),
    }
    result = recommendations.recommend("viewer1", posts, now_ms=1000)
    ids = [item["post"]["id"] for item in result["items"]]
    assert ids[0] == "best"
    assert "category_match" in result["items"][0]["reasons"]
    assert "similar_product" in result["items"][0]["reasons"]
    assert "other" not in ids


def test_recommendations_use_explicit_filters_without_saved_interests():
    posts = {
        "a": _post("seller1", "Rice 25kg", created=990),
        "b": _post("seller2", "Laptop", category="Electronics", location="Delhi", created=995),
    }
    result = recommendations.recommend(
        "viewer1", posts, {"product": "Rice", "category": "Food"}, now_ms=1000
    )
    assert [item["post"]["id"] for item in result["items"]] == ["a"]
    assert result["seedCount"] == 0


def test_recommendations_exclude_own_and_already_interested_posts():
    posts = {
        "seed": _post("seller1", "Rice", interests={"viewer1": True}),
        "own": _post("viewer1", "Rice"),
        "candidate": _post("seller2", "Rice"),
    }
    result = recommendations.recommend("viewer1", posts, now_ms=1000)
    assert [item["post"]["id"] for item in result["items"]] == ["candidate"]


def test_recommendations_return_only_safe_public_card_fields():
    posts = {"seed": _post("seller1", "Rice", interests={"viewer1": True}),
             "candidate": _post("seller2", "Rice")}
    result = recommendations.recommend("viewer1", posts, now_ms=1000)
    item = result["items"][0]
    assert item["post"]["uid"] == "seller2"
    assert "interests" not in item["post"]
    assert "viewer1" not in str(item)
    assert item["post"]["interestCount"] == 0


def test_recommendations_need_a_seed_or_explicit_filter():
    result = recommendations.recommend("viewer1", {"a": _post("seller1", "Rice")}, now_ms=1000)
    assert result["items"] == []
    assert "show interest" in result["note"].lower()


def test_recommendations_ignore_stale_and_invalid_timestamps():
    posts = {
        "seed": _post("seller1", "Rice", interests={"viewer1": True}),
        "old": _post("seller2", "Rice", created=1),
        "invalid": _post("seller3", "Rice", created="bad"),
    }
    result = recommendations.recommend("viewer1", posts, now_ms=recommendations.MAX_AGE_MS + 2000)
    assert result["items"] == []


def test_recommendations_validate_user_id():
    import pytest
    with pytest.raises(ValueError):
        recommendations.recommend("", {}, now_ms=1000)


def test_recommendations_are_deterministic_for_equal_scores_and_timestamps():
    posts_a = {
        "seed": _post("seller0", "Rice", interests={"viewer1": True}),
        "z-candidate": _post("seller2", "Rice", created=990),
        "a-candidate": _post("seller1", "Rice", created=990),
    }
    posts_b = dict(reversed(list(posts_a.items())))
    first = recommendations.recommend("viewer1", posts_a, now_ms=1000)
    second = recommendations.recommend("viewer1", posts_b, now_ms=1000)
    assert first == second
    assert [row["post"]["id"] for row in first["items"]] == ["a-candidate", "z-candidate"]


def test_recommendation_service_uses_bounded_recent_posts(monkeypatch):
    import core
    from intelligence import service
    from test_backend import ME, MemoryStore

    now = 1000
    monkeypatch.setattr(core, "now_ms", lambda: now)
    store = MemoryStore({"posts": {
        "seed": _post("seller1", "Rice", interests={ME["uid"]: True}),
        "candidate": _post("seller2", "Rice", created=990),
    }})
    result = service.listing_recommendations(store, ME, {})
    assert result["items"][0]["post"]["id"] == "candidate"
    assert result["seedCount"] == 1
