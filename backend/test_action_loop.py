"""Integration fixtures for persisted admin-action verification."""
import dealer
from intelligence.action_loop import verify_checks, verify_reduction
from test_backend import MemoryStore

ADMIN = {"uid": "adminUid123", "admin": True}


def test_reduction_verification_requires_zero_or_improved_findings():
    assert verify_reduction(3, 0)["verified"] is True
    assert verify_reduction(3, 2)["verified"] is True
    assert verify_reduction(3, 3)["verified"] is False
    assert verify_reduction(0, 0)["verified"] is False


def test_check_verification_lists_failed_postconditions():
    result = verify_checks({"persisted": True, "related_rows_synced": False})
    assert result["verified"] is False
    assert result["failedChecks"] == ["related_rows_synced"]
    assert result["automatedRollback"] is False


def test_closing_report_is_confirmed_only_after_open_report_count_drops():
    store = MemoryStore({
        "moderationReports": {
            "r1": {"postId": "p1", "status": "open", "reporter": "u1"}
        }
    })
    result = dealer.admin_close_report(store, ADMIN, {"id": "r1"})
    assert result["ok"] is True
    assert result["actionApplied"] is True
    assert result["verification"]["findingsBefore"] == 1
    assert result["verification"]["findingsAfter"] == 0
    assert store.get("moderationReports/r1/status") == "closed"


def test_deleting_post_resolves_linked_open_reports_and_verifies_persisted_state():
    store = MemoryStore({
        "posts": {"p1": {"uid": "seller1", "product": "Rice"}},
        "moderationReports": {
            "r1": {"postId": "p1", "status": "open"},
            "r2": {"postId": "p1", "status": "closed"},
        },
    })
    result = dealer.admin_delete_post(store, ADMIN, {"id": "p1", "reason": "Confirmed duplicate"})
    assert result["ok"] is True
    assert result["verification"]["checks"] == {
        "listing_removed": True, "linked_reports_resolved": True
    }
    assert store.get("posts/p1") is None
    assert store.get("moderationReports/r1/status") == "closed"
    assert store.get("moderationReports/r1/resolution") == "listing_removed"


def test_dealer_rejection_verifies_badge_sync_on_existing_posts():
    target = "dealerUser123"
    store = MemoryStore({
        "dealers": {target: {"status": "approved", "verified": True}},
        "users": {target: {"verified": True, "role": "dealer"}},
        "posts": {
            "d1": {"uid": target, "type": "Dealer", "verified": True},
            "b1": {"uid": target, "type": "Buyer", "verified": False},
        },
    })
    result = dealer.admin_decide_dealer(
        store, ADMIN, {"uid": target, "decision": "reject", "note": "Application rejected"}
    )
    assert result["ok"] is True
    assert result["verification"]["verified"] is True
    assert store.get("posts/d1/verified") is False
    assert store.get("users/" + target + "/verified") is False
