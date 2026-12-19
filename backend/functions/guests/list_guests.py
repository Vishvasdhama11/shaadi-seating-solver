"""Lambda handler: list_guests (GET /guests and GET /guests/{id})."""

from typing import Any, Dict

from backend.shared.errors import NotFoundError, success_response
from backend.shared.handler_utils import get_origin, handle_lambda


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    def _run(evt, db, user):
        origin = get_origin(evt)
        path_params = evt.get("pathParameters") or {}
        guest_id = path_params.get("id")
        if guest_id:
            guest = db.get_guest(guest_id)
            if not guest:
                raise NotFoundError(f"Guest '{guest_id}' not found.")
            return success_response(guest, origin=origin)

        params = evt.get("queryStringParameters") or {}
        family_id = params.get("family_id")
        rsvp_status = params.get("rsvp_status")
        search = (params.get("search") or "").strip().lower()

        guests = db.list_guests(family_id=family_id, rsvp_status=rsvp_status)
        if search:
            clean_search = search.lstrip("#").strip()
            token_gid = ""
            if search.startswith("sss2."):
                parts = search.split(".")
                if len(parts) >= 2:
                    token_gid = parts[1]
            guests = [
                g
                for g in guests
                if (token_gid and str(g.get("guest_id", "")).lower() == token_gid)
                or clean_search in str(g.get("full_name", "")).lower()
                or clean_search in str(g.get("guest_id", "")).lower()
                or clean_search in str(g.get("qr_pass_id", "")).lower()
                or clean_search in str(g.get("family_id", "")).lower()
                or clean_search in str(g.get("relationship", "")).lower()
                or clean_search in str(g.get("phone", "")).lower()
                or clean_search in str(g.get("email", "")).lower()
            ]
        guests.sort(key=lambda g: str(g.get("full_name", "")))
        return success_response({"guests": guests, "count": len(guests)}, origin=origin)

    return handle_lambda(event, context, _run, required_roles=["admin", "staff"])
