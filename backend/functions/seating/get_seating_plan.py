"""Lambda handler: get_seating_plan (GET /seating/current, GET /seating/history, POST /seating/restore)."""

from typing import Any, Dict

from backend.shared.errors import ConflictError, NotFoundError, ValidationError, parse_json_body, success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.notifications import notify_admin
from backend.shared.optimizer import validate_seating_plan


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    method = str(event.get("httpMethod", "GET")).upper()
    roles = ["admin"] if method == "POST" else ["admin", "staff"]

    def _run(evt, db, user):
        origin = get_origin(evt)
        path = str(evt.get("path", ""))

        if path.endswith("/restore") and method == "POST":
            payload = parse_json_body(evt)
            plan_id = payload.get("plan_id")
            if not plan_id:
                raise ValidationError("plan_id is required to restore a historical seating plan.")
            target_plan = db.get_seating_plan_by_id(plan_id)
            if not target_plan:
                raise NotFoundError(f"Seating plan '{plan_id}' not found.")
            guests = db.list_guests()
            tables = db.list_tables()
            settings = db.get_settings()
            assignments = target_plan.get("assignments", [])
            validation = validate_seating_plan(assignments, guests, tables, settings)
            if not validation["valid"]:
                raise ConflictError(
                    "Historical plan is no longer valid against current guests/tables: "
                    + validation["violations"][0]["message"],
                    details={"validation": validation},
                )
            actor = user.email if user else "admin"
            restored = db.save_valid_seating_plan(
                plan_metadata={
                    "status": "RESTORED",
                    "trigger": f"restore:{plan_id}",
                    "score": target_plan.get("score"),
                    "explanations": [f"Restored validated historical plan {plan_id}."],
                    "table_occupancy": target_plan.get("table_occupancy", []),
                    "unassigned_guests": target_plan.get("unassigned_guests", []),
                    "validation": validation,
                },
                assignments=assignments,
                actor=actor,
                expected_version=payload.get("expected_version"),
            )
            db.add_audit_log(actor, "RESTORE_SEATING_PLAN", {"restored_from": plan_id, "new_plan_id": restored["plan_id"]})
            notify_admin(
                db,
                event_type="SEATING_RESTORED",
                title="Historical Seating Plan Restored",
                message=f"Restored plan {plan_id} as {restored['plan_id']}.",
                severity="info",
            )
            return success_response({"plan": restored, "validation": validation}, message="Historical plan restored.", origin=origin)

        if path.endswith("/history"):
            plans = db.list_seating_plans(limit=25)
            workflows = db.list_workflow_runs(limit=20)
            return success_response({"plans": plans, "workflows": workflows}, origin=origin)

        current = db.get_current_seating_plan()
        plans = db.list_seating_plans(limit=15)
        workflows = db.list_workflow_runs(limit=10)
        return success_response(
            {
                "current_plan": current,
                "recent_plans": plans,
                "recent_workflows": workflows,
            },
            origin=origin,
        )

    return handle_lambda(event, context, _run, required_roles=roles)
