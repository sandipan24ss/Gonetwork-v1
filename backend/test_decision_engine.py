from intelligence import decision_engine


def test_passed_listing_without_elevated_signals_is_approve_candidate():
    result = decision_engine.decide_listing({"status": "passed"})
    assert result["recommendation"] == "approve_candidate"
    assert result["priority"] == "low"
    assert result["automatedAction"] is False


def test_hard_rule_failure_is_reject_candidate_not_auto_rejected():
    result = decision_engine.decide_listing({"status": "rejected"})
    assert result["recommendation"] == "reject_candidate"
    assert result["automatedAction"] is False


def test_review_required_listing_routes_to_human_review():
    result = decision_engine.decide_listing({"status": "review_required"})
    assert result["recommendation"] == "manual_review"
    assert "LISTING_CHECKS_REQUIRE_REVIEW" in result["reasons"]


def test_high_account_risk_or_anomaly_escalates_priority():
    result = decision_engine.decide_listing(
        {"status": "passed"}, fraud_score=45, anomaly_priority="high"
    )
    assert result["recommendation"] == "manual_review"
    assert result["priority"] == "urgent"
    assert "HIGH_ACCOUNT_RISK_SIGNALS" in result["reasons"]
    assert "HIGH_PRIORITY_ANOMALY" in result["reasons"]


def test_review_priority_anomaly_requires_manual_review():
    result = decision_engine.decide_listing({"status": "passed"}, anomaly_priority="review")
    assert result["recommendation"] == "manual_review"
    assert "ANOMALY_REQUIRES_REVIEW" in result["reasons"]


def test_open_reports_and_low_dealer_trust_require_review():
    result = decision_engine.decide_listing(
        {"status": "passed"}, dealer_trust_score=25, open_reports=1
    )
    assert result["recommendation"] == "manual_review"
    assert "OPEN_LISTING_REPORTS" in result["reasons"]
    assert "LOW_DEALER_TRUST_INDICATOR" in result["reasons"]


def test_missing_verification_data_is_not_auto_approved():
    result = decision_engine.decide_listing({})
    assert result["recommendation"] == "manual_review"
    assert result["priority"] == "high"


def test_service_assesses_only_the_requested_listing_and_is_read_only():
    from intelligence import service

    class Store:
        def get(self, path):
            if path == "posts/listing1":
                return {"uid": "dealer1", "type": "Dealer", "verificationStatus": "passed"}
            if path == "listingChecks/listing1":
                return {"status": "passed"}
            if path == "dealers/dealer1":
                return {"status": "approved", "verified": True}
            raise AssertionError("unexpected read " + path)

        def recent(self, path, count):
            if path == "posts":
                return {"listing1": {"uid": "dealer1", "type": "Dealer",
                                     "verificationStatus": "passed", "created": 100}}
            if path == "moderationReports":
                return {}
            raise AssertionError("unexpected sample " + path)

    result = service.admin_decision_assessment(Store(), {"uid": "admin"}, {"listingId": "listing1"})
    assert result["listingId"] == "listing1"
    assert result["recommendation"] == "approve_candidate"
    assert result["automatedAction"] is False


def test_service_rejects_missing_listing():
    import pytest
    from intelligence import service
    from core import NotFound

    class Store:
        def get(self, path):
            return None

    with pytest.raises(NotFound):
        service.admin_decision_assessment(Store(), {"uid": "admin"}, {"listingId": "missing"})
