"""Lambda handler: create_family (GET /families, POST /families, PUT /families/{id})."""

from typing import Any, Dict

from backend.shared.errors import NotFoundError, ValidationError, parse_json_body, success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.validators import validate_family_payload


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    method = str(event.get("httpMethod", "GET")).upper()
    roles = ["admin", "staff"] if method == "GET" else ["admin"]

    def _run(evt, db, user):
        origin = get_origin(evt)
        path_params = evt.get("pathParameters") or {}
        family_id = path_params.get("id")

        if method == "GET":
            families = db.list_families()
            guests = db.list_guests()
            by_fam: Dict[str, list] = {}
            for g in guests:
                fid = g.get("family_id") or "FAM-GENERAL"
                by_fam.setdefault(fid, []).append(g)

            enriched = []
            seen = set()
            for f in families:
                fid = f["family_id"]
                seen.add(fid)
                members = by_fam.get(fid, [])
                enriched.append({**f, "member_count": len(members), "members": members})

            # Include auto-discovered families from imported guests
            for fid, members in sorted(by_fam.items()):
                if fid not in seen:
                    enriched.append(
                        {
                            "family_id": fid,
                            "family_name": fid.replace("FAM-", "").replace("-", " ").title() + " Family",
                            "side": "both",
                            "keep_together": True,
                            "preferred_zone": "any",
                            "allow_split_exception": False,
                            "member_count": len(members),
                            "members": members,
                        }
                    )

            is_admin = bool(user and user.role == "admin")
            sanitized_enriched = []
            for f in enriched:
                if is_admin:
                    sanitized_enriched.append(f)
                else:
                    clean_f = {k: v for k, v in f.items() if k not in {"rsvp_token", "admin_notes"}}
                    sanitized_enriched.append(clean_f)

            if family_id:
                match = next((f for f in sanitized_enriched if f["family_id"] == family_id), None)
                if not match:
                    raise NotFoundError(f"Family '{family_id}' not found.")
                return success_response(match, origin=origin)

            return success_response({"families": sanitized_enriched, "count": len(sanitized_enriched)}, origin=origin)

        payload = parse_json_body(evt)
        cleaned = validate_family_payload(payload)
        if family_id:
            cleaned["family_id"] = family_id

        saved = db.save_family(cleaned, is_new=(method == "POST" and not family_id))
        member_ids = cleaned.get("member_ids")
        if isinstance(member_ids, list):
            for gid in member_ids:
                if db.get_guest(gid):
                    db.update_guest(gid, {"family_id": saved["family_id"]})

        actor = user.email if user else "admin"
        db.add_audit_log(actor, f"{method}_FAMILY", {"family_id": saved["family_id"]})
        status = 201 if method == "POST" else 200
        return success_response(saved, status_code=status, message="Family saved.", origin=origin)

    return handle_lambda(event, context, _run, required_roles=roles)
