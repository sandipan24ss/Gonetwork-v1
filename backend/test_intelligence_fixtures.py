"""Expanded deterministic fixtures for the intelligence engines.

Covers clean baselines, boundary conditions, malformed/adversarial records,
dense graph limits, bounded samples and the non-enforcement invariant.
"""
import math
import pytest

from intelligence.anomaly import assess_posts
from intelligence.decision_engine import decide_listing
from intelligence.fraud import assess_user
from intelligence.graph import build_graph, reachable, impact_analysis
from intelligence.pipeline import combine_assessments
from intelligence.recommendations import recommend
from intelligence.rules import evaluate_group, evaluate_listing
from intelligence.supply_demand import predict

NOW = 1_800_000_000_000
UID = "fixtureUser123"


@pytest.mark.parametrize("created", [NOW, NOW - 1, NOW - 86_400_000, "bad", None, float("nan")])
def test_fraud_clean_fixture_never_invents_signals(created):
    result = assess_user(UID, {"clean": {
        "uid": UID, "created": created, "verificationStatus": "passed"
    }}, {}, NOW)
    assert 0 <= result["score"] <= 100
    assert result["automatedAction"] is False
    assert result["signals"] == []


@pytest.mark.parametrize("bad_posts", [None, [], "not-a-map", {"x": None}, {"x": []}])
def test_fraud_malformed_collection_fixtures_are_safe(bad_posts):
    result = assess_user(UID, bad_posts, {"report": None}, NOW)
    assert result["score"] == 0
    assert result["signals"] == []


def test_fraud_caps_score_and_ignores_reports_not_linked_to_owned_posts():
    posts = {
        f"p{i}": {"uid": UID, "created": NOW, "verificationStatus": "review_required"}
        for i in range(30)
    }
    reports = {
        f"r{i}": {"postId": f"p{i}", "reporter": f"r{i}", "status": "open"}
        for i in range(30)
    }
    reports["unrelated"] = {"postId": "other", "reporter": "x", "status": "open"}
    result = assess_user(UID, posts, reports, NOW)
    assert result["score"] <= 100
    assert result["level"] == "high"
    assert result["automatedAction"] is False


def test_fraud_exposes_reports_filed_as_neutral_context_not_risk():
    posts = {"owned": {"uid": UID, "created": NOW}}
    reports = {
        "filed1": {"postId": "other1", "reporter": UID, "status": "open"},
        "filed2": {"postId": "other2", "reporter": UID, "status": "closed"},
    }
    result = assess_user(UID, posts, reports, NOW)
    assert result["score"] == 0
    assert result["signals"] == []
    assert result["contextSignals"] == [{
        "code": "reports_filed_by_account",
        "count": 2,
        "riskPoints": 0,
        "interpretation": "Context only; reports filed by this account are not treated as fraud evidence.",
    }]


@pytest.mark.parametrize("created", [None, "NaN", "not-a-time", -1, NOW + 999_999_999])
def test_anomaly_timestamp_fixtures_are_reported_without_crashing(created):
    result = assess_posts({"p": {"uid": "u", "product": "Rice",
                                 "category": "Food", "created": created}}, NOW)
    codes = {s["code"] for row in result["anomalies"] for s in row["signals"]}
    assert codes.intersection({"INVALID_TIMESTAMP", "UNUSUAL_TIMESTAMP"})
    assert result["automatedAction"] is False


def test_anomaly_clean_hardened_fixture_has_no_flags():
    posts = {
        f"p{i}": {"uid": f"seller{i}", "type": "Buyer", "product": f"Unique item {i}",
                  "category": "Food", "location": f"Area {i}",
                  "targetPriceValue": 100 + i, "created": NOW - i * 1000}
        for i in range(25)
    }
    result = assess_posts(posts, NOW)
    assert result["anomalies"] == []
    assert result["anomalyCount"] == 0


def test_anomaly_dense_duplicate_fixture_is_bounded_and_deterministic():
    posts = {
        f"p{i:03}": {"uid": "same-seller", "type": "Buyer", "product": "Rice 25 kg",
                     "category": "Food", "location": "Mal", "created": NOW - i}
        for i in range(80)
    }
    first = assess_posts(posts, NOW)
    second = assess_posts(posts, NOW)
    assert first == second
    assert first["anomalyCount"] >= 80
    assert len(first["anomalies"]) <= first["resultLimit"]


def test_dense_graph_is_deterministic_and_obeys_node_edge_limits():
    users = {f"u{i}": {"name": f"User {i}", "location": "Mal"}
             for i in range(150)}
    posts = {f"p{i}": {"uid": f"u{i % 150}", "product": "Rice", "location": "Mal"}
             for i in range(250)}
    groups = {f"g{i}": {"postId": f"p{i}", "product": "Rice"}
              for i in range(100)}
    members = {f"g{i}": {f"u{j}": True for j in range(30)} for i in range(100)}
    snapshot = {"users": users, "posts": posts, "groupBuys": groups, "groupMembers": members}
    graph = build_graph(snapshot, max_nodes=180, max_edges=350)
    assert len(graph["nodes"]) <= 180
    assert len(graph["edges"]) <= 350
    assert graph == build_graph(snapshot, max_nodes=180, max_edges=350)
    assert graph["truncated"] is True
    assert graph["truncationReasons"]


@pytest.mark.parametrize("direction", ["out", "in"])
def test_graph_reachability_direction_and_depth_are_bounded(direction):
    graph = {"edges": [
        {"from": f"n{i}", "to": f"n{i+1}", "type": "link"} for i in range(20)
    ]}
    result = reachable(graph, "n0" if direction == "out" else "n20",
                       direction=direction, max_depth=3, limit=10)
    assert len(result["nodes"]) <= 3
    assert result["depth"] <= 3


def test_graph_impact_reports_only_reachable_nodes():
    graph = {"edges": [
        {"from": "user:a", "to": "post:1", "type": "created"},
        {"from": "post:1", "to": "report:1", "type": "has_report"},
        {"from": "user:b", "to": "post:2", "type": "created"},
    ]}
    impact = impact_analysis(graph, "user:a")
    assert impact["impactCount"] == 2
    assert impact["byType"] == {"post": 1, "report": 1}


def test_post_interest_edges_target_the_real_post_node():
    graph = build_graph({
        "users": {"viewer1": {"name": "Viewer"}},
        "posts": {"listing1": {
            "uid": "seller1", "product": "Rice",
            "interests": {"viewer1": True},
        }},
    })
    assert {"from": "user:viewer1", "to": "post:listing1", "type": "interested_in"} in graph["edges"]
    assert not any(node["id"] == "interest:listing1" for node in graph["nodes"])
    impact = impact_analysis(graph, "user:viewer1")
    assert {"id": "post:listing1", "depth": 1} in impact["nodes"]


@pytest.mark.parametrize("score", [None, "bad", float("nan"), float("inf"), -500, 500])
def test_pipeline_adversarial_score_values_are_normalized(score):
    result = combine_assessments({"account_risk": {"score": score}})
    assert math.isfinite(result["score"])
    assert 0 <= result["score"] <= 100
    assert result["automatedAction"] is False


def test_recommendations_exclude_own_stale_and_malformed_listings():
    posts = {
        "seed": {"uid": UID, "product": "Rice", "category": "Food",
                 "location": "Mal", "created": NOW, "interests": {UID: True}},
        "own": {"uid": UID, "product": "Rice", "category": "Food",
                "location": "Mal", "created": NOW},
        "stale": {"uid": "seller", "product": "Rice", "category": "Food",
                  "location": "Mal", "created": NOW - 200 * 86_400_000},
        "fresh": {"uid": "seller2", "product": "Rice 25kg", "category": "Food",
                  "location": "Mal", "created": NOW - 1000,
                  "interests": {"other": True}, "privateEmail": "private@example.test"},
        "broken": None,
    }
    result = recommend(UID, posts, now_ms=NOW)
    ids = [item["post"]["id"] for item in result["items"]]
    assert "fresh" in ids
    assert "own" not in ids and "stale" not in ids
    assert all("privateEmail" not in item["post"] for item in result["items"])


def test_recommendations_without_seed_or_filters_are_empty():
    assert recommend(UID, {}, now_ms=NOW)["items"] == []


def test_supply_demand_uses_only_two_rolling_windows_and_ignores_bad_dates():
    posts = {
        "current-buyer": {"type": "Buyer", "created": NOW - 1000},
        "current-dealer": {"type": "Dealer", "created": NOW - 2000},
        "previous-buyer": {"type": "Buyer", "created": NOW - 40 * 86_400_000},
        "old": {"type": "Buyer", "created": NOW - 100 * 86_400_000},
        "future": {"type": "Dealer", "created": NOW + 1000},
        "bad": {"type": "Buyer", "created": "invalid"},
    }
    result = predict(posts, now_ms=NOW)
    assert result["current"] == {"buyerDemandListings": 1, "dealerSupplyListings": 1}
    assert result["previous"] == {"buyerDemandListings": 1, "dealerSupplyListings": 0}
    assert result["sampleCount"] == 3
    assert "not units sold" in result["disclaimer"]


@pytest.mark.parametrize("days,allowed", [(1, True), (30, True), (90, True), (0, False), (91, False), ("bad", False)])
def test_group_rules_cover_duration_boundaries(days, allowed):
    assert evaluate_group(2, 10, days, 100).allowed is allowed


@pytest.mark.parametrize("status,expected", [
    ("passed", "approve_candidate"),
    ("review_required", "manual_review"),
    ("rejected", "reject_candidate"),
    ("unknown", "manual_review"),
])
def test_decision_engine_fixture_verdicts_never_enforce(status, expected):
    result = decide_listing({"status": status})
    assert result["recommendation"] == expected
    assert result["automatedAction"] is False


def test_decision_engine_adversarial_inputs_are_clamped_and_explainable():
    result = decide_listing({"status": "passed"}, fraud_score="999",
                            anomaly_priority="high", dealer_trust_score=-100,
                            open_reports="not-a-number")
    assert result["recommendation"] == "manual_review"
    assert result["inputs"]["accountRiskScore"] == 100
    assert result["inputs"]["dealerTrustScore"] == 0
    assert result["automatedAction"] is False
