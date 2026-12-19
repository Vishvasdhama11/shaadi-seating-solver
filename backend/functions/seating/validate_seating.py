"""Lambda handler: validate_seating (POST /seating/validate and POST /seating/manual-update)."""

from typing import Any, Dict, List

from backend.shared.errors import (
    ConflictError,
    NotFoundError,
    ValidationError,
    parse_json_body,
    success_response,
)
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.notifications import notify_admin
from backend.shared.optimizer import validate_seating_plan


def _enrich_occupancy(assignments: List[Dict[str, Any]], tables: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    by_table: Dict[str, List[Dict[str, Any]]] = {}
    for a in assignments:
        by_table.setdefault(a["table_id"], []).append(a)
    occ = []
    for t in tables:
        if not t.get("is_available", True):
            continue
        tid = t["table_id"]
        seated = by_table.get(tid, [])
        cap = int(t.get("capacity", 0))
        occ.append(
            {
                "table_id": tid,
                "table_number": t.get("table_number"),
                "table_name": t.get("table_name"),
                "capacity": cap,
                "occupied": len(seated),
                "empty_seats": max(0, cap - len(seated)),
                "occupancy_pct": round((len(seated) / cap) * 100, 1) if cap else 0.0,
                "temperature_zone": t.get("temperature_zone"),
                "wheelchair_accessible": bool(t.get("wheelchair_accessible")),
                "location": t.get("location"),
            }
        )
    return occ


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    def _run(evt, db, user):
        origin = get_origin(evt)
        path = str(evt.get("path", ""))
        payload = parse_json_body(evt)
        guests = db.list_guests()
        tables = db.list_tables()
        settings = db.get_settings()

        if path.endswith("/validate"):
            assignments = payload.get("assignments")
            if not isinstance(assignments, list):
                current = db.get_current_seating_plan()
                assignments = (current or {}).get("assignments", [])
            validation = validate_seating_plan(assignments, guests, tables, settings)
            return success_response(validation, origin=origin)

        # POST /seating/manual-update (supports move, unassign, and swap)
        action = str(payload.get("action") or "move").strip().lower()
        guest_id = payload.get("guest_id")
        target_table_id = payload.get("table_id")
        swap_guest_id = payload.get("swap_guest_id")
        save_changes = bool(payload.get("save_plan", True))

        if not guest_id:
            raise ValidationError("guest_id is required for manual seating update.")
        if action not in {"move", "unassign", "swap"}:
            raise ValidationError("action must be 'move', 'unassign', or 'swap'.")

        guest_map = {g["guest_id"]: g for g in guests}
        table_map = {t["table_id"]: t for t in tables}
        if guest_id not in guest_map:
            raise NotFoundError(f"Guest '{guest_id}' not found.")
        guest = guest_map[guest_id]

        current_plan = db.get_current_seating_plan()
        base_assignments = list((current_plan or {}).get("assignments", []))
        current_by_guest = {a["guest_id"]: dict(a) for a in base_assignments}

        if action == "unassign":
            new_assignments = [dict(a) for a in base_assignments if a["guest_id"] != guest_id]
            action_summary = f"Unassigned {guest.get('full_name')} from seat for manual rearrangement."
            notif_msg = action_summary
            audit_details = {"action": "unassign", "guest_id": guest_id}
        elif action == "swap":
            if not swap_guest_id or swap_guest_id not in guest_map:
                raise ValidationError("Valid swap_guest_id is required for swap action.")
            if swap_guest_id == guest_id:
                raise ValidationError("Cannot swap a guest with themselves.")
            a1 = current_by_guest.get(guest_id)
            a2 = current_by_guest.get(swap_guest_id)
            if not a2:
                raise ValidationError("Target guest for swap must currently be seated at a table.")
            g2 = guest_map[swap_guest_id]
            t2_id = a2["table_id"]
            t2 = table_map[t2_id]
            new_assignments = []
            for a in base_assignments:
                if a["guest_id"] == guest_id:
                    continue
                if a["guest_id"] == swap_guest_id:
                    if a1:
                        t1_id = a1["table_id"]
                        t1 = table_map[t1_id]
                        new_assignments.append({
                            **a,
                            "table_id": t1_id,
                            "table_number": t1.get("table_number"),
                            "table_name": t1.get("table_name"),
                            "seat_number": a1.get("seat_number"),
                            "changed": True,
                        })
                    continue
                new_assignments.append(dict(a))
            new_assignments.append(
                {
                    "guest_id": guest_id,
                    "full_name": guest.get("full_name"),
                    "family_id": guest.get("family_id"),
                    "relationship": guest.get("relationship"),
                    "wheelchair_required": bool(guest.get("wheelchair_required")),
                    "dietary_preferences": guest.get("dietary_preferences"),
                    "table_id": t2_id,
                    "table_number": t2.get("table_number"),
                    "table_name": t2.get("table_name"),
                    "seat_number": a2.get("seat_number"),
                    "changed": True,
                }
            )
            action_summary = (
                f"Swapped {guest.get('full_name')} -> {t2.get('table_name')} "
                f"and {g2.get('full_name')} -> {table_map[a1['table_id']].get('table_name') if a1 else 'Unassigned'}."
            )
            notif_msg = action_summary
            audit_details = {"action": "swap", "guest_id": guest_id, "swap_guest_id": swap_guest_id}
        else:
            if not target_table_id:
                raise ValidationError("Both guest_id and table_id are required for manual seating move.")
            if target_table_id not in table_map:
                raise NotFoundError(f"Table '{target_table_id}' not found.")

            target_table = table_map[target_table_id]
            new_assignments = []
            used_seats_at_target = set()
            for a in base_assignments:
                if a["guest_id"] == guest_id:
                    continue
                new_assignments.append(dict(a))
                if a["table_id"] == target_table_id and a.get("seat_number"):
                    used_seats_at_target.add(int(a["seat_number"]))

            requested_seat = payload.get("seat_number")
            if requested_seat is not None:
                try:
                    seat_num = int(requested_seat)
                except (TypeError, ValueError) as exc:
                    raise ValidationError("seat_number must be an integer.") from exc
                cap = int(target_table.get("capacity", 0))
                if seat_num < 1 or seat_num > cap:
                    raise ValidationError(
                        f"seat_number must be between 1 and {cap} for '{target_table.get('table_name', target_table_id)}'."
                    )
            else:
                seat_num = 1
                while seat_num in used_seats_at_target:
                    seat_num += 1

            new_assignments.append(
                {
                    "guest_id": guest_id,
                    "full_name": guest.get("full_name"),
                    "family_id": guest.get("family_id"),
                    "relationship": guest.get("relationship"),
                    "wheelchair_required": bool(guest.get("wheelchair_required")),
                    "dietary_preferences": guest.get("dietary_preferences"),
                    "table_id": target_table_id,
                    "table_number": target_table.get("table_number"),
                    "table_name": target_table.get("table_name"),
                    "seat_number": seat_num,
                    "changed": True,
                }
            )
            action_summary = f"Admin manually assigned {guest.get('full_name')} to {target_table.get('table_name')} (Seat {seat_num})."
            notif_msg = f"Assigned {guest.get('full_name')} to {target_table.get('table_name')} (Seat {seat_num})."
            audit_details = {"action": "move", "guest_id": guest_id, "table_id": target_table_id, "seat_number": seat_num}

        # Enforce all table/zone/accessibility/conflict/capacity hard rules without blocking partial manual rearrangement
        validation = validate_seating_plan(
            new_assignments,
            guests,
            tables,
            settings,
            require_all_confirmed=False,
        )
        if not validation["valid"]:
            raise ConflictError(
                validation["violations"][0]["message"],
                details={"validation": validation},
            )

        if not save_changes:
            return success_response(
                {"valid": True, "validation": validation, "assignments": new_assignments},
                message="Manual change validated (preview).",
                origin=origin,
            )

        seated_ids = {a["guest_id"] for a in new_assignments}
        unassigned_list = [
            {
                "guest_id": g["guest_id"],
                "full_name": g.get("full_name"),
                "family_id": g.get("family_id"),
                "rsvp_status": g.get("rsvp_status"),
                "reason": "manual_unassigned" if g.get("rsvp_status") == "confirmed" else f"rsvp_{g.get('rsvp_status')}",
            }
            for g in guests
            if g["guest_id"] not in seated_ids
        ]

        actor = user.email if user else "admin"
        saved_plan = db.save_valid_seating_plan(
            plan_metadata={
                "status": "MANUAL_UPDATED",
                "trigger": f"manual_{action}",
                "score": (current_plan or {}).get("score"),
                "explanations": [action_summary],
                "table_occupancy": _enrich_occupancy(new_assignments, tables),
                "unassigned_guests": unassigned_list,
                "validation": validation,
            },
            assignments=new_assignments,
            actor=actor,
            expected_version=payload.get("expected_version"),
        )
        db.add_audit_log(actor, "MANUAL_SEATING_UPDATE", audit_details)
        notify_admin(
            db,
            event_type="SEATING_MANUAL_UPDATE",
            title="Manual Seating Adjustment Saved",
            message=notif_msg,
            severity="info",
        )
        return success_response(
            {"plan": saved_plan, "validation": validation},
            message=action_summary,
            origin=origin,
        )

    return handle_lambda(event, context, _run, required_roles=["admin"])
