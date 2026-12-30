"""Integration fixtures for persisted admin-action verification."""
import dealer
from intelligence.action_loop import verify_checks, verify_reduction
from test_backend import MemoryStore

ADMIN = {"uid": "adminUid123", "admin": True}


def test_full_analyzer_suite_reports_completed_analyzers_and_bounded_metrics():
    from intelligence.action_loop import run_analyzer_suite
    store = MemoryStore({
        "users": {"seller1": {"name": "Seller"}},
        "posts": {"p1": {"uid": "seller1", "product": "Rice", "category": "Food",
                         "location": "Mal", "created": 1_800_000_000_000,
                         "verificationStatus": "passed"}},
        "groupBuys": {"g1": {"created": 1_800_000_000_000,
                             "deadline": 1_800_000_000_000 + 7 * 86_400_000,
                             "minMembers": 2, "maxMembers": 10,
                             "memberCount": 1, "targetPriceValue": 100,
                             "status": "open"}},
        "groupMembers": {"g1": {"seller1": {"joined": 1_800_000_000_000}}},
    })
    result = run_analyzer_suite(store, "seller1", "p1", now_ms=1_800_000_000_000)
    assert result["ok"] is True
    assert "account_fraud" in result["analyzersRun"]
    assert "structural_analysis" in result["analyzersRun"]
    assert "unified_pipeline" in result["analyzersRun"]
    assert result["metrics"]["listingPresent"] is True
    assert result["analyzersRun"].count("group_rules") == 1
    assert result["metrics"]["groupRiskScore"] == 0
    assert result["automatedAction"] is False


def test_reduction_verification_requires_zero_or_improved_findings():
    assert verify_reduction(3, 0)["verified"] is True
    assert verify_reduction(3, 2)["verified"] is True
    assert verify_reduction(3, 3)["verified"] is False
    assert verify_reduction(0, 0)["verified"] is False


def test_metric_reduction_requires_a_valid_non_increasing_after_value():
    from intelligence.action_loop import verify_metric_reduction
    before = {"metrics": {"accountRiskScore": 30}}
    after = {"metrics": {"accountRiskScore": 10}}
    assert verify_metric_reduction(before, after, "accountRiskScore")["improved"] is True
    assert verify_metric_reduction(after, before, "accountRiskScore")["verified"] is False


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
    assert result["analyzerSuite"]["before"]["ok"] is True
    assert result["analyzerSuite"]["after"]["ok"] is True
    assert "unified_pipeline" in result["analyzerSuite"]["after"]["analyzersRun"]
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
    assert result["verification"]["checks"]["listing_removed"] is True
    assert result["verification"]["checks"]["linked_reports_resolved"] is True
    assert result["verification"]["checks"]["post_action_analyzer_suite_completed"] is True
    assert result["analyzerSuite"]["after"]["ok"] is True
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
    assert result["verification"]["checks"]["post_action_analyzer_suite_completed"] is True
    assert result["analyzerSuite"]["after"]["ok"] is True
    assert store.get("posts/d1/verified") is False
    assert store.get("users/" + target + "/verified") is False
