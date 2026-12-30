"""Privacy-minimised aggregate behavioural analytics from versioned platform events."""
from collections import Counter
from datetime import datetime, timedelta, timezone

MAX_EVENTS_PER_DAY = 250
WINDOW_DAYS = 30
SUPPORTED_EVENTS = {
    "listing.created", "listing.updated", "listing.deleted", "listing.reported",
    "listing.verified", "listing.review_required", "dealer.applied",
    "dealer.approved", "dealer.rejected", "group.created", "group.joined",
    "group.left", "group.closed",
}


def _rows(value):
    if isinstance(value, dict):
        return [row for row in value.values() if isinstance(row, dict)]
    if isinstance(value, list):
        return [row for row in value if isinstance(row, dict)]
    return []


def analyse_events(day_records, now_ms):
    """Return aggregate platform activity only; never return actor or entity identifiers."""
    now = datetime.fromtimestamp(now_ms / 1000, tz=timezone.utc)
    current_start = now - timedelta(days=WINDOW_DAYS)
    previous_start = now - timedelta(days=WINDOW_DAYS * 2)
    current = []
    previous = []
    active_actors = set()

    for day in day_records:
        for event in _rows(day):
            if event.get("schemaVersion") != 1 or event.get("type") not in SUPPORTED_EVENTS:
                continue
            stamp = event.get("timestamp")
            if isinstance(stamp, bool) or not isinstance(stamp, (int, float)):
                continue
            try:
                when = datetime.fromtimestamp(stamp / 1000, tz=timezone.utc)
            except (OverflowError, OSError, ValueError):
                continue
            if when > now or when < previous_start:
                continue
            if when >= current_start:
                current.append((when, event))
                actor = event.get("actor")
                if isinstance(actor, str) and actor:
                    active_actors.add(actor)
            else:
                previous.append((when, event))

    type_counts = Counter(event["type"] for _, event in current)
    daily = Counter(when.strftime("%Y-%m-%d") for when, _ in current)
    current_count, previous_count = len(current), len(previous)
    if current_count > previous_count:
        direction = "rising"
    elif current_count < previous_count:
        direction = "cooling"
    else:
        direction = "steady"

    return {
        "windowDays": WINDOW_DAYS,
        "currentWindowEvents": current_count,
        "previousWindowEvents": previous_count,
        "direction": direction,
        "changePercent": round((current_count - previous_count) * 100 / previous_count, 1)
            if previous_count else None,
        "activeActors": len(active_actors),
        "eventTypeCounts": dict(sorted(type_counts.items())),
        "dailyActivity": [{"date": day, "events": daily.get(day, 0)}
                          for day in sorted(daily)],
        "sampleLimitPerDay": MAX_EVENTS_PER_DAY,
        "coverage": "Aggregate activity from supported platform event types only. Event logging coverage is partial; trends are directional, not a complete user-behaviour profile.",
        "privacy": "No user IDs, listing IDs, message contents, or individual behaviour profiles are returned.",
    }
