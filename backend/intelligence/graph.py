"""Bounded directed relationship graph and reachability analysis for admin intelligence."""
from collections import deque

MAX_NODES = 1000
MAX_EDGES = 3000
MAX_DEPTH = 8


def _rows(value):
    if isinstance(value, dict):
        return [(str(key), row) for key, row in value.items() if isinstance(row, dict)]
    if isinstance(value, list):
        return [(str(index), row) for index, row in enumerate(value) if isinstance(row, dict)]
    return []


def _clean(value):
    if isinstance(value, str):
        value = " ".join(value.strip().split())
        return value[:100] if value else None
    return None


def build_graph(snapshot, max_nodes=MAX_NODES, max_edges=MAX_EDGES):
    """Build a deterministic directed graph from bounded collection snapshots.

    Supported snapshot keys: users, posts, groupBuys, groupMembers, dealers,
    interests, moderationReports. Missing collections are treated as empty.
    """
    if not isinstance(snapshot, dict):
        snapshot = {}
    nodes, edges, seen_edges = {}, [], set()

    def add_node(kind, key, label=None):
        key = _clean(str(key))
        if not key:
            return None
        node_id = kind + ":" + key
        if node_id not in nodes and len(nodes) < max_nodes:
            nodes[node_id] = {"id": node_id, "type": kind, "label": _clean(label) or key}
        return node_id if node_id in nodes else None

    def add_edge(source, target, relation):
        if source in nodes and target in nodes and len(edges) < max_edges:
            item = (source, target, relation)
            if item not in seen_edges:
                seen_edges.add(item)
                edges.append({"from": source, "to": target, "type": relation})

    users = dict(_rows(snapshot.get("users")))
    dealers = dict(_rows(snapshot.get("dealers")))
    posts = dict(_rows(snapshot.get("posts")))
    groups = dict(_rows(snapshot.get("groupBuys")))
    reports = dict(_rows(snapshot.get("moderationReports")))
    members = snapshot.get("groupMembers") if isinstance(snapshot.get("groupMembers"), dict) else {}

    for uid, row in users.items():
        add_node("user", uid, row.get("name") or row.get("displayName"))
    for uid, row in dealers.items():
        dealer_id = add_node("dealer", uid, row.get("businessName") or row.get("name"))
        user_id = add_node("user", uid)
        add_edge(user_id, dealer_id, "operates_as")
    for post_id, row in posts.items():
        post_node = add_node("post", post_id, row.get("product") or row.get("title"))
        uid = _clean(row.get("uid"))
        if uid:
            add_edge(add_node("user", uid), post_node, "created")
            if uid in dealers:
                add_edge(add_node("dealer", uid), post_node, "listed")
        location = _clean(row.get("location"))
        if location:
            add_edge(post_node, add_node("location", location), "located_in")
    for group_id, row in groups.items():
        group_node = add_node("group", group_id, row.get("product") or row.get("title"))
        linked_post = _clean(row.get("postId") or row.get("listingId"))
        if linked_post:
            add_edge(add_node("post", linked_post), group_node, "organises")
        group_members = members.get(group_id, {})
        for uid in (group_members.keys() if isinstance(group_members, dict) else []):
            add_edge(group_node, add_node("user", str(uid)), "has_member")
    interest_data = snapshot.get("interests")
    for uid, values in (interest_data.items() if isinstance(interest_data, dict) else []):
        values = values if isinstance(values, (list, dict)) else []
        interests = values.keys() if isinstance(values, dict) else values
        for value in interests:
            label = _clean(value)
            if label:
                add_edge(add_node("user", str(uid)), add_node("interest", label), "interested_in")
    for report_id, row in reports.items():
        report_node = add_node("report", report_id, row.get("reason") or "Moderation report")
        post_id = _clean(row.get("postId"))
        reporter = _clean(row.get("reporter"))
        if post_id:
            add_edge(add_node("post", post_id), report_node, "has_report")
        if reporter:
            add_edge(add_node("user", reporter), report_node, "filed")
    # User location is deliberately represented only by the broad location field already
    # present in profile data; precise nearby coordinates are never read here.
    for uid, row in users.items():
        location = _clean(row.get("location") or row.get("city"))
        if location:
            add_edge(add_node("user", uid), add_node("location", location), "based_in")

    return {"nodes": list(nodes.values()), "edges": edges,
            "truncated": len(nodes) >= max_nodes or len(edges) >= max_edges,
            "limits": {"nodes": max_nodes, "edges": max_edges}}


def reachable(graph, start, direction="out", max_depth=MAX_DEPTH, limit=100):
    """Return bounded BFS reachability from a node in the requested direction."""
    if direction not in ("out", "in"):
        raise ValueError("direction must be 'out' or 'in'")
    if not isinstance(graph, dict) or not isinstance(start, str):
        return {"start": start, "direction": direction, "nodes": [], "depth": 0}
    adjacency = {}
    for edge in graph.get("edges", []):
        if not isinstance(edge, dict):
            continue
        source, target = edge.get("from"), edge.get("to")
        if not isinstance(source, str) or not isinstance(target, str):
            continue
        left, right = (source, target) if direction == "out" else (target, source)
        adjacency.setdefault(left, []).append(right)
    queue = deque([(start, 0)])
    visited = {start}
    found = []
    deepest = 0
    while queue and len(found) < max(1, min(int(limit), 500)):
        current, depth = queue.popleft()
        deepest = max(deepest, depth)
        if depth >= max(0, min(int(max_depth), MAX_DEPTH)):
            continue
        for neighbour in sorted(adjacency.get(current, [])):
            if neighbour not in visited:
                visited.add(neighbour)
                found.append({"id": neighbour, "depth": depth + 1})
                queue.append((neighbour, depth + 1))
                if len(found) >= max(1, min(int(limit), 500)):
                    break
    return {"start": start, "direction": direction, "nodes": found, "depth": deepest,
            "truncated": bool(queue)}


def impact_analysis(graph, start, max_depth=MAX_DEPTH, limit=100):
    """Summarise downstream entities affected/reachable from a starting node."""
    result = reachable(graph, start, "out", max_depth, limit)
    counts = {}
    for item in result["nodes"]:
        kind = item["id"].split(":", 1)[0]
        counts[kind] = counts.get(kind, 0) + 1
    return {**result, "impactCount": len(result["nodes"]),
            "byType": dict(sorted(counts.items()))}
