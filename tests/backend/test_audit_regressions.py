"""Targeted QA audit regression tests reproducing discovered bugs across solver, API, security, and validation."""

import json

from backend.functions.ai.assistant import lambda_handler as ai_handler
from backend.functions.checkin.manage_checkin import lambda_handler as checkin_handler
from backend.functions.families.create_family import lambda_handler as family_handler
from backend.functions.guests.create_guest import lambda_handler as create_guest_handler
from backend.functions.guests.delete_guest import lambda_handler as delete_guest_handler
from backend.functions.invite.public_invite import lambda_handler as invite_handler
from backend.functions.reports.export_report import lambda_handler as report_handler
from backend.functions.seating.generate_seating import lambda_handler as generate_handler
from backend.functions.seating.get_seating_plan import lambda_handler as get_seating_handler
from backend.functions.seating.validate_seating import lambda_handler as validate_handler
from backend.functions.settings.manage_settings import lambda_handler as settings_handler
from backend.shared.database import DatabaseClient
from backend.shared.optimizer import find_best_seats_for_walkins, solve_seating, validate_seating_plan


def _ev(
    method,
    path,
    body=None,
    token="dev-token-admin",
    qs=None,
    path_params=None,
    event_id="shaadi-audit-reg",
    origin="http://localhost:5173",
):
    headers = {"X-Event-Id": event_id, "Origin": origin}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return {
        "httpMethod": method,
        "path": path,
        "headers": headers,
        "queryStringParameters": qs or {},
        "pathParameters": path_params or {},
        "body": json.dumps(body) if body is not None else None,
    }


def _setup(tmp_path, monkeypatch, event_id="shaadi-audit-reg"):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("APP_ENV", "local")
    monkeypatch.setenv("ALLOW_DEV_AUTH", "true")
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", "http://localhost:5173")
    db = DatabaseClient(event_id=event_id)
    db.create_table(
        {
            "table_id": "T1",
            "table_number": 1,
            "table_name": "Warm Accessible",
            "capacity": 4,
            "location": "vip_pavilion",
            "temperature_zone": "warm",
            "wheelchair_accessible": True,
        }
    )
    db.create_table(
        {
            "table_id": "T2",
            "table_number": 2,
            "table_name": "Main Hall",
            "capacity": 4,
            "location": "main_hall",
            "temperature_zone": "moderate",
            "wheelchair_accessible": False,
        }
    )
    db.save_family(
        {
            "family_id": "FAM-A",
            "family_name": "Sharma Family",
            "admin_notes": "PRIVATE_COORDINATOR_NOTE_DO_NOT_LEAK",
            "rsvp_token": "tok-fam-a-secret-12345",
        },
        is_new=True,
    )
    return db


def test_public_invite_rsvp_does_not_leak_admin_notes(tmp_path, monkeypatch):
    db = _setup(tmp_path, monkeypatch)
    db.create_guest(
        {
            "guest_id": "G1",
            "full_name": "Ananya Sharma",
            "age": 30,
            "family_id": "FAM-A",
            "rsvp_status": "pending",
        }
    )
    resp = invite_handler(
        _ev(
            "POST",
            "/public/invite/rsvp",
            {"token": "tok-fam-a-secret-12345", "overall_status": "confirmed"},
            token=None,
        )
    )
    assert resp["statusCode"] == 200
    body = json.loads(resp["body"])["data"]
    assert "admin_notes" not in body["family"]
    assert "PK" not in body["family"]
    assert "SK" not in body["family"]


def test_malformed_numeric_inputs_return_400_not_500(tmp_path, monkeypatch):
    db = _setup(tmp_path, monkeypatch)
    db.create_guest(
        {
            "guest_id": "G1",
            "full_name": "Aarav Sharma",
            "age": 35,
            "family_id": "FAM-A",
            "rsvp_status": "confirmed",
        }
    )
    assert generate_handler(_ev("POST", "/seating/generate", {"save_plan": True}))["statusCode"] == 200

    # manual-update non-numeric seat_number & out-of-bounds seat_number
    r_bad_seat = validate_handler(
        _ev("POST", "/seating/manual-update", {"guest_id": "G1", "table_id": "T2", "seat_number": "abc"})
    )
    assert r_bad_seat["statusCode"] == 400

    r_oob_seat = validate_handler(
        _ev("POST", "/seating/manual-update", {"guest_id": "G1", "table_id": "T2", "seat_number": 99})
    )
    assert r_oob_seat["statusCode"] in (400, 409)

    # walkin non-numeric counts / age
    r_bad_walkin = checkin_handler(
        _ev("POST", "/checkin/walkin", {"full_name": "Walk In", "extra_adults": "two"})
    )
    assert r_bad_walkin["statusCode"] == 400

    # public invite non-numeric expected_adults
    r_bad_inv = invite_handler(
        _ev(
            "POST",
            "/public/invite/rsvp",
            {"token": "tok-fam-a-secret-12345", "expected_adults": "not-a-number"},
            token=None,
        )
    )
    assert r_bad_inv["statusCode"] == 400

    # settings non-numeric weight
    r_bad_wt = settings_handler(
        _ev("PUT", "/settings", {"weights": {"family_together": "high"}})
    )
    assert r_bad_wt["statusCode"] == 400


def test_checkin_blocks_cancelled_guest(tmp_path, monkeypatch):
    db = _setup(tmp_path, monkeypatch)
    db.create_guest(
        {
            "guest_id": "GC",
            "full_name": "Declined Guest",
            "age": 31,
            "family_id": "FAM-A",
            "rsvp_status": "cancelled",
        }
    )
    resp = checkin_handler(_ev("POST", "/checkin", {"guest_id": "GC", "checkin_status": "checked_in"}))
    assert resp["statusCode"] == 409


def test_reclaim_no_shows_only_reclaims_needed_seats(tmp_path, monkeypatch):
    db = _setup(tmp_path, monkeypatch)
    for i in range(1, 5):
        db.create_guest(
            {
                "guest_id": f"G{i}",
                "full_name": f"Guest {i}",
                "age": 30,
                "family_id": "FAM-A",
                "rsvp_status": "confirmed",
                "checkin_status": "no_show" if i <= 3 else "checked_in",
            }
        )
    # Fill T1/T2 by disabling T2 so T1 is full (4/4) with 3 no-shows
    db.update_table("T2", {"is_available": False})
    assert generate_handler(_ev("POST", "/seating/generate", {"save_plan": True}))["statusCode"] == 200

    # Walk-in of 1 triggers capacity request
    r_walk = checkin_handler(
        _ev("POST", "/checkin/walkin", {"full_name": "Late Walkin", "age": 32, "family_id": "FAM-WALKIN"})
    )
    assert r_walk["statusCode"] == 200
    req_id = json.loads(r_walk["body"])["data"]["request_id"]

    # Approve reclaiming no-shows for 1 walk-in -> should reclaim only 1, NOT all 3!
    r_app = checkin_handler(
        _ev("POST", "/checkin/approve-override", {"request_id": req_id, "decision": "reclaim_no_shows"})
    )
    assert r_app["statusCode"] == 200
    still_seated_noshows = [
        g for g in db.list_guests() if g.get("checkin_status") == "no_show" and g.get("assigned_table_id")
    ]
    assert len(still_seated_noshows) == 2


def test_delete_guest_clears_assignment_from_current_plan(tmp_path, monkeypatch):
    db = _setup(tmp_path, monkeypatch)
    db.create_guest({"guest_id": "G1", "full_name": "Temp Guest", "age": 30, "family_id": "FAM-A", "rsvp_status": "confirmed"})
    db.create_guest({"guest_id": "G2", "full_name": "Stay Guest", "age": 31, "family_id": "FAM-A", "rsvp_status": "confirmed"})
    assert generate_handler(_ev("POST", "/seating/generate", {"save_plan": True}))["statusCode"] == 200

    assert delete_guest_handler(_ev("DELETE", "/guests/G1", path_params={"id": "G1"}))["statusCode"] == 200
    cur = json.loads(get_seating_handler(_ev("GET", "/seating/current"))["body"])["data"]["current_plan"]
    assigned_ids = {a["guest_id"] for a in cur["assignments"]}
    assert "G1" not in assigned_ids
    assert "G2" in assigned_ids


def test_walkin_respects_specific_child_guardian_id(tmp_path, monkeypatch):
    db = _setup(tmp_path, monkeypatch)
    # T1 has ANOTHER FAM-A adult (not guardian!), T2 has guardian G-DAD
    a1 = db.create_guest({"guest_id": "A1", "full_name": "Uncle Same Fam", "age": 35, "family_id": "FAM-A", "rsvp_status": "confirmed"})
    a2 = db.create_guest({"guest_id": "A2", "full_name": "Cousin Same Fam", "age": 32, "family_id": "FAM-A", "rsvp_status": "confirmed"})
    dad = db.create_guest({"guest_id": "G-DAD", "full_name": "Father", "age": 38, "family_id": "FAM-A", "rsvp_status": "confirmed"})
    tables = db.list_tables()
    current_assignments = [
        {"guest_id": "A1", "table_id": "T1", "seat_number": 1},
        {"guest_id": "A2", "table_id": "T1", "seat_number": 2},
        {"guest_id": "G-DAD", "table_id": "T2", "seat_number": 1},
    ]
    child = {
        "guest_id": "C1",
        "full_name": "Kid One",
        "age": 6,
        "is_child": True,
        "guest_type": "child",
        "family_id": "FAM-A",
        "guardian_guest_id": "G-DAD",
        "rsvp_status": "confirmed",
    }
    res = find_best_seats_for_walkins(
        incoming_guests=[child],
        existing_guests=[a1, a2, dad],
        tables=tables,
        current_assignments=current_assignments,
    )
    assert res["feasible"] is True
    assert res["proposed_assignments"][0]["table_id"] == "T2"


def test_child_without_guardian_uses_any_adult_if_family_adult_ineligible(tmp_path, monkeypatch):
    # Family has 1 wheelchair adult (must sit at T1, which only has cap 1) and 1 child without guardian_guest_id.
    # Another adult sits at T2 (cap 2). Child SHOULD be seatable at T2 with the other adult!
    tables = [
        {"table_id": "T1", "table_number": 1, "table_name": "WC 1", "capacity": 1, "temperature_zone": "warm", "wheelchair_accessible": True, "is_available": True},
        {"table_id": "T2", "table_number": 2, "table_name": "Mod 2", "capacity": 2, "temperature_zone": "moderate", "wheelchair_accessible": False, "is_available": True},
    ]
    guests = [
        {"guest_id": "WC-ADULT", "full_name": "WC Parent", "age": 40, "family_id": "FAM-X", "wheelchair_required": True, "rsvp_status": "confirmed"},
        {"guest_id": "CHILD-X", "full_name": "Child X", "age": 8, "guest_type": "child", "is_child": True, "family_id": "FAM-X", "rsvp_status": "confirmed"},
        {"guest_id": "OTHER-ADULT", "full_name": "Aunt Y", "age": 36, "family_id": "FAM-Y", "rsvp_status": "confirmed"},
    ]
    res = solve_seating(guests, tables)
    assert res["feasible"] is True
    assert res["validation"]["valid"] is True


def test_ai_assistant_does_not_claim_100pct_when_plan_invalid(tmp_path, monkeypatch):
    db = _setup(tmp_path, monkeypatch)
    g1 = db.create_guest({"guest_id": "G1", "full_name": "Uncle A", "age": 55, "family_id": "FAM-A", "rsvp_status": "confirmed"})
    g2 = db.create_guest({"guest_id": "G2", "full_name": "Uncle B", "age": 56, "family_id": "FAM-A", "rsvp_status": "confirmed"})
    # Save a plan with both at T2, then add a conflict pair so current plan becomes invalid
    assert generate_handler(_ev("POST", "/seating/generate", {"save_plan": True}))["statusCode"] == 200
    db.update_settings({"conflict_pairs": [["G1", "G2"]]})

    resp = ai_handler(_ev("POST", "/ai/assistant", {"question": "Summarize seating health"}))
    assert resp["statusCode"] == 200
    data = json.loads(resp["body"])["data"]
    joined = " ".join(data.get("recommendations", [])) + " " + data.get("answer", "")
    assert "100% satisfied" not in joined


def test_invalid_report_format_returns_400(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    resp = report_handler(_ev("GET", "/reports/seating", qs={"format": "xlsx"}))
    assert resp["statusCode"] == 400


def test_validate_seating_plan_rejects_out_of_bounds_seat_number():
    tables = [{"table_id": "T1", "table_name": "T1", "capacity": 4, "temperature_zone": "warm", "wheelchair_accessible": True, "is_available": True}]
    guests = [{"guest_id": "G1", "full_name": "Guest 1", "age": 30, "rsvp_status": "confirmed"}]
    val = validate_seating_plan([{"guest_id": "G1", "table_id": "T1", "seat_number": 9}], guests, tables)
    assert val["valid"] is False
    assert any(v["constraint"] == "SEAT_NUMBER_RANGE" for v in val["violations"])


def test_staff_families_list_redacts_rsvp_token(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    resp = family_handler(_ev("GET", "/families", token="dev-token-staff"))
    assert resp["statusCode"] == 200
    fams = json.loads(resp["body"])["data"]["families"]
    for f in fams:
        assert "rsvp_token" not in f
