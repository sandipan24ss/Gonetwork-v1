"""Regression coverage for location privacy, listing edits and dealer revocation."""
import pytest

import core
import dealer
import logic
from test_backend import GOOD_POST, ME, MemoryStore


ADMIN = {"uid": "adminUid123", "admin": True}
DEALER_USER = {"uid": "dealerUid456", "email": "dealer@example.test", "name": "Seller"}


def test_nearby_location_change_is_rate_limited_and_status_never_returns_coordinates():
    store = MemoryStore()
    first = logic.nearby_location(
        store, ME, {"action": "save", "latitude": 18.5204, "longitude": 73.8567, "area": "Pune"}
    )
    assert first["saved"] is True
    status = logic.nearby_location(store, ME, {"action": "status"})
    assert "latitude" not in status and "longitude" not in status
    with pytest.raises(core.ApiError) as blocked:
        logic.nearby_location(
            store, ME, {"action": "save", "latitude": 19.076, "longitude": 72.8777, "area": "Mumbai"}
        )
    assert blocked.value.status == 429


@pytest.mark.parametrize(
    "distance,expected",
    [
        (0, "under 5 km"),
        (4.99, "under 5 km"),
        (5, "5–10 km"),
        (10, "10–25 km"),
        (25, "25–50 km"),
        (50, "50–100 km"),
        (99.9, "50–100 km"),
    ],
)
def test_nearby_distance_is_disclosed_only_as_a_band(distance, expected):
    assert logic._distance_band(distance) == expected


def test_nearby_search_result_does_not_include_precise_distance():
    store = MemoryStore({
        "nearbyLocations": {
            ME["uid"]: {"latitude": 0.0, "longitude": 0.0, "consent": True},
            OTHER_UID: {"latitude": 0.01, "longitude": 0.01, "consent": True, "area": "Nearby"},
        },
        "posts": {
            "post1": {"uid": OTHER_UID, "product": "Rice", "category": "Agriculture",
                      "created": core.now_ms(), "type": "Buyer"}
        },
    })
    result = logic.nearby_search(store, ME, {"product": "Rice", "radius": 5})
    assert result["count"] == 1
    assert "distanceBand" in result["results"][0]
    assert "distanceKm" not in result["results"][0]


OTHER_UID = "otherUid456"


def test_edit_post_persists_product_category_and_location():
    store = MemoryStore()
    created = logic.create_post(store, ME, GOOD_POST)
    logic.edit_post(store, ME, {
        "id": created["id"], "product": "Rice bags", "category": "Agriculture",
        "location": "Nashik, Maharashtra",
    })
    saved = store.get(f"posts/{created['id']}")
    assert saved["product"] == "Rice bags"
    assert saved["category"] == "Agriculture"
    assert saved["location"] == "Nashik, Maharashtra"


def test_group_buy_duration_accepts_ninety_days():
    store = MemoryStore()
    group = logic.create_group(store, ME, {
        "category": "Electronics", "product": "Laptop", "location": "Pune, Maharashtra",
        "price": 50000, "details": "Bulk purchase for our local group.",
        "minMembers": 2, "maxMembers": 20, "deadlineDays": 90,
    })
    assert group["deadline"] - group["created"] == 90 * 86_400_000


def test_rejecting_dealer_revokes_badges_on_existing_dealer_posts():
    store = MemoryStore({
        "dealers": {DEALER_USER["uid"]: {"status": "approved", "verified": True}},
        "posts": {
            "dealerPost1": {"uid": DEALER_USER["uid"], "type": "Dealer", "verified": True},
            "buyerPost": {"uid": DEALER_USER["uid"], "type": "Buyer", "verified": False},
        },
    })
    result = dealer.admin_decide_dealer(
        store, ADMIN, {"uid": DEALER_USER["uid"], "decision": "reject", "note": "Not verified"}
    )
    assert result["updatedListings"] == 1
    assert store.get("posts/dealerPost1/verified") is False
    assert store.get("posts/buyerPost/verified") is False


def test_verified_dealer_directory_only_exposes_approved_public_fields():
    store = MemoryStore({
        "dealers": {
            "verifiedUid1": {
                "status": "approved", "verified": True, "name": "A Seller",
                "business": "A Store", "location": "Malbazar", "about": "Local electronics dealer.",
                "phone": "+91 98765 43210", "proof": {"url": "https://private.example/proof.jpg"},
            },
            "pendingUid2": {
                "status": "pending", "verified": False, "business": "Pending Store",
                "location": "Jalpaiguri",
            },
            "unverifiedUid3": {
                "status": "approved", "verified": False, "business": "Unverified Store",
            },
        }
    })
    result = dealer.verified_dealer_directory(store, ME, {})
    assert result["count"] == 1
    item = result["items"][0]
    assert item["business"] == "A Store"
    assert item["location"] == "Malbazar"
    assert item["verified"] is True
    assert "phone" not in item and "proof" not in item
    assert "Pending Store" not in str(result)
    assert "Unverified Store" not in str(result)
