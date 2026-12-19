"""Lambda handler: update_guest (PUT /guests/{id})."""

from typing import Any, Dict

from backend.shared.errors import NotFoundError, ValidationError, parse_json_body, success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.validators import ensure_no_duplicate_guest, validate_guest_payload


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    def _run(evt, db, user):
        origin = get_origin(evt)
        path_params = evt.get("pathParameters") or {}
        guest_id = path_params.get("id")
        if not guest_id:
            raise ValidationError("Guest ID path parameter is required.")

        existing_guest = db.get_guest(guest_id)
        if not existing_guest:
            raise NotFoundError(f"Guest '{guest_id}' not found.")

        payload = parse_json_body(evt)
        cleaned = validate_guest_payload(payload, is_update=True)
        merged_candidate = {**existing_guest, **cleaned}
        ensure_no_duplicate_guest(merged_candidate, db.list_guests(), ignore_guest_id=guest_id)

        updated = db.update_guest(guest_id, cleaned)
        actor = user.email if user else "admin"
        db.add_audit_log(actor, "UPDATE_GUEST", {"guest_id": guest_id, "fields": list(cleaned.keys())})
        return success_response(updated, message="Guest updated.", origin=origin)

    return handle_lambda(event, context, _run, required_roles=["admin"])
