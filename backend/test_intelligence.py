"""Tests for GoNetwork Phase 1 intelligence foundations."""
import pytest

import logic
from intelligence.events import build_event
from intelligence.rules import evaluate_listing, evaluate_group, evaluate_dealer_eligibility
from test_backend import GOOD_POST, ME, MemoryStore


def test_rules_accept_valid_buyer_listing():
    clean = {"product": "Phone", "category": "Electronics", "location": "Mal",
             "details": "Need this product for home.", "price": 1200}
    assert evaluate_listing(clean).allowed


def test_rules_reject_unapproved_dealer():
    clean = {"product": "Phone", "category": "Electronics", "location": "Mal",
             "details": "Available for sale.", "price": 1200}
    result = evaluate_listing(clean, listing_type="Dealer", dealer_approved=False)
    assert not result.allowed
    assert result.code == "DEALER_NOT_APPROVED"


def test_rules_reject_invalid_price():
    clean = {"product": "Phone", "category": "Electronics", "location": "Mal",
             "details": "Need this product for home.", "price": 0}
    assert evaluate_listing(clean).code == "INVALID_PRICE"


def test_event_schema_is_versioned_and_date_partitioned():
    path, event = build_event("listing.created", ME["uid"], "listing", "post123",
                              {"category": "Electronics", "phone": "should-not-be-here"},
                              timestamp=1798473600000)
    assert path.startswith("platformEvents/2026/12/")
    assert event["schemaVersion"] == 1
    assert event["metadata"] == {"category": "Electronics"}


def test_create_post_writes_post_check_and_event_atomically():
    store = MemoryStore()
    result = logic.create_post(store, ME, GOOD_POST)
    post_id = result["id"]
    assert store.get(f"posts/{post_id}")
    assert store.get(f"listingChecks/{post_id}")["status"] == "passed"
    assert store.get(f"posts/{post_id}/verificationStatus") == "passed"
    root = store.get("platformEvents")
    events = []
    for year in (root or {}).values():
        for month in year.values():
            for day in month.values():
                events.extend(day.values())
    assert any(e["type"] == "listing.created" and e["entityId"] == post_id for e in events)

def test_report_cleanup_fallback_only_closes_reports_for_target_post():
    store = MemoryStore({
        "moderationReports": {
            "postA_user1": {"postId": "postA", "status": "open"},
            "postA_user2": {"postId": "postA", "status": "closed"},
            "postB_user3": {"postId": "postB", "status": "open"},
        }
    })
    updates = logic._close_reports_for(store, "postA")
    assert updates == {"moderationReports/postA_user1/status": "closed"}

def test_best_effort_event_does_not_raise_after_transaction_failure():
    class BrokenEventStore:
        def set(self, path, value):
            raise RuntimeError("database unavailable")

    from intelligence.events import write_event_best_effort

    assert write_event_best_effort(
        BrokenEventStore(), "group.joined", ME["uid"], "group", "group123"
    ) is None

@pytest.mark.parametrize("price", [float("nan"), float("inf"), float("-inf")])
def test_rules_reject_non_finite_prices(price):
    clean = {"product": "Phone", "category": "Electronics", "location": "Mal",
             "details": "Need this product for home.", "price": price}
    assert evaluate_listing(clean).code == "INVALID_PRICE"



def test_group_rules_accept_valid_constraints_and_reject_bad_ranges():
    assert evaluate_group(5, 20, 14, 1200).allowed
    assert evaluate_group(1, 20, 14, 1200).code == "INVALID_MEMBER_RANGE"
    assert evaluate_group(5, 4, 14, 1200).code == "INVALID_MEMBER_RANGE"
    assert evaluate_group(5, 20, 90, 1200).allowed
    assert evaluate_group(5, 20, 91, 1200).code == "INVALID_DURATION"


def test_dealer_eligibility_uses_database_status_not_request_flags():
    assert evaluate_dealer_eligibility({"status": "approved", "verified": True}).allowed
    assert evaluate_dealer_eligibility({"status": "pending", "verified": True}).code == "DEALER_NOT_APPROVED"
    assert evaluate_dealer_eligibility({"status": "approved", "verified": False}).code == "DEALER_NOT_APPROVED"


from intelligence.listing import verify_listing
from test_backend import MemoryStore


def _clean_listing(**overrides):
    data = {"product": "Rice 25kg", "category": "Food", "location": "Mal",
            "details": "Need good quality rice for family use.", "price": 1000}
    return {**data, **overrides}


def test_listing_pipeline_returns_versioned_stage_results():
    result = verify_listing(MemoryStore(), _clean_listing())
    assert result["status"] == "passed"
    assert result["version"] == 2
    assert result["stages"] == [
        "rules", "dealer_eligibility", "duplicate_detection", "content_quality", "price_outlier"
    ]
    assert result["checks"]["contentQuality"] is True


def test_listing_pipeline_flags_similar_same_area_listing_for_review():
    store = MemoryStore({"posts": {
        "existing": {"product": "Rice 25 kg", "category": "Food", "location": "Mal"}
    }})
    result = verify_listing(store, _clean_listing())
    assert result["status"] == "review_required"
    assert any(flag["code"] == "POSSIBLE_DUPLICATE" for flag in result["flags"])


def test_listing_pipeline_flags_low_information_details():
    result = verify_listing(MemoryStore(), _clean_listing(details="Rice rice rice"))
    assert result["status"] == "review_required"
    assert any(flag["code"] == "LOW_INFORMATION_DETAILS" for flag in result["flags"])


def test_listing_pipeline_flags_extreme_advertised_price_only_with_minimum_sample():
    posts = {
        str(i): {"type": "Dealer", "product": "Rice 25kg", "category": "Food",
                 "location": "Mal", "targetPriceValue": 1000 + i * 10}
        for i in range(5)
    }
    result = verify_listing(MemoryStore({"posts": posts}), _clean_listing(price=100000))
    assert result["status"] == "review_required"
    assert result["sample"]["comparableDealerPrices"] == 5
    assert any(flag["code"] == "PRICE_OUTLIER" for flag in result["flags"])
    assert "not proof" in result["disclaimer"]


def test_listing_pipeline_does_not_flag_price_without_enough_comparables():
    posts = {
        str(i): {"type": "Dealer", "product": "Rice 25kg", "category": "Food",
                 "location": "Alipurduar", "targetPriceValue": 1000}
        for i in range(4)
    }
    result = verify_listing(MemoryStore({"posts": posts}), _clean_listing(price=100000))
    assert result["status"] == "passed"
    assert result["sample"]["comparableDealerPrices"] == 4


def test_listing_pipeline_rejects_invalid_listing_at_rules_stage():
    result = verify_listing(MemoryStore(), _clean_listing(price=float("nan")))
    assert result["status"] == "rejected"
    assert result["stages"] == ["rules"]
