from intelligence import supply_demand


def post(kind, created, category="Food", product="Rice", location="Mal"):
    return {"type": kind, "created": created, "category": category,
            "product": product, "location": location}


def test_predict_compares_buyer_demand_and_dealer_supply_windows():
    now = 100 * supply_demand.DAY_MS
    posts = {
        "buyer1": post("Buyer", now - 1 * supply_demand.DAY_MS),
        "buyer2": post("Buyer", now - 2 * supply_demand.DAY_MS),
        "buyer3": post("Buyer", now - 31 * supply_demand.DAY_MS),
        "dealer1": post("Dealer", now - 1 * supply_demand.DAY_MS),
        "dealer2": post("Dealer", now - 35 * supply_demand.DAY_MS),
    }
    result = supply_demand.predict(posts, now_ms=now)
    assert result["current"] == {"buyerDemandListings": 2, "dealerSupplyListings": 1}
    assert result["previous"] == {"buyerDemandListings": 1, "dealerSupplyListings": 1}
    assert result["trends"] == {"demand": "rising", "supply": "steady"}
    assert result["directionalNext30DayEstimate"]["gap"] == 2
    assert result["balance"] == "potential_supply_shortage"


def test_predict_applies_product_category_and_location_filters():
    now = 100 * supply_demand.DAY_MS
    posts = {
        "match": post("Buyer", now - 1, "Food", "Rice 25kg", "Mal"),
        "wrong-category": post("Buyer", now - 1, "Electronics", "Rice", "Mal"),
        "wrong-location": post("Dealer", now - 1, "Food", "Rice", "Delhi"),
        "wrong-product": post("Dealer", now - 1, "Food", "Laptop", "Mal"),
    }
    result = supply_demand.predict(posts, "Food", "Rice", "Mal", now)
    assert result["current"]["buyerDemandListings"] == 1
    assert result["current"]["dealerSupplyListings"] == 0
    assert result["sampleCount"] == 1


def test_predict_ignores_future_and_older_than_sixty_day_posts():
    now = 100 * supply_demand.DAY_MS
    posts = {
        "future": post("Buyer", now + 1),
        "stale": post("Dealer", now - 61 * supply_demand.DAY_MS),
    }
    result = supply_demand.predict(posts, now_ms=now)
    assert result["sampleCount"] == 0
    assert result["balance"] == "insufficient_activity"
    assert result["confidence"] == "low"


def test_predict_handles_empty_and_balanced_markets():
    now = 100 * supply_demand.DAY_MS
    empty = supply_demand.predict({}, now_ms=now)
    assert empty["balance"] == "insufficient_activity"
    posts = {
        "buyer": post("Buyer", now - 1),
        "dealer": post("Dealer", now - 1),
    }
    balanced = supply_demand.predict(posts, now_ms=now)
    assert balanced["balance"] == "roughly_balanced"
    assert balanced["trends"] == {"demand": "rising", "supply": "rising"}


def test_supply_demand_service_uses_bounded_recent_sample(monkeypatch):
    import core
    from intelligence import service
    from test_backend import ME, MemoryStore

    now = 100 * supply_demand.DAY_MS
    monkeypatch.setattr(core, "now_ms", lambda: now)
    store = MemoryStore({"posts": {
        "buyer": post("Buyer", now - 1),
        "dealer": post("Dealer", now - 1),
    }})
    result = service.supply_demand_prediction(store, ME, {})
    assert result["sampleCount"] == 2
    assert result["balance"] == "roughly_balanced"
