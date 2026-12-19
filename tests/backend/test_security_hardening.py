"""Security hardening tests: mandatory QR_SIGNING_SECRET, strict Cognito RBAC, template assertions, and 8 hard constraints."""

from pathlib import Path
import pytest

from backend.shared.auth import authenticate_request
from backend.shared.errors import AuthorizationError, cors_headers
from backend.shared.optimizer import solve_seating, validate_seating_plan
from backend.shared.tokens import generate_qr_token, verify_qr_token
from scripts.seed_data import build_sample_dataset


def test_qr_signing_secret_mandatory_in_non_local_envs(monkeypatch):
    monkeypatch.setenv("APP_ENV", "prod")
    monkeypatch.setenv("QR_SIGNING_SECRET", "")
    with pytest.raises(RuntimeError, match="QR_SIGNING_SECRET"):
        generate_qr_token("evt-prod", "G1", "FAM-1")

    monkeypatch.setenv("QR_SIGNING_SECRET", "too-short-secret")
    with pytest.raises(RuntimeError, match="at least 32 characters"):
        generate_qr_token("evt-prod", "G1", "FAM-1")

    monkeypatch.setenv("QR_SIGNING_SECRET", "change-me-in-production-32-byte-secret")
    with pytest.raises(RuntimeError, match="strong unique secret"):
        generate_qr_token("evt-prod", "G1", "FAM-1")

    monkeypatch.setenv("QR_SIGNING_SECRET", "local-dev-shaadi-qr-hmac-secret-not-for-prod")
    with pytest.raises(RuntimeError, match="strong unique secret"):
        generate_qr_token("evt-prod", "G1", "FAM-1")

    # Strong secret succeeds cleanly
    monkeypatch.setenv("QR_SIGNING_SECRET", "a9f8c7d6e5b4a3f2e1d0c9b8a7f6e5d4c3b2a1908f7e6d5c")
    tok = generate_qr_token("evt-prod", "G1", "FAM-1")
    assert verify_qr_token(tok, expected_event_id="evt-prod")["gid"] == "G1"


def test_ungrouped_cognito_user_denied_fail_closed():
    event = {
        "httpMethod": "GET",
        "path": "/guests",
        "headers": {"X-Event-Id": "shaadi-2026-royal-palace"},
        "requestContext": {
            "authorizer": {
                "claims": {
                    "sub": "ungrouped-user-1",
                    "email": "attacker@example.com",
                }
            }
        },
    }
    with pytest.raises(AuthorizationError, match="authorized group"):
        authenticate_request(event, required_roles=["admin", "staff"])


def test_untrusted_role_claim_ignored():
    event = {
        "httpMethod": "POST",
        "path": "/guests",
        "headers": {"X-Event-Id": "shaadi-2026-royal-palace"},
        "requestContext": {
            "authorizer": {
                "claims": {
                    "sub": "spoofed-user",
                    "email": "spoof@example.com",
                    "role": "admin",
                }
            }
        },
    }
    with pytest.raises(AuthorizationError):
        authenticate_request(event, required_roles=["admin"])


def test_cors_headers_exclude_x_dev_role(monkeypatch):
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", "https://main.d1ncvs1ohct9kj.amplifyapp.com")
    headers = cors_headers("https://main.d1ncvs1ohct9kj.amplifyapp.com")
    assert "X-Dev-Role" not in headers["Access-Control-Allow-Headers"]
    assert headers["Access-Control-Allow-Origin"] == "https://main.d1ncvs1ohct9kj.amplifyapp.com"


def test_sam_template_security_controls():
    tpl = (Path(__file__).resolve().parents[2] / "infrastructure" / "template.yaml").read_text(encoding="utf-8")
    assert "AllowAdminCreateUserOnly: true" in tpl
    assert "- implicit" not in tpl
    assert "- code" in tpl
    assert "MinLength: 32" in tpl
    assert "PreventUserExistenceErrors: ENABLED" in tpl
    assert "X-Dev-Role" not in tpl
    assert "ALLOW_ADMIN_USER_PASSWORD_AUTH" not in tpl
    # All 6 DynamoDB tables have PITR enabled
    assert tpl.count("PointInTimeRecoveryEnabled: true") == 6


def test_custom_http_security_headers_present():
    ch = (Path(__file__).resolve().parents[2] / "customHttp.yml").read_text(encoding="utf-8")
    for hdr in [
        "Strict-Transport-Security",
        "X-Frame-Options",
        "X-Content-Type-Options",
        "Referrer-Policy",
        "Permissions-Policy",
        "Content-Security-Policy",
    ]:
        assert hdr in ch


def test_all_8_hard_constraints_preserved_at_400_guests():
    guests, tables, families, conflict_pairs = build_sample_dataset(400)
    settings = {"conflict_pairs": conflict_pairs}
    result = solve_seating(guests=guests, tables=tables, families=families, settings=settings)
    assert result["feasible"] is True
    validation = validate_seating_plan(result["assignments"], guests, tables, settings)
    assert validation["valid"] is True
    expected_8 = {
        "TABLE_CAPACITY",
        "NO_CANCELLED_GUESTS",
        "GRANDPARENT_WARM_ZONE",
        "WHEELCHAIR_ACCESSIBLE",
        "CONFLICTING_GUESTS",
        "SINGLE_SEAT_PER_GUEST",
        "CHILD_WITH_GUARDIAN",
        "CONFIRMED_GUEST_SEATED",
    }
    assert expected_8.issubset(set(validation["checked_constraints"]))
