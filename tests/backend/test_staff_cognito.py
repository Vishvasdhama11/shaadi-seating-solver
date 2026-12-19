"""Tests for Admin Staff Management (Cognito + Local) and Staff Forgot/Reset Password."""

import json
from pathlib import Path
from unittest.mock import MagicMock, patch

from backend.functions.settings.manage_settings import lambda_handler
from backend.local_server import dispatch_http_to_lambda


def _admin_headers():
    return {
        "Authorization": "Bearer dev-token-admin",
        "X-Event-Id": "shaadi-staff-test",
        "Content-Type": "application/json",
    }


def _staff_headers():
    return {
        "Authorization": "Bearer dev-token-staff",
        "X-Event-Id": "shaadi-staff-test",
        "Content-Type": "application/json",
    }


def _aws_admin_event(method: str, path: str, body=None, qs=None):
    return {
        "httpMethod": method,
        "path": path,
        "headers": {"X-Event-Id": "shaadi-aws-staff"},
        "queryStringParameters": qs,
        "body": json.dumps(body) if body is not None else "",
        "requestContext": {
            "authorizer": {
                "claims": {
                    "sub": "admin-sub-1",
                    "email": "admin@royalshaadi.in",
                    "name": "Vishvas Admin",
                    "cognito:groups": "admin",
                }
            }
        },
    }


def test_local_staff_lifecycle_rbac_and_password_reset(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("APP_ENV", "local")
    monkeypatch.setenv("ALLOW_DEV_AUTH", "true")
    monkeypatch.setenv("COGNITO_USER_POOL_ID", "")

    # 1. Staff role must be forbidden from listing or creating staff (403)
    forbidden_list = dispatch_http_to_lambda("GET", "/staff", _staff_headers(), "")
    assert forbidden_list["statusCode"] == 403

    forbidden_create = dispatch_http_to_lambda(
        "POST",
        "/staff",
        _staff_headers(),
        json.dumps({"name": "Rogue", "email": "rogue@shaadi.in", "password": "StrongPass@123"}),
    )
    assert forbidden_create["statusCode"] == 403

    # 2. Weak password rejected
    weak_res = dispatch_http_to_lambda(
        "POST",
        "/staff",
        _admin_headers(),
        json.dumps({"name": "Rohan", "email": "rohan@shaadi.in", "password": "weak"}),
    )
    assert weak_res["statusCode"] == 400

    # 3. Admin creates staff account
    create_res = dispatch_http_to_lambda(
        "POST",
        "/staff",
        _admin_headers(),
        json.dumps({"name": "Rohan Gate Staff", "email": "rohan@shaadi.in", "password": "ShaadiStaff@2026"}),
    )
    assert create_res["statusCode"] == 201
    created = json.loads(create_res["body"])["data"]
    assert created["email"] == "rohan@shaadi.in"
    assert created["role"] == "staff"

    # 4. List staff returns the created member
    list_res = dispatch_http_to_lambda("GET", "/staff", _admin_headers(), "")
    assert list_res["statusCode"] == 200
    staff_rows = json.loads(list_res["body"])["data"]["staff"]
    assert len(staff_rows) == 1
    assert staff_rows[0]["email"] == "rohan@shaadi.in"

    # 5. Forgot password + confirm reset flow works unauthenticated
    forgot_res = dispatch_http_to_lambda(
        "POST",
        "/auth/forgot-password",
        {"Content-Type": "application/json", "X-Event-Id": "shaadi-staff-test"},
        json.dumps({"email": "rohan@shaadi.in"}),
    )
    assert forgot_res["statusCode"] == 200
    otp = json.loads(forgot_res["body"])["data"]["local_demo_code"]
    assert len(otp) == 6

    confirm_res = dispatch_http_to_lambda(
        "POST",
        "/auth/confirm-forgot-password",
        {"Content-Type": "application/json", "X-Event-Id": "shaadi-staff-test"},
        json.dumps(
            {
                "email": "rohan@shaadi.in",
                "code": otp,
                "new_password": "NewStaffPass@2026",
            }
        ),
    )
    assert confirm_res["statusCode"] == 200
    assert json.loads(confirm_res["body"])["data"]["reset"] is True

    # 6. Admin cannot delete self
    self_del = dispatch_http_to_lambda(
        "DELETE",
        "/staff?email=admin@shaadiseating.local",
        _admin_headers(),
        "",
    )
    assert self_del["statusCode"] == 400

    # 7. Admin deletes staff account
    del_res = dispatch_http_to_lambda(
        "DELETE",
        "/staff?username=rohan@shaadi.in",
        _admin_headers(),
        "",
    )
    assert del_res["statusCode"] == 200
    list_after = dispatch_http_to_lambda("GET", "/staff", _admin_headers(), "")
    assert json.loads(list_after["body"])["data"]["staff"] == []


def test_aws_cognito_staff_crud_and_password_reset(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("APP_ENV", "dev")
    monkeypatch.setenv("ALLOW_DEV_AUTH", "false")
    monkeypatch.setenv("COGNITO_USER_POOL_ID", "us-east-1_TestPool123")
    monkeypatch.setenv("COGNITO_CLIENT_ID", "testclientid123")
    monkeypatch.setenv("COGNITO_REGION", "us-east-1")

    mock_cognito = MagicMock()
    mock_cognito.admin_create_user.return_value = {
        "User": {
            "Username": "uuid-staff-1",
            "UserStatus": "FORCE_CHANGE_PASSWORD",
            "Enabled": True,
            "Attributes": [
                {"Name": "email", "Value": "gate.staff@gmail.com"},
                {"Name": "email_verified", "Value": "true"},
                {"Name": "name", "Value": "Gate Staff"},
            ],
        }
    }
    mock_cognito.list_users_in_group.return_value = {
        "Users": [
            {
                "Username": "uuid-staff-1",
                "UserStatus": "CONFIRMED",
                "Enabled": True,
                "Attributes": [
                    {"Name": "email", "Value": "gate.staff@gmail.com"},
                    {"Name": "email_verified", "Value": "true"},
                    {"Name": "name", "Value": "Gate Staff"},
                ],
            }
        ]
    }
    mock_cognito.admin_get_user.return_value = {
        "Username": "uuid-staff-1",
        "UserStatus": "CONFIRMED",
        "Enabled": True,
        "UserAttributes": [
            {"Name": "email", "Value": "gate.staff@gmail.com"},
            {"Name": "name", "Value": "Gate Staff"},
        ],
    }
    mock_cognito.admin_list_groups_for_user.return_value = {"Groups": [{"GroupName": "staff"}]}
    mock_cognito.forgot_password.return_value = {
        "CodeDeliveryDetails": {"DeliveryMedium": "EMAIL", "Destination": "g***@gmail.com"}
    }

    with patch("backend.shared.staff_auth.boto3.client", return_value=mock_cognito):
        # Create staff
        create_resp = lambda_handler(
            _aws_admin_event(
                "POST",
                "/staff",
                {"name": "Gate Staff", "email": "gate.staff@gmail.com", "password": "StaffPass@2026"},
            )
        )
        assert create_resp["statusCode"] == 201
        mock_cognito.admin_create_user.assert_called_once()
        mock_cognito.admin_set_user_password.assert_called_once_with(
            UserPoolId="us-east-1_TestPool123",
            Username="uuid-staff-1",
            Password="StaffPass@2026",
            Permanent=True,
        )
        mock_cognito.admin_add_user_to_group.assert_called_once_with(
            UserPoolId="us-east-1_TestPool123",
            Username="uuid-staff-1",
            GroupName="staff",
        )

        # List staff
        list_resp = lambda_handler(_aws_admin_event("GET", "/staff"))
        assert list_resp["statusCode"] == 200
        data = json.loads(list_resp["body"])["data"]
        assert data["provider"] == "aws_cognito"
        assert data["staff"][0]["email"] == "gate.staff@gmail.com"

        # Block deleting an admin via /staff
        mock_cognito.admin_list_groups_for_user.return_value = {
            "Groups": [{"GroupName": "admin"}, {"GroupName": "staff"}]
        }
        blocked_del = lambda_handler(
            _aws_admin_event("DELETE", "/staff", qs={"username": "uuid-staff-1"})
        )
        assert blocked_del["statusCode"] == 403
        mock_cognito.admin_delete_user.assert_not_called()

        # Allow deleting genuine staff
        mock_cognito.admin_list_groups_for_user.return_value = {"Groups": [{"GroupName": "staff"}]}
        ok_del = lambda_handler(
            _aws_admin_event("DELETE", "/staff", qs={"username": "uuid-staff-1"})
        )
        assert ok_del["statusCode"] == 200
        mock_cognito.admin_delete_user.assert_called_once_with(
            UserPoolId="us-east-1_TestPool123",
            Username="uuid-staff-1",
        )

        # Staff Forgot Password + Confirm via Cognito
        fp_resp = lambda_handler(
            {
                "httpMethod": "POST",
                "path": "/auth/forgot-password",
                "headers": {"X-Event-Id": "shaadi-aws-staff"},
                "body": json.dumps({"email": "gate.staff@gmail.com"}),
                "requestContext": {},
            }
        )
        assert fp_resp["statusCode"] == 200
        mock_cognito.forgot_password.assert_called_once_with(
            ClientId="testclientid123",
            Username="gate.staff@gmail.com",
        )

        cfp_resp = lambda_handler(
            {
                "httpMethod": "POST",
                "path": "/auth/confirm-forgot-password",
                "headers": {"X-Event-Id": "shaadi-aws-staff"},
                "body": json.dumps(
                    {
                        "email": "gate.staff@gmail.com",
                        "code": "123456",
                        "new_password": "NewStrong@2026",
                    }
                ),
                "requestContext": {},
            }
        )
        assert cfp_resp["statusCode"] == 200
        mock_cognito.confirm_forgot_password.assert_called_once_with(
            ClientId="testclientid123",
            Username="gate.staff@gmail.com",
            ConfirmationCode="123456",
            Password="NewStrong@2026",
        )


def test_sam_template_wires_staff_endpoints_and_cognito_iam():
    tpl = (Path(__file__).resolve().parents[2] / "infrastructure" / "template.yaml").read_text(
        encoding="utf-8"
    )
    for required in [
        "cognito-idp:ListUsersInGroup",
        "cognito-idp:AdminCreateUser",
        "cognito-idp:AdminSetUserPassword",
        "cognito-idp:AdminAddUserToGroup",
        "cognito-idp:AdminDeleteUser",
        "Path: /staff",
        "Path: /auth/forgot-password",
        "Path: /auth/confirm-forgot-password",
    ]:
        assert required in tpl
