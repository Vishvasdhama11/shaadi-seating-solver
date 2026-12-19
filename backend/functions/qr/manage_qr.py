"""Lambda handler: manage_qr (GET /qr/pass, POST /qr/verify) with zero PII in QR tokens."""

import re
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
from backend.shared.tokens import generate_qr_token, qr_svg_data_uri, verify_qr_token
from backend.shared.validators import get_section_name, is_child_guest, is_grandparent_guest, sanitize_text


def _format_pass(db, guest: Dict[str, Any], table: Dict[str, Any], family: Dict[str, Any], settings: Dict[str, Any]) -> Dict[str, Any]:
    tid = guest.get("assigned_table_id")
    token = generate_qr_token(
        event_id=db.event_id,
        guest_id=guest["guest_id"],
        family_id=guest.get("family_id", "FAM-GENERAL"),
        pass_id=guest.get("qr_pass_id"),
    )
    return {
        "pass_id": guest.get("qr_pass_id"),
        "qr_token": token,
        "qr_svg_data_uri": qr_svg_data_uri(token),
        "guest_id": guest["guest_id"],
        "full_name": guest.get("full_name"),
        "family_id": guest.get("family_id"),
        "family_name": family.get("family_name") or guest.get("family_id"),
        "guest_type": "child" if is_child_guest(guest) else "adult",
        "rsvp_status": guest.get("rsvp_status"),
        "checkin_status": guest.get("checkin_status", "not_arrived"),
        "checked_in_at": guest.get("checked_in_at"),
        "table_id": tid,
        "table_number": table.get("table_number"),
        "table_name": table.get("table_name") or ("Unassigned" if not tid else tid),
        "seat_number": guest.get("assigned_seat_number"),
        "section_name": get_section_name(table.get("location")) if tid else "Assignment Pending",
        "temperature_zone": table.get("temperature_zone"),
        "wheelchair_accessible": bool(table.get("wheelchair_accessible")),
        "is_grandparent": is_grandparent_guest(guest),
        "wheelchair_required": bool(guest.get("wheelchair_required")),
        "dietary_preferences": guest.get("dietary_preferences"),
        "event_name": settings.get("event_name"),
        "event_date": settings.get("event_date"),
        "venue_name": settings.get("venue_name"),
        "guest_phone": guest.get("phone") or family.get("phone") or "",
    }


def _resolve_guest_from_token_or_pass_id(db, raw_token: str) -> Dict[str, Any]:
    cleaned = (raw_token or "").strip()
    if not cleaned:
        raise ValidationError("QR token or Pass ID is required.")

    # Extract embedded SSS2/SSS1 token if user pasted multi-line WhatsApp share text
    if not (cleaned.startswith("SSS1.") or cleaned.startswith("SSS2.")):
        embedded = re.search(r"\b(SSS[12]\.[A-Za-z0-9_+=/.-]+)", cleaned)
        if embedded:
            cleaned = embedded.group(1).strip()

    if cleaned.startswith("SSS1.") or cleaned.startswith("SSS2."):
        claims = verify_qr_token(cleaned, expected_event_id=db.event_id)
        gid = claims.get("gid")
        guest = db.get_guest(gid)
        if not guest:
            raise NotFoundError("QR pass refers to a guest record that no longer exists.")
        return guest

    normalized = re.sub(r"^(?:PASS\s*ID|PASS|TOKEN)\s*:?\s*", "", cleaned, flags=re.IGNORECASE)
    normalized = normalized.lstrip("#").strip().upper()
    if not re.fullmatch(r"[A-Z0-9_-]{4,64}", normalized):
        raise ValidationError("Invalid QR pass token or Pass ID format.")

    for candidate in db.list_guests():
        pass_id = str(candidate.get("qr_pass_id") or "").strip().upper()
        guest_id = str(candidate.get("guest_id") or "").strip().upper()
        if (pass_id and pass_id == normalized) or (guest_id and guest_id == normalized):
            return candidate

    raise NotFoundError(f"No pass found matching '{cleaned}'.")


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    method = str(event.get("httpMethod", "GET")).upper()
    path = str(event.get("path", ""))

    def _run(evt, db, user):
        origin = get_origin(evt)
        settings = db.get_settings()
        tables_map = {t["table_id"]: t for t in db.list_tables()}
        families_map = {f["family_id"]: f for f in db.list_families()}

        if method == "GET" and path.endswith("/pass"):
            qs = evt.get("queryStringParameters") or {}
            guest_id = sanitize_text(qs.get("guest_id", ""), max_len=64)
            family_id = sanitize_text(qs.get("family_id", ""), max_len=64)
            if guest_id:
                guest = db.get_guest(guest_id)
                if not guest:
                    raise NotFoundError(f"Guest '{guest_id}' not found.")
                t = tables_map.get(guest.get("assigned_table_id") or "", {})
                fam = families_map.get(guest.get("family_id") or "", {})
                return success_response(_format_pass(db, guest, t, fam, settings), origin=origin)

            if family_id:
                members = db.list_guests(family_id=family_id)
                if not members:
                    raise NotFoundError(f"No guests found for family '{family_id}'.")
                passes: List[Dict[str, Any]] = []
                for g in members:
                    t = tables_map.get(g.get("assigned_table_id") or "", {})
                    fam = families_map.get(g.get("family_id") or "", {})
                    passes.append(_format_pass(db, g, t, fam, settings))
                return success_response({"family_id": family_id, "passes": passes}, origin=origin)

            raise ValidationError("Provide guest_id or family_id query parameter.")

        # POST /qr/verify
        payload = parse_json_body(evt)
        token = str(payload.get("token", "")).strip()
        auto_checkin = bool(payload.get("auto_checkin", False))

        guest = _resolve_guest_from_token_or_pass_id(db, token)
        gid = guest["guest_id"]

        if guest.get("rsvp_status") == "cancelled":
            raise ConflictError(
                f"Invitation for '{guest.get('full_name')}' was marked Declined/Cancelled.",
                details={"rsvp_status": "cancelled"},
            )

        t = tables_map.get(guest.get("assigned_table_id") or "", {})
        fam = families_map.get(guest.get("family_id") or "", {})
        actor = user.email if user else "staff"

        if auto_checkin:
            if guest.get("checkin_status") == "checked_in":
                raise ConflictError(
                    f"Duplicate QR scan blocked: '{guest.get('full_name')}' is already checked in.",
                    details={
                        "already_checked_in": True,
                        "pass": _format_pass(db, guest, t, fam, settings),
                    },
                )
            now = utc_now_iso()
            guest = db.update_guest(
                gid,
                {
                    "checkin_status": "checked_in",
                    "checked_in_at": now,
                    "checked_in_by": actor,
                    "rsvp_status": "confirmed" if guest.get("rsvp_status") == "pending" else guest.get("rsvp_status"),
                },
            )
            db.add_checkin_event(
                {
                    "guest_id": gid,
                    "full_name": guest.get("full_name"),
                    "family_id": guest.get("family_id"),
                    "action": "qr_checked_in",
                    "table_id": guest.get("assigned_table_id"),
                    "seat_number": guest.get("assigned_seat_number"),
                    "actor": actor,
                }
            )
            db.add_audit_log(actor, "QR_CHECKIN", {"guest_id": gid, "table_id": guest.get("assigned_table_id")})

        pass_info = _format_pass(db, guest, t, fam, settings)
        return success_response(
            {"verified": True, "checked_in_now": auto_checkin, "pass": pass_info},
            message=(
                f"QR verified & checked in: {guest.get('full_name')} -> Table {pass_info.get('table_number') or 'Pending'}"
                if auto_checkin
                else f"QR pass verified for {guest.get('full_name')}."
            ),
            origin=origin,
        )

    return handle_lambda(event, context, _run, required_roles=["admin", "staff"])
