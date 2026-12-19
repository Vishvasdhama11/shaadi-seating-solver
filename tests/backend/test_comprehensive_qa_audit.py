"""Comprehensive QA, Domain, Security, and Edge-Case Pytest Audit Suite."""

import json
import os
from pathlib import Path

from backend.functions.ai.assistant import lambda_handler as ai_handler
from backend.functions.checkin.manage_checkin import lambda_handler as checkin_handler
from backend.functions.families.create_family import lambda_handler as family_handler
from backend.functions.guests.create_guest import lambda_handler as create_guest_handler
from backend.functions.guests.delete_guest import lambda_handler as delete_guest_handler
from backend.functions.guests.list_guests import lambda_handler as list_guests_handler
from backend.functions.guests.update_guest import lambda_handler as update_guest_handler
from backend.functions.invite.public_invite import lambda_handler as invite_handler
from backend.functions.qr.manage_qr import lambda_handler as qr_handler
from backend.functions.reports.export_report import lambda_handler as report_handler
from backend.functions.rsvp.update_rsvp import lambda_handler as rsvp_handler
from backend.functions.seating.generate_seating import lambda_handler as generate_handler
from backend.functions.seating.get_seating_plan import lambda_handler as get_seating_handler
from backend.functions.seating.validate_seating import lambda_handler as validate_handler
from backend.functions.settings.manage_settings import lambda_handler as settings_handler
from backend.functions.tables.create_table import lambda_handler as table_handler
from backend.functions.tables.update_table import lambda_handler as update_table_handler
from backend.shared.database import DatabaseClient
from backend.shared.optimizer import solve_seating, validate_seating_plan
from backend.shared.tokens import generate_qr_token, verify_qr_token


def _ev(method, path, body=None, token="dev-token-admin", qs=None, path_params=None, event_id="shaadi-qa-audit", origin="http://localhost:5173"):
    headers = {"X-Event-Id": event_id}
    if origin:
        headers["Origin"] = origin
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


def _seed_clean_wedding(tmp_path, monkeypatch, event_id="shaadi-qa-audit"):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("APP_ENV", "local")
    monkeypatch.setenv("ALLOW_DEV_AUTH", "true")
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", "http://localhost:5173")

    db = DatabaseClient(event_id=event_id)
    db.create_table({"table_id": "T-WARM-WC", "table_number": 1, "table_name": "Mandap Warm WC", "capacity": 4, "location": "vip_pavilion", "temperature_zone": "warm", "wheelchair_accessible": True})
    db.create_table({"table_id": "T-MOD", "table_number": 2, "table_name": "Garden Center", "capacity": 4, "location": "garden_patio", "temperature_zone": "moderate", "wheelchair_accessible": False})
    db.save_family({"family_id": "FAM-SHARMA", "family_name": "Sharma Family", "keep_together": True}, is_new=True)
    return db


def test_all_endpoints_validation_and_error_handling(tmp_path, monkeypatch):
    _seed_clean_wedding(tmp_path, monkeypatch)

    # Missing required guest fields & invalid age
    r_bad_name = create_guest_handler(_ev("POST", "/guests", {"full_name": "A", "age": 25}))
    assert r_bad_name["statusCode"] == 400
    r_bad_age = create_guest_handler(_ev("POST", "/guests", {"full_name": "Rohan Verma", "age": 199}))
    assert r_bad_age["statusCode"] == 400
    r_bad_rsvp = create_guest_handler(_ev("POST", "/guests", {"full_name": "Rohan Verma", "age": 30, "rsvp_status": "maybe"}))
    assert r_bad_rsvp["statusCode"] == 400

    # Valid guest creation + phone preservation check + XSS sanitization
    r_ok = create_guest_handler(
        _ev(
            "POST",
            "/guests",
            {
                "full_name": "Rohan <script>alert(1)</script> Verma",
                "age": 32,
                "family_id": "FAM-SHARMA",
                "rsvp_status": "confirmed",
                "phone": "+91 98765-43210",
                "special_notes": "<img onerror=alert(1)>VIP",
            },
        )
    )
    assert r_ok["statusCode"] == 201
    created = json.loads(r_ok["body"])["data"]
    assert "<script>" not in created["full_name"]
    assert "<img" not in created["special_notes"]
    assert created.get("phone") == "+919876543210"

    # Duplicate guest rejection (case & spacing insensitive)
    r_dup = create_guest_handler(_ev("POST", "/guests", {"full_name": "rohan alert(1)  verma", "age": 32, "family_id": "FAM-SHARMA"}))
    assert r_dup["statusCode"] == 409

    # Non-existent guest GET/PUT/DELETE
    assert list_guests_handler(_ev("GET", "/guests/NOPE", path_params={"id": "NOPE"}))["statusCode"] == 404
    assert update_guest_handler(_ev("PUT", "/guests/NOPE", {"age": 40}, path_params={"id": "NOPE"}))["statusCode"] == 404
    assert delete_guest_handler(_ev("DELETE", "/guests/NOPE", path_params={"id": "NOPE"}))["statusCode"] == 404

    # Table validation & safe delete protection
    assert table_handler(_ev("POST", "/tables", {"table_name": "Bad Cap", "capacity": 99}))["statusCode"] == 400
    assert table_handler(_ev("POST", "/tables", {"table_name": "Bad Zone", "capacity": 6, "temperature_zone": "arctic"}))["statusCode"] == 400


def test_csv_excel_and_sample_400_import_validation(tmp_path, monkeypatch):
    _seed_clean_wedding(tmp_path, monkeypatch)

    # Reject binary Excel-like / non-CSV garbage payload
    r_xlsx = create_guest_handler(_ev("POST", "/guests/import", {"csv_text": "PK\x03\x04\x14\x00\x06\x00binary_xlsx_payload"}))
    assert r_xlsx["statusCode"] == 400

    # Reject oversized CSV (> 2 MB)
    huge_csv = "full_name,age\n" + ("Guest Name,30\n" * 160000)
    r_huge = create_guest_handler(_ev("POST", "/guests/import", {"csv_text": huge_csv}))
    assert r_huge["statusCode"] in (400, 413)

    # Reject > 450 rows
    over_450 = "full_name,age\n" + "\n".join(f"Guest {i},30" for i in range(460))
    r_rows = create_guest_handler(_ev("POST", "/guests/import", {"csv_text": over_450}))
    assert r_rows["statusCode"] == 400

    # Test real bundled sample_400_guests.csv import (at least first 100 valid rows)
    csv_path = Path(__file__).resolve().parents[2] / "scripts" / "sample_400_guests.csv"
    assert csv_path.exists()
    lines = csv_path.read_text(encoding="utf-8").splitlines()
    subset_csv = "\n".join(lines[:51])  # header + 50 guests
    r_imp = create_guest_handler(_ev("POST", "/guests/import", {"csv_text": subset_csv}))
    assert r_imp["statusCode"] == 201
    imp_data = json.loads(r_imp["body"])["data"]
    assert imp_data["created_count"] == 50
    assert imp_data["skipped_count"] == 0

    # Re-importing same 50 guests blocks duplicates cleanly
    r_imp_dup = create_guest_handler(_ev("POST", "/guests/import", {"csv_text": subset_csv}))
    assert r_imp_dup["statusCode"] == 201
    imp_dup = json.loads(r_imp_dup["body"])["data"]
    assert imp_dup["created_count"] == 0
    assert imp_dup["skipped_count"] == 50


def test_seating_edge_cases_and_report_output_fidelity(tmp_path, monkeypatch):
    db = _seed_clean_wedding(tmp_path, monkeypatch)

    # Zero confirmed guests edge case
    zero_res = solve_seating([], db.list_tables())
    assert zero_res["feasible"] is True
    assert zero_res["assignments"] == []

    # 1 confirmed grandparent + 1 wheelchair + 1 child + 1 guardian + 1 pending + 1 cancelled
    g1 = db.create_guest({"full_name": "Dada Ji", "age": 78, "relationship": "grandfather", "is_grandparent": True, "family_id": "FAM-SHARMA", "rsvp_status": "confirmed"})
    g2 = db.create_guest({"full_name": "Meera Wheelchair", "age": 45, "wheelchair_required": True, "family_id": "FAM-SHARMA", "rsvp_status": "confirmed"})
    g3 = db.create_guest({"full_name": "Riya Child", "age": 7, "is_child": True, "guest_type": "child", "family_id": "FAM-SHARMA", "rsvp_status": "confirmed"})
    g4 = db.create_guest({"full_name": "Rohan Guardian", "age": 35, "family_id": "FAM-SHARMA", "rsvp_status": "confirmed"})
    db.create_guest({"full_name": "Pending Guest", "age": 28, "family_id": "FAM-SHARMA", "rsvp_status": "pending"})
    db.create_guest({"full_name": "Declined Guest", "age": 29, "family_id": "FAM-SHARMA", "rsvp_status": "cancelled"})

    r_gen = generate_handler(_ev("POST", "/seating/generate", {"save_plan": True}))
    assert r_gen["statusCode"] == 200
    gen_data = json.loads(r_gen["body"])["data"]
    assert gen_data["feasible"] is True
    assert gen_data["validation"]["valid"] is True
    assert len(gen_data["assignments"]) == 4  # Only confirmed guests seated

    by_id = {a["guest_id"]: a for a in gen_data["assignments"]}
    assert by_id[g1["guest_id"]]["table_id"] == "T-WARM-WC"
    assert by_id[g2["guest_id"]]["table_id"] == "T-WARM-WC"
    assert by_id[g3["guest_id"]]["table_id"] == by_id[g4["guest_id"]]["table_id"]

    # Deleting table with seated guests must fail cleanly with 409 Conflict
    r_del_tbl = table_handler(_ev("DELETE", "/tables/T-WARM-WC", path_params={"id": "T-WARM-WC"}))
    assert r_del_tbl["statusCode"] == 409

    # Report JSON/CSV/PDF match generated assignments
    r_json = report_handler(_ev("GET", "/reports/seating", qs={"format": "json"}))
    assert r_json["statusCode"] == 200
    rep = json.loads(r_json["body"])["data"]
    assert len(rep["seating_chart"]) == 4
    assert {r["guest_name"] for r in rep["seating_chart"]} == {"Dada Ji", "Meera Wheelchair", "Riya Child", "Rohan Guardian"}
    assert rep["summary"]["wheelchair_guests"] == 1

    r_csv = report_handler(_ev("GET", "/reports/seating", qs={"format": "csv"}))
    assert r_csv["statusCode"] == 200
    assert "Dada Ji" in r_csv["body"]
    assert "Pending Guest" not in r_csv["body"]

    r_pdf = report_handler(_ev("GET", "/reports/seating", qs={"format": "pdf"}))
    assert r_pdf["statusCode"] == 200
    assert r_pdf["isBase64Encoded"] is True


def test_security_rbac_qr_tampering_and_prod_auth_lockdown(tmp_path, monkeypatch):
    db = _seed_clean_wedding(tmp_path, monkeypatch)
    g1 = db.create_guest({"full_name": "Aarav Security", "age": 30, "family_id": "FAM-SHARMA", "rsvp_status": "confirmed", "assigned_table_id": "T-MOD", "assigned_seat_number": 1})

    # Unauthenticated access blocked on all protected routes
    assert list_guests_handler(_ev("GET", "/guests", token=None))["statusCode"] == 401
    assert settings_handler(_ev("GET", "/dashboard", token=None))["statusCode"] == 401
    assert checkin_handler(_ev("GET", "/checkin/events", token=None))["statusCode"] == 401

    # Staff RBAC enforcement across every admin-only mutation endpoint
    assert create_guest_handler(_ev("POST", "/guests", {"full_name": "No Access", "age": 30}, token="dev-token-staff"))["statusCode"] == 403
    assert update_guest_handler(_ev("PUT", f"/guests/{g1['guest_id']}", {"age": 31}, token="dev-token-staff", path_params={"id": g1["guest_id"]}))["statusCode"] == 403
    assert delete_guest_handler(_ev("DELETE", f"/guests/{g1['guest_id']}", token="dev-token-staff", path_params={"id": g1["guest_id"]}))["statusCode"] == 403
    assert table_handler(_ev("POST", "/tables", {"table_name": "Illegal", "capacity": 4}, token="dev-token-staff"))["statusCode"] == 403
    assert update_table_handler(_ev("PUT", "/tables/T-MOD", {"capacity": 6}, token="dev-token-staff", path_params={"id": "T-MOD"}))["statusCode"] == 403
    assert family_handler(_ev("POST", "/families", {"family_name": "Illegal"}, token="dev-token-staff"))["statusCode"] == 403
    assert generate_handler(_ev("POST", "/seating/generate", {}, token="dev-token-staff"))["statusCode"] == 403
    assert validate_handler(_ev("POST", "/seating/manual-update", {"guest_id": g1["guest_id"], "table_id": "T-MOD"}, token="dev-token-staff"))["statusCode"] == 403
    assert rsvp_handler(_ev("POST", "/rsvp/update", {"guest_id": g1["guest_id"], "rsvp_status": "cancelled"}, token="dev-token-staff"))["statusCode"] == 403
    assert settings_handler(_ev("PUT", "/settings", {"event_name": "Hack"}, token="dev-token-staff"))["statusCode"] == 403
    assert ai_handler(_ev("POST", "/demo/scenario", {"scenario": "reset_400"}, token="dev-token-staff"))["statusCode"] == 403
    assert checkin_handler(_ev("POST", "/checkin/approve-override", {"request_id": "CAP-1", "decision": "reject"}, token="dev-token-staff"))["statusCode"] == 403

    # Staff CAN perform gate operations & read views
    assert list_guests_handler(_ev("GET", "/guests", token="dev-token-staff"))["statusCode"] == 200
    assert checkin_handler(_ev("GET", "/checkin/events", token="dev-token-staff"))["statusCode"] == 200
    assert qr_handler(_ev("GET", "/qr/pass", qs={"guest_id": g1["guest_id"]}, token="dev-token-staff"))["statusCode"] == 200
    assert ai_handler(_ev("POST", "/ai/assistant", {"question": "status"}, token="dev-token-staff"))["statusCode"] == 200

    # QR token tampering & cross-event rejection
    tok = generate_qr_token("shaadi-qa-audit", g1["guest_id"], "FAM-SHARMA")
    assert tok.startswith("SSS2.")
    tampered_sig = tok[:-4] + "0000"
    assert qr_handler(_ev("POST", "/qr/verify", {"token": tampered_sig}, token="dev-token-staff"))["statusCode"] == 401
    wrong_event_tok = generate_qr_token("other-wedding", g1["guest_id"], "FAM-SHARMA")
    assert qr_handler(_ev("POST", "/qr/verify", {"token": wrong_event_tok}, token="dev-token-staff"))["statusCode"] == 401
    assert verify_qr_token(tok, expected_event_id="shaadi-qa-audit")["gid"] == g1["guest_id"]

    # Public invite scoping: cannot pass wrong/guessed token
    assert invite_handler(_ev("GET", "/public/invite", qs={"token": "guessed-bad-token"}, token=None))["statusCode"] == 404

    # Dev auth MUST be rejected in production mode
    monkeypatch.setenv("APP_ENV", "prod")
    monkeypatch.setenv("ALLOW_DEV_AUTH", "false")
    assert list_guests_handler(_ev("GET", "/guests", token="dev-token-admin"))["statusCode"] == 401
