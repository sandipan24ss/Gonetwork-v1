"""Explainable fraud-risk signals for admin review (never automatic enforcement)."""

MAX_POST_SAMPLE = 500
WINDOW_MS = 24 * 60 * 60 * 1000


def assess_user(user_id, posts, reports, now_ms):
    """Score recent, observable signals for one account.

    Inputs are bounded snapshots supplied by the admin endpoint. Reports and duplicate
    review flags are signals for human review, not proof of misconduct.
    """
    if not isinstance(user_id, str) or not user_id:
        raise ValueError("A user id is required.")

    owned = {
        str(post_id): post
        for post_id, post in (posts.items() if isinstance(posts, dict) else [])
        if isinstance(post, dict) and post.get("uid") == user_id
    }
    post_ids = set(owned)
    open_reports = [
        row for row in (reports.values() if isinstance(reports, dict) else [])
        if isinstance(row, dict)
        and row.get("status") == "open"
        and str(row.get("postId") or "") in post_ids
    ]
    reported_post_ids = {str(row.get("postId")) for row in open_reports}
    # Reports filed by this account are surfaced as context too. They are not added to the
    # fraud score: legitimate reporting must never be treated as evidence of misconduct.
    filed_reports = [
        row for row in (reports.values() if isinstance(reports, dict) else [])
        if isinstance(row, dict) and row.get("reporter") == user_id
    ]
    reporter_ids = {
        str(row.get("reporter")) for row in open_reports
        if isinstance(row.get("reporter"), str) and row.get("reporter")
    }
    review_posts = {
        post_id for post_id, post in owned.items()
        if post.get("verificationStatus") == "review_required"
    }
    recent_posts = 0
    for post in owned.values():
        try:
            created = int(post.get("created") or 0)
        except (TypeError, ValueError, OverflowError):
            continue
        if 0 <= now_ms - created <= WINDOW_MS:
            recent_posts += 1

    score = 0
    signals = []
    if reported_post_ids:
        points = min(30, 12 + max(0, len(reported_post_ids) - 1) * 6
                     + max(0, len(reporter_ids) - 1) * 3)
        score += points
        signals.append({
            "code": "open_reports",
            "count": len(open_reports),
            "reportedPosts": len(reported_post_ids),
            "distinctReporters": len(reporter_ids),
            "points": points,
        })
    if review_posts:
        points = min(24, len(review_posts) * 8)
        score += points
        signals.append({
            "code": "listing_review_required",
            "count": len(review_posts),
            "points": points,
        })
    if recent_posts >= 6:
        points = 15 if recent_posts >= 10 else 8
        score += points
        signals.append({
            "code": "high_listing_velocity_24h",
            "count": recent_posts,
            "points": points,
        })

    score = min(100, score)
    level = "high" if score >= 40 else "medium" if score >= 20 else "low"
    context_signals = []
    if filed_reports:
        context_signals.append({
            "code": "reports_filed_by_account",
            "count": len(filed_reports),
            "riskPoints": 0,
            "interpretation": "Context only; reports filed by this account are not treated as fraud evidence.",
        })
    return {
        "uid": user_id,
        "score": score,
        "level": level,
        "signals": signals,
        "contextSignals": context_signals,
        "sampledPosts": len(owned),
        "sampleLimit": MAX_POST_SAMPLE,
        "confidence": "medium" if len(owned) >= 5 else "low",
        "automatedAction": False,
        "disclaimer": "Risk signals prioritize human review; they do not establish fraud.",
    }
