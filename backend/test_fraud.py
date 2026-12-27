"""Tests for the explainable fraud-risk engine."""
import pytest

import core
import dealer
from intelligence.fraud import assess_user
from test_backend import ME, MemoryStore

NOW = 1_798_473_600_000
TARGET = "targetUser123"


def test_clean_account_has_no_risk_signals():
    result = assess_user(TARGET, {
        "p1": {"uid": TARGET, "created": NOW - 1000, "verificationStatus": "passed"}
    }, {}, NOW)
    assert result["score"] == 0
    assert result["level"] == "low"
    assert result["signals"] == []
    assert result["automatedAction"] is False


def test_multiple_independent_signals_raise_review_priority():
    posts = {
        f"p{i}": {
            "uid": TARGET,
            "created": NOW - i * 1000,
            "verificationStatus": "review_required" if i < 2 else "passed",
        }
        for i in range(10)
    }
    reports = {
        "r1": {"postId": "p0", "reporter": "reporterA", "status": "open"},
        "r2": {"postId": "p1", "reporter": "reporterB", "status": "open"},
        "r3": {"postId": "p1", "reporter": "reporterB", "status": "closed"},
        "r4": {"postId": "other", "reporter": "reporterC", "status": "open"},
    }
    result = assess_user(TARGET, posts, reports, NOW)
    assert result["level"] == "high"
    assert result["score"] == 61
    assert {s["code"] for s in result["signals"]} == {
        "open_reports", "listing_review_required", "high_listing_velocity_24h"
    }
    assert result["automatedAction"] is False


def test_reports_for_another_account_do_not_affect_score():
    posts = {"p1": {"uid": TARGET, "created": NOW - 1000}}
    reports = {
        "r1": {"postId": "p2", "reporter": "reporterA", "status": "open"}
    }
    assert assess_user(TARGET, posts, reports, NOW)["score"] == 0


def test_old_listing_does_not_trigger_velocity_signal():
    posts = {
        f"p{i}": {"uid": TARGET, "created": NOW - 3 * 24 * 60 * 60 * 1000}
        for i in range(12)
    }
    result = assess_user(TARGET, posts, {}, NOW)
    assert result["score"] == 0
    assert result["signals"] == []


def test_admin_endpoint_is_read_only_and_returns_bounded_assessment():
    store = MemoryStore({
        "posts": {"p1": {"uid": TARGET, "created": NOW, "verificationStatus": "review_required"}},
        "moderationReports": {
            "r1": {"postId": "p1", "reporter": "reporterA", "status": "open"}
        },
    })
    result = dealer.admin_fraud_assessment(
        store, {"uid": ME["uid"], "admin": True}, {"uid": TARGET}
    )
    assert result["uid"] == TARGET
    assert result["score"] == 20
    assert result["level"] == "medium"
    assert store.get("posts/p1")["uid"] == TARGET


def test_fraud_assessment_requires_admin():
    with pytest.raises(core.Forbidden):
        dealer.admin_fraud_assessment(
            MemoryStore(), {"uid": ME["uid"], "admin": False}, {"uid": TARGET}
        )


def test_fraud_assessment_rejects_invalid_user_id():
    with pytest.raises(core.ValidationError):
        dealer.admin_fraud_assessment(
            MemoryStore(), {"uid": ME["uid"], "admin": True}, {"uid": "../bad"}
        )
