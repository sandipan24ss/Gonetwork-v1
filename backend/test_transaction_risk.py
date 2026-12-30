from intelligence import transaction_risk


def test_clean_group_has_no_risk_signals():
    group = {"memberCount": 2, "maxMembers": 10, "created": 100, "deadline": 1000, "status": "open"}
    members = {"u1": {"joined": 100}, "u2": {"joined": 200}}
    result = transaction_risk.assess_group("g1", group, members, 500)
    assert result["score"] == 0
    assert result["signals"] == []
    assert result["automatedAction"] is False


def test_member_count_mismatch_and_cap_exceeded_are_flagged():
    group = {"memberCount": 12, "maxMembers": 10, "created": 100, "deadline": 1000, "status": "open"}
    members = {f"u{i}": {"joined": 200} for i in range(11)}
    result = transaction_risk.assess_group("g1", group, members, 500)
    codes = {item["code"] for item in result["signals"]}
    assert "MEMBER_COUNT_MISMATCH" in codes
    assert "MEMBER_CAP_EXCEEDED" in codes
    assert result["level"] == "high"


def test_invalid_join_times_and_expired_open_group_are_flagged():
    group = {"memberCount": 1, "maxMembers": 10, "created": 100, "deadline": 200, "status": "open"}
    result = transaction_risk.assess_group("g1", group, {"u1": {"joined": 300}}, 500)
    codes = {item["code"] for item in result["signals"]}
    assert "INVALID_MEMBERSHIP_TIMESTAMPS" in codes
    assert "EXPIRED_GROUP_STILL_OPEN" in codes


def test_missing_membership_data_is_not_silently_treated_as_clean():
    group = {"memberCount": 3, "maxMembers": 10, "created": 100, "deadline": 1000, "status": "open"}
    result = transaction_risk.assess_group("g1", group, None, 500)
    assert result["signals"][0]["code"] == "MEMBER_COUNT_MISMATCH"


def test_invalid_group_input_is_rejected():
    import pytest
    with pytest.raises(ValueError):
        transaction_risk.assess_group("", {}, {}, 1)


def test_admin_service_reads_only_requested_group():
    from intelligence import service

    class Store:
        def get(self, path):
            if path == "groupBuys/g1":
                return {"memberCount": 1, "maxMembers": 5, "created": 10, "deadline": 9999999999999, "status": "open"}
            if path == "groupMembers/g1":
                return {"u1": {"joined": 10}}
            raise AssertionError("unexpected database read: " + path)

    result = service.admin_transaction_risk_assessment(Store(), {"uid": "admin"}, {"groupId": "g1"})
    assert result["groupId"] == "g1" and result["score"] == 0


def test_admin_service_rejects_missing_group():
    import pytest
    from intelligence import service
    from core import NotFound

    class Store:
        def get(self, path):
            return None

    with pytest.raises(NotFound):
        service.admin_transaction_risk_assessment(Store(), {"uid": "admin"}, {"groupId": "missing"})
