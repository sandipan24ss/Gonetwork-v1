"""Deterministic listing decision support; recommendations never execute enforcement."""
def decide_listing(verification, fraud_score=0, anomaly_priority=None,
                   dealer_trust_score=None, open_reports=0):
    if not isinstance(verification, dict):
        verification = {}
    status = verification.get("status", "unknown")
    try:
        fraud_score = max(0, min(100, int(fraud_score)))
    except (TypeError, ValueError, OverflowError):
        fraud_score = 0
    try:
        open_reports = max(0, int(open_reports))
    except (TypeError, ValueError, OverflowError):
        open_reports = 0
    try:
        trust = None if dealer_trust_score is None else max(0, min(100, int(dealer_trust_score)))
    except (TypeError, ValueError, OverflowError):
        trust = None

    reasons = []
    if status == "rejected":
        recommendation = "reject_candidate"
        priority = "high"
        reasons.append("DETERMINISTIC_RULE_FAILURE")
    elif status not in ("passed", "review_required"):
        recommendation = "manual_review"
        priority = "high"
        reasons.append("VERIFICATION_DATA_MISSING")
    elif anomaly_priority == "high" or fraud_score >= 40:
        recommendation = "manual_review"
        priority = "urgent"
        if anomaly_priority == "high":
            reasons.append("HIGH_PRIORITY_ANOMALY")
        if fraud_score >= 40:
            reasons.append("HIGH_ACCOUNT_RISK_SIGNALS")
    elif status == "review_required" or anomaly_priority == "review" or fraud_score >= 20 or open_reports > 0 or (trust is not None and trust <= 40):
        recommendation = "manual_review"
        priority = "normal"
        if status == "review_required":
            reasons.append("LISTING_CHECKS_REQUIRE_REVIEW")
        if anomaly_priority == "review":
            reasons.append("ANOMALY_REQUIRES_REVIEW")
        if fraud_score >= 20:
            reasons.append("ELEVATED_ACCOUNT_RISK_SIGNALS")
        if open_reports:
            reasons.append("OPEN_LISTING_REPORTS")
        if trust is not None and trust <= 40:
            reasons.append("LOW_DEALER_TRUST_INDICATOR")
    else:
        recommendation = "approve_candidate"
        priority = "low"
        reasons.append("CHECKS_PASSED_WITH_NO_ELEVATED_SIGNALS")

    confidence = "high" if status in ("passed", "rejected") else "medium"
    return {
        "recommendation": recommendation,
        "priority": priority,
        "confidence": confidence,
        "reasons": reasons,
        "inputs": {
            "verificationStatus": status,
            "accountRiskScore": fraud_score,
            "anomalyPriority": anomaly_priority or "none",
            "dealerTrustScore": trust,
            "openListingReports": open_reports,
        },
        "automatedAction": False,
        "disclaimer": "This engine recommends a review outcome only. It does not approve, reject, hide listings, suspend accounts or apply penalties; an authorised admin must decide.",
    }
