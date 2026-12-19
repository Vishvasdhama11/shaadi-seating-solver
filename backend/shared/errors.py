"""Custom domain exceptions and API Gateway HTTP response helpers."""

import json
from typing import Any, Dict, List, Optional

from backend.shared.config import get_config


class AppError(Exception):
    """Base application exception mapped to an HTTP status code."""

    status_code = 500
    error_code = "INTERNAL_ERROR"

    def __init__(self, message: str, details: Optional[Any] = None):
        super().__init__(message)
        self.message = message
        self.details = details


class ValidationError(AppError):
    status_code = 400
    error_code = "VALIDATION_ERROR"


class AuthenticationError(AppError):
    status_code = 401
    error_code = "UNAUTHORIZED"


class AuthorizationError(AppError):
    status_code = 403
    error_code = "FORBIDDEN"


class NotFoundError(AppError):
    status_code = 404
    error_code = "NOT_FOUND"


class ConflictError(AppError):
    status_code = 409
    error_code = "CONFLICT"


class InfeasibleSeatingError(AppError):
    status_code = 422
    error_code = "INFEASIBLE_SEATING"


class PayloadTooLargeError(AppError):
    status_code = 413
    error_code = "PAYLOAD_TOO_LARGE"


def cors_headers(origin: Optional[str] = None) -> Dict[str, str]:
    """Build strict CORS headers without reflecting untrusted origins."""
    cfg = get_config()
    allowed = cfg.cors_allowed_origins
    headers: Dict[str, str] = {
        "Access-Control-Allow-Headers": "Content-Type,Authorization,X-Event-Id,Idempotency-Key",
        "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
        "Content-Type": "application/json",
        "Vary": "Origin",
    }
    if origin:
        if origin in allowed:
            headers["Access-Control-Allow-Origin"] = origin
    elif allowed:
        headers["Access-Control-Allow-Origin"] = allowed[0]
    return headers


def json_response(
    status_code: int,
    payload: Any,
    origin: Optional[str] = None,
    extra_headers: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """Return an API Gateway Lambda Proxy integration response."""
    headers = cors_headers(origin)
    if extra_headers:
        headers.update(extra_headers)
    return {
        "statusCode": status_code,
        "headers": headers,
        "body": json.dumps(payload, default=str),
    }


def success_response(
    data: Any,
    status_code: int = 200,
    message: Optional[str] = None,
    origin: Optional[str] = None,
) -> Dict[str, Any]:
    """Return standardized success envelope."""
    body: Dict[str, Any] = {"ok": True, "data": data}
    if message:
        body["message"] = message
    return json_response(status_code, body, origin=origin)


def error_response(
    err: Exception,
    origin: Optional[str] = None,
    request_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Return standardized error envelope without leaking stack traces."""
    if isinstance(err, AppError):
        payload: Dict[str, Any] = {
            "ok": False,
            "error": {
                "code": err.error_code,
                "message": err.message,
                "details": err.details,
            },
        }
        if request_id:
            payload["error"]["request_id"] = request_id
        return json_response(err.status_code, payload, origin=origin)

    payload = {
        "ok": False,
        "error": {
            "code": "INTERNAL_ERROR",
            "message": "An unexpected server error occurred.",
        },
    }
    if request_id:
        payload["error"]["request_id"] = request_id
    return json_response(500, payload, origin=origin)


def parse_json_body(event: Dict[str, Any]) -> Dict[str, Any]:
    """Safely parse JSON body from API Gateway proxy event."""
    raw = event.get("body")
    if raw is None or raw == "":
        return {}
    if isinstance(raw, dict):
        return raw
    try:
        parsed = json.loads(raw)
    except (TypeError, json.JSONDecodeError) as exc:
        raise ValidationError("Request body must be valid JSON.") from exc
    if not isinstance(parsed, dict):
        raise ValidationError("Request body must be a JSON object.")
    return parsed
