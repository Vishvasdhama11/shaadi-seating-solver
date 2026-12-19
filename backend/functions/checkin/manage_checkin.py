"""Lambda handler: manage_checkin (POST /checkin, POST /checkin/walkin, POST /checkin/approve-override, GET /checkin/events)."""

import uuid
from typing import Any, Dict, List

from backend.shared.database import utc_now_iso
from backend.shared.errors import (
    ConflictError,
    NotFoundError,
    ValidationError,
    parse_json_body,
    success_response,
)
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.notifications import notify_admin
from backend.shared.optimizer import find_best_seats_for_walkins, validate_seating_plan
from backend.shared.tokens import generate_qr_token, qr_svg_data_uri
from backend.shared.validators import (
    detect_duplicate_guest,
    get_section_name,
    is_child_guest,
    is_grandparent_guest,
    sanitize_text,
    validate_guest_payload,
)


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
                "section_name": get_section_name(t.get("location")),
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


def _build_guest_pass_summary(db, guest: Dict[str, Any], tables_map: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    tid = guest.get("assigned_table_id")
    t = tables_map.get(tid, {}) if tid else {}
    token = generate_qr_token(
        event_id=db.event_id,
        guest_id=guest["guest_id"],
        family_id=guest.get("family_id", "FAM-GENERAL"),
        pass_id=guest.get("qr_pass_id"),
    )
    return {
        "guest_id": guest["guest_id"],
        "full_name": guest.get("full_name"),
        "family_id": guest.get("family_id"),
        "guest_type": "child" if is_child_guest(guest) else "adult",
        "checkin_status": guest.get("checkin_status", "not_arrived"),
        "checked_in_at": guest.get("checked_in_at"),
        "table_id": tid,
        "table_number": t.get("table_number"),
        "table_name": t.get("table_name"),
        "section_name": get_section_name(t.get("location")) if tid else "Pending",
        "seat_number": guest.get("assigned_seat_number"),
        "guest_phone": guest.get("phone") or "",
        "qr_token": token,
        "qr_svg_data_uri": qr_svg_data_uri(token),
    }


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    method = str(event.get("httpMethod", "POST")).upper()
    path = str(event.get("path", ""))

    # Admin approval for capacity overrides is strictly admin-only; check-in & walk-in allow admin + staff
    if path.endswith("/approve-override"):
        roles = ["admin"]
    else:
        roles = ["admin", "staff"]

    def _run(evt, db, user):
        origin = get_origin(evt)
        actor = user.email if user else "staff"

        if method == "GET" and path.endswith("/events"):
            events = db.list_checkin_events(limit=50)
            cap_requests = db.list_capacity_requests(limit=30)
            return success_response(
                {"events": events, "capacity_requests": cap_requests},
                origin=origin,
            )

        payload = parse_json_body(evt)

        # ------------------------------------------------------------------
        # 1. Admin Capacity Override Approval (POST /checkin/approve-override)
        # ------------------------------------------------------------------
        if path.endswith("/approve-override"):
            req_id = sanitize_text(payload.get("request_id", ""), max_len=64)
            decision = str(payload.get("decision", "")).strip().lower()
            if not req_id:
                raise ValidationError("request_id is required.")
            if decision not in {"approve_expand_table", "approve_new_table", "reclaim_no_shows", "reject"}:
                raise ValidationError(
                    "decision must be approve_expand_table, approve_new_table, reclaim_no_shows, or reject."
                )

            cap_req = db.get_capacity_request(req_id)
            if not cap_req:
                raise NotFoundError(f"Capacity request '{req_id}' not found.")
            if cap_req.get("status") != "pending_admin_approval":
                raise ConflictError(f"Capacity request '{req_id}' is already {cap_req.get('status')}.")

            if decision == "reject":
                updated_req = db.update_capacity_request(
                    req_id, {"status": "rejected", "reviewed_by": actor, "reviewed_at": utc_now_iso()}
                )
                db.add_audit_log(actor, "REJECT_CAPACITY_OVERRIDE", {"request_id": req_id})
                return success_response({"request": updated_req}, message="Capacity request rejected.", origin=origin)

            incoming_specs = cap_req.get("pending_guests") or []
            if not incoming_specs:
                raise ValidationError("Capacity request contains no pending walk-in guests.")

            tables = db.list_tables()
            table_map = {t["table_id"]: t for t in tables}
            guests = db.list_guests()
            families = db.list_families()
            settings = db.get_settings()
            current_plan = db.get_current_seating_plan()
            base_assignments = list((current_plan or {}).get("assignments", []))

            if decision == "approve_expand_table":
                target_tid = sanitize_text(payload.get("table_id", ""), max_len=64)
                if not target_tid or target_tid not in table_map:
                    raise ValidationError("Valid table_id is required to expand table capacity.")
                target_t = table_map[target_tid]
                new_cap = int(target_t.get("capacity", 0)) + len(incoming_specs)
                if new_cap > 30:
                    raise ValidationError("Expanded table capacity cannot exceed 30 seats.")
                db.update_table(target_tid, {"capacity": new_cap})
                tables = db.list_tables()

            elif decision == "approve_new_table":
                cap_needed = max(6, len(incoming_specs) + 2)
                needs_warm = any(is_grandparent_guest(g) for g in incoming_specs)
                needs_wc = any(g.get("wheelchair_required") for g in incoming_specs)
                new_tbl = db.create_table(
                    {
                        "table_name": sanitize_text(payload.get("table_name", "") or "Overflow VIP Table", max_len=60),
                        "capacity": min(20, cap_needed),
                        "location": "stage_front" if needs_warm else "main_hall",
                        "temperature_zone": "warm" if needs_warm else "moderate",
                        "wheelchair_accessible": True if needs_wc else True,
                        "is_available": True,
                    }
                )
                tables = db.list_tables()

            elif decision == "reclaim_no_shows":
                reclaimed_ids = [
                    g["guest_id"]
                    for g in guests
                    if g.get("checkin_status") == "no_show" and g.get("assigned_table_id")
                ]
                if not reclaimed_ids:
                    raise ConflictError("No seated no-show guests available to reclaim.")
                to_reclaim = set(reclaimed_ids[: len(incoming_specs)])
                base_assignments = [a for a in base_assignments if a["guest_id"] not in to_reclaim]
                for rgid in to_reclaim:
                    db.update_guest(rgid, {"assigned_table_id": None, "assigned_seat_number": None})
                guests = db.list_guests()

            # Now create & seat the pending walk-in guests cleanly
            created_guests: List[Dict[str, Any]] = []
            for spec in incoming_specs:
                cleaned = validate_guest_payload(spec, is_update=False)
                dup = detect_duplicate_guest(cleaned, guests)
                if dup:
                    created_guests.append(dup)
                else:
                    g = db.create_guest(
                        {
                            **cleaned,
                            "rsvp_status": "confirmed",
                            "checkin_status": "checked_in",
                            "checked_in_at": utc_now_iso(),
                            "checked_in_by": actor,
                            "is_walk_in": True,
                            "is_extra_guest": bool(spec.get("is_extra_guest", False)),
                        }
                    )
                    guests.append(g)
                    created_guests.append(g)

            placement = find_best_seats_for_walkins(
                incoming_guests=created_guests,
                existing_guests=guests,
                tables=tables,
                current_assignments=base_assignments,
                families=families,
                settings=settings,
            )
            if not placement["feasible"]:
                raise ConflictError(
                    placement.get("capacity_warning") or "Even after override, constraints prevent placement.",
                    details=placement,
                )

            new_assignments = base_assignments + placement["proposed_assignments"]
            validation = validate_seating_plan(
                new_assignments, guests, tables, settings, require_all_confirmed=False
            )
            if not validation["valid"]:
                raise ConflictError(validation["violations"][0]["message"], details={"validation": validation})

            saved_plan = db.save_valid_seating_plan(
                plan_metadata={
                    "status": "ADMIN_OVERRIDE_SEATED",
                    "trigger": f"capacity_override:{req_id}",
                    "score": (current_plan or {}).get("score"),
                    "explanations": [
                        f"Admin approved {decision} for {len(created_guests)} walk-in guest(s)."
                    ],
                    "table_occupancy": _enrich_occupancy(new_assignments, tables),
                    "unassigned_guests": (current_plan or {}).get("unassigned_guests", []),
                    "validation": validation,
                },
                assignments=new_assignments,
                actor=actor,
            )
            db.update_capacity_request(
                req_id,
                {
                    "status": "approved",
                    "decision": decision,
                    "reviewed_by": actor,
                    "reviewed_at": utc_now_iso(),
                    "seated_guests": placement["proposed_assignments"],
                },
            )
            db.add_audit_log(actor, "APPROVE_CAPACITY_OVERRIDE", {"request_id": req_id, "decision": decision})
            notify_admin(
                db,
                event_type="CAPACITY_OVERRIDE_APPROVED",
                title="Walk-In Capacity Approved",
                message=f"Seated {len(created_guests)} walk-in guest(s) via {decision}.",
                severity="success",
            )
            return success_response(
                {
                    "request_id": req_id,
                    "decision": decision,
                    "assignments": placement["proposed_assignments"],
                    "plan": saved_plan,
                },
                message="Admin override approved and seats assigned.",
                origin=origin,
            )

        # ------------------------------------------------------------------
        # 2. Walk-In / Extra Family Member Registration (POST /checkin/walkin)
        # ------------------------------------------------------------------
        if path.endswith("/walkin"):
            now = utc_now_iso()
            family_id = sanitize_text(payload.get("family_id", ""), max_len=64) or "FAM-WALKIN"
            family_name = sanitize_text(payload.get("family_name", ""), max_len=100)
            if family_id == "FAM-WALKIN" and not db.get_family("FAM-WALKIN"):
                db.save_family(
                    {
                        "family_id": "FAM-WALKIN",
                        "family_name": family_name or "Walk-In Guests",
                        "side": "both",
                        "keep_together": True,
                        "preferred_zone": "any",
                    }
                )
            elif family_name and not db.get_family(family_id):
                db.save_family(
                    {
                        "family_id": family_id,
                        "family_name": family_name,
                        "side": "both",
                        "keep_together": True,
                        "preferred_zone": "any",
                    }
                )

            existing_guests = db.list_guests()
            tables = db.list_tables()
            families = db.list_families()
            settings = db.get_settings()
            current_plan = db.get_current_seating_plan()
            base_assignments = list((current_plan or {}).get("assignments", []))

            incoming_specs: List[Dict[str, Any]] = []
            if isinstance(payload.get("guests"), list) and payload["guests"]:
                for item in payload["guests"][:15]:
                    incoming_specs.append(
                        {
                            "full_name": item.get("full_name"),
                            "age": item.get("age", 30),
                            "family_id": item.get("family_id") or family_id,
                            "relationship": item.get("relationship", "guest"),
                            "rsvp_status": "confirmed",
                            "dietary_preferences": item.get("dietary_preferences", "vegetarian"),
                            "wheelchair_required": bool(item.get("wheelchair_required", False)),
                            "is_grandparent": bool(item.get("is_grandparent", False)),
                            "is_extra_guest": bool(item.get("is_extra_guest", payload.get("is_extra_guest", False))),
                            "special_notes": sanitize_text(item.get("special_notes", "Walk-in arrival"), max_len=200),
                        }
                    )
            else:
                primary_name = sanitize_text(payload.get("full_name", ""), max_len=120)
                if len(primary_name) < 2:
                    raise ValidationError("Primary guest full_name (min 2 chars) is required.")
                try:
                    extra_adults = max(0, min(10, int(payload.get("extra_adults", 0) or 0)))
                    extra_children = max(0, min(10, int(payload.get("extra_children", 0) or 0)))
                    primary_age = int(payload.get("age", 32) or 32)
                except (TypeError, ValueError) as exc:
                    raise ValidationError("age, extra_adults, and extra_children must be integers.") from exc
                is_extra = bool(payload.get("is_extra_guest", False))

                incoming_specs.append(
                    {
                        "full_name": primary_name,
                        "age": primary_age,
                        "family_id": family_id,
                        "relationship": payload.get("relationship", "guest"),
                        "rsvp_status": "confirmed",
                        "dietary_preferences": payload.get("dietary_preferences", "vegetarian"),
                        "wheelchair_required": bool(payload.get("wheelchair_required", False)),
                        "is_grandparent": bool(payload.get("is_grandparent", False)),
                        "is_extra_guest": is_extra,
                        "special_notes": sanitize_text(payload.get("special_notes", "Walk-in guest"), max_len=200),
                    }
                )
                for idx in range(1, extra_adults + 1):
                    incoming_specs.append(
                        {
                            "full_name": f"{primary_name} - Extra Adult {idx}",
                            "age": 30,
                            "family_id": family_id,
                            "relationship": "guest",
                            "rsvp_status": "confirmed",
                            "dietary_preferences": payload.get("dietary_preferences", "vegetarian"),
                            "is_extra_guest": True,
                            "special_notes": "Extra adult family member at check-in",
                        }
                    )
                for idx in range(1, extra_children + 1):
                    incoming_specs.append(
                        {
                            "full_name": f"{primary_name} - Child {idx}",
                            "age": 7,
                            "guest_type": "child",
                            "is_child": True,
                            "family_id": family_id,
                            "relationship": "child",
                            "rsvp_status": "confirmed",
                            "dietary_preferences": payload.get("dietary_preferences", "vegetarian"),
                            "is_extra_guest": True,
                            "special_notes": "Extra child arriving with guardian at check-in",
                        }
                    )

            # Validate & check duplicates before allocating
            validated_incoming: List[Dict[str, Any]] = []
            for spec in incoming_specs:
                cleaned = validate_guest_payload(spec, is_update=False)
                dup = detect_duplicate_guest(cleaned, existing_guests + validated_incoming)
                if dup:
                    raise ConflictError(
                        f"Duplicate guest detected: '{cleaned['full_name']}' already exists ({dup.get('guest_id', 'new batch')})."
                    )
                cleaned["guest_id"] = cleaned.get("guest_id") or f"WLK-{uuid.uuid4().hex[:6].upper()}"
                cleaned["is_walk_in"] = True
                cleaned["is_extra_guest"] = bool(spec.get("is_extra_guest", False))
                cleaned["checkin_status"] = "checked_in"
                cleaned["checked_in_at"] = now
                cleaned["checked_in_by"] = actor
                validated_incoming.append(cleaned)

            # Evaluate seating feasibility WITHOUT exceeding table capacity
            placement = find_best_seats_for_walkins(
                incoming_guests=validated_incoming,
                existing_guests=existing_guests,
                tables=tables,
                current_assignments=base_assignments,
                families=families,
                settings=settings,
            )

            if not placement["feasible"]:
                cap_req = db.create_capacity_request(
                    {
                        "family_id": family_id,
                        "requested_by": actor,
                        "party_size": len(validated_incoming),
                        "capacity_warning": placement["capacity_warning"],
                        "alternative_tables": placement["alternative_tables"],
                        "pending_guests": validated_incoming,
                    }
                )
                notify_admin(
                    db,
                    event_type="CAPACITY_WARNING",
                    title="Walk-In Capacity Alert",
                    message=f"{placement['capacity_warning']} (Request {cap_req['request_id']} awaiting Admin approval).",
                    severity="warning",
                    metadata={"request_id": cap_req["request_id"], "party_size": len(validated_incoming)},
                )
                return success_response(
                    {
                        "seated": False,
                        "capacity_warning": True,
                        "message": placement["capacity_warning"],
                        "requires_admin_approval": True,
                        "request_id": cap_req["request_id"],
                        "total_free_seats": placement["total_free_seats"],
                        "alternative_tables": placement["alternative_tables"],
                        "pending_guests": validated_incoming,
                    },
                    status_code=200,
                    message="Capacity warning: Admin approval required before seating.",
                    origin=origin,
                )

            # Create guests & save validated seating plan
            created_records: List[Dict[str, Any]] = []
            for inc in validated_incoming:
                rec = db.create_guest(inc)
                created_records.append(rec)

            new_assignments = base_assignments + placement["proposed_assignments"]
            all_guests = existing_guests + created_records
            validation = validate_seating_plan(
                new_assignments, all_guests, tables, settings, require_all_confirmed=False
            )
            if not validation["valid"]:
                raise ConflictError(validation["violations"][0]["message"], details={"validation": validation})

            saved_plan = db.save_valid_seating_plan(
                plan_metadata={
                    "status": "WALKIN_SEATED",
                    "trigger": f"walkin:{family_id}",
                    "score": (current_plan or {}).get("score"),
                    "explanations": [
                        f"Checked in and seated {len(created_records)} walk-in guest(s) for {family_id}."
                    ],
                    "table_occupancy": _enrich_occupancy(new_assignments, tables),
                    "unassigned_guests": (current_plan or {}).get("unassigned_guests", []),
                    "validation": validation,
                },
                assignments=new_assignments,
                actor=actor,
            )

            tables_map = {t["table_id"]: t for t in tables}
            passes = []
            for cr in created_records:
                fresh = db.get_guest(cr["guest_id"]) or cr
                passes.append(_build_guest_pass_summary(db, fresh, tables_map))
                db.add_checkin_event(
                    {
                        "guest_id": fresh["guest_id"],
                        "full_name": fresh["full_name"],
                        "family_id": fresh["family_id"],
                        "action": "walk_in_checked_in",
                        "table_id": fresh.get("assigned_table_id"),
                        "seat_number": fresh.get("assigned_seat_number"),
                        "actor": actor,
                    }
                )

            db.add_audit_log(
                actor,
                "WALKIN_CHECKIN",
                {"family_id": family_id, "count": len(created_records)},
            )
            notify_admin(
                db,
                event_type="WALKIN_ARRIVAL",
                title="Walk-In Guest Seated",
                message=f"{created_records[0]['full_name']} (+{len(created_records)-1} extra) checked in and seated.",
                severity="info",
            )
            return success_response(
                {
                    "seated": True,
                    "capacity_warning": False,
                    "guests": created_records,
                    "assignments": placement["proposed_assignments"],
                    "passes": passes,
                    "plan": saved_plan,
                },
                status_code=201,
                message=f"Walk-in party of {len(created_records)} checked in & seated.",
                origin=origin,
            )

        # ------------------------------------------------------------------
        # 3. Standard Individual or Family Check-In / No-Show (POST /checkin)
        # ------------------------------------------------------------------
        target_status = str(payload.get("checkin_status") or "checked_in").strip().lower()
        if target_status not in {"checked_in", "no_show", "not_arrived"}:
            raise ValidationError("checkin_status must be checked_in, no_show, or not_arrived.")

        mode = str(payload.get("mode") or "guest").strip().lower()
        guest_id = sanitize_text(payload.get("guest_id", ""), max_len=64)
        family_id = sanitize_text(payload.get("family_id", ""), max_len=64)
        release_seat = bool(payload.get("release_seat", False))

        tables = db.list_tables()
        tables_map = {t["table_id"]: t for t in tables}
        now = utc_now_iso()

        if mode == "family" or (family_id and not guest_id):
            if not family_id:
                raise ValidationError("family_id is required for family check-in.")
            members = [
                g
                for g in db.list_guests(family_id=family_id)
                if g.get("rsvp_status") != "cancelled"
            ]
            if not members:
                raise NotFoundError(f"No active guests found in family '{family_id}'.")

            selected_ids = set(payload.get("guest_ids") or [])
            targets = [m for m in members if (not selected_ids or m["guest_id"] in selected_ids)]

            updated_list = []
            already_checked = []
            for m in targets:
                if target_status == "checked_in" and m.get("checkin_status") == "checked_in":
                    already_checked.append(m["guest_id"])
                    continue
                upd = {
                    "checkin_status": target_status,
                    "checked_in_at": now if target_status == "checked_in" else None,
                    "checked_in_by": actor if target_status == "checked_in" else None,
                    "rsvp_status": "confirmed" if target_status == "checked_in" else m.get("rsvp_status"),
                }
                saved_g = db.update_guest(m["guest_id"], upd)
                updated_list.append(saved_g)
                db.add_checkin_event(
                    {
                        "guest_id": saved_g["guest_id"],
                        "full_name": saved_g["full_name"],
                        "family_id": saved_g["family_id"],
                        "action": target_status,
                        "table_id": saved_g.get("assigned_table_id"),
                        "seat_number": saved_g.get("assigned_seat_number"),
                        "actor": actor,
                    }
                )

            if not updated_list and already_checked:
                raise ConflictError(
                    f"All {len(already_checked)} selected guest(s) in {family_id} are already checked in."
                )

            return success_response(
                {
                    "updated_count": len(updated_list),
                    "already_checked_in_count": len(already_checked),
                    "guests": updated_list,
                    "passes": [_build_guest_pass_summary(db, g, tables_map) for g in updated_list],
                },
                message=f"Updated {len(updated_list)} family guest(s) to '{target_status}'.",
                origin=origin,
            )

        if not guest_id:
            raise ValidationError("guest_id is required.")
        guest = db.get_guest(guest_id)
        if not guest:
            raise NotFoundError(f"Guest '{guest_id}' not found.")

        if target_status == "checked_in" and guest.get("rsvp_status") == "cancelled":
            raise ConflictError(
                f"Cannot check in '{guest.get('full_name')}' because their RSVP is marked Declined/Cancelled.",
                details={"rsvp_status": "cancelled"},
            )

        if target_status == "checked_in" and guest.get("checkin_status") == "checked_in":
            raise ConflictError(
                f"Duplicate check-in blocked: '{guest.get('full_name')}' already checked in at {guest.get('checked_in_at')}.",
                details={"already_checked_in": True, "pass": _build_guest_pass_summary(db, guest, tables_map)},
            )

        updates: Dict[str, Any] = {
            "checkin_status": target_status,
            "checked_in_at": now if target_status == "checked_in" else None,
            "checked_in_by": actor if target_status == "checked_in" else None,
        }
        if target_status == "checked_in" and guest.get("rsvp_status") == "pending":
            updates["rsvp_status"] = "confirmed"

        # If marking a no-show and staff/admin requests releasing seat for walk-ins
        if target_status == "no_show" and release_seat and guest.get("assigned_table_id"):
            current_plan = db.get_current_seating_plan()
            if current_plan:
                new_assigns = [a for a in (current_plan.get("assignments") or []) if a["guest_id"] != guest_id]
                all_guests = db.list_guests()
                settings = db.get_settings()
                val = validate_seating_plan(new_assigns, all_guests, tables, settings, require_all_confirmed=False)
                if val["valid"]:
                    db.save_valid_seating_plan(
                        plan_metadata={
                            "status": "NOSHOW_RELEASED",
                            "trigger": f"noshow_release:{guest_id}",
                            "score": current_plan.get("score"),
                            "explanations": [f"Released seat from no-show guest {guest.get('full_name')}."],
                            "table_occupancy": _enrich_occupancy(new_assigns, tables),
                            "unassigned_guests": current_plan.get("unassigned_guests", []),
                            "validation": val,
                        },
                        assignments=new_assigns,
                        actor=actor,
                    )
                    updates["assigned_table_id"] = None
                    updates["assigned_seat_number"] = None

        updated = db.update_guest(guest_id, updates)
        db.add_checkin_event(
            {
                "guest_id": guest_id,
                "full_name": updated.get("full_name"),
                "family_id": updated.get("family_id"),
                "action": target_status,
                "table_id": updated.get("assigned_table_id"),
                "seat_number": updated.get("assigned_seat_number"),
                "actor": actor,
            }
        )
        db.add_audit_log(actor, f"CHECKIN_{target_status.upper()}", {"guest_id": guest_id})

        return success_response(
            {
                "guest": updated,
                "pass": _build_guest_pass_summary(db, updated, tables_map),
            },
            message=f"{updated.get('full_name')} marked '{target_status}'.",
            origin=origin,
        )

    return handle_lambda(event, context, _run, required_roles=roles)
