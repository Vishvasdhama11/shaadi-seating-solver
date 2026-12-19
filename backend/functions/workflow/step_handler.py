"""Dedicated AWS Step Functions task Lambda handling all 8 state-machine steps natively."""

import logging
from typing import Any, Dict

from backend.shared.database import DatabaseClient
from backend.shared.notifications import notify_admin
from backend.shared.optimizer import solve_seating, validate_seating_plan
from backend.shared.reports import build_all_reports

logger = logging.getLogger("shaadi.stepfunctions")
logger.setLevel(logging.INFO)


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    """Execute one Step Functions state task based on event['step']."""
    if isinstance(event.get("input"), dict):
        event = {**event["input"], "step": event.get("step")}
    step = str(event.get("step", "")).strip()
    event_id = event.get("event_id")
    actor = str(event.get("actor", "step_functions"))
    trigger = str(event.get("trigger", "step_functions"))
    db = DatabaseClient(event_id=event_id)

    if step == "ValidateGuestData":
        guests = db.list_guests()
        invalid = [g for g in guests if not g.get("guest_id") or not g.get("full_name")]
        if invalid:
            raise ValueError(f"Found {len(invalid)} malformed guest record(s).")
        return {**event, "guest_count": len(guests), "step_status": "ValidateGuestData:OK"}

    if step == "FetchConfirmedGuests":
        guests = db.list_guests()
        confirmed = [g for g in guests if g.get("rsvp_status") == "confirmed"]
        families = db.list_families()
        settings = db.get_settings()
        return {
            **event,
            "confirmed_count": len(confirmed),
            "family_count": len(families),
            "settings": settings,
            "step_status": "FetchConfirmedGuests:OK",
        }

    if step == "FetchAvailableTables":
        tables = db.list_tables()
        available = [t for t in tables if t.get("is_available", True)]
        return {
            **event,
            "available_table_count": len(available),
            "step_status": "FetchAvailableTables:OK",
        }

    if step == "RunSeatingOptimizer":
        guests = db.list_guests()
        tables = db.list_tables()
        families = db.list_families()
        settings = db.get_settings()
        current_plan = db.get_current_seating_plan()
        prev_assignments = (current_plan or {}).get("assignments", [])
        result = solve_seating(
            guests=guests,
            tables=tables,
            families=families,
            settings=settings,
            previous_assignments=prev_assignments,
        )
        return {**event, **result, "step_status": f"RunSeatingOptimizer:{result['status']}"}

    if step == "ValidateSeatingConstraints":
        guests = db.list_guests()
        tables = db.list_tables()
        settings = db.get_settings()
        assignments = event.get("assignments") or []
        validation = validate_seating_plan(assignments, guests, tables, settings)
        return {**event, "validation": validation, "step_status": "ValidateSeatingConstraints:OK"}

    if step == "SaveValidSeatingPlan":
        validation = event.get("validation") or {}
        if not validation.get("valid"):
            raise ValueError("Refusing to save invalid seating plan.")
        saved = db.save_valid_seating_plan(
            plan_metadata={
                "status": event.get("status", "OPTIMAL"),
                "trigger": trigger,
                "solve_time_ms": event.get("solve_time_ms"),
                "score": event.get("score"),
                "explanations": event.get("explanations", []),
                "table_occupancy": event.get("table_occupancy", []),
                "unassigned_guests": event.get("unassigned_guests", []),
                "changed_assignments": event.get("changed_assignments", []),
                "validation": validation,
            },
            assignments=event.get("assignments") or [],
            actor=actor,
            expected_version=event.get("expected_version"),
        )
        return {**event, "plan_id": saved["plan_id"], "plan_version": saved.get("plan_version")}

    if step == "GenerateReport":
        report = build_all_reports(db)
        return {**event, "report_summary": report["summary"], "step_status": "GenerateReport:OK"}

    if step == "NotifyAdmin":
        is_failure = bool(event.get("error")) or event.get("feasible") is False
        notif = notify_admin(
            db,
            event_type="STEP_FUNCTION_FAILED" if is_failure else "STEP_FUNCTION_SUCCEEDED",
            title="Seating Workflow Failed" if is_failure else "Seating Workflow Completed",
            message=(
                "Workflow stopped before saving because constraints could not be satisfied."
                if is_failure
                else f"Plan {event.get('plan_id', '')} validated and persisted."
            ),
            severity="error" if is_failure else "success",
        )
        return {**event, "notification_id": notif.get("notification_id")}

    raise ValueError(f"Unsupported Step Functions step: '{step}'")
