"""Step Functions 8-step seating replanning orchestrator (AWS Step Functions + local state machine)."""

import json
import uuid
from typing import Any, Dict, List, Optional

import boto3

from backend.shared.config import get_config
from backend.shared.database import DatabaseClient, utc_now_iso
from backend.shared.notifications import notify_admin
from backend.shared.optimizer import solve_seating, validate_seating_plan
from backend.shared.reports import build_all_reports


STEP_NAMES = [
    "ValidateGuestData",
    "FetchConfirmedGuests",
    "FetchAvailableTables",
    "RunSeatingOptimizer",
    "ValidateSeatingConstraints",
    "SaveValidSeatingPlan",
    "GenerateReport",
    "NotifyAdmin",
]


def run_seating_workflow(
    db: DatabaseClient,
    actor: str = "system",
    trigger: str = "manual",
    save_plan: bool = True,
    weights_override: Optional[Dict[str, int]] = None,
    expected_version: Optional[int] = None,
) -> Dict[str, Any]:
    """Execute the 8-step seating workflow, mirroring infrastructure/state-machine.asl.json."""
    execution_id = f"EXEC-{uuid.uuid4().hex[:10].upper()}"
    steps_log: List[Dict[str, Any]] = []
    started_at = utc_now_iso()

    def record_step(name: str, status: str, detail: str = "") -> None:
        steps_log.append(
            {
                "step": name,
                "status": status,
                "detail": detail,
                "timestamp": utc_now_iso(),
            }
        )

    # If AWS Step Functions is configured in production, also trigger async/audit execution if requested
    cfg = get_config()
    aws_execution_arn = None
    if cfg.step_functions_arn and cfg.storage_backend.lower() in {"aws", "dynamodb"} and trigger == "step_functions_async":
        sfn = boto3.client("stepfunctions", region_name=cfg.aws_region)
        resp = sfn.start_execution(
            stateMachineArn=cfg.step_functions_arn,
            name=execution_id,
            input=json.dumps(
                {
                    "event_id": db.event_id,
                    "actor": actor,
                    "trigger": trigger,
                    "save_plan": save_plan,
                }
            ),
        )
        aws_execution_arn = resp.get("executionArn")

    try:
        # 1. ValidateGuestData
        all_guests = db.list_guests()
        invalid = [g for g in all_guests if not g.get("guest_id") or not g.get("full_name")]
        if invalid:
            record_step("ValidateGuestData", "FAILED", f"{len(invalid)} malformed guest record(s).")
            raise ValueError("Invalid guest data detected.")
        record_step("ValidateGuestData", "SUCCEEDED", f"Validated {len(all_guests)} guest records.")

        # 2. FetchConfirmedGuests
        confirmed_guests = [g for g in all_guests if g.get("rsvp_status") == "confirmed"]
        families = db.list_families()
        settings = db.get_settings()
        if weights_override:
            settings = {**settings, "weights": {**(settings.get("weights") or {}), **weights_override}}
        record_step(
            "FetchConfirmedGuests",
            "SUCCEEDED",
            f"Fetched {len(confirmed_guests)} confirmed guests across {len(families)} families.",
        )

        # 3. FetchAvailableTables
        tables = db.list_tables()
        available_tables = [t for t in tables if t.get("is_available", True)]
        record_step(
            "FetchAvailableTables",
            "SUCCEEDED",
            f"Fetched {len(available_tables)} available tables (total {len(tables)}).",
        )

        # 4. RunSeatingOptimizer
        current_plan = db.get_current_seating_plan()
        prev_assignments = (current_plan or {}).get("assignments", [])
        is_incremental = trigger.startswith("rsvp_update:") or trigger.startswith("late_guest:")
        result = solve_seating(
            guests=all_guests,
            tables=tables,
            families=families,
            settings=settings,
            previous_assignments=prev_assignments,
            time_limit_seconds=3.0 if is_incremental else 5.0,
            prioritize_stability=is_incremental,
        )
        if not result["feasible"]:
            record_step(
                "RunSeatingOptimizer",
                "FAILED",
                f"Infeasible seating: {len(result['conflicts'])} conflict(s).",
            )
            record_step("ValidateSeatingConstraints", "SKIPPED", "Optimizer returned INFEASIBLE.")
            record_step("SaveValidSeatingPlan", "SKIPPED", "Never overwrite valid plan on infeasibility.")
            record_step("GenerateReport", "SKIPPED", "Plan not saved.")
            notify_admin(
                db,
                event_type="SEATING_INFEASIBLE",
                title="Seating Optimization Failed (Constraints Unsatisfied)",
                message="; ".join(c["message"] for c in result["conflicts"]),
                severity="error",
                metadata={"execution_id": execution_id},
            )
            record_step("NotifyAdmin", "SUCCEEDED", "Sent infeasibility alert to admin.")
            workflow_record = db.save_workflow_run(
                execution_id,
                {
                    "status": "FAILED_INFEASIBLE",
                    "trigger": trigger,
                    "actor": actor,
                    "started_at": started_at,
                    "completed_at": utc_now_iso(),
                    "steps": steps_log,
                    "aws_execution_arn": aws_execution_arn,
                },
            )
            result["workflow"] = workflow_record
            return result

        record_step(
            "RunSeatingOptimizer",
            "SUCCEEDED",
            f"Solver {result['status']} in {result['solve_time_ms']}ms; score {result['score']['normalized_score']}/100.",
        )

        # 5. ValidateSeatingConstraints
        validation = validate_seating_plan(result["assignments"], all_guests, tables, settings)
        result["validation"] = validation
        if not validation["valid"]:
            record_step(
                "ValidateSeatingConstraints",
                "FAILED",
                f"{validation['violation_count']} constraint violation(s).",
            )
            record_step("SaveValidSeatingPlan", "SKIPPED", "Blocked saving invalid plan.")
            raise ValueError("Generated plan failed hard-constraint validation.")
        record_step(
            "ValidateSeatingConstraints",
            "SUCCEEDED",
            "All 8 hard constraints passed validation.",
        )

        # 6. SaveValidSeatingPlan (only when save_plan=True; preview mode skips persistence)
        saved_plan = None
        if save_plan:
            saved_plan = db.save_valid_seating_plan(
                plan_metadata={
                    "status": result["status"],
                    "trigger": trigger,
                    "solve_time_ms": result["solve_time_ms"],
                    "score": result["score"],
                    "explanations": result["explanations"],
                    "table_occupancy": result["table_occupancy"],
                    "unassigned_guests": result["unassigned_guests"],
                    "changed_assignments": result.get("changed_assignments", []),
                    "validation": validation,
                },
                assignments=result["assignments"],
                actor=actor,
                expected_version=expected_version,
                known_guests=all_guests,
            )
            result["plan_id"] = saved_plan["plan_id"]
            result["plan_version"] = saved_plan.get("plan_version")
            record_step(
                "SaveValidSeatingPlan",
                "SUCCEEDED",
                f"Persisted seating plan {saved_plan['plan_id']} atomically.",
            )
        else:
            record_step("SaveValidSeatingPlan", "SKIPPED", "Preview mode (plan not persisted).")

        # 7. GenerateReport (computed from already-loaded state to avoid redundant DynamoDB scans)
        report_summary = (
            {
                "confirmed_guests": len(confirmed_guests),
                "seated_guests": len(result["assignments"]),
                "total_tables": len(available_tables),
                "score": (result.get("score") or {}).get("normalized_score"),
            }
            if save_plan
            else None
        )
        record_step(
            "GenerateReport",
            "SUCCEEDED",
            "Compiled seating chart summary." if save_plan else "Preview mode report skipped.",
        )

        # 8. NotifyAdmin
        if save_plan:
            notify_admin(
                db,
                event_type="SEATING_GENERATED",
                title="Seating Plan Updated",
                message=(
                    f"Seated {len(result['assignments'])} confirmed guests via {trigger} "
                    f"(score {result['score']['normalized_score']}/100)."
                ),
                severity="success",
                metadata={"execution_id": execution_id, "plan_id": result.get("plan_id")},
            )
            db.add_audit_log(
                actor,
                "GENERATE_SEATING_PLAN",
                {
                    "plan_id": result.get("plan_id"),
                    "trigger": trigger,
                    "seated_count": len(result["assignments"]),
                },
            )
        record_step("NotifyAdmin", "SUCCEEDED", "Admin notified." if save_plan else "Preview completed.")

        workflow_record = db.save_workflow_run(
            execution_id,
            {
                "status": "SUCCEEDED",
                "trigger": trigger,
                "actor": actor,
                "plan_id": result.get("plan_id"),
                "started_at": started_at,
                "completed_at": utc_now_iso(),
                "steps": steps_log,
                "report_summary": report_summary,
                "aws_execution_arn": aws_execution_arn,
            },
        )
        result["workflow"] = workflow_record
        return result

    except Exception as exc:
        workflow_record = db.save_workflow_run(
            execution_id,
            {
                "status": "FAILED",
                "trigger": trigger,
                "actor": actor,
                "error": str(exc),
                "started_at": started_at,
                "completed_at": utc_now_iso(),
                "steps": steps_log,
            },
        )
        raise
