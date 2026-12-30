"""Fixture tests for deterministic unified analyzer scoring."""
from intelligence.pipeline import combine_assessments


def test_pipeline_combines_available_analyzers_with_explainable_weights():
    result = combine_assessments({
        "listing_verification": {"score": 100, "confidence": "high",
                                 "signals": [{"code": "REVIEW_REQUIRED"}]},
        "account_risk": {"score": 40, "confidence": "medium"},
        "anomaly": {"score": 50, "confidence": "medium"},
        "open_reports": {"score": 20, "confidence": "low"},
        "dealer_trust": {"score": 0, "confidence": "low"},
        "group_lifecycle": {"available": False},
    })
    assert result["analyzerCount"] == 5
    assert result["analyzersRun"] == ["listing_verification", "account_risk", "anomaly",
                                      "dealer_trust", "open_reports"]
    assert 0 <= result["score"] <= 100
    assert result["verdict"] == "manual_review"
    assert result["signals"][0]["analyzer"] == "listing_verification"
    assert result["automatedAction"] is False


def test_pipeline_renormalizes_weights_when_analyzers_are_missing():
    result = combine_assessments({
        "account_risk": {"score": 80, "confidence": "high"},
        "anomaly": {"available": False},
    })
    assert result["score"] == 80
    assert result["analyzerCount"] == 1


def test_pipeline_is_deterministic_and_handles_invalid_scores():
    assessments = {
        "account_risk": {"score": "NaN", "confidence": "low"},
        "anomaly": {"score": 1000, "confidence": "low"},
        "open_reports": {"score": -5, "confidence": "low"},
    }
    assert combine_assessments(assessments) == combine_assessments(assessments)
    result = combine_assessments(assessments)
    assert result["analyzers"]["account_risk"]["score"] == 0
    assert result["analyzers"]["anomaly"]["score"] == 100
    assert result["analyzers"]["open_reports"]["score"] == 0
    assert result["verdict"] == "manual_review"


def test_empty_pipeline_returns_explicit_low_signal_without_enforcement():
    result = combine_assessments({})
    assert result["analyzerCount"] == 0
    assert result["verdict"] == "low_signal"
    assert result["automatedAction"] is False
