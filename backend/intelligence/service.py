"""Thin authenticated service handlers for bounded market-intelligence engines."""
from datetime import datetime, timedelta, timezone
import core
from intelligence import group_optimization
from intelligence import market
from intelligence import anomaly
from intelligence import geospatial
from intelligence import recommendations
from intelligence import supply_demand
from intelligence import decision_engine
from intelligence import fraud
from intelligence import behavioural
from intelligence import transaction_risk
from intelligence import pipeline
from intelligence import graph as relationship_graph
from intelligence import structural


def _begin(store, user):
    core.hit(store, user["uid"], "any")
    core.hit(store, user["uid"], "matches")


def price_intelligence(store, user, data):
    data = core.require_dict(data or {})
    _begin(store, user)
    product = core.text(data.get("product"), "Product name", min_len=2, max_len=80)
    category = core.text(data.get("category"), "Category", max_len=60, required=False)
    location = core.text(data.get("location"), "Location", max_len=80, required=False)
    return market.price_intelligence(store.recent("posts", market.SAMPLE_LIMIT), product, category, location)


def demand_forecast(store, user, data):
    data = core.require_dict(data or {})
    _begin(store, user)
    category = core.text(data.get("category"), "Category", max_len=60, required=False)
    product = core.text(data.get("product"), "Product name", min_len=2, max_len=80, required=False)
    location = core.text(data.get("location"), "Location", max_len=80, required=False)
    return market.demand_forecast(
        store.recent("posts", market.SAMPLE_LIMIT), category, product, location, core.now_ms()
    )


def optimise_groups(store, user, data):
    data = core.require_dict(data or {})
    _begin(store, user)
    product = core.text(data.get("product"), "Product name", min_len=2, max_len=80)
    location = core.text(data.get("location"), "Location", max_len=80, required=False)
    price = core.price(data["price"]) if data.get("price") not in (None, "") else None
    posts = store.recent("posts", market.SAMPLE_LIMIT)
    groups = store.recent("groupBuys", 300)
    demand = market.demand_forecast(posts, product=product, location=location, now_ms=core.now_ms())
    return group_optimization.rank_opportunities(
        {"product": product, "location": location, "price": price},
        groups, core.now_ms(), demand.get("recent30Days", 0),
    )


def admin_dealer_trust(store, user, data):
    data = core.require_dict(data or {})
    target = core.uid(data.get("uid"), "User")
    posts = store.recent("posts", market.SAMPLE_LIMIT)
    reports = store.recent("moderationReports", market.SAMPLE_LIMIT)
    dealer_row = store.get("dealers/" + target)
    return market.dealer_trust_assessment(target, dealer_row, posts, reports)


def admin_anomaly_assessment(store, user, data):
    data = core.require_dict(data or {})
    return anomaly.assess_posts(store.recent("posts", anomaly.SAMPLE_LIMIT), core.now_ms())



def admin_geospatial_clusters(store, user, data):
    """Admin-only coarse market clusters, built only from explicitly opted-in users."""
    data = core.require_dict(data or {})
    _begin(store, user)
    posts = store.recent("posts", 500)
    locations = {}
    # Bound location reads to the distinct authors in the sampled post window.
    post_rows = posts.values() if isinstance(posts, dict) else posts if isinstance(posts, list) else []
    for post in post_rows:
        uid = post.get("uid") if isinstance(post, dict) else None
        if isinstance(uid, str) and uid and uid not in locations:
            locations[uid] = store.get("nearbyLocations/" + uid)
    return geospatial.cluster_market(posts, locations, min_users=3, max_clusters=25)

def admin_transaction_risk_assessment(store, user, data):
    """Admin-only lifecycle consistency assessment for one group buy."""
    data = core.require_dict(data or {})
    group_id = core.key(data.get("groupId"), "Group")
    group = store.get("groupBuys/" + group_id)
    if not isinstance(group, dict):
        raise core.NotFound("Group buy not found.")
    members = store.get("groupMembers/" + group_id)
    return transaction_risk.assess_group(group_id, group, members, core.now_ms())


def admin_behavioural_analytics(store, user, data):
    """Admin-only aggregate activity trends; never returns individual behaviour profiles."""
    core.require_dict(data or {})
    now = core.now_ms()
    today = datetime.fromtimestamp(now / 1000, tz=timezone.utc).date()
    records = []
    for offset in range(60):
        day = today - timedelta(days=offset)
        path = f"platformEvents/{day:%Y}/{day:%m}/{day:%d}"
        if callable(getattr(store, "recent_by", None)):
            rows = store.recent_by(path, "timestamp", behavioural.MAX_EVENTS_PER_DAY)
        else:
            raw = store.get(path)
            items = raw.values() if isinstance(raw, dict) else raw if isinstance(raw, list) else []
            rows = sorted(
                (row for row in items if isinstance(row, dict)),
                key=lambda row: row.get("timestamp", 0) if isinstance(row.get("timestamp"), (int, float)) else 0,
            )[-behavioural.MAX_EVENTS_PER_DAY:]
        records.append(rows)
    return behavioural.analyse_events(records, now)


def listing_recommendations(store, user, data):
    """Authenticated content-based recommendations from saved interests and optional filters."""
    data = core.require_dict(data or {})
    _begin(store, user)
    product = core.text(data.get("product"), "Product name", min_len=2, max_len=80, required=False)
    category = core.text(data.get("category"), "Category", max_len=60, required=False)
    location = core.text(data.get("location"), "Location", max_len=80, required=False)
    return recommendations.recommend(user["uid"], store.recent("posts", recommendations.SAMPLE_LIMIT),
        {"product": product, "category": category, "location": location}, core.now_ms())


def supply_demand_prediction(store, user, data):
    """Authenticated directional market balance estimate from recent listing samples."""
    data = core.require_dict(data or {})
    _begin(store, user)
    category = core.text(data.get("category"), "Category", max_len=60, required=False)
    product = core.text(data.get("product"), "Product name", min_len=2, max_len=80, required=False)
    location = core.text(data.get("location"), "Location", max_len=80, required=False)
    return supply_demand.predict(store.recent("posts", supply_demand.SAMPLE_LIMIT), category, product, location, core.now_ms())


def admin_decision_assessment(store, user, data):
    """Combine listing verification and existing risk signals into an admin-only recommendation."""
    data = core.require_dict(data or {})
    listing_id = core.key(data.get("listingId"), "Listing")
    post = store.get("posts/" + listing_id)
    if not isinstance(post, dict):
        raise core.NotFound("Listing not found.")
    posts = store.recent("posts", 500)
    reports = store.recent("moderationReports", 500)
    uid = post.get("uid") if isinstance(post.get("uid"), str) else ""
    account_risk = fraud.assess_user(uid, posts, reports, core.now_ms()) if uid else {"score": 0}
    anomaly_result = anomaly.assess_posts(posts, core.now_ms())
    anomaly_row = next((row for row in anomaly_result.get("anomalies", []) if row.get("postId") == listing_id), None)
    listing_reports = sum(1 for row in (reports.values() if isinstance(reports, dict) else [])
        if isinstance(row, dict) and row.get("postId") == listing_id and row.get("status") == "open")
    trust_score = None
    if post.get("type") == "Dealer" and uid:
        dealer_row = store.get("dealers/" + uid)
        trust_score = market.dealer_trust_assessment(uid, dealer_row, posts, reports).get("score")
    verification = store.get("listingChecks/" + listing_id)
    if not isinstance(verification, dict):
        verification = {"status": post.get("verificationStatus", "unknown")}
    result = decision_engine.decide_listing(verification, account_risk.get("score", 0),
        anomaly_row.get("priority") if isinstance(anomaly_row, dict) else None, trust_score, listing_reports)
    return {"listingId": listing_id, **result}


def admin_unified_assessment(store, user, data):
    """Run available listing/account analyzers and combine them into one deterministic result."""
    data = core.require_dict(data or {})
    listing_id = core.key(data.get("listingId"), "Listing")
    post = store.get("posts/" + listing_id)
    if not isinstance(post, dict):
        raise core.NotFound("Listing not found.")

    posts = store.recent("posts", 500)
    reports = store.recent("moderationReports", 500)
    uid = post.get("uid") if isinstance(post.get("uid"), str) else ""
    now = core.now_ms()

    account = fraud.assess_user(uid, posts, reports, now) if uid else {"score": 0, "confidence": "low", "signals": []}
    anomaly_result = anomaly.assess_posts(posts, now)
    anomaly_row = next((row for row in anomaly_result.get("anomalies", [])
                        if row.get("postId") == listing_id), None)
    open_reports = sum(1 for row in (reports.values() if isinstance(reports, dict) else [])
                       if isinstance(row, dict) and row.get("postId") == listing_id
                       and row.get("status") == "open")
    verification = store.get("listingChecks/" + listing_id)
    if not isinstance(verification, dict):
        verification = {"status": post.get("verificationStatus", "unknown")}
    dealer_score = None
    if post.get("type") == "Dealer" and uid:
        dealer_row = store.get("dealers/" + uid)
        dealer_score = market.dealer_trust_assessment(uid, dealer_row, posts, reports)

    verification_score = (100 if verification.get("status") == "rejected" else
                          45 if verification.get("status") in ("review_required", "unknown") else 0)
    anomaly_score = (100 if anomaly_row and anomaly_row.get("priority") == "high" else
                     50 if anomaly_row else 0)
    assessments = {
        "listing_verification": {
            "score": verification_score,
            "confidence": "medium" if verification.get("status") != "unknown" else "low",
            "signals": verification.get("flags", []) if isinstance(verification.get("flags"), list) else [],
        },
        "account_risk": {"score": account.get("score", 0),
                         "confidence": account.get("confidence", "low"),
                         "signals": account.get("signals", [])},
        "anomaly": {"score": anomaly_score,
                    "confidence": anomaly_result.get("confidence", "low"),
                    "signals": anomaly_row.get("signals", []) if isinstance(anomaly_row, dict) else []},
        "open_reports": {"score": min(100, open_reports * 25),
                         "confidence": "medium" if open_reports else "low",
                         "signals": [{"code": "OPEN_LISTING_REPORTS", "count": open_reports}] if open_reports else []},
        "dealer_trust": ({"score": 100 - dealer_score.get("score", 50),
                          "confidence": dealer_score.get("confidence", "low"),
                          "signals": dealer_score.get("signals", [])}
                         if isinstance(dealer_score, dict) else {"available": False}),
        "group_lifecycle": {"available": False},
    }
    result = pipeline.combine_assessments(assessments)
    return {"listingId": listing_id, "accountRisk": account.get("score", 0),
            "verificationStatus": verification.get("status", "unknown"),
            **result}


def admin_structural_analysis(store, user, data):
    """Admin-only aggregate structural analysis across a bounded marketplace snapshot."""
    data = core.require_dict(data or {})
    _begin(store, user)
    snapshot = {
        "users": store.recent("users", 300),
        "dealers": store.recent("dealers", 300),
        "posts": store.recent("posts", 500),
        "groupBuys": store.recent("groupBuys", 300),
        "groupMembers": store.recent("groupMembers", 300),
        "interests": store.recent("interests", 300),
        "moderationReports": store.recent("moderationReports", 300),
    }
    graph = relationship_graph.build_graph(snapshot)
    return structural.analyse_structure(graph)
