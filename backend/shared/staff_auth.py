"""AWS Cognito staff provisioning, listing, deletion, and password recovery."""

import hashlib
import os
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List

import boto3
from botocore import UNSIGNED
from botocore.config import Config as BotoConfig
from botocore.exceptions import ClientError

from backend.shared.config import get_config
from backend.shared.errors import (
    AuthorizationError,
    ConflictError,
    NotFoundError,
    ValidationError,
)
from backend.shared.validators import sanitize_text

_EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")
_SYMBOL_RE = re.compile(r"[^A-Za-z0-9\s]")


def _use_cognito(cfg) -> bool:
    """Use live AWS Cognito when User Pool is configured outside local demo mode."""
    return bool(
        cfg.cognito_user_pool_id
        and (cfg.storage_backend == "dynamodb" or not cfg.allow_dev_auth or cfg.app_env != "local")
    )


def _cognito_client(cfg, unsigned: bool = False):
    if unsigned:
        return boto3.client(
            "cognito-idp",
            region_name=cfg.cognito_region,
            config=BotoConfig(signature_version=UNSIGNED),
        )
    return boto3.client("cognito-idp", region_name=cfg.cognito_region)


def _validate_email(raw_email: str) -> str:
    email = sanitize_text(raw_email, max_len=160).lower()
    if not email or not _EMAIL_RE.match(email):
        raise ValidationError("Please enter a valid email address.")
    return email


def validate_cognito_password(password: str) -> str:
    """Enforce the Cognito UserPool password policy (10+ chars, upper, lower, digit, symbol)."""
    if not isinstance(password, str) or len(password) < 10:
        raise ValidationError("Password must be at least 10 characters long.")
    if not any(ch.islower() for ch in password):
        raise ValidationError("Password must include at least one lowercase letter.")
    if not any(ch.isupper() for ch in password):
        raise ValidationError("Password must include at least one uppercase letter.")
    if not any(ch.isdigit() for ch in password):
        raise ValidationError("Password must include at least one number.")
    if not _SYMBOL_RE.search(password):
        raise ValidationError("Password must include at least one special character (e.g. @, #, !, $).")
    return password


def _hash_local_password(password: str) -> str:
    salt = os.urandom(16).hex()
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120000).hex()
    return f"pbkdf2_sha256${salt}${digest}"


def _format_cognito_user(raw_user: Dict[str, Any]) -> Dict[str, Any]:
    attrs = {
        item["Name"]: item.get("Value", "")
        for item in raw_user.get("Attributes") or raw_user.get("UserAttributes") or []
    }
    created = raw_user.get("UserCreateDate")
    created_iso = created.isoformat() if hasattr(created, "isoformat") else str(created or "")
    email = str(attrs.get("email") or raw_user.get("Username") or "").lower()
    return {
        "username": raw_user.get("Username", email),
        "email": email,
        "name": attrs.get("name") or email or "Event Staff",
        "status": raw_user.get("UserStatus", "CONFIRMED"),
        "enabled": bool(raw_user.get("Enabled", True)),
        "email_verified": attrs.get("email_verified") == "true",
        "role": "staff",
        "source": "cognito",
        "created_at": created_iso,
    }


def _map_cognito_error(exc: ClientError, default_msg: str) -> Exception:
    code = exc.response.get("Error", {}).get("Code", "")
    msg = exc.response.get("Error", {}).get("Message", default_msg)
    if code == "UsernameExistsException":
        return ConflictError("An account with this email already exists in Cognito.")
    if code == "UserNotFoundException":
        return NotFoundError("Staff account was not found in Amazon Cognito.")
    if code in {"CodeMismatchException", "ExpiredCodeException"}:
        return ValidationError("Invalid or expired verification code. Please request a new code.")
    if code in {"InvalidPasswordException", "InvalidParameterException"}:
        return ValidationError(msg or default_msg)
    if code == "LimitExceededException":
        return ValidationError("Too many reset attempts. Please wait a few minutes before retrying.")
    return ValidationError(msg or default_msg)


def list_staff_users(db) -> Dict[str, Any]:
    """List authorized Event Staff accounts from Cognito (or local store in local mode)."""
    cfg = get_config()
    if _use_cognito(cfg):
        client = _cognito_client(cfg)
        users: List[Dict[str, Any]] = []
        next_token = None
        try:
            while True:
                kwargs: Dict[str, Any] = {
                    "UserPoolId": cfg.cognito_user_pool_id,
                    "GroupName": "staff",
                    "Limit": 60,
                }
                if next_token:
                    kwargs["NextToken"] = next_token
                resp = client.list_users_in_group(**kwargs)
                users.extend(_format_cognito_user(u) for u in resp.get("Users", []))
                next_token = resp.get("NextToken")
                if not next_token:
                    break
        except ClientError as exc:
            raise _map_cognito_error(exc, "Failed to load staff users from Amazon Cognito.") from exc
        users.sort(key=lambda u: str(u.get("created_at", "")), reverse=True)
        return {"staff": users, "provider": "aws_cognito"}

    rows = db._query("settings", pk_value=db.pk, sk_prefix="STAFF#", limit=100)
    staff = [
        {
            "username": row.get("username", row.get("email")),
            "email": row.get("email"),
            "name": row.get("name", "Event Staff"),
            "status": row.get("status", "CONFIRMED"),
            "enabled": bool(row.get("enabled", True)),
            "email_verified": True,
            "role": "staff",
            "source": "local_demo",
            "created_at": row.get("created_at", ""),
        }
        for row in rows
    ]
    staff.sort(key=lambda u: str(u.get("created_at", "")), reverse=True)
    return {"staff": staff, "provider": "local_demo"}


def create_staff_user(
    db,
    *,
    email: str,
    name: str,
    password: str,
    actor_email: str,
) -> Dict[str, Any]:
    """Create a staff-group user in Cognito (with verified email so ForgotPassword works)."""
    clean_email = _validate_email(email)
    clean_name = sanitize_text(name, max_len=100)
    if not clean_name:
        raise ValidationError("Staff full name is required.")
    validate_cognito_password(password)

    cfg = get_config()
    if _use_cognito(cfg):
        client = _cognito_client(cfg)
        try:
            created = client.admin_create_user(
                UserPoolId=cfg.cognito_user_pool_id,
                Username=clean_email,
                UserAttributes=[
                    {"Name": "email", "Value": clean_email},
                    {"Name": "email_verified", "Value": "true"},
                    {"Name": "name", "Value": clean_name},
                ],
                MessageAction="SUPPRESS",
            )
            username = created["User"]["Username"]
            client.admin_set_user_password(
                UserPoolId=cfg.cognito_user_pool_id,
                Username=username,
                Password=password,
                Permanent=True,
            )
            client.admin_add_user_to_group(
                UserPoolId=cfg.cognito_user_pool_id,
                Username=username,
                GroupName="staff",
            )
        except ClientError as exc:
            raise _map_cognito_error(exc, "Failed to create staff account in Amazon Cognito.") from exc

        db.add_audit_log(
            actor_email,
            "CREATE_STAFF_ACCOUNT",
            {"staff_email": clean_email, "provider": "aws_cognito"},
        )
        record = _format_cognito_user(created["User"])
        record["status"] = "CONFIRMED"
        return record

    now = datetime.now(timezone.utc).isoformat()
    item = {
        "PK": db.pk,
        "SK": f"STAFF#{clean_email}",
        "username": clean_email,
        "email": clean_email,
        "name": clean_name,
        "password_hash": _hash_local_password(password),
        "status": "CONFIRMED",
        "enabled": True,
        "email_verified": True,
        "role": "staff",
        "source": "local_demo",
        "created_at": now,
        "updated_at": now,
    }
    db._put("settings", item, must_not_exist=True)
    db.add_audit_log(
        actor_email,
        "CREATE_STAFF_ACCOUNT",
        {"staff_email": clean_email, "provider": "local_demo"},
    )
    return {k: v for k, v in item.items() if k not in {"PK", "SK", "password_hash"}}


def delete_staff_user(db, *, identifier: str, actor_email: str) -> Dict[str, Any]:
    """Delete a staff account after verifying it belongs to staff (never admin or self)."""
    clean_id = sanitize_text(identifier, max_len=160)
    if not clean_id:
        raise ValidationError("Staff username or email is required for deletion.")
    if clean_id.lower() == actor_email.lower():
        raise ValidationError("You cannot delete your own signed-in account.")

    cfg = get_config()
    if _use_cognito(cfg):
        client = _cognito_client(cfg)
        try:
            user_resp = client.admin_get_user(
                UserPoolId=cfg.cognito_user_pool_id,
                Username=clean_id,
            )
            resolved_username = user_resp["Username"]
            formatted = _format_cognito_user(user_resp)
            if formatted["email"].lower() == actor_email.lower():
                raise ValidationError("You cannot delete your own signed-in account.")

            groups_resp = client.admin_list_groups_for_user(
                UserPoolId=cfg.cognito_user_pool_id,
                Username=resolved_username,
            )
            group_names = {g.get("GroupName", "").lower() for g in groups_resp.get("Groups", [])}
            if "admin" in group_names or "shaadi-admins" in group_names:
                raise AuthorizationError("Admin accounts cannot be deleted from Staff Management.")
            if "staff" not in group_names:
                raise AuthorizationError("Only Event Staff accounts can be deleted here.")

            client.admin_delete_user(
                UserPoolId=cfg.cognito_user_pool_id,
                Username=resolved_username,
            )
        except ClientError as exc:
            raise _map_cognito_error(exc, "Failed to delete staff account in Amazon Cognito.") from exc

        db.add_audit_log(
            actor_email,
            "DELETE_STAFF_ACCOUNT",
            {"staff_email": formatted["email"], "username": resolved_username, "provider": "aws_cognito"},
        )
        return {"deleted": True, "username": resolved_username, "email": formatted["email"], "provider": "aws_cognito"}

    target_email = clean_id.lower()
    existing = db._get("settings", db.pk, f"STAFF#{target_email}")
    if not existing:
        raise NotFoundError(f"Staff account '{clean_id}' not found.")
    db._delete("settings", db.pk, f"STAFF#{target_email}", must_exist=True)
    db.add_audit_log(
        actor_email,
        "DELETE_STAFF_ACCOUNT",
        {"staff_email": target_email, "provider": "local_demo"},
    )
    return {"deleted": True, "username": target_email, "email": target_email, "provider": "local_demo"}


def initiate_forgot_password(db, *, email: str) -> Dict[str, Any]:
    """Trigger AWS Cognito ForgotPassword OTP delivery to the user's verified email."""
    clean_email = _validate_email(email)
    cfg = get_config()
    if _use_cognito(cfg):
        if not cfg.cognito_client_id:
            raise ValidationError("Cognito App Client ID is not configured.")
        client = _cognito_client(cfg, unsigned=True)
        try:
            resp = client.forgot_password(
                ClientId=cfg.cognito_client_id,
                Username=clean_email,
            )
        except ClientError as exc:
            raise _map_cognito_error(exc, "Unable to initiate password reset.") from exc
        return {
            "sent": True,
            "provider": "aws_cognito",
            "delivery": resp.get("CodeDeliveryDetails", {}),
        }

    existing = db._get("settings", db.pk, f"STAFF#{clean_email}")
    if not existing:
        raise NotFoundError("No local staff account found for this email.")
    code = f"{secrets.randbelow(900000) + 100000}"
    expires_at = (datetime.now(timezone.utc) + timedelta(minutes=15)).isoformat()
    db._put(
        "settings",
        {
            **existing,
            "reset_code": code,
            "reset_expires_at": expires_at,
        },
        must_exist=True,
    )
    return {
        "sent": True,
        "provider": "local_demo",
        "local_demo_code": code,
        "delivery": {"DeliveryMedium": "LOCAL_DEMO", "Destination": clean_email},
    }


def confirm_forgot_password(db, *, email: str, code: str, new_password: str) -> Dict[str, Any]:
    """Complete password reset using AWS Cognito ConfirmForgotPassword."""
    clean_email = _validate_email(email)
    clean_code = sanitize_text(code, max_len=16).replace(" ", "")
    if not clean_code:
        raise ValidationError("Verification code is required.")
    validate_cognito_password(new_password)

    cfg = get_config()
    if _use_cognito(cfg):
        if not cfg.cognito_client_id:
            raise ValidationError("Cognito App Client ID is not configured.")
        client = _cognito_client(cfg, unsigned=True)
        try:
            client.confirm_forgot_password(
                ClientId=cfg.cognito_client_id,
                Username=clean_email,
                ConfirmationCode=clean_code,
                Password=new_password,
            )
        except ClientError as exc:
            raise _map_cognito_error(exc, "Unable to confirm password reset.") from exc
        return {"reset": True, "provider": "aws_cognito", "email": clean_email}

    existing = db._get("settings", db.pk, f"STAFF#{clean_email}")
    if not existing:
        raise NotFoundError("No local staff account found for this email.")
    if existing.get("reset_code") != clean_code:
        raise ValidationError("Invalid verification code.")
    expires_at = existing.get("reset_expires_at", "")
    if expires_at and datetime.fromisoformat(expires_at) < datetime.now(timezone.utc):
        raise ValidationError("Verification code has expired. Please request a new code.")

    updated = {
        **existing,
        "password_hash": _hash_local_password(new_password),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    updated.pop("reset_code", None)
    updated.pop("reset_expires_at", None)
    db._put("settings", updated, must_exist=True)
    return {"reset": True, "provider": "local_demo", "email": clean_email}
