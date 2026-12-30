"""Deterministic aggregation layer for GoNetwork's specialized intelligence analyzers."""

WEIGHTS = {
    "listing_verification": 0.25,
    "account_risk": 0.25,
    "anomaly": 0.20,
    "open_reports": 0.10,
    "dealer_trust": 0.10,
    "group_lifecycle": 0.10,
}


def _score(value):
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return 0.0
    if number != number or number in (float("inf"), float("-inf")):
        return 0.0
    return max(0.0, min(100.0, number))


def combine_assessments(assessments):
    """Combine named analyzer scores in a stable, explainable weighted model.

    Missing analyzers are excluded and weights are renormalized. The result is advisory
    only; no account or listing action is performed here.
    """
    if not isinstance(assessments, dict):
        assessments = {}
    normalized = {}
    total_weight = 0.0
    weighted_score = 0.0
    signals = []
    for name in sorted(WEIGHTS):
        item = assessments.get(name)
        if not isinstance(item, dict) or item.get("available") is False:
            continue
        score = _score(item.get("score"))
        weight = WEIGHTS[name]
        normalized[name] = {
            "score": round(score, 2),
            "weight": weight,
            "weightedContribution": round(score * weight, 2),
            "confidence": item.get("confidence", "low"),
            "signals": item.get("signals", []) if isinstance(item.get("signals"), list) else [],
        }
        total_weight += weight
        weighted_score += score * weight
        for signal in normalized[name]["signals"][:20]:
            if isinstance(signal, dict):
                signals.append({"analyzer": name, **signal})
    score = round(weighted_score / total_weight, 2) if total_weight else 0.0
    verdict = ("critical_review" if score >= 80 else
               "high_review" if score >= 60 else
               "manual_review" if score >= 35 else "low_signal")
    confidence_levels = [row["confidence"] for row in normalized.values()]
    confidence = ("high" if confidence_levels and all(v == "high" for v in confidence_levels)
                  else "medium" if confidence_levels and any(v in ("high", "medium") for v in confidence_levels)
                  else "low")
    return {
        "version": 1,
        "score": score,
        "verdict": verdict,
        "confidence": confidence,
        "analyzersRun": list(normalized),
        "analyzerCount": len(normalized),
        "analyzers": normalized,
        "signals": signals[:100],
        "automatedAction": False,
        "disclaimer": "This deterministic aggregate prioritizes human review. It is not proof of fraud, and it never applies enforcement.",
    }
