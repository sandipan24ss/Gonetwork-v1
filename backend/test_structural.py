"""Fixture tests for privacy-safe multi-hop structural analysis."""
from intelligence.structural import analyse_structure


def test_structural_analysis_counts_components_degrees_and_motifs():
    graph = {
        "nodes": [
            {"id": "user:u1", "type": "user"},
            {"id": "dealer:d1", "type": "dealer"},
            {"id": "post:p1", "type": "post"},
            {"id": "group:g1", "type": "group"},
            {"id": "report:r1", "type": "report"},
            {"id": "user:isolated", "type": "user"},
        ],
        "edges": [
            {"from": "user:u1", "to": "post:p1", "type": "created"},
            {"from": "dealer:d1", "to": "post:p1", "type": "listed"},
            {"from": "post:p1", "to": "group:g1", "type": "organises"},
            {"from": "post:p1", "to": "report:r1", "type": "has_report"},
        ],
    }
    result = analyse_structure(graph)
    assert result["nodeCount"] == 6
    assert result["edgeCount"] == 4
    assert result["weakComponentCount"] == 2
    assert result["largestComponentNodes"] == 4
    assert result["isolatedNodeCount"] == 1
    assert result["structuralPatterns"] == {
        "userPostGroupPaths": 1, "userPostReportPaths": 1, "dealerPostLinks": 1
    }
    assert result["automatedAction"] is False


def test_structural_analysis_is_empty_safe_and_privacy_preserving():
    result = analyse_structure({})
    assert result["nodeCount"] == 0
    assert result["edgeCount"] == 0
    assert result["weakComponentCount"] == 0
    assert "entity identifiers" in result["privacy"]


def test_structural_analysis_ignores_malformed_edges_and_deduplicates():
    graph = {
        "nodes": [{"id": "user:a", "type": "user"}, {"id": "post:p", "type": "post"}],
        "edges": [
            {"from": "user:a", "to": "post:p", "type": "created"},
            {"from": "user:a", "to": "post:p", "type": "created"},
            {"from": "unknown", "to": "post:p", "type": "created"},
            None,
            {"from": "user:a", "to": "post:p", "type": []},
        ],
    }
    result = analyse_structure(graph)
    assert result["edgeCount"] == 1
    assert result["relationshipTypes"] == {"created": 1}


def test_structural_analysis_respects_input_bounds():
    graph = {
        "nodes": [{"id": f"n{i}", "type": "user"} for i in range(1200)],
        "edges": [{"from": f"n{i}", "to": f"n{i+1}", "type": "link"} for i in range(3100)],
        "truncated": True,
    }
    result = analyse_structure(graph)
    assert result["nodeCount"] <= 1000
    assert result["edgeCount"] <= 3000
    assert result["truncated"] is True
