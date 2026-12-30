"""Quantitative checks for observed listing mix and longitudinal comparisons."""
from intelligence.supply_demand import _change_pct, _wilson_interval, predict

NOW = 1_800_000_000_000


def test_wilson_interval_is_bounded_and_contains_observed_share():
    interval = _wilson_interval(5, 10)
    assert interval == [23.7, 76.3]
    assert interval[0] <= 50 <= interval[1]


def test_wilson_interval_handles_zero_sample_and_extreme_counts():
    assert _wilson_interval(0, 0) is None
    zero = _wilson_interval(0, 20)
    full = _wilson_interval(20, 20)
    assert zero[0] == 0 and zero[1] < 20
    assert full[0] > 80 and full[1] == 100


def test_longitudinal_percent_change_handles_zero_baseline_explicitly():
    assert _change_pct(12, 10) == 20.0
    assert _change_pct(0, 0) == 0.0
    assert _change_pct(3, 0) is None


def test_prediction_reports_observed_mix_ci_and_previous_window_deltas():
    posts = {}
    for i in range(5):
        posts[f"buyer{i}"] = {"type": "Buyer", "created": NOW - 1000 - i}
    for i in range(5):
        posts[f"dealer{i}"] = {"type": "Dealer", "created": NOW - 2000 - i}
    posts["old-buyer"] = {"type": "Buyer", "created": NOW - 40 * 86_400_000}
    posts["old-dealer"] = {"type": "Dealer", "created": NOW - 40 * 86_400_000}
    result = predict(posts, now_ms=NOW)
    assert result["observedCurrentMix"]["buyerDemandSharePct"] == 50.0
    assert result["observedCurrentMix"]["buyerDemandShare95WilsonCI"] == [23.7, 76.3]
    assert result["longitudinalComparison"]["demandDelta"] == 4
    assert result["longitudinalComparison"]["supplyDelta"] == 4
    assert result["longitudinalComparison"]["demandChangePct"] == 400.0
    assert "not an interval for future demand" in result["observedCurrentMix"]["interpretation"]


def test_zero_activity_has_no_misleading_confidence_interval():
    result = predict({}, now_ms=NOW)
    assert result["observedCurrentMix"]["buyerDemandSharePct"] is None
    assert result["observedCurrentMix"]["buyerDemandShare95WilsonCI"] is None
    assert result["balance"] == "insufficient_activity"
