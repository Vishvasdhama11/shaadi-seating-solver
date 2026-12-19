"""Integration tests covering Lambda handlers, RBAC auth, RSVP replanning, and Moto DynamoDB."""

import json
import os
import boto3
import pytest
from moto import mock_aws

from backend.functions.families.create_family import lambda_handler as family_handler
from backend.functions.guests.create_guest import lambda_handler as create_guest_handler
from backend.functions.guests.list_guests import lambda_handler as list_guests_handler
from backend.functions.reports.export_report import lambda_handler as report_handler
from backend.functions.rsvp.update_rsvp import lambda_handler as rsvp_handler
from backend.functions.seating.generate_seating import lambda_handler as generate_handler
from backend.functions.seating.get_seating_plan import lambda_handler as get_seating_handler
from backend.functions.seating.validate_seating import lambda_handler as validate_handler
from backend.functions.settings.manage_settings import lambda_handler as settings_handler
from backend.functions.tables.create_table import lambda_handler as table_handler


def _api_event(method, path, body=None, token="dev-token-admin", path_params=None, qs=None):
    headers = {"Origin": "http://localhost:5173"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return {
        "httpMethod": method,
        "path": path,
        "headers": headers,
        "pathParameters": path_params,
        "queryStringParameters": qs,
        "body": json.dumps(body) if body is not None else "",
        "requestContext": {},
    }


def _create_moto_tables():
    ddb = boto3.client("dynamodb", region_name="us-east-1")
    ddb.create_table(
        TableName="ShaadiGuests",
        KeySchema=[
            {"AttributeName": "PK", "KeyType": "HASH"},
            {"AttributeName": "SK", "KeyType": "RANGE"},
        ],
        AttributeDefinitions=[
            {"AttributeName": "PK", "AttributeType": "S"},
            {"AttributeName": "SK", "AttributeType": "S"},
            {"AttributeName": "GSI1PK", "AttributeType": "S"},
            {"AttributeName": "GSI1SK", "AttributeType": "S"},
            {"AttributeName": "GSI2PK", "AttributeType": "S"},
            {"AttributeName": "GSI2SK", "AttributeType": "S"},
            {"AttributeName": "GSI3PK", "AttributeType": "S"},
            {"AttributeName": "GSI3SK", "AttributeType": "S"},
        ],
        GlobalSecondaryIndexes=[
            {
                "IndexName": "GSI1",
                "KeySchema": [
                    {"AttributeName": "GSI1PK", "KeyType": "HASH"},
                    {"AttributeName": "GSI1SK", "KeyType": "RANGE"},
                ],
                "Projection": {"ProjectionType": "ALL"},
            },
            {
                "IndexName": "GSI2",
                "KeySchema": [
                    {"AttributeName": "GSI2PK", "KeyType": "HASH"},
                    {"AttributeName": "GSI2SK", "KeyType": "RANGE"},
                ],
                "Projection": {"ProjectionType": "ALL"},
            },
            {
                "IndexName": "GSI3",
                "KeySchema": [
                    {"AttributeName": "GSI3PK", "KeyType": "HASH"},
                    {"AttributeName": "GSI3SK", "KeyType": "RANGE"},
                ],
                "Projection": {"ProjectionType": "ALL"},
            },
        ],
        BillingMode="PAY_PER_REQUEST",
    )
    for name in (
        "ShaadiFamilies",
        "ShaadiTables",
        "ShaadiSeatingPlans",
        "ShaadiSeatingAssignments",
        "ShaadiEventSettings",
    ):
        ddb.create_table(
            TableName=name,
            KeySchema=[
                {"AttributeName": "PK", "KeyType": "HASH"},
                {"AttributeName": "SK", "KeyType": "RANGE"},
            ],
            AttributeDefinitions=[
                {"AttributeName": "PK", "AttributeType": "S"},
                {"AttributeName": "SK", "AttributeType": "S"},
            ],
            BillingMode="PAY_PER_REQUEST",
        )


@pytest.fixture
def aws_moto_env(monkeypatch):
    with mock_aws():
        monkeypatch.setenv("STORAGE_BACKEND", "aws")
        monkeypatch.setenv("APP_ENV", "local")
        monkeypatch.setenv("ALLOW_DEV_AUTH", "true")
        monkeypatch.setenv("AWS_REGION", "us-east-1")
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", "testing")
        monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "testing")
        _create_moto_tables()
        yield


def test_api_authorization_rbac(aws_moto_env):
    # 1. Missing token -> 401
    unauth = list_guests_handler(_api_event("GET", "/guests", token=None), None)
    assert unauth["statusCode"] == 401

    # 2. Read-only staff cannot create guests -> 403
    staff_write = create_guest_handler(
        _api_event(
            "POST",
            "/guests",
            body={"full_name": "Test Guest", "age": 30},
            token="dev-token-staff",
        ),
        None,
    )
    assert staff_write["statusCode"] == 403

    # 3. Read-only staff CAN read guests -> 200
    staff_read = list_guests_handler(_api_event("GET", "/guests", token="dev-token-staff"), None)
    assert staff_read["statusCode"] == 200


def test_end_to_end_dynamodb_seating_rsvp_manual_and_reports(aws_moto_env):
    # Create tables (1 warm+accessible, 1 cold)
    r_t1 = table_handler(
        _api_event(
            "POST",
            "/tables",
            body={
                "table_id": "TBL-WARM",
                "table_name": "Mandap Warm 1",
                "capacity": 4,
                "temperature_zone": "warm",
                "wheelchair_accessible": True,
            },
        ),
        None,
    )
    assert r_t1["statusCode"] == 201

    r_t2 = table_handler(
        _api_event(
            "POST",
            "/tables",
            body={
                "table_id": "TBL-COLD",
                "table_name": "Patio Cold 2",
                "capacity": 4,
                "temperature_zone": "cold_draft",
                "wheelchair_accessible": False,
            },
        ),
        None,
    )
    assert r_t2["statusCode"] == 201

    # Create family
    r_fam = family_handler(
        _api_event("POST", "/families", body={"family_id": "FAM-KAPOOR", "family_name": "Kapoor Family"}),
        None,
    )
    assert r_fam["statusCode"] == 201

    # Create guests: grandparent, uncle1, uncle2, pending guest
    for g in [
        {
            "guest_id": "G-DADA",
            "full_name": "Dada Kapoor",
            "age": 81,
            "family_id": "FAM-KAPOOR",
            "relationship": "grandfather",
            "rsvp_status": "confirmed",
            "wheelchair_required": True,
        },
        {
            "guest_id": "G-UNC1",
            "full_name": "Uncle Rajendra",
            "age": 55,
            "family_id": "FAM-KAPOOR",
            "relationship": "uncle",
            "rsvp_status": "confirmed",
        },
        {
            "guest_id": "G-UNC2",
            "full_name": "Uncle Mahendra",
            "age": 58,
            "family_id": "FAM-VERMA",
            "relationship": "uncle",
            "rsvp_status": "confirmed",
        },
        {
            "guest_id": "G-LATE",
            "full_name": "Late Cousin Priya",
            "age": 26,
            "family_id": "FAM-KAPOOR",
            "relationship": "cousin",
            "rsvp_status": "pending",
        },
    ]:
        res = create_guest_handler(_api_event("POST", "/guests", body=g), None)
        assert res["statusCode"] == 201

    # Configure conflicting uncles
    r_set = settings_handler(
        _api_event("PUT", "/settings", body={"conflict_pairs": [["G-UNC1", "G-UNC2"]]}),
        None,
    )
    assert r_set["statusCode"] == 200

    # Generate initial seating
    r_gen = generate_handler(_api_event("POST", "/seating/generate", body={"save_plan": True}), None)
    assert r_gen["statusCode"] == 200
    gen_data = json.loads(r_gen["body"])["data"]
    assert gen_data["feasible"] is True
    assert len(gen_data["assignments"]) == 3

    assign_map = {a["guest_id"]: a["table_id"] for a in gen_data["assignments"]}
    assert assign_map["G-DADA"] == "TBL-WARM"
    assert assign_map["G-UNC1"] != assign_map["G-UNC2"]

    # Manual move violation check: cannot move Dada Kapoor to cold_draft table
    r_bad_move = validate_handler(
        _api_event(
            "POST",
            "/seating/manual-update",
            body={"guest_id": "G-DADA", "table_id": "TBL-COLD"},
        ),
        None,
    )
    assert r_bad_move["statusCode"] == 409

    # RSVP Update: confirm G-LATE and cancel G-UNC2 -> triggers recalculation
    r_rsvp1 = rsvp_handler(
        _api_event("POST", "/rsvp/update", body={"guest_id": "G-LATE", "rsvp_status": "confirmed"}),
        None,
    )
    assert r_rsvp1["statusCode"] == 200
    assert len(json.loads(r_rsvp1["body"])["data"]["seating_result"]["assignments"]) == 4

    r_rsvp2 = rsvp_handler(
        _api_event("POST", "/rsvp/update", body={"guest_id": "G-UNC2", "rsvp_status": "cancelled"}),
        None,
    )
    assert r_rsvp2["statusCode"] == 200
    after_cancel = json.loads(r_rsvp2["body"])["data"]["seating_result"]["assignments"]
    assert all(a["guest_id"] != "G-UNC2" for a in after_cancel)

    # Verify persisted current seating plan
    r_cur = get_seating_handler(_api_event("GET", "/seating/current"), None)
    assert r_cur["statusCode"] == 200
    assert json.loads(r_cur["body"])["data"]["current_plan"]["is_valid"] is True

    # Export JSON, CSV, and PDF reports
    r_json = report_handler(_api_event("GET", "/reports/seating", qs={"format": "json"}), None)
    assert r_json["statusCode"] == 200
    assert json.loads(r_json["body"])["data"]["summary"]["seated_guests"] == 3

    r_csv = report_handler(_api_event("GET", "/reports/seating", qs={"format": "csv"}), None)
    assert r_csv["statusCode"] == 200
    assert "Dada Kapoor" in r_csv["body"]

    r_pdf = report_handler(_api_event("GET", "/reports/seating", qs={"format": "pdf"}), None)
    assert r_pdf["statusCode"] == 200
    assert r_pdf["isBase64Encoded"] is True
