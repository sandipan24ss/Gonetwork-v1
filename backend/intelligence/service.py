"""Thin authenticated service handlers for bounded market-intelligence engines."""
import core
from intelligence import group_optimization
from intelligence import market
from intelligence import anomaly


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
