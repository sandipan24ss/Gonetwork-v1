"""Tests for market and group-buy intelligence engines."""
from intelligence.group_optimization import rank_opportunities
from intelligence.market import dealer_trust_assessment, demand_forecast, price_intelligence

NOW = 1_800_000_000_000


def test_group_optimizer_ranks_relevant_ready_groups_and_ignores_closed():
    groups = {
        "near": {"status": "open", "product": "Rice", "location": "Mal", "targetPriceValue": 50,
                 "memberCount": 8, "minMembers": 10, "maxMembers": 20, "deadline": NOW + 5_000_000},
        "closed": {"status": "closed", "product": "Rice", "location": "Mal", "targetPriceValue": 50,
                   "memberCount": 1, "minMembers": 10, "maxMembers": 20, "deadline": NOW + 5_000_000},
        "expired": {"status": "open", "product": "Rice", "location": "Mal", "targetPriceValue": 50,
                    "memberCount": 1, "minMembers": 10, "maxMembers": 20, "deadline": NOW - 1},
    }
    result = rank_opportunities({"product": "Rice", "location": "Mal", "price": 50}, groups, NOW, 4)
    assert [row["id"] for row in result["opportunities"]] == ["near"]
    assert result["opportunities"][0]["membersNeeded"] == 2
    assert result["suggestedMinimumMembers"] == 5


def test_group_optimizer_handles_invalid_and_unrelated_groups():
    result = rank_opportunities({"product": "Phone"}, {
        "bad": {"status": "open", "product": "Phone", "deadline": NOW + 1,
                "memberCount": "bad", "minMembers": 2, "maxMembers": 5},
        "other": {"status": "open", "product": "Rice", "deadline": NOW + 1,
                  "memberCount": 1, "minMembers": 2, "maxMembers": 5, "targetPriceValue": 10},
    }, NOW)
    assert result["opportunities"] == []


def test_price_intelligence_uses_only_comparable_dealer_advertised_prices():
    posts = {
        "a": {"type": "Dealer", "product": "Rice", "category": "Food", "location": "Mal", "targetPriceValue": 40},
        "b": {"type": "Dealer", "product": "Rice", "category": "Food", "location": "Mal", "targetPriceValue": 60},
        "c": {"type": "Buyer", "product": "Rice", "category": "Food", "targetPriceValue": 1},
    }
    result = price_intelligence(posts, "Rice", "Food", "Mal")
    assert result["sampleCount"] == 2
    assert result["median"] == 50
    assert "not verified transaction prices" in result["note"]


def test_price_intelligence_rejects_nonfinite_prices():
    result = price_intelligence({"a": {"type": "Dealer", "product": "Rice", "targetPriceValue": float("nan")}}, "Rice")
    assert result["sampleCount"] == 0


def test_demand_forecast_compares_rolling_windows_without_claiming_certainty():
    posts = {
        "new": {"type": "Buyer", "product": "Rice", "category": "Food", "location": "Mal", "created": NOW - 2 * 86_400_000},
        "old": {"type": "Buyer", "product": "Rice", "category": "Food", "location": "Mal", "created": NOW - 40 * 86_400_000},
        "dealer": {"type": "Dealer", "product": "Rice", "category": "Food", "location": "Mal", "created": NOW - 1},
    }
    result = demand_forecast(posts, "Food", "Rice", "Mal", NOW)
    assert result["recent30Days"] == 1
    assert result["previous30Days"] == 1
    assert result["direction"] == "steady"
    assert result["directionalNext30DayEstimate"] == 1


def test_dealer_trust_score_explains_negative_and_positive_signals():
    posts = {
        "p1": {"uid": "dealer1", "verificationStatus": "passed"},
        "p2": {"uid": "dealer1", "verificationStatus": "review_required"},
    }
    reports = {"r1": {"postId": "p2", "status": "open"}}
    result = dealer_trust_assessment("dealer1", {"status": "approved", "verified": True}, posts, reports)
    assert result["score"] == 60
    assert {signal["code"] for signal in result["signals"]} == {
        "verified_dealer", "passed_listing_checks", "review_required_listings", "open_reports"
    }
    assert "not a guarantee" in result["disclaimer"]
