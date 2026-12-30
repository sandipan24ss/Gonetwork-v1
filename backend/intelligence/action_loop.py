"""Post-action verification helpers; never perform automatic rollback or enforcement."""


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
