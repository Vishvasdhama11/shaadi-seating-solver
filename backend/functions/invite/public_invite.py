"""Lambda handler: public_invite (GET /public/invite, POST /public/invite/rsvp) scoped strictly by opaque family rsvp_token."""

import uuid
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
from backend.shared.tokens import generate_qr_token, qr_svg_data_uri, verify_qr_token
from backend.shared.validators import (
    coerce_bool,
    detect_duplicate_guest,
    get_section_name,
    is_child_guest,
    is_grandparent_guest,
    sanitize_text,
    validate_guest_payload,
)
from backend.shared.workflow import run_seating_workflow


def _sanitize_member_for_invite(
    db, g: Dict[str, Any], tables_map: Dict[str, Dict[str, Any]], settings: Dict[str, Any], family: Dict[str, Any]
) -> Dict[str, Any]:
    tid = g.get("assigned_table_id")
    t = tables_map.get(tid, {}) if tid else {}
    is_confirmed = g.get("rsvp_status") == "confirmed"
    qr_token = (
        generate_qr_token(
            event_id=db.event_id,
            guest_id=g["guest_id"],
            family_id=family["family_id"],
            pass_id=g.get("qr_pass_id"),
        )
        if is_confirmed
        else None
    )
    return {
        "guest_id": g["guest_id"],
        "full_name": g.get("full_name"),
        "age": g.get("age"),
        "guest_type": "child" if is_child_guest(g) else "adult",
        "relationship": g.get("relationship"),
        "rsvp_status": g.get("rsvp_status"),
        "checkin_status": g.get("checkin_status", "not_arrived"),
        "dietary_preferences": g.get("dietary_preferences", "vegetarian"),
        "wheelchair_required": bool(g.get("wheelchair_required")),
        "warm_seating_preference": bool(g.get("warm_seating_preference")),
        "table_number": t.get("table_number") if tid else None,
        "table_name": t.get("table_name") if tid else None,
        "seat_number": g.get("assigned_seat_number") if tid else None,
        "section_name": get_section_name(t.get("location")) if tid else "Assigned upon confirmation",
        "qr_token": qr_token,
        "qr_svg_data_uri": qr_svg_data_uri(qr_token) if qr_token else None,
        "event_name": settings.get("event_name"),
        "event_date": settings.get("event_date"),
        "venue_name": settings.get("venue_name"),
    }


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    method = str(event.get("httpMethod", "GET")).upper()
    path = str(event.get("path", "")).rstrip("/")

    def _run(evt, db, user):
        origin = get_origin(evt)
        settings = db.get_settings()
        tables_map = {t["table_id"]: t for t in db.list_tables()}

        if method == "GET" and path.endswith("/public/pass"):
            qs = evt.get("queryStringParameters") or {}
            token = str(qs.get("token", "")).strip()
            claims = verify_qr_token(token, expected_event_id=db.event_id)
            gid = claims.get("gid")
            guest = db.get_guest(gid)
            if not guest:
                raise NotFoundError("This QR seat pass is no longer active.")
            tid = guest.get("assigned_table_id")
            t = tables_map.get(tid, {}) if tid else {}
            families_map = {f["family_id"]: f for f in db.list_families()}
            fam = families_map.get(guest.get("family_id") or "", {})
            signed_token = generate_qr_token(
                event_id=db.event_id,
                guest_id=guest["guest_id"],
                family_id=guest.get("family_id", "FAM-GENERAL"),
                pass_id=guest.get("qr_pass_id"),
            )
            return success_response(
                {
                    "pass_id": guest.get("qr_pass_id"),
                    "qr_token": signed_token,
                    "qr_svg_data_uri": qr_svg_data_uri(signed_token),
                    "guest_id": guest["guest_id"],
                    "full_name": guest.get("full_name"),
                    "family_id": guest.get("family_id"),
                    "family_name": fam.get("family_name") or guest.get("family_id"),
                    "guest_type": "child" if is_child_guest(guest) else "adult",
                    "rsvp_status": guest.get("rsvp_status"),
                    "checkin_status": guest.get("checkin_status", "not_arrived"),
                    "checked_in_at": guest.get("checked_in_at"),
                    "table_id": tid,
                    "table_number": t.get("table_number") if tid else None,
                    "table_name": t.get("table_name") if tid else "Unassigned",
                    "seat_number": guest.get("assigned_seat_number") if tid else None,
                    "section_name": get_section_name(t.get("location")) if tid else "Assignment Pending",
                    "temperature_zone": t.get("temperature_zone") if tid else None,
                    "wheelchair_accessible": bool(t.get("wheelchair_accessible")) if tid else False,
                    "is_grandparent": is_grandparent_guest(guest),
                    "wheelchair_required": bool(guest.get("wheelchair_required")),
                    "dietary_preferences": guest.get("dietary_preferences", "vegetarian"),
                    "event_name": settings.get("event_name"),
                    "event_date": settings.get("event_date"),
                    "venue_name": settings.get("venue_name"),
                    "guest_phone": "",
                },
                origin=origin,
            )

        if method == "GET":
            qs = evt.get("queryStringParameters") or {}
            token = sanitize_text(qs.get("token", ""), max_len=128)
            if not token:
                raise ValidationError("Invitation token is required.")
            family = db.get_family_by_token(token)
            if not family:
                raise NotFoundError("Invitation link is invalid or expired.")

            members = db.list_guests(family_id=family["family_id"])
            adults = [m for m in members if not is_child_guest(m)]
            children = [m for m in members if is_child_guest(m)]

            return success_response(
                {
                    "event": {
                        "event_name": settings.get("event_name"),
                        "event_date": settings.get("event_date"),
                        "venue_name": settings.get("venue_name"),
                    },
                    "family": {
                        "family_id": family["family_id"],
                        "family_name": family.get("family_name"),
                        "side": family.get("side", "both"),
                        "expected_adults": family.get("expected_adults", len([a for a in adults if a.get("rsvp_status") == "confirmed"])),
                        "expected_children": family.get("expected_children", len([c for c in children if c.get("rsvp_status") == "confirmed"])),
                        "rsvp_token": family["rsvp_token"],
                    },
                    "members": [
                        _sanitize_member_for_invite(db, m, tables_map, settings, family)
                        for m in members
                    ],
                },
                origin=origin,
            )

        # POST /public/invite/rsvp
        payload = parse_json_body(evt)
        token = sanitize_text(payload.get("token", ""), max_len=128)
        if not token:
            raise ValidationError("Invitation token is required.")
        family = db.get_family_by_token(token)
        if not family:
            raise NotFoundError("Invitation link is invalid or expired.")

        fid = family["family_id"]
        family_members = db.list_guests(family_id=fid)
        member_by_id = {m["guest_id"]: m for m in family_members}
        all_guests = db.list_guests()

        # 1. Update family-level adult/children expectation if provided
        fam_updates: Dict[str, Any] = {"family_name": family.get("family_name", fid)}
        for count_key in ("expected_adults", "expected_children"):
            if count_key in payload and payload[count_key] is not None:
                try:
                    val = int(payload[count_key])
                except (TypeError, ValueError) as exc:
                    raise ValidationError(f"{count_key} must be an integer.") from exc
                if val < 0 or val > 30:
                    raise ValidationError(f"{count_key} must be between 0 and 30.")
                fam_updates[count_key] = val
        if "invite_notes" in payload:
            fam_updates["invite_notes"] = sanitize_text(payload["invite_notes"], max_len=300)

        # 2. Apply overall family decision if requested (confirm_all / decline_all)
        overall_status = str(payload.get("overall_status", "")).strip().lower()
        if overall_status == "declined":
            overall_status = "cancelled"
        if overall_status in {"confirmed", "cancelled"}:
            for m in family_members:
                upd = {"rsvp_status": overall_status}
                if overall_status == "cancelled":
                    upd["assigned_table_id"] = None
                    upd["assigned_seat_number"] = None
                db.update_guest(m["guest_id"], upd)

        # 3. Apply per-member RSVP updates
        member_updates = payload.get("member_updates") or []
        if not isinstance(member_updates, list):
            raise ValidationError("member_updates must be a list.")
        for item in member_updates:
            gid = sanitize_text(item.get("guest_id", ""), max_len=64)
            if gid not in member_by_id:
                raise ValidationError(f"Guest '{gid}' does not belong to this invitation.")
            upd: Dict[str, Any] = {}
            if "rsvp_status" in item:
                st = str(item["rsvp_status"]).strip().lower()
                if st == "declined":
                    st = "cancelled"
                if st not in {"confirmed", "pending", "cancelled"}:
                    raise ValidationError("Invalid rsvp_status.")
                upd["rsvp_status"] = st
                if st == "cancelled":
                    upd["assigned_table_id"] = None
                    upd["assigned_seat_number"] = None
            if "dietary_preferences" in item:
                upd["dietary_preferences"] = sanitize_text(item["dietary_preferences"], max_len=60).lower()
            for bf in ("wheelchair_required", "warm_seating_preference"):
                if bf in item:
                    upd[bf] = coerce_bool(item[bf], default=False)
            if upd:
                db.update_guest(gid, upd)

        # 4. Add extra adults/children from invitation form (duplicate-safe!)
        new_members = payload.get("new_members") or []
        if not isinstance(new_members, list) or len(new_members) > 5:
            raise ValidationError("You can add up to 5 additional family members per RSVP submission.")
        if overall_status == "cancelled" and new_members:
            raise ValidationError("Cannot add new attending family members while declining the invitation.")
        added: List[Dict[str, Any]] = []
        for nm in new_members:
            cleaned = validate_guest_payload(
                {
                    "full_name": nm.get("full_name"),
                    "age": nm.get("age", 8 if nm.get("guest_type") == "child" else 30),
                    "guest_type": nm.get("guest_type", "adult"),
                    "family_id": fid,
                    "relationship": nm.get("relationship", "family"),
                    "rsvp_status": "confirmed",
                    "dietary_preferences": nm.get("dietary_preferences", "vegetarian"),
                    "wheelchair_required": bool(nm.get("wheelchair_required", False)),
                    "is_extra_guest": True,
                },
                is_update=False,
            )
            dup = detect_duplicate_guest(cleaned, all_guests)
            if dup:
                raise ConflictError(
                    f"Duplicate registration prevented: '{cleaned['full_name']}' is already on the invitation list."
                )
            cleaned["guest_id"] = f"GST-{uuid.uuid4().hex[:6].upper()}"
            cleaned["is_extra_guest"] = True
            created = db.create_guest(cleaned)
            all_guests.append(created)
            added.append(created)

        db.save_family({**family, **fam_updates})

        # Trigger seating recalculation safely (preserves previous valid plan if infeasible)
        replan_warning = None
        try:
            replan = run_seating_workflow(
                db=db,
                actor=f"guest_invite:{fid}",
                trigger=f"rsvp_update:{fid}",
                save_plan=True,
            )
            if not replan.get("feasible"):
                replan_warning = (
                    "Your RSVP was saved, and the wedding coordinator has been alerted to allocate additional seating."
                )
        except Exception:
            replan_warning = "Your RSVP was saved. Seating assignment is being finalized by the coordinator."

        notify_admin(
            db,
            event_type="GUEST_PORTAL_RSVP",
            title="Family RSVP Updated",
            message=f"{family.get('family_name')} updated their digital RSVP ({len(added)} new member(s) added).",
            severity="info",
        )
        db.add_audit_log(f"invite:{fid}", "PUBLIC_INVITE_RSVP", {"family_id": fid, "added": len(added)})

        refreshed_members = db.list_guests(family_id=fid)
        refreshed_family = db.get_family(fid) or family
        sanitized_family = {
            "family_id": refreshed_family["family_id"],
            "family_name": refreshed_family.get("family_name"),
            "side": refreshed_family.get("side", "both"),
            "expected_adults": refreshed_family.get("expected_adults"),
            "expected_children": refreshed_family.get("expected_children"),
            "rsvp_token": refreshed_family.get("rsvp_token"),
        }
        return success_response(
            {
                "family": sanitized_family,
                "members": [
                    _sanitize_member_for_invite(db, m, tables_map, settings, refreshed_family)
                    for m in refreshed_members
                ],
                "added_count": len(added),
                "replan_warning": replan_warning,
            },
            message="Thank you! Your RSVP and seat pass have been updated.",
            origin=origin,
        )

    return handle_lambda(event, context, _run, require_auth=False)
