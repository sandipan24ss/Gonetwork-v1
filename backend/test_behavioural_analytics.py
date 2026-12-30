from datetime import datetime, timezone

import core
from intelligence import behavioural, service
from test_backend import ME, MemoryStore


def ms(day):
    return int(datetime(2026, 12, day, 12, tzinfo=timezone.utc).timestamp() * 1000)


def test_analytics_aggregates_current_activity_without_identifiers():
    records = [
        {
            "a": {"schemaVersion": 1, "type": "listing.created", "actor": "userA",
                  "entityId": "private-post-a", "timestamp": ms(29)},
            "b": {"schemaVersion": 1, "type": "group.joined", "actor": "userB",
                  "entityId": "private-group-b", "timestamp": ms(30)},
        }
    ]
    result = behavioural.analyse_events(records, ms(30))
    assert result["currentWindowEvents"] == 2
    assert result["activeActors"] == 2
    assert result["eventTypeCounts"] == {"group.joined": 1, "listing.created": 1}
    assert "userA" not in str(result) and "private-post-a" not in str(result)


def test_analytics_compares_rolling_windows_and_ignores_unknown_events():
    records = [
        {
            "current": {"schemaVersion": 1, "type": "listing.created", "actor": "u1", "timestamp": ms(29)},
            "old1": {"schemaVersion": 1, "type": "group.joined", "actor": "u2", "timestamp": ms(30) - 31 * 86_400_000},
            "old2": {"schemaVersion": 1, "type": "unsupported.event", "actor": "u3", "timestamp": ms(30) - 32 * 86_400_000},
            "bad": {"schemaVersion": 1, "type": "group.joined", "actor": "u4", "timestamp": "bad"},
        }
    ]
    result = behavioural.analyse_events(records, ms(30))
    assert result["currentWindowEvents"] == 1
    assert result["previousWindowEvents"] == 1
    assert result["direction"] == "steady"


def test_analytics_does_not_expose_user_or_entity_identifiers():
    result = behavioural.analyse_events([{
        "x": {"schemaVersion": 1, "type": "dealer.applied", "actor": "secret-user",
              "entityId": "secret-entity", "timestamp": ms(30)}
    }], ms(30))
    assert "secret-user" not in str(result)
    assert "secret-entity" not in str(result)
    assert "partial" in result["coverage"].lower()


def test_admin_service_reads_bounded_daily_partitions(monkeypatch):
    now = ms(30)
    monkeypatch.setattr(core, "now_ms", lambda: now)
    store = MemoryStore({
        "platformEvents": {
            "2026": {
                "12": {
                    "30": {
                        "e1": {"schemaVersion": 1, "type": "listing.created",
                               "actor": "user1", "timestamp": now}
                    }
                }
            }
        }
    })
    result = service.admin_behavioural_analytics(store, {"uid": "admin"}, {})
    assert result["currentWindowEvents"] == 1
    assert result["activeActors"] == 1


def test_event_history_stays_private_and_timestamp_query_is_indexed():
    import json
    from pathlib import Path

    rules = json.loads(Path(__file__).with_name("firebase-database.rules.json").read_text())["rules"]
    assert rules["platformEvents"][".read"] is False
    assert rules["platformEvents"][".write"] is False
    assert rules["platformEvents"]["$year"]["$month"]["$day"][".indexOn"] == ["timestamp"]
