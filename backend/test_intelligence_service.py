"""Integration tests for the authenticated intelligence service handlers."""
import core
from intelligence import service
from test_backend import ME, MemoryStore


def test_price_and_demand_services_use_signed_in_bounded_market_sample():
    now = core.now_ms()
    store = MemoryStore({"posts": {
        "dealer1": {"type": "Dealer", "product": "Rice", "category": "Food",
                    "location": "Mal", "targetPriceValue": 45, "created": now},
        "buyer1": {"type": "Buyer", "product": "Rice", "category": "Food",
                   "location": "Mal", "created": now - 1000},
    }})
    price = service.price_intelligence(store, ME, {"product": "Rice", "category": "Food"})
    demand = service.demand_forecast(store, ME, {"product": "Rice", "category": "Food"})
    assert price["sampleCount"] == 1 and price["median"] == 45
    assert demand["recent30Days"] == 1


def test_group_optimizer_service_returns_only_matching_open_groups():
    now = core.now_ms()
    store = MemoryStore({
        "posts": {},
        "groupBuys": {
            "g1": {"status": "open", "product": "Rice", "location": "Mal",
                   "targetPriceValue": 50, "memberCount": 4, "minMembers": 5,
                   "maxMembers": 10, "deadline": now + 86_400_000},
            "g2": {"status": "closed", "product": "Rice", "location": "Mal",
                   "targetPriceValue": 50, "memberCount": 4, "minMembers": 5,
                   "maxMembers": 10, "deadline": now + 86_400_000},
        },
    })
    result = service.optimise_groups(store, ME, {"product": "Rice", "location": "Mal", "price": 50})
    assert [row["id"] for row in result["opportunities"]] == ["g1"]
    assert result["opportunities"][0]["membersNeeded"] == 1


def test_admin_trust_assessment_is_read_only():
    store = MemoryStore({
        "dealers": {"dealer1": {"status": "approved", "verified": True}},
        "posts": {"p1": {"uid": "dealer1", "type": "Dealer", "verificationStatus": "passed"}},
        "moderationReports": {},
    })
    result = service.admin_dealer_trust(store, ME, {"uid": "dealer1"})
    assert result["verified"] is True
    assert result["score"] == 73
    assert store.get("dealers/dealer1")["verified"] is True
