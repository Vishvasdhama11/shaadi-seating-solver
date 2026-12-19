"""Comprehensive tests for Shaadi Seating Solver 2.0 features: check-in, walk-ins, QR passes, public invite, child-guardian, AI assistant, and reminders."""

import base64
import json
import pytest

from backend.functions.ai.assistant import lambda_handler as ai_handler
from backend.functions.checkin.manage_checkin import lambda_handler as checkin_handler
from backend.functions.invite.public_invite import lambda_handler as invite_handler
from backend.functions.qr.manage_qr import lambda_handler as qr_handler
from backend.functions.reminders.rsvp_reminder import lambda_handler as reminder_handler
from backend.local_server import dispatch_http_to_lambda
from backend.shared.database import DatabaseClient
from backend.shared.optimizer import solve_seating, validate_seating_plan
from backend.shared.tokens import generate_qr_token, verify_qr_token


def _ev(method, path, body=None, token="dev-token-admin", qs=None):
    headers = {"Origin": "http://localhost:5173"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return {
        "httpMethod": method,
        "path": path,
        "headers": headers,
        "pathParameters": None,
        "queryStringParameters": qs,
        "body": json.dumps(body) if body is not None else "",
        "requestContext": {},
    }


def test_child_guardian_constraint_enforcement():
    guests = [
        {"guest_id": "AD1", "full_name": "Parent Sharma", "age": 38, "family_id": "FAM-SHARMA", "rsvp_status": "confirmed"},
        {"guest_id": "CH1", "full_name": "Kid Sharma", "age": 7, "guest_type": "child", "is_child": True, "guardian_guest_id": "AD1", "family_id": "FAM-SHARMA", "rsvp_status": "confirmed"},
        {"guest_id": "AD2", "full_name": "Friend Mehta", "age": 35, "family_id": "FAM-MEHTA", "rsvp_status": "confirmed"},
    ]
    tables = [
        {"table_id": "T1", "table_number": 1, "table_name": "Table 1", "capacity": 2, "temperature_zone": "moderate", "wheelchair_accessible": True, "is_available": True},
        {"table_id": "T2", "table_number": 2, "table_name": "Table 2", "capacity": 2, "temperature_zone": "moderate", "wheelchair_accessible": True, "is_available": True},
    ]
    res = solve_seating(guests, tables)
    assert res["feasible"] is True
    by_g = {a["guest_id"]: a["table_id"] for a in res["assignments"]}
    assert by_g["CH1"] == by_g["AD1"]

    # Splitting child away from guardian fails validation
    bad = [
        {"guest_id": "AD1", "table_id": "T1", "seat_number": 1},
        {"guest_id": "CH1", "table_id": "T2", "seat_number": 1},
        {"guest_id": "AD2", "table_id": "T1", "seat_number": 2},
    ]
    val = validate_seating_plan(bad, guests, tables, {})
    assert val["valid"] is False
    assert any(v["constraint"] == "CHILD_WITH_GUARDIAN" for v in val["violations"])


def test_qr_token_contains_zero_pii_and_blocks_duplicate_checkin(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))

    db = DatabaseClient(event_id="shaadi-2026-royal-palace")
    db.create_table({"table_id": "TBL-01", "table_name": "Mandap 1", "table_number": 1, "capacity": 4, "location": "vip_pavilion", "temperature_zone": "warm", "wheelchair_accessible": True})
    db.save_family({"family_id": "FAM-KAPOOR", "family_name": "Kapoor Family"})
    db.create_guest({"guest_id": "G1", "full_name": "Aarav Kapoor", "age": 34, "family_id": "FAM-KAPOOR", "rsvp_status": "confirmed", "assigned_table_id": "TBL-01", "assigned_seat_number": 2})

    token = generate_qr_token("shaadi-2026-royal-palace", "G1", "FAM-KAPOOR", "PASS01")
    # Inspect raw token to ensure compact format with zero PII
    assert token.startswith("SSS2.")
    assert len(token) < 64
    assert "Aarav" not in token
    assert "table" not in token.lower()
    assert "Mandap" not in token
    assert verify_qr_token(token, "shaadi-2026-royal-palace")["gid"] == "G1"

    # Staff can verify & check in via QR
    r1 = qr_handler(_ev("POST", "/qr/verify", {"token": token, "auto_checkin": True}, token="dev-token-staff"))
    assert r1["statusCode"] == 200
    d1 = json.loads(r1["body"])["data"]
    assert d1["pass"]["table_number"] == 1
    assert d1["pass"]["seat_number"] == 2
    assert d1["pass"]["section_name"] == "VIP Mandap Pavilion"
    assert d1["pass"]["checkin_status"] == "checked_in"

    # Second scan is blocked as duplicate QR check-in
    r2 = qr_handler(_ev("POST", "/qr/verify", {"token": token, "auto_checkin": True}, token="dev-token-staff"))
    assert r2["statusCode"] == 409


def test_walkin_capacity_protection_and_admin_override(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))

    db = DatabaseClient(event_id="shaadi-2026-royal-palace")
    db.create_table({"table_id": "TBL-01", "table_name": "Royal 1", "table_number": 1, "capacity": 1, "temperature_zone": "moderate", "wheelchair_accessible": True})
    db.save_family({"family_id": "FAM-KAPOOR", "family_name": "Kapoor Family"})
    db.create_guest({"guest_id": "G1", "full_name": "Existing Guest", "age": 35, "family_id": "FAM-KAPOOR", "rsvp_status": "confirmed"})
    db.save_valid_seating_plan(
        {"status": "OPTIMAL"},
        [{"guest_id": "G1", "table_id": "TBL-01", "seat_number": 1}],
    )

    # Staff registers walk-in when capacity is 0 free seats -> never exceeds capacity, returns warning + request_id
    r_walk = checkin_handler(
        _ev(
            "POST",
            "/checkin/walkin",
            {"full_name": "Unexpected Uncle", "family_id": "FAM-KAPOOR", "extra_adults": 0, "extra_children": 0},
            token="dev-token-staff",
        )
    )
    assert r_walk["statusCode"] == 200
    w_data = json.loads(r_walk["body"])["data"]
    assert w_data["capacity_warning"] is True
    assert w_data["requires_admin_approval"] is True
    req_id = w_data["request_id"]

    # Staff CANNOT approve capacity override (403)
    r_staff_approve = checkin_handler(
        _ev(
            "POST",
            "/checkin/approve-override",
            {"request_id": req_id, "decision": "approve_expand_table", "table_id": "TBL-01"},
            token="dev-token-staff",
        )
    )
    assert r_staff_approve["statusCode"] == 403

    # Admin approves expanding table -> seats walk-in cleanly
    r_admin_approve = checkin_handler(
        _ev(
            "POST",
            "/checkin/approve-override",
            {"request_id": req_id, "decision": "approve_expand_table", "table_id": "TBL-01"},
            token="dev-token-admin",
        )
    )
    assert r_admin_approve["statusCode"] == 200
    assert db.get_table("TBL-01")["capacity"] == 2


def test_public_invite_portal_token_scoping_and_duplicate_prevention(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))

    db = DatabaseClient(event_id="shaadi-2026-royal-palace")
    db.create_table({"table_id": "TBL-01", "table_name": "Mandap 1", "table_number": 1, "capacity": 6, "temperature_zone": "warm", "wheelchair_accessible": True})
    fam = db.save_family({"family_id": "FAM-MEHTA", "family_name": "Mehta Family"})
    db.create_guest({"guest_id": "G-M1", "full_name": "Rohan Mehta", "age": 34, "family_id": "FAM-MEHTA", "rsvp_status": "pending"})

    # Invalid token fails cleanly
    bad = invite_handler(_ev("GET", "/public/invite", token=None, qs={"token": "invalid-token"}))
    assert bad["statusCode"] == 404

    # Valid family token retrieves only Mehta family
    ok = invite_handler(_ev("GET", "/public/invite", token=None, qs={"token": fam["rsvp_token"]}))
    assert ok["statusCode"] == 200
    ok_data = json.loads(ok["body"])["data"]
    assert ok_data["family"]["family_id"] == "FAM-MEHTA"
    assert len(ok_data["members"]) == 1

    # Submit RSVP + add child
    r_sub = invite_handler(
        _ev(
            "POST",
            "/public/invite/rsvp",
            {
                "token": fam["rsvp_token"],
                "overall_status": "confirmed",
                "expected_adults": 1,
                "expected_children": 1,
                "new_members": [{"full_name": "Aanya Mehta", "guest_type": "child", "age": 7}],
            },
            token=None,
        )
    )
    assert r_sub["statusCode"] == 200
    sub_data = json.loads(r_sub["body"])["data"]
    assert len(sub_data["members"]) == 2
    assert all(m["table_number"] == 1 for m in sub_data["members"])

    # Duplicate registration attempt is rejected
    r_dup = invite_handler(
        _ev(
            "POST",
            "/public/invite/rsvp",
            {
                "token": fam["rsvp_token"],
                "new_members": [{"full_name": "Aanya Mehta", "guest_type": "child", "age": 7}],
            },
            token=None,
        )
    )
    assert r_dup["statusCode"] == 409


def test_ai_assistant_eventbridge_reminder_and_demo_scenario(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))

    # Run Wedding-Day Demo Scenario via local_server dispatcher
    demo_resp = dispatch_http_to_lambda(
        "POST",
        "/demo/scenario",
        {"Authorization": "Bearer dev-token-admin"},
        json.dumps({"scenario": "wedding_day_400"}),
    )
    assert demo_resp["statusCode"] == 200
    demo_data = json.loads(demo_resp["body"])["data"]
    assert demo_data["walk_ins_seated"] > 0
    assert demo_data["no_shows"] > 0

    # AI Assistant grounded response
    ai_resp = ai_handler(_ev("POST", "/ai/assistant", {"question": "Summarize attendance", "mode": "patterns"}, token="dev-token-staff"))
    assert ai_resp["statusCode"] == 200
    ai_data = json.loads(ai_resp["body"])["data"]
    assert ai_data["bedrock_configured"] is False
    assert "never override" in ai_data["guardrail_note"].lower() or "cannot override" in ai_data["guardrail_note"].lower()

    # EventBridge scheduled reminder direct invocation
    rem_res = reminder_handler({"source": "aws.events", "event_id": "shaadi-2026-royal-palace"})
    assert rem_res["pending_guest_count"] > 0


def test_cognito_uuid_event_id_claim_does_not_block_access():
    from backend.shared.auth import authenticate_request

    event = {
        "httpMethod": "GET",
        "path": "/guests",
        "headers": {"X-Event-Id": "shaadi-2026-royal-palace"},
        "requestContext": {
            "authorizer": {
                "claims": {
                    "sub": "user-123",
                    "email": "vishvas@example.com",
                    "cognito:groups": "admin",
                    "event_id": "a1b2c3d4-e5f6-7890-abcd-1234567890ab",
                }
            }
        },
    }
    user = authenticate_request(event, required_roles=["admin"])
    assert user.role == "admin"
    assert user.allowed_event_id is None


def test_qr_pass_id_verify_and_guest_token_search(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))

    db = DatabaseClient(event_id="shaadi-2026-royal-palace")
    db.create_table({"table_id": "TBL-01", "table_name": "Mandap 1", "table_number": 1, "capacity": 4, "location": "vip_pavilion", "temperature_zone": "warm", "wheelchair_accessible": True})
    db.save_family({"family_id": "FAM-KAPOOR", "family_name": "Kapoor Family"})
    db.create_guest({
        "guest_id": "GST-77",
        "qr_pass_id": "48B3ED610ABA",
        "full_name": "Rohan Kapoor",
        "age": 29,
        "family_id": "FAM-KAPOOR",
        "rsvp_status": "confirmed",
        "assigned_table_id": "TBL-01",
        "assigned_seat_number": 3,
    })

    # Search guests by #PassID, plain PassID, and full SSS2 token
    tok = generate_qr_token("shaadi-2026-royal-palace", "GST-77", "FAM-KAPOOR", "48B3ED610ABA")
    for q in ("#48B3ED610ABA", "48B3ED610ABA", tok):
        search_res = dispatch_http_to_lambda(
            "GET",
            f"/guests?search={q}",
            {"Authorization": "Bearer dev-token-staff"},
            "",
        )
        assert search_res["statusCode"] == 200
        rows = json.loads(search_res["body"])["data"]["guests"]
        assert len(rows) == 1
        assert rows[0]["guest_id"] == "GST-77"

    # Verify pass using "#48B3ED610ABA" (Pass ID printed on card/WhatsApp)
    verify_res = qr_handler(
        _ev("POST", "/qr/verify", {"token": "#48B3ED610ABA", "auto_checkin": True}, token="dev-token-staff")
    )
    assert verify_res["statusCode"] == 200
    v_data = json.loads(verify_res["body"])["data"]
    assert v_data["pass"]["guest_id"] == "GST-77"
    assert v_data["pass"]["checkin_status"] == "checked_in"

    # Duplicate check-in via Pass ID still blocked
    dup_res = qr_handler(
        _ev("POST", "/qr/verify", {"token": "PASS #48B3ED610ABA", "auto_checkin": True}, token="dev-token-staff")
    )
    assert dup_res["statusCode"] == 409

    # Multi-line WhatsApp message snippet with embedded SSS2 token verifies cleanly
    whatsapp_snippet = f"• *Pass ID:* #48B3ED610ABA\n• *QR Pass Token:*\n{tok}"
    wa_res = qr_handler(
        _ev("POST", "/qr/verify", {"token": whatsapp_snippet, "auto_checkin": False}, token="dev-token-staff")
    )
    assert wa_res["statusCode"] == 200
    assert json.loads(wa_res["body"])["data"]["pass"]["guest_id"] == "GST-77"

    # Public 1-tap QR Pass link endpoint works with valid signed token & rejects tampered token
    pub_ok = dispatch_http_to_lambda("GET", f"/public/pass?token={tok}", {}, "")
    assert pub_ok["statusCode"] == 200
    pub_data = json.loads(pub_ok["body"])["data"]
    assert pub_data["full_name"] == "Rohan Kapoor"
    assert pub_data["qr_svg_data_uri"].startswith("data:image/svg+xml;base64,")
    assert pub_data["guest_phone"] == ""

    tampered = tok[:-4] + "0000"
    pub_bad = dispatch_http_to_lambda("GET", f"/public/pass?token={tampered}", {}, "")
    assert pub_bad["statusCode"] == 401




