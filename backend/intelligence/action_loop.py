"""Post-action verification and bounded read-only analyzer suite.

The suite never performs enforcement or rollback. Admin workflows use its completion
record alongside persisted postconditions so a write is not called verified merely
because the database update returned without raising.
"""


def verify_checks(checks):
    """Confirm an action only when every persisted postcondition is true."""
    checks = checks if isinstance(checks, dict) else {}
    normalized = {str(key): value is True for key, value in checks.items()}
    failed = [key for key, passed in normalized.items() if not passed]
    verified = bool(normalized) and not failed
    return {
        "verified": verified,
        "status": "verified" if verified else "needs_follow_up",
        "checks": normalized,
        "failedChecks": failed,
        "automatedRollback": False,
    }


def verify_reduction(before_findings, after_findings):
    """Verify that a completed review action removed or reduced its target findings."""
    try:
        before = max(0, int(before_findings))
        after = max(0, int(after_findings))
    except (TypeError, ValueError, OverflowError):
        before, after = 0, 0
    reduced = after < before
    resolved = after == 0
    return {
        "verified": before > 0 and (resolved or reduced),
        "status": "verified" if before > 0 and (resolved or reduced) else "needs_follow_up",
        "findingsBefore": before,
        "findingsAfter": after,
        "resolved": resolved,
        "improved": reduced,
        "automatedRollback": False,
    }


def verify_metric_reduction(before_suite, after_suite, metric):
    """Confirm a numeric risk metric did not increase after an action."""
    try:
        before = before_suite["metrics"][metric]
        after = after_suite["metrics"][metric]
        before = float(before)
        after = float(after)
        valid = before == before and after == after and before not in (float("inf"), float("-inf")) and after not in (float("inf"), float("-inf"))
    except (KeyError, TypeError, ValueError, OverflowError):
        before, after, valid = 0.0, 0.0, False
    reduced_or_stable = valid and after <= before
    return {
        "verified": reduced_or_stable,
        "metric": metric,
        "before": before,
        "after": after,
        "improved": valid and after < before,
    }


def run_analyzer_suite(store, target_uid, listing_id=None, now_ms=None):
    """Run the bounded, read-only marketplace analyzer suite against persisted state.

    Each analyzer is isolated: one failure is recorded and does not hide the results
    of the other analyzers. The caller must treat an incomplete suite as unverified.
    """
    from datetime import datetime, timedelta, timezone
    import core
    from intelligence import anomaly, behavioural, fraud, geospatial, group_optimization
    from intelligence import graph, market, pipeline, recommendations, structural
    from intelligence import supply_demand, transaction_risk, decision_engine, listing as listing_intelligence, rules

    now = core.now_ms() if now_ms is None else now_ms
    results = {}
    failures = []

    def run(name, fn):
        try:
            value = fn()
            results[name] = value
            return value
        except Exception as exc:
            failures.append({"analyzer": name, "error": type(exc).__name__})
            return None

    def recent(path, limit):
        return store.recent(path, limit)

    posts = run("snapshot_posts", lambda: recent("posts", 500))
    reports = run("snapshot_reports", lambda: recent("moderationReports", 500))
    groups = run("snapshot_groups", lambda: recent("groupBuys", 300))
    users = run("snapshot_users", lambda: recent("users", 300))
    dealers = run("snapshot_dealers", lambda: recent("dealers", 300))
    members = run("snapshot_group_members", lambda: recent("groupMembers", 300))
    posts = posts if isinstance(posts, dict) else {}
    reports = reports if isinstance(reports, dict) else {}
    groups = groups if isinstance(groups, dict) else {}
    users = users if isinstance(users, dict) else {}
    dealers = dealers if isinstance(dealers, dict) else {}
    members = members if isinstance(members, dict) else {}

    account = run("account_fraud", lambda: fraud.assess_user(target_uid, posts, reports, now))
    anomaly_result = run("anomaly_detection", lambda: anomaly.assess_posts(posts, now))
    target_dealer = run("snapshot_target_dealer", lambda: store.get("dealers/" + target_uid))
    target_owned_posts = run(
        "snapshot_target_owned_posts",
        lambda: store.matching("posts", "uid", target_uid)
        if callable(getattr(store, "matching", None))
        else {key: row for key, row in posts.items()
              if isinstance(row, dict) and row.get("uid") == target_uid},
    )
    target_owned_posts = target_owned_posts if isinstance(target_owned_posts, dict) else {}
    dealer_result = run(
        "dealer_trust",
        lambda: market.dealer_trust_assessment(
            target_uid, target_dealer, posts, reports
        ),
    )
    snapshot = {
        "users": users, "dealers": dealers, "posts": posts, "groupBuys": groups,
        "groupMembers": members, "moderationReports": reports,
    }
    graph_result = run("relationship_graph", lambda: graph.build_graph(snapshot))
    if isinstance(graph_result, dict):
        structural_result = run("structural_analysis", lambda: structural.analyse_structure(graph_result))
    else:
        structural_result = None

    run("recommendations", lambda: recommendations.recommend(target_uid, posts, now_ms=now))
    supply_result = run("supply_demand", lambda: supply_demand.predict(posts, now_ms=now))

    target_post = run(
        "snapshot_target_post",
        lambda: store.get("posts/" + listing_id),
    ) if isinstance(listing_id, str) and listing_id else None
    if isinstance(target_post, dict):
        clean_listing = {
            "product": target_post.get("product"), "category": target_post.get("category"),
            "location": target_post.get("location"), "details": target_post.get("details"),
            "price": target_post.get("targetPriceValue"),
        }
        run("listing_verification", lambda: listing_intelligence.verify_listing(
            store, clean_listing, listing_type=target_post.get("type", "Buyer"),
            dealer_approved=target_post.get("verified") is True, exclude_post_id=listing_id,
        ))
    else:
        run("listing_verification", lambda: {"available": False, "status": "not_applicable"})
    group_rule_results = []
    for group_id, group in list(groups.items())[:300]:
        if isinstance(group, dict):
            try:
                duration_days = (
                    int(group.get("deadline")) - int(group.get("created"))
                ) / 86_400_000
            except (TypeError, ValueError, OverflowError):
                duration_days = 0
            rule = rules.evaluate_group(
                group.get("minMembers"), group.get("maxMembers"),
                duration_days, group.get("targetPriceValue"),
            )
            group_rule_results.append({"groupId": str(group_id), "allowed": rule.allowed, "code": rule.code})
    results["group_rules"] = group_rule_results
    product = target_post.get("product") if isinstance(target_post, dict) else "marketplace"
    category = target_post.get("category") if isinstance(target_post, dict) else None
    location = target_post.get("location") if isinstance(target_post, dict) else None
    price_result = run(
        "price_intelligence",
        lambda: market.price_intelligence(posts, product or "marketplace", category, location),
    )
    demand_count = supply_result.get("recent30Days", 0) if isinstance(supply_result, dict) else 0
    run(
        "group_opportunities",
        lambda: group_optimization.rank_opportunities(
            {"product": product or "marketplace", "location": location,
             "price": target_post.get("targetPriceValue") if isinstance(target_post, dict) else None},
            groups, now, demand_count,
        ),
    )

    lifecycle_results = []
    for group_id, group in list(groups.items())[:100]:
        if isinstance(group, dict):
            value = run(
                "group_lifecycle_" + str(group_id),
                lambda gid=group_id, row=group: transaction_risk.assess_group(
                    str(gid), row, store.get("groupMembers/" + str(gid)), now
                ),
            )
            if isinstance(value, dict):
                lifecycle_results.append(value)
    results["group_lifecycle"] = lifecycle_results

    locations = {}
    for row in list(posts.values())[:500]:
        uid = row.get("uid") if isinstance(row, dict) else None
        if isinstance(uid, str) and uid and uid not in locations and len(locations) < 100:
            run("location_read_" + uid, lambda key=uid: locations.__setitem__(
                key, store.get("nearbyLocations/" + key)
            ))
    run(
        "geospatial_clusters",
        lambda: geospatial.cluster_market(posts, locations, min_users=3, max_clusters=25),
    )

    today = datetime.fromtimestamp(now / 1000, tz=timezone.utc).date()
    event_days = run("snapshot_platform_events", lambda: [
        store.get(f"platformEvents/{(today - timedelta(days=offset)):%Y}/{(today - timedelta(days=offset)):%m}/{(today - timedelta(days=offset)):%d}")
        for offset in range(60)
    ])
    run("behavioural_analytics", lambda: behavioural.analyse_events(
        event_days if isinstance(event_days, list) else [], now
    ))

    verification = run(
        "snapshot_listing_check",
        lambda: store.get("listingChecks/" + listing_id),
    ) if isinstance(listing_id, str) and listing_id else None
    if not isinstance(verification, dict):
        verification = {
            "status": target_post.get("verificationStatus", "unknown")
            if isinstance(target_post, dict) else "unknown"
        }
    anomaly_rows = anomaly_result.get("anomalies", []) if isinstance(anomaly_result, dict) else []
    anomaly_row = next((row for row in anomaly_rows if row.get("postId") == listing_id), None)
    open_reports = sum(
        1 for row in reports.values()
        if isinstance(row, dict) and row.get("postId") == listing_id and row.get("status") == "open"
    )
    account_score = account.get("score", 0) if isinstance(account, dict) else 0
    trust_score = dealer_result.get("score", 50) if isinstance(dealer_result, dict) else 50
    decision = run(
        "decision_support",
        lambda: decision_engine.decide_listing(
            verification, account_score,
            anomaly_row.get("priority") if isinstance(anomaly_row, dict) else None,
            trust_score, open_reports,
        ),
    )
    assessments = {
        "listing_verification": {
            "score": 100 if verification.get("status") == "rejected" else
                     45 if verification.get("status") in ("review_required", "unknown") else 0,
            "confidence": "medium" if verification.get("status") != "unknown" else "low",
            "signals": verification.get("flags", []) if isinstance(verification.get("flags"), list) else [],
        },
        "account_risk": {
            "score": account_score,
            "confidence": account.get("confidence", "low") if isinstance(account, dict) else "low",
            "signals": account.get("signals", []) if isinstance(account, dict) else [],
        },
        "anomaly": {
            "score": 100 if isinstance(anomaly_row, dict) and anomaly_row.get("priority") == "high"
                     else 50 if isinstance(anomaly_row, dict) else 0,
            "confidence": anomaly_result.get("confidence", "low") if isinstance(anomaly_result, dict) else "low",
            "signals": anomaly_row.get("signals", []) if isinstance(anomaly_row, dict) else [],
        },
        "open_reports": {
            "score": min(100, open_reports * 25), "confidence": "medium" if open_reports else "low",
            "signals": [{"code": "OPEN_LISTING_REPORTS", "count": open_reports}] if open_reports else [],
        },
        "dealer_trust": {
            "score": 100 - trust_score,
            "confidence": dealer_result.get("confidence", "low") if isinstance(dealer_result, dict) else "low",
            "signals": dealer_result.get("signals", []) if isinstance(dealer_result, dict) else [],
        },
        "group_lifecycle": ({
            "score": max((row.get("score", 0) for row in lifecycle_results), default=0),
            "confidence": "medium" if lifecycle_results else "low",
            "signals": [
                {"code": signal.get("code"), "groupId": row.get("groupId")}
                for row in lifecycle_results for signal in row.get("signals", [])
            ][:50],
        } if lifecycle_results else {"available": False}),
    }
    unified = run("unified_pipeline", lambda: pipeline.combine_assessments(assessments))

    required = [
        "account_fraud", "anomaly_detection", "dealer_trust", "relationship_graph",
        "structural_analysis", "listing_verification", "group_rules", "recommendations",
        "supply_demand", "price_intelligence", "group_opportunities", "group_lifecycle",
        "geospatial_clusters", "behavioural_analytics",
        "decision_support", "unified_pipeline",
    ]
    completed = [name for name in required if name in results]
    metric = {
        "listingPresent": isinstance(target_post, dict),
        "openReportsForListing": open_reports,
        "accountRiskScore": account_score,
        "dealerTrustScore": trust_score,
        "dealerStatus": target_dealer.get("status")
            if isinstance(target_dealer, dict) else "unknown",
        "verifiedDealerListings": sum(
            1 for row in target_owned_posts.values() if isinstance(row, dict)
            and row.get("type") == "Dealer" and row.get("verified") is True
        ),
        "groupRiskScore": max((row.get("score", 0) for row in lifecycle_results), default=0),
        "anomalyCount": anomaly_result.get("anomalyCount", 0) if isinstance(anomaly_result, dict) else None,
        "structuralNodes": structural_result.get("nodeCount") if isinstance(structural_result, dict) else None,
        "structuralEdges": structural_result.get("edgeCount") if isinstance(structural_result, dict) else None,
        "unifiedRiskScore": unified.get("score") if isinstance(unified, dict) else None,
        "decision": decision.get("recommendation") if isinstance(decision, dict) else None,
        "groupRiskFindings": sum(
            len(row.get("signals", [])) for row in lifecycle_results if isinstance(row, dict)
        ),
    }
    return {
        "ok": not failures and len(completed) == len(required),
        "requiredAnalyzers": required,
        "analyzersRun": completed,
        "failedAnalyzers": failures,
        "metrics": metric,
        "automatedAction": False,
    }
