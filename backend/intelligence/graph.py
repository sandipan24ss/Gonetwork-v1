"""Bounded directed relationship graph and reachability analysis for admin intelligence."""
from collections import deque
from itertools import islice

MAX_NODES = 1000
MAX_EDGES = 3000
MAX_DEPTH = 8
MAX_NESTED_RELATIONSHIPS = 3000


def _rows(value, limit=MAX_NODES):
    """Read at most the configured number of top-level snapshot records."""
    if isinstance(value, dict):
        items = islice(value.items(), limit)
    elif isinstance(value, list):
        items = islice(enumerate(value), limit)
    else:
        return []
    return [(str(key), row) for key, row in items if isinstance(row, dict)]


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
    cap_hits = {"nodes": False, "edges": False}

    def add_node(kind, key, label=None):
        key = _clean(str(key))
        if not key:
            return None
        node_id = kind + ":" + key
        if node_id not in nodes:
            if len(nodes) < max_nodes:
                nodes[node_id] = {"id": node_id, "type": kind, "label": _clean(label) or key}
            else:
                cap_hits["nodes"] = True
        return node_id if node_id in nodes else None

    def add_edge(source, target, relation):
        if source in nodes and target in nodes:
            item = (source, target, relation)
            if item not in seen_edges:
                if len(edges) < max_edges:
                    seen_edges.add(item)
                    edges.append({"from": source, "to": target, "type": relation})
                else:
                    cap_hits["edges"] = True

    collection_names = ("users", "dealers", "posts", "groupBuys", "moderationReports", "groupMembers", "interests")
    source_truncated = any(
        isinstance(snapshot.get(name), (dict, list)) and len(snapshot[name]) > MAX_NODES
        for name in collection_names
    )
    users = dict(_rows(snapshot.get("users")))
    dealers = dict(_rows(snapshot.get("dealers")))
    posts = dict(_rows(snapshot.get("posts")))
    groups = dict(_rows(snapshot.get("groupBuys")))
    reports = dict(_rows(snapshot.get("moderationReports")))
    members = snapshot.get("groupMembers") if isinstance(snapshot.get("groupMembers"), dict) else {}
    nested_scans = 0
    nested_truncated = False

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
        post_interests = row.get("interests")
        if isinstance(post_interests, dict):
            remaining = MAX_NESTED_RELATIONSHIPS - nested_scans
            if len(post_interests) > remaining:
                nested_truncated = True
            for uid, interested in islice(post_interests.items(), max(0, remaining)):
                nested_scans += 1
                if interested:
                    # An interest is a relationship to the listing itself, not a separate
                    # interest node. This makes user -> post reachability and impact paths real.
                    add_edge(add_node("user", str(uid)), post_node, "interested_in")
    for group_id, row in groups.items():
        group_node = add_node("group", group_id, row.get("product") or row.get("title"))
        linked_post = _clean(row.get("postId") or row.get("listingId"))
        if linked_post:
            add_edge(add_node("post", linked_post), group_node, "organises")
        group_members = members.get(group_id, {})
        if isinstance(group_members, dict):
            remaining = MAX_NESTED_RELATIONSHIPS - nested_scans
            if len(group_members) > remaining:
                nested_truncated = True
            for uid in islice(group_members.keys(), max(0, remaining)):
                nested_scans += 1
                add_edge(group_node, add_node("user", str(uid)), "has_member")
            if nested_scans >= MAX_NESTED_RELATIONSHIPS:
                nested_truncated = True
                break
    interest_data = snapshot.get("interests")
    if isinstance(interest_data, dict) and nested_scans < MAX_NESTED_RELATIONSHIPS:
        for uid, values in islice(interest_data.items(), MAX_NODES):
            values = values if isinstance(values, (list, dict)) else []
            interests = values.keys() if isinstance(values, dict) else values
            remaining = MAX_NESTED_RELATIONSHIPS - nested_scans
            if len(values) > remaining:
                nested_truncated = True
            for value in islice(interests, max(0, remaining)):
                nested_scans += 1
                label = _clean(value)
                if label:
                    add_edge(add_node("user", str(uid)), add_node("interest", label), "interested_in")
            if nested_scans >= MAX_NESTED_RELATIONSHIPS:
                nested_truncated = True
                break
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

    reasons = []
    if source_truncated:
        reasons.append("source_collection_limit")
    if nested_truncated:
        reasons.append("nested_relationship_limit")
    if cap_hits["nodes"] or len(nodes) >= max_nodes:
        reasons.append("node_limit")
    if cap_hits["edges"] or len(edges) >= max_edges:
        reasons.append("edge_limit")
    return {"nodes": list(nodes.values()), "edges": edges,
            "truncated": bool(reasons), "truncationReasons": reasons,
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
