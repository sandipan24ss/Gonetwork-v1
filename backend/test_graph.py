"""Fixture-driven tests for directed relationship graph and reachability."""
from intelligence.graph import build_graph, reachable, impact_analysis


def fixture():
    return {
        "users": {"u1": {"name": "A", "location": "Malbazar"}},
        "dealers": {"u2": {"businessName": "Shop"}},
        "posts": {"p1": {"uid": "u2", "product": "Rice", "location": "Malbazar"}},
        "groupBuys": {"g1": {"postId": "p1", "product": "Rice"}},
        "groupMembers": {"g1": {"u1": {"joined": 1}}},
        "interests": {"u1": ["Rice", "Food"]},
        "moderationReports": {"r1": {"postId": "p1", "reporter": "u1", "reason": "Duplicate"}},
    }


def test_graph_contains_directed_relationships_across_marketplace_entities():
    graph = build_graph(fixture())
    edges = {(edge["from"], edge["to"], edge["type"]) for edge in graph["edges"]}
    assert ("user:u2", "dealer:u2", "operates_as") in edges
    assert ("dealer:u2", "post:p1", "listed") in edges
    assert ("post:p1", "group:g1", "organises") in edges
    assert ("group:g1", "user:u1", "has_member") in edges
    assert ("post:p1", "report:r1", "has_report") in edges
    assert ("user:u1", "interest:Rice", "interested_in") in edges


def test_reachability_and_impact_analysis_follow_directed_paths():
    graph = build_graph(fixture())
    result = reachable(graph, "user:u2", direction="out")
    ids = {item["id"] for item in result["nodes"]}
    assert "post:p1" in ids
    assert "group:g1" in ids
    assert "report:r1" in ids
    impact = impact_analysis(graph, "user:u2")
    assert impact["impactCount"] >= 3
    assert impact["byType"]["post"] == 1


def test_graph_handles_missing_malformed_and_adversarial_records():
    graph = build_graph({"users": {"x": None, "y": {"location": ["not", "text"]}},
                         "posts": {"bad": {"uid": {}, "location": 17}},
                         "interests": {"y": [None, "", {"bad": True}]}})
    assert isinstance(graph["nodes"], list)
    assert isinstance(graph["edges"], list)
    assert all(edge["from"] and edge["to"] for edge in graph["edges"])


def test_graph_is_deterministic_and_respects_limits():
    data = fixture()
    assert build_graph(data) == build_graph(data)
    graph = build_graph(data, max_nodes=2, max_edges=2)
    assert len(graph["nodes"]) <= 2
    assert len(graph["edges"]) <= 2



def test_graph_bounds_nested_group_members_and_interest_expansion():
    members = {f"user-{index}": {"joined": index} for index in range(10000)}
    interests = [f"interest-{index}" for index in range(10000)]
    graph = build_graph({
        "groupBuys": {"g1": {"product": "Bulk order"}},
        "groupMembers": {"g1": members},
        "interests": {"u1": interests},
    })
    assert graph["truncated"] is True
    assert len(graph["nodes"]) <= 1000
    assert len(graph["edges"]) <= 3000


def test_graph_bounds_top_level_snapshot_collections():
    users = {f"user-{index}": {"name": f"User {index}"} for index in range(1500)}
    graph = build_graph({"users": users})
    assert graph["truncated"] is True
    assert len(graph["nodes"]) <= 1000
