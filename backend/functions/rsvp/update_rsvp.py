"""Lambda handler: update_rsvp (POST /rsvp/update) with idempotency and changed-guest diff."""

from typing import Any, Dict

from backend.shared.errors import InfeasibleSeatingError, NotFoundError, parse_json_body, success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.notifications import notify_admin
from backend.shared.validators import validate_rsvp_payload
from backend.shared.workflow import run_seating_workflow


def _get_header(headers: Any, target: str) -> str:
    if not isinstance(headers, dict):
        return ""
    for k, v in headers.items():
        if k.lower() == target.lower():
            return str(v).strip()
    return ""


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    def _run(evt, db, user):
        origin = get_origin(evt)
        payload = parse_json_body(evt)
        idempotency_key = _get_header(evt.get("headers"), "Idempotency-Key") or str(
            payload.get("idempotency_key", "")
        ).strip()

        if idempotency_key:
            cached = db.get_idempotency_record(idempotency_key)
            if cached and cached.get("response"):
                return success_response(
                    {**cached["response"], "idempotent_replay": True},
                    message="Duplicate RSVP update skipped (idempotent replay).",
                    origin=origin,
                )

        guest_id, rsvp_status, extra_updates = validate_rsvp_payload(payload)
        recalculate = bool(payload.get("recalculate", True))

        existing = db.get_guest(guest_id)
        if not existing:
            raise NotFoundError(f"Guest '{guest_id}' not found.")

        previous_rsvp = existing.get("rsvp_status")
        updates = {"rsvp_status": rsvp_status, **extra_updates}
        if rsvp_status == "cancelled":
            updates["assigned_table_id"] = None
            updates["assigned_seat_number"] = None

        updated_guest = db.update_guest(guest_id, updates)
        actor = user.email if user else "admin"
        db.add_audit_log(
            actor,
            "UPDATE_RSVP",
            {"guest_id": guest_id, "from": previous_rsvp, "to": rsvp_status},
        )
        notify_admin(
            db,
            event_type="RSVP_CHANGED",
            title="RSVP Status Updated",
            message=f"{updated_guest.get('full_name')} changed RSVP from {previous_rsvp} to {rsvp_status}.",
            severity="info",
        )

        replan_result = None
        changed_assignments = []
        if recalculate:
            replan_result = run_seating_workflow(
                db=db,
                actor=actor,
                trigger=f"rsvp_update:{guest_id}",
                save_plan=True,
                expected_version=payload.get("expected_version"),
            )
            if not replan_result.get("feasible"):
                raise InfeasibleSeatingError(
                    "RSVP updated, but seating recalculation cannot satisfy all hard constraints. Previous valid seating plan was preserved.",
                    details={
                        "guest": updated_guest,
                        "conflicts": replan_result.get("conflicts", []),
                        "suggestions": replan_result.get("suggestions", []),
                        "workflow": replan_result.get("workflow"),
                    },
                )
            changed_assignments = replan_result.get("changed_assignments", [])

        response_data = {
            "guest": updated_guest,
            "previous_rsvp": previous_rsvp,
            "recalculated": recalculate,
            "changed_assignments": changed_assignments,
            "seating_result": replan_result,
        }
        if idempotency_key:
            db.save_idempotency_record(idempotency_key, response_data)

        return success_response(
            response_data,
            message=f"RSVP updated to '{rsvp_status}'.",
            origin=origin,
        )

    return handle_lambda(event, context, _run, required_roles=["admin"])
