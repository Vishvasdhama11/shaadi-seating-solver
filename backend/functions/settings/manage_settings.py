"""Lambda handler: manage_settings (GET/PUT /settings, GET /dashboard, POST /auth/login)."""

import base64
import json
from typing import Any, Dict

from backend.shared.config import get_config
from backend.shared.errors import AuthenticationError, ValidationError, parse_json_body, success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.staff_auth import (
    confirm_forgot_password,
    create_staff_user,
    delete_staff_user,
    initiate_forgot_password,
    list_staff_users,
)
from backend.shared.validators import get_section_name, is_child_guest, is_grandparent_guest, sanitize_text


def _build_dashboard(db) -> Dict[str, Any]:
    guests = db.list_guests()
    tables = db.list_tables()
    families = db.list_families()
    settings = db.get_settings()
    current_plan = db.get_current_seating_plan()
    notifications = db.list_notifications(limit=15)
    audit_logs = db.list_audit_logs(limit=20)
    workflows = db.list_workflow_runs(limit=10)
    recent_checkins = db.list_checkin_events(limit=20)
    capacity_requests = db.list_capacity_requests(limit=20)

    total_invited = len(guests)
    confirmed = sum(1 for g in guests if g.get("rsvp_status") == "confirmed")
    pending = sum(1 for g in guests if g.get("rsvp_status") == "pending")
    cancelled = sum(1 for g in guests if g.get("rsvp_status") == "cancelled")
    actual_arrivals = sum(1 for g in guests if g.get("checkin_status") == "checked_in")
    no_shows = sum(1 for g in guests if g.get("checkin_status") == "no_show")
    awaiting_arrival = sum(
        1
        for g in guests
        if g.get("rsvp_status") == "confirmed" and g.get("checkin_status", "not_arrived") == "not_arrived"
    )
    walk_ins = sum(1 for g in guests if g.get("is_walk_in"))
    extra_guests = sum(1 for g in guests if g.get("is_extra_guest"))
    children_count = sum(1 for g in guests if is_child_guest(g) and g.get("rsvp_status") != "cancelled")
    adults_count = sum(1 for g in guests if not is_child_guest(g) and g.get("rsvp_status") != "cancelled")

    seated = sum(1 for g in guests if g.get("assigned_table_id"))
    grandparents = sum(1 for g in guests if is_grandparent_guest(g) and g.get("rsvp_status") != "cancelled")
    wheelchair_guests = sum(1 for g in guests if g.get("wheelchair_required") and g.get("rsvp_status") != "cancelled")

    avail_tables = [t for t in tables if t.get("is_available", True)]
    total_capacity = sum(int(t.get("capacity", 0)) for t in avail_tables)
    available_seats = max(0, total_capacity - seated)
    utilization_pct = round((seated / total_capacity) * 100, 1) if total_capacity > 0 else 0.0
    occupied_table_ids = {g.get("assigned_table_id") for g in guests if g.get("assigned_table_id")}
    wheelchair_seats = sum(
        int(t.get("capacity", 0)) for t in avail_tables if t.get("wheelchair_accessible")
    )
    warm_seats = sum(
        int(t.get("capacity", 0)) for t in avail_tables if t.get("temperature_zone") == "warm"
    )

    by_table_counts: Dict[str, int] = {}
    by_table_checked_in: Dict[str, int] = {}
    for g in guests:
        tid = g.get("assigned_table_id")
        if tid:
            by_table_counts[tid] = by_table_counts.get(tid, 0) + 1
            if g.get("checkin_status") == "checked_in":
                by_table_checked_in[tid] = by_table_checked_in.get(tid, 0) + 1

    table_utilization = []
    for t in avail_tables:
        tid = t["table_id"]
        cap = int(t.get("capacity", 0))
        occ = by_table_counts.get(tid, 0)
        arr = by_table_checked_in.get(tid, 0)
        table_utilization.append(
            {
                "table_id": tid,
                "table_number": t.get("table_number"),
                "table_name": t.get("table_name"),
                "section_name": get_section_name(t.get("location")),
                "temperature_zone": t.get("temperature_zone"),
                "capacity": cap,
                "occupied": occ,
                "checked_in": arr,
                "available": max(0, cap - occ),
                "utilization_pct": round((occ / cap) * 100, 1) if cap else 0.0,
            }
        )

    fam_names = {f["family_id"]: f.get("family_name", f["family_id"]) for f in families}
    fam_buckets: Dict[str, Dict[str, Any]] = {}
    for g in guests:
        fid = g.get("family_id") or "FAM-GENERAL"
        b = fam_buckets.setdefault(
            fid,
            {
                "family_id": fid,
                "family_name": fam_names.get(fid, fid),
                "invited": 0,
                "confirmed": 0,
                "declined": 0,
                "pending": 0,
                "checked_in": 0,
                "no_show": 0,
            },
        )
        b["invited"] += 1
        st = g.get("rsvp_status")
        if st == "confirmed":
            b["confirmed"] += 1
        elif st == "cancelled":
            b["declined"] += 1
        else:
            b["pending"] += 1
        cs = g.get("checkin_status")
        if cs == "checked_in":
            b["checked_in"] += 1
        elif cs == "no_show":
            b["no_show"] += 1

    family_distribution = sorted(fam_buckets.values(), key=lambda x: (-x["invited"], x["family_name"]))[:12]
    pending_cap_reqs = [r for r in capacity_requests if r.get("status") == "pending_admin_approval"]

    return {
        "event": settings,
        "stats": {
            "total_invited_guests": total_invited,
            "confirmed_guests": confirmed,
            "pending_rsvps": pending,
            "cancelled_rsvps": cancelled,
            "declined_guests": cancelled,
            "actual_arrivals": actual_arrivals,
            "checked_in_guests": actual_arrivals,
            "no_show_guests": no_shows,
            "awaiting_arrival": awaiting_arrival,
            "walk_in_guests": walk_ins,
            "extra_guests": extra_guests,
            "adults_count": adults_count,
            "children_count": children_count,
            "seated_guests": seated,
            "occupied_seats": seated,
            "total_capacity": total_capacity,
            "available_seats": available_seats,
            "capacity_utilization_pct": utilization_pct,
            "total_tables": len(tables),
            "occupied_tables": len(occupied_table_ids),
            "wheelchair_accessible_seats": wheelchair_seats,
            "warm_zone_seats": warm_seats,
            "grandparent_count": grandparents,
            "wheelchair_guest_count": wheelchair_guests,
            "family_count": len(families) or len({g.get("family_id") for g in guests if g.get("family_id")}),
            "pending_capacity_requests": len(pending_cap_reqs),
        },
        "table_utilization": table_utilization,
        "family_distribution": family_distribution,
        "recent_checkins": recent_checkins,
        "capacity_requests": capacity_requests,
        "current_plan_summary": (
            {
                "plan_id": current_plan.get("plan_id"),
                "status": current_plan.get("status"),
                "score": current_plan.get("score"),
                "created_at": current_plan.get("created_at"),
                "explanations": current_plan.get("explanations", []),
            }
            if current_plan
            else None
        ),
        "notifications": notifications,
        "audit_logs": audit_logs,
        "workflows": workflows,
    }


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    path = str(event.get("path", ""))
    method = str(event.get("httpMethod", "GET")).upper()

    # Local/Dev login endpoint (Cognito handles auth in AWS production)
    if path.endswith("/auth/login") and method == "POST":
        def _login(evt, db, user):
            cfg = get_config()
            origin = get_origin(evt)
            if not cfg.allow_dev_auth:
                raise AuthenticationError("Local login is disabled; authenticate via Amazon Cognito.")
            payload = parse_json_body(evt)
            email = sanitize_text(payload.get("email", "admin@shaadiseating.local"), max_len=120)
            role = str(payload.get("role", "admin")).strip().lower()
            if role not in {"admin", "staff"}:
                raise ValidationError("Role must be 'admin' or 'staff'.")
            name = sanitize_text(
                payload.get("name") or ("Aarav Kapoor (Admin)" if role == "admin" else "Meera Sharma (Staff)"),
                max_len=100,
            )
            session_obj = {"sub": f"local-{role}-01", "email": email, "name": name, "role": role}
            encoded = base64.urlsafe_b64encode(json.dumps(session_obj).encode("utf-8")).decode("ascii").rstrip("=")
            return success_response(
                {
                    "token": f"dev-session:{encoded}",
                    "user": session_obj,
                    "auth_mode": "local_dev",
                },
                message="Signed in successfully.",
                origin=origin,
            )

        return handle_lambda(event, context, _login, require_auth=False)

    if path.endswith("/auth/forgot-password") and method == "POST":
        def _forgot_password(evt, db, user):
            origin = get_origin(evt)
            payload = parse_json_body(evt)
            res = initiate_forgot_password(db, email=str(payload.get("email", "")))
            return success_response(
                res,
                message="If an account exists for this email, a verification code has been sent via AWS Cognito.",
                origin=origin,
            )

        return handle_lambda(event, context, _forgot_password, require_auth=False)

    if path.endswith("/auth/confirm-forgot-password") and method == "POST":
        def _confirm_forgot_password(evt, db, user):
            origin = get_origin(evt)
            payload = parse_json_body(evt)
            res = confirm_forgot_password(
                db,
                email=str(payload.get("email", "")),
                code=str(payload.get("code", "")),
                new_password=str(payload.get("new_password", "")),
            )
            return success_response(
                res,
                message="Password updated successfully in Amazon Cognito. You can sign in now.",
                origin=origin,
            )

        return handle_lambda(event, context, _confirm_forgot_password, require_auth=False)

    if path.endswith("/staff"):
        if method == "GET":
            return handle_lambda(
                event,
                context,
                lambda evt, db, user: success_response(list_staff_users(db), origin=get_origin(evt)),
                required_roles=["admin"],
            )
        if method == "POST":
            def _create_staff(evt, db, user):
                origin = get_origin(evt)
                payload = parse_json_body(evt)
                created = create_staff_user(
                    db,
                    email=str(payload.get("email", "")),
                    name=str(payload.get("name", "")),
                    password=str(payload.get("password", "")),
                    actor_email=user.email if user else "admin",
                )
                return success_response(
                    created,
                    status_code=201,
                    message=f"Staff account created for {created.get('email')}.",
                    origin=origin,
                )

            return handle_lambda(event, context, _create_staff, required_roles=["admin"])
        if method == "DELETE":
            def _delete_staff(evt, db, user):
                origin = get_origin(evt)
                qs = evt.get("queryStringParameters") or {}
                payload = parse_json_body(evt)
                identifier = (
                    qs.get("username")
                    or qs.get("email")
                    or payload.get("username")
                    or payload.get("email")
                    or ""
                )
                removed = delete_staff_user(
                    db,
                    identifier=str(identifier),
                    actor_email=user.email if user else "admin",
                )
                return success_response(
                    removed,
                    message=f"Deleted staff account {removed.get('email')}.",
                    origin=origin,
                )

            return handle_lambda(event, context, _delete_staff, required_roles=["admin"])

    if path.endswith("/dashboard"):
        return handle_lambda(
            event,
            context,
            lambda evt, db, user: success_response(_build_dashboard(db), origin=get_origin(evt)),
            required_roles=["admin", "staff"],
        )

    if method == "GET":
        return handle_lambda(
            event,
            context,
            lambda evt, db, user: success_response(
                {
                    "settings": db.get_settings(),
                    "notifications": db.list_notifications(limit=30),
                    "audit_logs": db.list_audit_logs(limit=30),
                },
                origin=get_origin(evt),
            ),
            required_roles=["admin", "staff"],
        )

    def _update(evt, db, user):
        origin = get_origin(evt)
        payload = parse_json_body(evt)
        allowed_fields = {}
        for field in ("event_name", "event_date", "venue_name"):
            if field in payload:
                allowed_fields[field] = sanitize_text(payload[field], max_len=150)
        if "conflict_pairs" in payload and isinstance(payload["conflict_pairs"], list):
            validated_pairs = []
            for pair in payload["conflict_pairs"]:
                if isinstance(pair, (list, tuple)) and len(pair) == 2:
                    a, b = sanitize_text(pair[0], max_len=64), sanitize_text(pair[1], max_len=64)
                    if not a or not b or a == b:
                        raise ValidationError("Each conflict pair must contain two distinct guest IDs.")
                    validated_pairs.append([a, b])
                elif isinstance(pair, dict):
                    a = sanitize_text(pair.get("guest_a") or pair.get("guest_1") or "", max_len=64)
                    b = sanitize_text(pair.get("guest_b") or pair.get("guest_2") or "", max_len=64)
                    if not a or not b or a == b:
                        raise ValidationError("Each conflict pair must contain two distinct guest IDs.")
                    validated_pairs.append([a, b])
                else:
                    raise ValidationError("Each conflict pair must be a 2-element array or object.")
            allowed_fields["conflict_pairs"] = validated_pairs
        if "weights" in payload and isinstance(payload["weights"], dict):
            parsed_weights = {}
            for k, v in payload["weights"].items():
                try:
                    parsed_weights[str(k)] = max(0, min(500, int(v)))
                except (TypeError, ValueError) as exc:
                    raise ValidationError(f"Weight '{k}' must be an integer.") from exc
            allowed_fields["weights"] = parsed_weights
        updated = db.update_settings(allowed_fields)
        actor = user.email if user else "admin"
        db.add_audit_log(actor, "UPDATE_SETTINGS", {"fields": list(allowed_fields.keys())})
        return success_response(updated, message="Settings updated.", origin=origin)

    return handle_lambda(event, context, _update, required_roles=["admin"])
