"""Lambda handler: rsvp_reminder (Amazon EventBridge scheduled rule & POST /reminders/trigger)."""

import json
import logging
from typing import Any, Dict

from backend.shared.database import DatabaseClient, utc_now_iso
from backend.shared.errors import success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.notifications import notify_admin

logger = logging.getLogger("shaadi.reminders")
logger.setLevel(logging.INFO)


def _execute_reminder_sweep(db: DatabaseClient, trigger: str) -> Dict[str, Any]:
    guests = db.list_guests()
    families = db.list_families()
    pending = [g for g in guests if g.get("rsvp_status") == "pending"]
    pending_families = {g.get("family_id") for g in pending if g.get("family_id")}
    confirmed_unseated = [
        g for g in guests if g.get("rsvp_status") == "confirmed" and not g.get("assigned_table_id")
    ]

    summary = {
        "event_id": db.event_id,
        "trigger": trigger,
        "executed_at": utc_now_iso(),
        "pending_guest_count": len(pending),
        "pending_family_count": len(pending_families),
        "confirmed_unseated_count": len(confirmed_unseated),
        "total_families": len(families),
    }

    notif = notify_admin(
        db,
        event_type="SCHEDULED_RSVP_REMINDER",
        title="RSVP & Seating Readiness Reminder",
        message=(
            f"{len(pending)} guest(s) across {len(pending_families)} families still have pending RSVPs; "
            f"{len(confirmed_unseated)} confirmed guest(s) await seat assignment."
        ),
        severity="warning" if pending or confirmed_unseated else "info",
        metadata=summary,
    )
    summary["sns_published"] = bool(notif.get("sns_published"))

    logger.info(json.dumps({"event": "RSVP_REMINDER_SWEEP", **summary}))
    return summary


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    # Direct invocation from Amazon EventBridge Scheduled Rule (no HTTP method)
    if "httpMethod" not in event:
        event_id = event.get("event_id") or None
        db = DatabaseClient(event_id=event_id)
        return _execute_reminder_sweep(db, trigger=str(event.get("source") or "aws.events"))

    def _run(evt, db, user):
        origin = get_origin(evt)
        actor = user.email if user else "admin"
        res = _execute_reminder_sweep(db, trigger=f"manual:{actor}")
        db.add_audit_log(actor, "TRIGGER_RSVP_REMINDER", res)
        return success_response(res, message="RSVP reminder check executed.", origin=origin)

    return handle_lambda(event, context, _run, required_roles=["admin"])
