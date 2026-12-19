"""Lambda handler: create_table (GET /tables, POST /tables, DELETE /tables/{id})."""

from typing import Any, Dict

from backend.shared.errors import NotFoundError, ValidationError, parse_json_body, success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.validators import get_section_name, validate_table_payload


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    method = str(event.get("httpMethod", "GET")).upper()
    roles = ["admin", "staff"] if method == "GET" else ["admin"]

    def _run(evt, db, user):
        origin = get_origin(evt)
        path_params = evt.get("pathParameters") or {}
        table_id = path_params.get("id")

        if method == "GET":
            tables = db.list_tables()
            guests = db.list_guests()
            by_table: Dict[str, list] = {}
            for g in guests:
                tid = g.get("assigned_table_id")
                if tid:
                    by_table.setdefault(tid, []).append(g)

            enriched = []
            for t in tables:
                seated = by_table.get(t["table_id"], [])
                seated.sort(key=lambda g: int(g.get("assigned_seat_number") or 999))
                cap = int(t.get("capacity", 0))
                enriched.append(
                    {
                        **t,
                        "section_name": get_section_name(t.get("location")),
                        "occupied_seats": len(seated),
                        "empty_seats": max(0, cap - len(seated)),
                        "seated_guests": seated,
                    }
                )
            if table_id:
                match = next((t for t in enriched if t["table_id"] == table_id), None)
                if not match:
                    raise NotFoundError(f"Table '{table_id}' not found.")
                return success_response(match, origin=origin)
            return success_response({"tables": enriched, "count": len(enriched)}, origin=origin)

        if method == "DELETE":
            if not table_id:
                raise ValidationError("Table ID is required for deletion.")
            db.delete_table(table_id)
            actor = user.email if user else "admin"
            db.add_audit_log(actor, "DELETE_TABLE", {"table_id": table_id})
            return success_response({"deleted": True, "table_id": table_id}, message="Table deleted.", origin=origin)

        payload = parse_json_body(evt)
        cleaned = validate_table_payload(payload, is_update=False)
        table = db.create_table(cleaned)
        actor = user.email if user else "admin"
        db.add_audit_log(actor, "CREATE_TABLE", {"table_id": table["table_id"], "capacity": table["capacity"]})
        return success_response(table, status_code=201, message="Table created.", origin=origin)

    return handle_lambda(event, context, _run, required_roles=roles)
