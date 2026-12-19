"""Lambda handler: create_guest (POST /guests, POST /guests/import, PUT /guests/bulk-update)."""

from typing import Any, Dict, List

from backend.shared.errors import ValidationError, parse_json_body, success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.notifications import notify_admin
from backend.shared.validators import (
    ensure_no_duplicate_guest,
    parse_and_validate_csv_guests,
    validate_guest_payload,
)


def _create_single_guest(db, payload: Dict[str, Any], actor: str) -> Dict[str, Any]:
    cleaned = validate_guest_payload(payload, is_update=False)
    existing = db.list_guests()
    ensure_no_duplicate_guest(cleaned, existing)
    guest = db.create_guest(cleaned)
    db.add_audit_log(actor, "CREATE_GUEST", {"guest_id": guest["guest_id"], "full_name": guest["full_name"]})
    notify_admin(
        db,
        event_type="GUEST_ADDED",
        title="New Guest Added",
        message=f"Added {guest['full_name']} ({guest['rsvp_status']}) to {guest['family_id']}.",
        severity="info",
    )
    return guest


def _bulk_import_guests(db, payload: Dict[str, Any], actor: str) -> Dict[str, Any]:
    rows: List[Dict[str, Any]] = []
    if isinstance(payload.get("guests"), list):
        rows = payload["guests"]
    elif isinstance(payload.get("csv_text"), str):
        rows = parse_and_validate_csv_guests(payload["csv_text"], max_rows=450)
    else:
        raise ValidationError("Bulk import requires 'guests' array or 'csv_text' string.")

    if len(rows) > 450:
        raise ValidationError("Bulk import cannot exceed 450 guests at once.")

    existing = db.list_guests()
    created: List[Dict[str, Any]] = []
    skipped: List[Dict[str, Any]] = []

    for idx, raw in enumerate(rows, start=1):
        try:
            cleaned = validate_guest_payload(raw, is_update=False)
            ensure_no_duplicate_guest(cleaned, existing)
            guest = db.create_guest(cleaned)
            existing.append(guest)
            created.append(guest)
        except Exception as exc:
            skipped.append({"row": idx, "full_name": raw.get("full_name"), "reason": str(exc)})

    db.add_audit_log(
        actor,
        "BULK_IMPORT_GUESTS",
        {"created_count": len(created), "skipped_count": len(skipped)},
    )
    notify_admin(
        db,
        event_type="BULK_GUEST_IMPORT",
        title="Bulk Guest Import Completed",
        message=f"Imported {len(created)} guests ({len(skipped)} skipped).",
        severity="success" if created else "warning",
    )
    return {"created_count": len(created), "skipped_count": len(skipped), "created": created, "skipped": skipped}


def _bulk_update_guests(db, payload: Dict[str, Any], actor: str) -> Dict[str, Any]:
    guest_ids = payload.get("guest_ids")
    updates_raw = payload.get("updates")
    if not isinstance(guest_ids, list) or not guest_ids:
        raise ValidationError("guest_ids must be a non-empty list.")
    if not isinstance(updates_raw, dict) or not updates_raw:
        raise ValidationError("updates must be a non-empty object.")

    cleaned_updates = validate_guest_payload(updates_raw, is_update=True)
    updated_count = 0
    failed = []
    for gid in guest_ids[:450]:
        try:
            db.update_guest(str(gid), cleaned_updates)
            updated_count += 1
        except Exception as exc:
            failed.append({"guest_id": gid, "reason": str(exc)})

    db.add_audit_log(
        actor,
        "BULK_UPDATE_GUESTS",
        {"updated_count": updated_count, "fields": list(cleaned_updates.keys())},
    )
    return {"updated_count": updated_count, "failed": failed}


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    def _run(evt, db, user):
        origin = get_origin(evt)
        path = str(evt.get("path", ""))
        method = str(evt.get("httpMethod", "POST")).upper()
        payload = parse_json_body(evt)
        actor = user.email if user else "admin"

        if path.endswith("/bulk-update") and method in {"PUT", "POST"}:
            res = _bulk_update_guests(db, payload, actor)
            return success_response(res, status_code=200, message="Bulk update completed.", origin=origin)

        if path.endswith("/import") or "csv_text" in payload or "guests" in payload:
            res = _bulk_import_guests(db, payload, actor)
            return success_response(res, status_code=201, message="Bulk import completed.", origin=origin)

        guest = _create_single_guest(db, payload, actor)
        return success_response(guest, status_code=201, message="Guest created.", origin=origin)

    return handle_lambda(event, context, _run, required_roles=["admin"])
