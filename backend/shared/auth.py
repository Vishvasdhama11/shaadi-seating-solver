"""Cognito JWT authentication, RBAC authorization, and event scoping."""

import base64
import json
from dataclasses import dataclass
from typing import Any, Dict, List, Optional

from backend.shared.config import get_config
from backend.shared.errors import AuthenticationError, AuthorizationError

try:
    import jwt  # PyJWT
    from jwt import PyJWKClient
except ImportError:  # pragma: no cover - fallback if PyJWT not installed
    jwt = None
    PyJWKClient = None

_JWK_CLIENT_CACHE: Dict[str, Any] = {}


@dataclass(frozen=True)
class AuthUser:
    """Authenticated user context extracted from Cognito or dev token."""

    sub: str
    email: str
    name: str
    role: str  # "admin" or "staff"
    groups: List[str]
    allowed_event_id: Optional[str] = None


def _get_header(headers: Optional[Dict[str, str]], key: str) -> Optional[str]:
    if not headers:
        return None
    target = key.lower()
    for k, v in headers.items():
        if k.lower() == target:
            return v
    return None


def extract_event_id(event: Dict[str, Any]) -> str:
    """Resolve event_id from query params, headers, or configured default."""
    cfg = get_config()
    params = event.get("queryStringParameters") or {}
    if isinstance(params, dict) and params.get("event_id"):
        return str(params["event_id"]).strip()
    header_val = _get_header(event.get("headers"), "X-Event-Id")
    if header_val:
        return header_val.strip()
    return cfg.default_event_id


def _normalize_role(groups: List[str], custom_role: Optional[str] = None) -> str:
    lower_groups = {g.lower() for g in groups}
    if "admin" in lower_groups or "shaadi-admins" in lower_groups:
        return "admin"
    if "staff" in lower_groups or "read-only" in lower_groups:
        return "staff"
    if custom_role:
        cr = custom_role.strip().lower()
        if cr == "admin":
            return "admin"
        if cr == "staff":
            return "staff"
    # Fail-closed: ungrouped Cognito users receive NO permissions (never default to staff write access)
    raise AuthorizationError(
        "Authenticated user is not assigned to an authorized group (admin or staff)."
    )


def _parse_cognito_claims(claims: Dict[str, Any]) -> AuthUser:
    raw_groups = claims.get("cognito:groups", [])
    if isinstance(raw_groups, str):
        groups = [g.strip() for g in raw_groups.split(",") if g.strip()]
    elif isinstance(raw_groups, list):
        groups = [str(g) for g in raw_groups]
    else:
        groups = []

    # Also trust Cognito ID token claims only; ignore arbitrary untrusted 'role' claim
    role = _normalize_role(groups, claims.get("custom:role"))
    return AuthUser(
        sub=str(claims.get("sub") or claims.get("username") or "cognito-user"),
        email=str(claims.get("email") or "admin@shaadiseating.app"),
        name=str(claims.get("name") or claims.get("cognito:username") or "Wedding Admin"),
        role=role,
        groups=groups,
        # Only honor custom:event_id; Cognito reserves 'event_id' for its internal auth event UUID
        allowed_event_id=claims.get("custom:event_id"),
    )


def _verify_cognito_jwt(token: str) -> AuthUser:
    cfg = get_config()
    if not jwt or not PyJWKClient:
        raise AuthenticationError("JWT verification library is unavailable.")
    issuer = f"https://cognito-idp.{cfg.cognito_region}.amazonaws.com/{cfg.cognito_user_pool_id}"
    jwks_url = f"{issuer}/.well-known/jwks.json"
    client = _JWK_CLIENT_CACHE.get(jwks_url)
    if client is None:
        client = PyJWKClient(jwks_url)
        _JWK_CLIENT_CACHE[jwks_url] = client
    try:
        signing_key = client.get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            audience=cfg.cognito_client_id or None,
            issuer=issuer,
            options={"verify_aud": bool(cfg.cognito_client_id)},
        )
    except Exception as exc:
        raise AuthenticationError(f"Invalid or expired Cognito token: {exc}") from exc
    return _parse_cognito_claims(claims)


def _verify_dev_token(token: str) -> AuthUser:
    """Parse local/test bearer tokens when ALLOW_DEV_AUTH=true."""
    if token == "dev-token-admin":
        return AuthUser(
            sub="dev-admin-001",
            email="admin@shaadiseating.local",
            name="Aarav Kapoor (Admin)",
            role="admin",
            groups=["admin"],
        )
    if token == "dev-token-staff":
        return AuthUser(
            sub="dev-staff-001",
            email="staff@shaadiseating.local",
            name="Meera Sharma (Staff)",
            role="staff",
            groups=["staff"],
        )
    if token.startswith("dev-session:"):
        # Base64-encoded JSON session token issued by local /auth/login endpoint
        encoded = token.split("dev-session:", 1)[1]
        try:
            padded = encoded + "=" * (-len(encoded) % 4)
            payload = json.loads(base64.urlsafe_b64decode(padded.encode("utf-8")).decode("utf-8"))
        except Exception as exc:
            raise AuthenticationError("Invalid local session token.") from exc
        role = str(payload.get("role", "admin")).lower()
        if role not in {"admin", "staff"}:
            raise AuthenticationError("Unsupported role in token.")
        return AuthUser(
            sub=str(payload.get("sub", "local-user")),
            email=str(payload.get("email", "admin@shaadiseating.local")),
            name=str(payload.get("name", "Wedding Coordinator")),
            role=role,
            groups=[role],
        )
    raise AuthenticationError("Invalid bearer token.")


def authenticate_request(
    event: Dict[str, Any],
    required_roles: Optional[List[str]] = None,
) -> AuthUser:
    """Authenticate an API Gateway Lambda event and enforce RBAC."""
    cfg = get_config()

    # 1. Check API Gateway Cognito authorizer claims injected by AWS
    authorizer = (event.get("requestContext") or {}).get("authorizer") or {}
    claims = authorizer.get("claims")
    if isinstance(claims, dict) and claims:
        user = _parse_cognito_claims(claims)
    else:
        auth_header = _get_header(event.get("headers"), "Authorization")
        if not auth_header:
            raise AuthenticationError("Missing Authorization header.")
        parts = auth_header.split(" ", 1)
        if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
            raise AuthenticationError("Authorization header must use Bearer scheme.")
        token = parts[1].strip()

        if cfg.cognito_user_pool_id and cfg.app_env != "local":
            user = _verify_cognito_jwt(token)
        elif cfg.allow_dev_auth and (cfg.app_env == "local" or not cfg.cognito_user_pool_id):
            user = _verify_dev_token(token)
        else:
            raise AuthenticationError("Cognito authentication is required for this environment.")

    requested_event_id = extract_event_id(event)
    if user.allowed_event_id and requested_event_id != user.allowed_event_id:
        raise AuthorizationError("Authenticated user is not authorized for this wedding event.")

    if required_roles and user.role not in required_roles:
        raise AuthorizationError(
            f"Role '{user.role}' is not permitted to perform this action. Required: {', '.join(required_roles)}."
        )
    return user
