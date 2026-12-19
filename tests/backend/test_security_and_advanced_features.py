"""Tests for security controls, concurrency, idempotency, Step Functions, and alternatives."""

import json
import pytest

from backend.functions.rsvp.update_rsvp import lambda_handler as rsvp_handler
from backend.functions.seating.generate_seating import lambda_handler as generate_handler
from backend.functions.seating.get_seating_plan import lambda_handler as get_seating_handler
from backend.functions.workflow.step_handler import lambda_handler as sfn_step_handler
from backend.local_server import dispatch_http_to_lambda
from backend.shared.database import DatabaseClient
from backend.shared.errors import ConflictError, ValidationError, cors_headers
from backend.shared.optimizer import generate_seating_alternatives
from backend.shared.reports import build_all_reports, export_seating_csv
from backend.shared.validators import parse_and_validate_csv_guests, sanitize_csv_cell, sanitize_text


def test_csv_formula_injection_neutralized():
    assert sanitize_csv_cell("=CMD|'/C calc'!A0") == "'=CMD|'/C calc'!A0"
    assert sanitize_csv_cell("+SUM(A1:A2)") == "'+SUM(A1:A2)"
    assert sanitize_csv_cell("-1+1") == "'-1+1"
    assert sanitize_csv_cell("@evil") == "'@evil"
    assert sanitize_csv_cell("Aarav Kapoor") == "Aarav Kapoor"


def test_sanitize_text_preserves_ampersand_and_strips_scripts():
    assert sanitize_text("Kapoor & Verma") == "Kapoor & Verma"
    cleaned = sanitize_text("<script>alert(1)</script>Dada Ji")
    assert "<script>" not in cleaned
    assert "Dada Ji" in cleaned


def test_csv_validation_rejects_malformed_input():
    with pytest.raises(ValidationError):
        parse_and_validate_csv_guests("")
    with pytest.raises(ValidationError):
        parse_and_validate_csv_guests("wrong_col,age\nAarav,30")


def test_strict_cors_headers():
    ok_headers = cors_headers("http://localhost:5173")
    assert ok_headers["Access-Control-Allow-Origin"] == "http://localhost:5173"

    evil_headers = cors_headers("https://evil.example.com")
    assert "Access-Control-Allow-Origin" not in evil_headers
    assert evil_headers["Vary"] == "Origin"


def test_local_server_payload_size_limit():
    oversized = "a" * (2 * 1024 * 1024 + 10)
    resp = dispatch_http_to_lambda(
        "POST",
        "/guests",
        {"Authorization": "Bearer dev-token-admin"},
        oversized,
    )
    assert resp["statusCode"] == 413


def test_event_isolation_and_optimistic_concurrency(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))

    db_a = DatabaseClient(event_id="wedding-alpha")
    db_b = DatabaseClient(event_id="wedding-beta")

    db_a.create_guest({"guest_id": "G1", "full_name": "Alpha Guest", "age": 30, "rsvp_status": "confirmed"})
    assert len(db_a.list_guests()) == 1
    assert len(db_b.list_guests()) == 0

    db_a.create_table({"table_id": "T1", "table_name": "Table 1", "capacity": 4, "temperature_zone": "warm", "wheelchair_accessible": True})

    # Save version 1 (from 0 -> 1)
    saved1 = db_a.save_valid_seating_plan(
        {"status": "OPTIMAL"},
        [{"guest_id": "G1", "table_id": "T1", "seat_number": 1}],
        actor="admin1",
        expected_version=0,
    )
    assert saved1["plan_version"] == 1

    # Stale expected_version=0 must fail with ConflictError
    with pytest.raises(ConflictError):
        db_a.save_valid_seating_plan(
            {"status": "OPTIMAL"},
            [{"guest_id": "G1", "table_id": "T1", "seat_number": 1}],
            actor="admin2",
            expected_version=0,
        )


def test_step_functions_8_steps_and_idempotent_rsvp_and_restore(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))
    event_id = "wedding-sfn"

    db = DatabaseClient(event_id=event_id)
    db.create_table({"table_id": "T1", "table_name": "Warm 1", "capacity": 4, "temperature_zone": "warm", "wheelchair_accessible": True})
    db.create_table({"table_id": "T2", "table_name": "Hall 2", "capacity": 4, "temperature_zone": "moderate", "wheelchair_accessible": True})
    db.create_guest({"guest_id": "G1", "full_name": "=FormulaName", "age": 79, "family_id": "FAM-1", "relationship": "grandfather", "rsvp_status": "confirmed"})
    db.create_guest({"guest_id": "G2", "full_name": "Pending Guest", "age": 29, "family_id": "FAM-1", "relationship": "cousin", "rsvp_status": "pending"})

    # Execute all 8 Step Functions steps sequentially
    state = {"event_id": event_id, "actor": "sfn-test", "trigger": "sfn"}
    for step_name in [
        "ValidateGuestData",
        "FetchConfirmedGuests",
        "FetchAvailableTables",
        "RunSeatingOptimizer",
        "ValidateSeatingConstraints",
        "SaveValidSeatingPlan",
        "GenerateReport",
        "NotifyAdmin",
    ]:
        state = sfn_step_handler({"step": step_name, "input": state})

    assert state["plan_id"].startswith("PLN-")
    first_plan_id = state["plan_id"]

    # Export CSV and confirm formula injection prefix is neutralized
    csv_out = export_seating_csv(build_all_reports(db))
    assert "'=FormulaName" in csv_out

    # Test seating alternatives endpoint
    alt_evt = {
        "httpMethod": "POST",
        "path": "/seating/alternatives",
        "headers": {"Authorization": "Bearer dev-token-admin", "X-Event-Id": event_id},
        "body": "{}",
    }
    alt_resp = generate_handler(alt_evt, None)
    assert alt_resp["statusCode"] == 200
    assert len(json.loads(alt_resp["body"])["data"]["alternatives"]) == 3

    # Test idempotent RSVP update
    rsvp_evt = {
        "httpMethod": "POST",
        "path": "/rsvp/update",
        "headers": {
            "Authorization": "Bearer dev-token-admin",
            "X-Event-Id": event_id,
            "Idempotency-Key": "idem-rsvp-001",
        },
        "body": json.dumps({"guest_id": "G2", "rsvp_status": "confirmed"}),
    }
    r1 = rsvp_handler(rsvp_evt, None)
    assert r1["statusCode"] == 200
    r2 = rsvp_handler(rsvp_evt, None)
    assert r2["statusCode"] == 200
    assert json.loads(r2["body"])["data"].get("idempotent_replay") is True

    # Test restoring previous historical plan (note G2 is now confirmed so first_plan_id lacks G2 -> must reject!)
    restore_evt = {
        "httpMethod": "POST",
        "path": "/seating/restore",
        "headers": {"Authorization": "Bearer dev-token-admin", "X-Event-Id": event_id},
        "body": json.dumps({"plan_id": first_plan_id}),
    }
    bad_restore = get_seating_handler(restore_evt, None)
    assert bad_restore["statusCode"] == 409
