"""Input sanitization, schema validation, CSV safety, and duplicate detection."""

import csv
import io
import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

from backend.shared.errors import ConflictError, ValidationError

VALID_RSVP_STATUSES = {"confirmed", "pending", "cancelled"}
VALID_CHECKIN_STATUSES = {"not_arrived", "checked_in", "no_show"}
VALID_GUEST_TYPES = {"adult", "child"}
VALID_DIETARY = {"vegetarian", "vegan", "jain", "halal", "gluten_free", "non_vegetarian", "custom"}
VALID_TEMP_ZONES = {"warm", "moderate", "cold_draft"}
VALID_TABLE_LOCATIONS = {
    "main_hall",
    "stage_front",
    "garden_patio",
    "window_side",
    "entry_alcove",
    "vip_pavilion",
}
SECTION_DISPLAY_NAMES = {
    "vip_pavilion": "VIP Mandap Pavilion",
    "stage_front": "Stage Front Lounge",
    "main_hall": "Grand Durbar Hall",
    "garden_patio": "Garden Courtyard",
    "window_side": "Palace Window Alcove",
    "entry_alcove": "Royal Entry Alcove",
}
GRANDPARENT_RELATIONSHIPS = {
    "grandparent",
    "grandfather",
    "grandmother",
    "dada",
    "dadi",
    "nana",
    "nani",
}


def sanitize_text(value: Any, max_len: int = 200) -> str:
    """Strip unsafe control characters and HTML angle brackets without double-encoding ampersands."""
    if value is None:
        return ""
    text = str(value).strip()
    text = re.sub(r"[\x00-\x1f\x7f]", "", text)
    text = re.sub(r"<[^>]*>", "", text).replace("<", "").replace(">", "")
    if len(text) > max_len:
        text = text[:max_len]
    return text


def sanitize_csv_cell(value: Any) -> str:
    """Neutralize spreadsheet formula injection prefixes (=, +, -, @, tab, CR)."""
    text = "" if value is None else str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{text}"
    return text


def parse_and_validate_csv_guests(csv_text: str, max_rows: int = 450) -> List[Dict[str, Any]]:
    """Parse and validate CSV structure before bulk guest import."""
    if not csv_text or not csv_text.strip():
        raise ValidationError("CSV content cannot be empty.")
    if len(csv_text.encode("utf-8")) > 2 * 1024 * 1024:
        raise ValidationError("CSV file exceeds the 2 MB maximum size limit.")
    reader = csv.DictReader(io.StringIO(csv_text))
    if not reader.fieldnames:
        raise ValidationError("CSV header row is missing.")
    normalized_headers = {h.strip().lower() for h in reader.fieldnames if h}
    if "full_name" not in normalized_headers:
        raise ValidationError("CSV must contain a 'full_name' column header.")
    rows = []
    for raw in reader:
        cleaned_row = {str(k).strip().lower(): v for k, v in raw.items() if k is not None}
        if any(str(v or "").strip() for v in cleaned_row.values()):
            rows.append(cleaned_row)
        if len(rows) > max_rows:
            raise ValidationError(f"Bulk import cannot exceed {max_rows} guests at once.")
    if not rows:
        raise ValidationError("CSV contains no guest rows.")
    return rows


def normalize_name(name: str) -> str:
    """Normalize name cleanly across Latin and Unicode scripts for duplicate detection."""
    import unicodedata

    normalized = unicodedata.normalize("NFKC", name).casefold()
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", "", normalized)).strip()


def coerce_bool(val: Any, default: bool = False) -> bool:
    """Coerce boolean values from JSON or CSV strings."""
    if val is None or val == "":
        return default
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return bool(val)
    text = str(val).strip().lower()
    if text in {"true", "1", "yes", "y"}:
        return True
    if text in {"false", "0", "no", "n"}:
        return False
    raise ValidationError(f"Invalid boolean value: {val}")


def get_section_name(location: Optional[str]) -> str:
    """Map internal table location code to human-friendly wedding section name."""
    key = str(location or "main_hall").strip().lower()
    return SECTION_DISPLAY_NAMES.get(key, key.replace("_", " ").title())


def is_grandparent_guest(guest: Dict[str, Any]) -> bool:
    """Determine if a guest qualifies under the grandparent warm-zone hard constraint."""
    rel = str(guest.get("relationship", "")).strip().lower()
    if rel in GRANDPARENT_RELATIONSHIPS:
        return True
    return bool(guest.get("is_grandparent", False))


def is_child_guest(guest: Dict[str, Any]) -> bool:
    """Determine if a guest is a child requiring adult/guardian co-seating."""
    if str(guest.get("guest_type", "")).strip().lower() == "child":
        return True
    if bool(guest.get("is_child", False)):
        return True
    try:
        return int(guest.get("age", 30)) < 13
    except (TypeError, ValueError):
        return False


def validate_guest_payload(payload: Dict[str, Any], is_update: bool = False) -> Dict[str, Any]:
    """Validate and sanitize guest creation or update input."""
    cleaned: Dict[str, Any] = {}

    if not is_update or "full_name" in payload:
        full_name = sanitize_text(payload.get("full_name", ""), max_len=120)
        if len(full_name) < 2:
            raise ValidationError("Guest full_name must be at least 2 characters.")
        cleaned["full_name"] = full_name

    if not is_update or "age" in payload:
        raw_age = payload.get("age")
        if raw_age is None or raw_age == "":
            if not is_update:
                raise ValidationError("Guest age is required.")
        else:
            try:
                age = int(raw_age)
            except (TypeError, ValueError) as exc:
                raise ValidationError("Guest age must be an integer.") from exc
            if age < 0 or age > 120:
                raise ValidationError("Guest age must be between 0 and 120.")
            cleaned["age"] = age

    if not is_update or "family_id" in payload:
        family_id = sanitize_text(payload.get("family_id", ""), max_len=64)
        if not is_update and not family_id:
            family_id = "FAM-GENERAL"
        if family_id:
            cleaned["family_id"] = family_id

    if not is_update or "relationship" in payload:
        rel = sanitize_text(payload.get("relationship", "guest"), max_len=64).lower() or "guest"
        cleaned["relationship"] = rel

    if not is_update or "rsvp_status" in payload:
        rsvp = str(payload.get("rsvp_status", "pending")).strip().lower()
        if rsvp == "declined":
            rsvp = "cancelled"
        if rsvp not in VALID_RSVP_STATUSES:
            raise ValidationError(
                f"rsvp_status must be one of: {', '.join(sorted(VALID_RSVP_STATUSES))}."
            )
        cleaned["rsvp_status"] = rsvp

    if "guest_type" in payload:
        gt = str(payload.get("guest_type", "adult")).strip().lower()
        if gt not in VALID_GUEST_TYPES:
            raise ValidationError(f"guest_type must be one of: {', '.join(sorted(VALID_GUEST_TYPES))}.")
        cleaned["guest_type"] = gt
        cleaned["is_child"] = gt == "child"
    elif not is_update:
        age_val = cleaned.get("age", 30)
        is_ch = coerce_bool(payload.get("is_child"), default=(age_val < 13))
        cleaned["is_child"] = is_ch
        cleaned["guest_type"] = "child" if is_ch else "adult"
    elif "is_child" in payload:
        is_ch = coerce_bool(payload.get("is_child"), default=False)
        cleaned["is_child"] = is_ch
        cleaned["guest_type"] = "child" if is_ch else "adult"

    if "guardian_guest_id" in payload:
        g_id = sanitize_text(payload.get("guardian_guest_id", ""), max_len=64)
        cleaned["guardian_guest_id"] = g_id or None

    if "checkin_status" in payload:
        cs = str(payload.get("checkin_status", "not_arrived")).strip().lower()
        if cs not in VALID_CHECKIN_STATUSES:
            raise ValidationError(
                f"checkin_status must be one of: {', '.join(sorted(VALID_CHECKIN_STATUSES))}."
            )
        cleaned["checkin_status"] = cs

    for extra_bool in ("is_walk_in", "is_extra_guest"):
        if extra_bool in payload:
            cleaned[extra_bool] = coerce_bool(payload.get(extra_bool), default=False)

    if not is_update or "dietary_preferences" in payload:
        dietary = sanitize_text(payload.get("dietary_preferences", "vegetarian"), max_len=80).lower()
        cleaned["dietary_preferences"] = dietary or "vegetarian"

    for bool_field in (
        "wheelchair_required",
        "mobility_required",
        "warm_seating_preference",
        "is_grandparent",
    ):
        if not is_update or bool_field in payload:
            cleaned[bool_field] = coerce_bool(payload.get(bool_field), default=False)

    # Automatically mark is_grandparent if relationship indicates grandparent
    if cleaned.get("relationship") in GRANDPARENT_RELATIONSHIPS:
        cleaned["is_grandparent"] = True
        cleaned["warm_seating_preference"] = True

    if not is_update or "special_notes" in payload:
        cleaned["special_notes"] = sanitize_text(payload.get("special_notes", ""), max_len=300)

    if "phone" in payload:
        raw_phone = sanitize_text(payload.get("phone", ""), max_len=32)
        phone_cleaned = re.sub(r"[^\d+]", "", raw_phone)
        cleaned["phone"] = phone_cleaned

    if "assigned_table_id" in payload:
        val = payload.get("assigned_table_id")
        cleaned["assigned_table_id"] = sanitize_text(val, max_len=64) if val else None

    if "assigned_seat_number" in payload:
        seat = payload.get("assigned_seat_number")
        if seat is None or seat == "":
            cleaned["assigned_seat_number"] = None
        else:
            try:
                seat_int = int(seat)
            except (TypeError, ValueError) as exc:
                raise ValidationError("assigned_seat_number must be an integer.") from exc
            if seat_int < 1:
                raise ValidationError("assigned_seat_number must be >= 1.")
            cleaned["assigned_seat_number"] = seat_int

    if "guest_id" in payload and not is_update:
        gid = sanitize_text(payload.get("guest_id", ""), max_len=64)
        if gid:
            cleaned["guest_id"] = gid

    return cleaned


def detect_duplicate_guest(
    candidate: Dict[str, Any],
    existing_guests: Iterable[Dict[str, Any]],
    ignore_guest_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Return existing guest if candidate duplicates full_name + family_id + age (or exact guest_id)."""
    cand_name = normalize_name(candidate.get("full_name", ""))
    cand_fam = str(candidate.get("family_id", "")).strip().lower()
    cand_age = candidate.get("age")
    cand_id = candidate.get("guest_id")

    for existing in existing_guests:
        if ignore_guest_id and existing.get("guest_id") == ignore_guest_id:
            continue
        if cand_id and existing.get("guest_id") == cand_id:
            return existing
        if (
            normalize_name(existing.get("full_name", "")) == cand_name
            and str(existing.get("family_id", "")).strip().lower() == cand_fam
            and existing.get("age") == cand_age
        ):
            return existing
    return None


def ensure_no_duplicate_guest(
    candidate: Dict[str, Any],
    existing_guests: Iterable[Dict[str, Any]],
    ignore_guest_id: Optional[str] = None,
) -> None:
    """Raise ConflictError if duplicate guest is detected."""
    dup = detect_duplicate_guest(candidate, existing_guests, ignore_guest_id=ignore_guest_id)
    if dup:
        raise ConflictError(
            f"Duplicate guest detected: '{candidate.get('full_name')}' already exists in family '{candidate.get('family_id')}' ({dup.get('guest_id')}).",
            details={"existing_guest_id": dup.get("guest_id")},
        )


def validate_family_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Validate family creation/update payload."""
    family_name = sanitize_text(payload.get("family_name", ""), max_len=120)
    if len(family_name) < 2:
        raise ValidationError("family_name must be at least 2 characters.")

    cleaned: Dict[str, Any] = {
        "family_name": family_name,
        "side": sanitize_text(payload.get("side", "both"), max_len=40).lower() or "both",
        "keep_together": coerce_bool(payload.get("keep_together", True), default=True),
        "preferred_zone": sanitize_text(payload.get("preferred_zone", "any"), max_len=40).lower()
        or "any",
        "allow_split_exception": coerce_bool(
            payload.get("allow_split_exception", False), default=False
        ),
        "admin_notes": sanitize_text(payload.get("admin_notes", ""), max_len=300),
    }
    if payload.get("family_id"):
        cleaned["family_id"] = sanitize_text(payload["family_id"], max_len=64)
    if payload.get("rsvp_token"):
        cleaned["rsvp_token"] = sanitize_text(payload["rsvp_token"], max_len=64)
    if "invite_notes" in payload:
        cleaned["invite_notes"] = sanitize_text(payload.get("invite_notes", ""), max_len=300)
    for count_field in ("expected_adults", "expected_children"):
        if count_field in payload and payload[count_field] is not None and payload[count_field] != "":
            try:
                cnt = int(payload[count_field])
            except (TypeError, ValueError) as exc:
                raise ValidationError(f"{count_field} must be an integer.") from exc
            if cnt < 0 or cnt > 50:
                raise ValidationError(f"{count_field} must be between 0 and 50.")
            cleaned[count_field] = cnt
    if isinstance(payload.get("member_ids"), list):
        cleaned["member_ids"] = [
            sanitize_text(mid, max_len=64) for mid in payload["member_ids"] if mid
        ]
    return cleaned


def validate_table_payload(payload: Dict[str, Any], is_update: bool = False) -> Dict[str, Any]:
    """Validate table creation or update input."""
    cleaned: Dict[str, Any] = {}

    if not is_update or "table_name" in payload:
        name = sanitize_text(payload.get("table_name", ""), max_len=80)
        if not is_update and not name:
            raise ValidationError("table_name is required.")
        if name:
            cleaned["table_name"] = name

    if not is_update or "table_number" in payload:
        raw_num = payload.get("table_number")
        if raw_num is not None and raw_num != "":
            try:
                num = int(raw_num)
            except (TypeError, ValueError) as exc:
                raise ValidationError("table_number must be an integer.") from exc
            if num < 1:
                raise ValidationError("table_number must be >= 1.")
            cleaned["table_number"] = num

    if not is_update or "capacity" in payload:
        raw_cap = payload.get("capacity")
        if raw_cap is None or raw_cap == "":
            if not is_update:
                raise ValidationError("Table capacity is required.")
        else:
            try:
                cap = int(raw_cap)
            except (TypeError, ValueError) as exc:
                raise ValidationError("Table capacity must be an integer.") from exc
            if cap < 1 or cap > 30:
                raise ValidationError("Table capacity must be between 1 and 30.")
            cleaned["capacity"] = cap

    if not is_update or "location" in payload:
        loc = sanitize_text(payload.get("location", "main_hall"), max_len=64).lower() or "main_hall"
        cleaned["location"] = loc

    if not is_update or "temperature_zone" in payload:
        tz = str(payload.get("temperature_zone", "moderate")).strip().lower()
        if tz not in VALID_TEMP_ZONES:
            raise ValidationError(
                f"temperature_zone must be one of: {', '.join(sorted(VALID_TEMP_ZONES))}."
            )
        cleaned["temperature_zone"] = tz

    if not is_update or "wheelchair_accessible" in payload:
        cleaned["wheelchair_accessible"] = coerce_bool(
            payload.get("wheelchair_accessible", False), default=False
        )

    if not is_update or "is_available" in payload:
        cleaned["is_available"] = coerce_bool(payload.get("is_available", True), default=True)

    for coord in ("x_pos", "y_pos"):
        if not is_update or coord in payload:
            raw_coord = payload.get(coord, 100 if coord == "x_pos" else 100)
            try:
                val = float(raw_coord)
            except (TypeError, ValueError) as exc:
                raise ValidationError(f"{coord} must be numeric.") from exc
            cleaned[coord] = max(0.0, min(1200.0, val))

    if "table_id" in payload and not is_update:
        tid = sanitize_text(payload.get("table_id", ""), max_len=64)
        if tid:
            cleaned["table_id"] = tid

    return cleaned


def validate_rsvp_payload(payload: Dict[str, Any]) -> Tuple[str, str, Dict[str, Any]]:
    """Validate RSVP update request."""
    guest_id = sanitize_text(payload.get("guest_id", ""), max_len=64)
    if not guest_id:
        raise ValidationError("guest_id is required.")

    rsvp_status = str(payload.get("rsvp_status", "")).strip().lower()
    if rsvp_status == "declined":
        rsvp_status = "cancelled"
    if rsvp_status not in VALID_RSVP_STATUSES:
        raise ValidationError(
            f"rsvp_status must be one of: {', '.join(sorted(VALID_RSVP_STATUSES))}."
        )

    updates: Dict[str, Any] = {}
    for optional_field in (
        "dietary_preferences",
        "wheelchair_required",
        "mobility_required",
        "warm_seating_preference",
        "special_notes",
    ):
        if optional_field in payload:
            if optional_field in {"wheelchair_required", "mobility_required", "warm_seating_preference"}:
                updates[optional_field] = coerce_bool(payload[optional_field])
            else:
                updates[optional_field] = sanitize_text(payload[optional_field], max_len=300)

    return guest_id, rsvp_status, updates
