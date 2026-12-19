"""Shared wrapper utilities for AWS Lambda handlers."""

import logging
from typing import Any, Callable, Dict, Optional

from backend.shared.auth import AuthUser, authenticate_request, extract_event_id
from backend.shared.database import DatabaseClient
from backend.shared.errors import AppError, error_response, json_response

logger = logging.getLogger("shaadi.lambda")
logger.setLevel(logging.INFO)


def get_origin(event: Dict[str, Any]) -> Optional[str]:
    headers = event.get("headers") or {}
    for k, v in headers.items():
        if k.lower() == "origin":
            return v
    return None


def handle_lambda(
    event: Dict[str, Any],
    context: Any,
    fn: Callable[[Dict[str, Any], DatabaseClient, Optional[AuthUser]], Dict[str, Any]],
    required_roles: Optional[list] = None,
    require_auth: bool = True,
) -> Dict[str, Any]:
    """Execute a Lambda handler with CORS preflight, auth, DB scoping, and error mapping."""
    origin = get_origin(event)
    method = str(event.get("httpMethod", "")).upper()
    if method == "OPTIONS":
        return json_response(204, {}, origin=origin)

    request_id = getattr(context, "aws_request_id", None)
    try:
        user: Optional[AuthUser] = None
        if require_auth:
            user = authenticate_request(event, required_roles=required_roles)
        event_id = extract_event_id(event)
        db = DatabaseClient(event_id=event_id)
        return fn(event, db, user)
    except AppError as exc:
        logger.warning(
            "Lambda validation/client error [%s] (request_id=%s): %s",
            exc.error_code,
            request_id,
            exc.message,
        )
        return error_response(exc, origin=origin, request_id=request_id)
    except Exception as exc:
        logger.exception("Lambda handler error (request_id=%s): %s", request_id, exc)
        return error_response(exc, origin=origin, request_id=request_id)
