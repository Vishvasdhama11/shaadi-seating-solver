"""Lambda handler: generate_seating (POST /seating/generate and POST /seating/alternatives)."""

from typing import Any, Dict

from backend.shared.errors import ConflictError, InfeasibleSeatingError, parse_json_body, success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.notifications import notify_admin
from backend.shared.optimizer import generate_seating_alternatives, validate_seating_plan
from backend.shared.workflow import run_seating_workflow


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    def _run(evt, db, user):
        origin = get_origin(evt)
        path = str(evt.get("path", ""))
        payload = parse_json_body(evt)
        actor = user.email if user else "admin"

        if path.endswith("/alternatives"):
            guests = db.list_guests()
            tables = db.list_tables()
            families = db.list_families()
            settings = db.get_settings()
            current_plan = db.get_current_seating_plan()
            prev_assignments = (current_plan or {}).get("assignments", [])
            alts = generate_seating_alternatives(
                guests=guests,
                tables=tables,
                families=families,
                settings=settings,
                previous_assignments=prev_assignments,
            )
            if not any(a["feasible"] for a in alts):
                first = alts[0]
                raise InfeasibleSeatingError(
                    "No feasible seating alternatives satisfy all hard constraints.",
                    details={"conflicts": first.get("conflicts", []), "suggestions": first.get("suggestions", [])},
                )
            return success_response({"alternatives": alts}, message="Generated seating alternatives.", origin=origin)

        # Allow committing a pre-generated preview/alternative after strict validation
        if isinstance(payload.get("commit_plan"), dict):
            plan_to_commit = payload["commit_plan"]
            assignments = plan_to_commit.get("assignments") or []
            guests = db.list_guests()
            tables = db.list_tables()
            settings = db.get_settings()
            validation = validate_seating_plan(assignments, guests, tables, settings)
            if not validation["valid"]:
                raise ConflictError(
                    validation["violations"][0]["message"],
                    details={"validation": validation},
                )
            saved = db.save_valid_seating_plan(
                plan_metadata={
                    "status": plan_to_commit.get("status", "COMMITTED_PREVIEW"),
                    "trigger": plan_to_commit.get("strategy_id", "preview_commit"),
                    "score": plan_to_commit.get("score"),
                    "explanations": plan_to_commit.get("explanations", []),
                    "table_occupancy": plan_to_commit.get("table_occupancy", []),
                    "unassigned_guests": plan_to_commit.get("unassigned_guests", []),
                    "changed_assignments": plan_to_commit.get("changed_assignments", []),
                    "validation": validation,
                },
                assignments=assignments,
                actor=actor,
                expected_version=payload.get("expected_version"),
            )
            db.add_audit_log(actor, "COMMIT_ALTERNATIVE_PLAN", {"plan_id": saved["plan_id"]})
            notify_admin(
                db,
                event_type="SEATING_COMMITTED",
                title="Selected Seating Plan Saved",
                message=f"Committed plan {saved['plan_id']} ({len(assignments)} seated).",
                severity="success",
            )
            return success_response(saved, message="Selected seating plan validated and saved.", origin=origin)

        save_plan = bool(payload.get("save_plan", True))
        trigger = str(payload.get("trigger", "preview" if not save_plan else "admin_generate"))
        weights = payload.get("weights")
        expected_version = payload.get("expected_version")

        result = run_seating_workflow(
            db=db,
            actor=actor,
            trigger=trigger,
            save_plan=save_plan,
            weights_override=weights if isinstance(weights, dict) else None,
            expected_version=expected_version,
        )
        if not result.get("feasible"):
            raise InfeasibleSeatingError(
                "No feasible seating plan satisfies all hard constraints.",
                details={
                    "conflicts": result.get("conflicts", []),
                    "suggestions": result.get("suggestions", []),
                    "workflow": result.get("workflow"),
                },
            )
        return success_response(
            result,
            status_code=200,
            message="Seating plan generated and validated." if save_plan else "Preview generated.",
            origin=origin,
        )

    return handle_lambda(event, context, _run, required_roles=["admin"])
