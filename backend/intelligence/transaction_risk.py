"""Explainable group-buy lifecycle risk checks; not payment-fraud detection."""

MAX_MEMBERS_SAMPLE = 1000


def assess_group(group_id, group, members, now_ms):
    """Assess consistency and lifecycle signals for one group-buy record."""
    if not isinstance(group_id, str) or not group_id or not isinstance(group, dict):
        raise ValueError("A valid group is required.")
    members = members if isinstance(members, dict) else {}
    rows = [(uid, row) for uid, row in list(members.items())[:MAX_MEMBERS_SAMPLE]
            if isinstance(uid, str) and isinstance(row, dict)]
    signals = []
    score = 0

    try:
        declared = int(group.get("memberCount", 0))
    except (TypeError, ValueError, OverflowError):
        declared = -1
    actual = len(rows)
    if declared < 1 or declared != actual:
        score += 35
        signals.append({"code": "MEMBER_COUNT_MISMATCH", "declared": declared,
                        "observed": actual, "points": 35})

    try:
        cap = int(group.get("maxMembers", 0))
    except (TypeError, ValueError, OverflowError):
        cap = 0
    if cap > 0 and (declared > cap or actual > cap):
        score += 35
        signals.append({"code": "MEMBER_CAP_EXCEEDED", "cap": cap,
                        "observed": max(declared, actual), "points": 35})

    try:
        created = int(group.get("created", 0))
        deadline = int(group.get("deadline", 0))
    except (TypeError, ValueError, OverflowError):
        created, deadline = 0, 0
    invalid_times = 0
    for _, row in rows:
        try:
            joined = int(row.get("joined", 0))
        except (TypeError, ValueError, OverflowError):
            joined = 0
        if joined <= 0 or (created > 0 and joined < created) or (deadline > 0 and joined > deadline):
            invalid_times += 1
    if invalid_times:
        points = min(30, invalid_times * 10)
        score += points
        signals.append({"code": "INVALID_MEMBERSHIP_TIMESTAMPS",
                        "count": invalid_times, "points": points})

    if group.get("status") == "open" and deadline > 0 and now_ms > deadline:
        score += 15
        signals.append({"code": "EXPIRED_GROUP_STILL_OPEN", "points": 15})

    score = min(100, score)
    level = "high" if score >= 60 else "medium" if score >= 30 else "low"
    return {
        "groupId": group_id, "score": score, "level": level,
        "signals": signals, "declaredMembers": declared,
        "observedMembers": actual, "sampleLimit": MAX_MEMBERS_SAMPLE,
        "automatedAction": False,
        "disclaimer": "Group lifecycle signals prioritize admin review; they do not establish payment fraud or misconduct. GoNetwork does not currently record completed payments.",
    }
