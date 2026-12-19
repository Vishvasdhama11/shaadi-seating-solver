"""Unified container Lambda dispatcher for OR-Tools, QR, Check-In, AI, Invite, and Step Functions."""

from typing import Any, Dict

from backend.functions.ai.assistant import lambda_handler as ai_handler
from backend.functions.checkin.manage_checkin import lambda_handler as checkin_handler
from backend.functions.invite.public_invite import lambda_handler as invite_handler
from backend.functions.qr.manage_qr import lambda_handler as qr_handler
from backend.functions.rsvp.update_rsvp import lambda_handler as rsvp_handler
from backend.functions.seating.generate_seating import lambda_handler as generate_seating_handler
from backend.functions.workflow.step_handler import lambda_handler as step_handler


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    """Route Step Functions task invocations or API Gateway proxy events to the target handler."""
    if isinstance(event, dict) and "step" in event and "httpMethod" not in event:
        return step_handler(event, context)

    path = str(event.get("path", "")).rstrip("/") or "/"
    if path.startswith("/seating/"):
        return generate_seating_handler(event, context)
    if path.startswith("/rsvp/"):
        return rsvp_handler(event, context)
    if path.startswith("/checkin"):
        return checkin_handler(event, context)
    if path.startswith("/qr/"):
        return qr_handler(event, context)
    if path.startswith("/public/invite") or path.startswith("/public/pass"):
        return invite_handler(event, context)
    if path.startswith("/ai/") or path.startswith("/demo/"):
        return ai_handler(event, context)

    return generate_seating_handler(event, context)
