"""Lambda handler: update_table (PUT /tables/{id})."""

from typing import Any, Dict

from backend.shared.errors import ConflictError, NotFoundError, ValidationError, parse_json_body, success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.validators import validate_table_payload


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    def _run(evt, db, user):
        origin = get_origin(evt)
        path_params = evt.get("pathParameters") or {}
        table_id = path_params.get("id")
        if not table_id:
            raise ValidationError("Table ID path parameter is required.")

        existing = db.get_table(table_id)
        if not existing:
            raise NotFoundError(f"Table '{table_id}' not found.")

        payload = parse_json_body(evt)
        cleaned = validate_table_payload(payload, is_update=True)

        # Prevent shrinking capacity below currently seated guests
        if "capacity" in cleaned:
            seated = db.list_guests(table_id=table_id)
            if cleaned["capacity"] < len(seated):
                raise ConflictError(
                    f"Cannot reduce capacity to {cleaned['capacity']} because {len(seated)} guests are seated here."
                )

        updated = db.update_table(table_id, cleaned)
        actor = user.email if user else "admin"
        db.add_audit_log(actor, "UPDATE_TABLE", {"table_id": table_id, "fields": list(cleaned.keys())})
        return success_response(updated, message="Table updated.", origin=origin)

    return handle_lambda(event, context, _run, required_roles=["admin"])
