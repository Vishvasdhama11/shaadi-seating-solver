"""Lambda handler: delete_guest (DELETE /guests/{id})."""

from typing import Any, Dict

from backend.shared.errors import ValidationError, success_response
from backend.shared.handler_utils import get_origin, handle_lambda


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    def _run(evt, db, user):
        origin = get_origin(evt)
        path_params = evt.get("pathParameters") or {}
        guest_id = path_params.get("id")
        if not guest_id:
            raise ValidationError("Guest ID path parameter is required.")
        db.delete_guest(guest_id)
        actor = user.email if user else "admin"
        current_plan = db.get_current_seating_plan()
        if current_plan:
            existing_assigns = current_plan.get("assignments") or []
            remaining_assigns = [a for a in existing_assigns if a.get("guest_id") != guest_id]
            if len(remaining_assigns) != len(existing_assigns):
                db.save_valid_seating_plan(
                    plan_metadata={
                        "status": current_plan.get("status", "UPDATED"),
                        "trigger": f"delete_guest:{guest_id}",
                        "score": current_plan.get("score"),
                        "explanations": [f"Removed deleted guest '{guest_id}' from active seating plan."],
                        "table_occupancy": current_plan.get("table_occupancy", []),
                        "unassigned_guests": current_plan.get("unassigned_guests", []),
                        "validation": current_plan.get("validation"),
                    },
                    assignments=remaining_assigns,
                    actor=actor,
                )
        db.add_audit_log(actor, "DELETE_GUEST", {"guest_id": guest_id})
        return success_response({"deleted": True, "guest_id": guest_id}, message="Guest deleted.", origin=origin)

    return handle_lambda(event, context, _run, required_roles=["admin"])
