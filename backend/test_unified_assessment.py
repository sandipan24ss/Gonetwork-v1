"""Integration tests for the admin unified assessment service."""
import core
from intelligence import service
from test_backend import ME, MemoryStore


def test_unified_assessment_combines_listing_account_and_report_signals():
    now = core.now_ms()
    store = MemoryStore({
        "posts": {
            "p1": {"uid": "u1", "type": "Buyer", "product": "Rice",
                   "verificationStatus": "review_required", "created": now}
        },
        "moderationReports": {
            "r1": {"postId": "p1", "status": "open", "reporter": "u2"}
        },
        "listingChecks": {"p1": {"status": "review_required",
                                 "flags": [{"code": "LOW_INFORMATION_DETAILS"}]}},
    })
    result = service.admin_unified_assessment(store, ME, {"listingId": "p1"})
    assert result["listingId"] == "p1"
    assert result["analyzerCount"] >= 4
    assert result["score"] > 0
    assert result["verdict"] in ("low_signal", "manual_review", "high_review", "critical_review")
    assert result["automatedAction"] is False
    assert any(signal["analyzer"] == "open_reports" for signal in result["signals"])


def test_unified_assessment_rejects_unknown_listing():
    store = MemoryStore({"posts": {}, "moderationReports": {}})
    try:
        service.admin_unified_assessment(store, ME, {"listingId": "missing"})
        assert False, "expected NotFound"
    except core.NotFound:
        pass
