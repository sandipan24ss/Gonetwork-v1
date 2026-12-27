"""Validated, privacy-minimised platform event records for GoNetwork."""
from datetime import datetime, timezone
import math

import core

ALLOWED_METADATA = {"category", "listingType", "priceValue", "reason", "reasonLength", "verificationVersion", "changedFields", "memberTarget"}

ALLOWED_EVENTS = {
    "listing.created", "listing.updated", "listing.deleted", "listing.reported",
    "listing.verified", "listing.review_required", "dealer.applied",
    "dealer.approved", "dealer.rejected", "group.created", "group.joined",
    "group.left", "group.closed",
}


def build_event(event_type, actor_id, entity_type, entity_id, metadata=None, timestamp=None):
    """Return (database_path, record). Callers include this path in their atomic update."""
    if event_type not in ALLOWED_EVENTS:
        raise ValueError("Unsupported event type.")
    if not isinstance(actor_id, str) or not actor_id or len(actor_id) > 128:
        raise ValueError("Invalid event actor.")
    if not isinstance(entity_type, str) or not entity_type or len(entity_type) > 40:
        raise ValueError("Invalid event entity type.")
    if not isinstance(entity_id, str) or not entity_id or len(entity_id) > 128:
        raise ValueError("Invalid event entity id.")
    stamp = int(timestamp if timestamp is not None else core.now_ms())
    dt = datetime.fromtimestamp(stamp / 1000, tz=timezone.utc)
    safe_metadata = {}
    for key, value in (metadata or {}).items():
        if key not in ALLOWED_METADATA:
            continue
        if isinstance(value, bool) or isinstance(value, int):
            safe_metadata[key] = value
        elif isinstance(value, float) and math.isfinite(value):
            safe_metadata[key] = value
        elif isinstance(value, str) and len(value) <= 100:
            safe_metadata[key] = value
    record = {
        "type": event_type,
        "actor": actor_id,
        "entityType": entity_type,
        "entityId": entity_id,
        "timestamp": stamp,
        "schemaVersion": 1,
        "metadata": safe_metadata,
    }
    return f"platformEvents/{dt:%Y}/{dt:%m}/{dt:%d}/{core.new_key()}", record


def add_event(updates, *args, **kwargs):
    """Add an event to an existing Firebase multi-location update dictionary."""
    path, record = build_event(*args, **kwargs)
    updates[path] = record
    return path


def write_event(store, *args, **kwargs):
    """Best-effort event write for workflows that already committed via transactions."""
    path, record = build_event(*args, **kwargs)
    store.set(path, record)
    return path

def write_event_best_effort(store, *args, **kwargs):
    """Record post-transaction events without turning a committed action into an API failure.

    Some workflows use single-path transactions for membership. The event is a secondary
    analytics record: if its write fails, the completed membership change must still report
    success and can be reconciled later.
    """
    path, record = build_event(*args, **kwargs)
    try:
        store.set(path, record)
    except Exception:
        core.log.warning("Could not write platform event %s", record["type"], exc_info=True)
        return None
    return path
