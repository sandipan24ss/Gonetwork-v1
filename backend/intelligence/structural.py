"""Privacy-safe structural metrics over the bounded marketplace relationship graph."""
from collections import Counter, deque

MAX_GRAPH_NODES = 1000
MAX_GRAPH_EDGES = 3000


def analyse_structure(graph):
    """Return aggregate graph structure only; never expose entity IDs or labels."""
    if not isinstance(graph, dict):
        graph = {}
    raw_nodes = graph.get("nodes") if isinstance(graph.get("nodes"), list) else []
    raw_edges = graph.get("edges") if isinstance(graph.get("edges"), list) else []
    nodes = {}
    for row in raw_nodes[:MAX_GRAPH_NODES]:
        if isinstance(row, dict) and isinstance(row.get("id"), str):
            nodes[row["id"]] = row.get("type") if isinstance(row.get("type"), str) else "unknown"
    edges = []
    seen = set()
    for row in raw_edges[:MAX_GRAPH_EDGES]:
        if not isinstance(row, dict):
            continue
        source, target, relation = row.get("from"), row.get("to"), row.get("type")
        if (isinstance(source, str) and isinstance(target, str)
                and source in nodes and target in nodes and isinstance(relation, str)):
            edge = (source, target, relation)
            if edge not in seen:
                seen.add(edge)
                edges.append(edge)

    outgoing, incoming, undirected = Counter(), Counter(), {}
    relation_counts, type_counts = Counter(), Counter(nodes.values())
    for node_id in nodes:
        undirected[node_id] = set()
    for source, target, relation in edges:
        outgoing[source] += 1
        incoming[target] += 1
        undirected[source].add(target)
        undirected[target].add(source)
        relation_counts[relation] += 1

    # Weakly connected components; bounded by the already-capped graph.
    unseen = set(nodes)
    component_sizes = []
    while unseen:
        start = min(unseen)
        unseen.remove(start)
        queue = deque([start])
        size = 0
        while queue:
            current = queue.popleft()
            size += 1
            for neighbour in sorted(undirected[current]):
                if neighbour in unseen:
                    unseen.remove(neighbour)
                    queue.append(neighbour)
        component_sizes.append(size)
    component_sizes.sort(reverse=True)

    # Count multi-hop marketplace motifs in linear time over the bounded edge set.
    created_posts = set()
    post_groups = {}
    post_reports = {}
    dealer_post = set()
    for source, target, relation in edges:
        if relation == "created" and nodes.get(source) == "user" and nodes.get(target) == "post":
            created_posts.add((source, target))
        elif relation == "organises" and nodes.get(source) == "post" and nodes.get(target) == "group":
            post_groups.setdefault(source, set()).add(target)
        elif relation == "has_report" and nodes.get(source) == "post" and nodes.get(target) == "report":
            post_reports.setdefault(source, set()).add(target)
        elif relation == "listed" and nodes.get(source) == "dealer" and nodes.get(target) == "post":
            dealer_post.add((source, target))
    user_post_group = sum(len(post_groups.get(post_id, ())) for _, post_id in created_posts)
    user_post_report = sum(len(post_reports.get(post_id, ())) for _, post_id in created_posts)

    degrees = [incoming[node_id] + outgoing[node_id] for node_id in nodes]
    return {
        "version": 1,
        "nodeCount": len(nodes),
        "edgeCount": len(edges),
        "nodeTypes": dict(sorted(type_counts.items())),
        "relationshipTypes": dict(sorted(relation_counts.items())),
        "weakComponentCount": len(component_sizes),
        "largestComponentNodes": component_sizes[0] if component_sizes else 0,
        "isolatedNodeCount": sum(1 for node_id in nodes if not undirected[node_id]),
        "degreeSummary": {
            "max": max(degrees, default=0),
            "average": round(sum(degrees) / len(degrees), 2) if degrees else 0,
        },
        "structuralPatterns": {
            "userPostGroupPaths": len(user_post_group),
            "userPostReportPaths": len(user_post_report),
            "dealerPostLinks": len(dealer_post),
        },
        "truncated": bool(graph.get("truncated")) or len(raw_nodes) > MAX_GRAPH_NODES or len(raw_edges) > MAX_GRAPH_EDGES,
        "privacy": "Aggregate counts only; entity identifiers, labels and precise coordinates are not returned.",
        "automatedAction": False,
    }
