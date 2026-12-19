"""Report generation (seating chart, family, occupancy, accessibility, unassigned, CSV, PDF) and S3 upload."""

import csv
import io
from collections import defaultdict
from typing import Any, Dict, List, Optional

import boto3

from backend.shared.config import get_config
from backend.shared.database import DatabaseClient, utc_now_iso
from backend.shared.validators import is_grandparent_guest, sanitize_csv_cell


def build_all_reports(db: DatabaseClient) -> Dict[str, Any]:
    """Compile all wedding seating reports from current DB state."""
    settings = db.get_settings()
    guests = db.list_guests()
    tables = db.list_tables()
    families = db.list_families()
    current_plan = db.get_current_seating_plan()

    guest_map = {g["guest_id"]: g for g in guests}
    table_map = {t["table_id"]: t for t in tables}
    family_map = {f["family_id"]: f for f in families}
    assignments = (current_plan or {}).get("assignments", [])

    # 1. Final seating chart
    seating_chart: List[Dict[str, Any]] = []
    assigned_guest_ids = set()
    for a in sorted(
        assignments,
        key=lambda x: (int(x.get("table_number") or 999), int(x.get("seat_number") or 999)),
    ):
        gid = a["guest_id"]
        assigned_guest_ids.add(gid)
        g = guest_map.get(gid, {})
        t = table_map.get(a["table_id"], {})
        seating_chart.append(
            {
                "event_name": settings.get("event_name"),
                "event_date": settings.get("event_date"),
                "table_id": a["table_id"],
                "table_number": t.get("table_number", a.get("table_number")),
                "table_name": t.get("table_name", a.get("table_name")),
                "seat_number": a.get("seat_number"),
                "guest_id": gid,
                "guest_name": g.get("full_name", a.get("full_name")),
                "family_id": g.get("family_id", a.get("family_id")),
                "relationship": g.get("relationship", a.get("relationship")),
                "dietary_preferences": g.get("dietary_preferences", "vegetarian"),
                "wheelchair_required": bool(g.get("wheelchair_required")),
                "is_grandparent": is_grandparent_guest(g) if g else bool(a.get("is_grandparent")),
                "temperature_zone": t.get("temperature_zone"),
            }
        )

    # 2. Family-wise seating report
    fam_buckets: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for row in seating_chart:
        fam_buckets[row["family_id"] or "FAM-GENERAL"].append(row)

    family_report: List[Dict[str, Any]] = []
    for fid in sorted(set(list(fam_buckets.keys()) + list(family_map.keys()))):
        rows = fam_buckets.get(fid, [])
        tables_used = sorted({r["table_name"] or r["table_id"] for r in rows})
        fmeta = family_map.get(fid, {})
        family_report.append(
            {
                "family_id": fid,
                "family_name": fmeta.get("family_name", fid),
                "seated_members": len(rows),
                "tables_assigned": tables_used,
                "is_split": len(tables_used) > 1,
                "members": [
                    {
                        "guest_id": r["guest_id"],
                        "guest_name": r["guest_name"],
                        "table_number": r["table_number"],
                        "table_name": r["table_name"],
                        "seat_number": r["seat_number"],
                    }
                    for r in rows
                ],
            }
        )

    # 3. Table occupancy report
    table_guests: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for row in seating_chart:
        table_guests[row["table_id"]].append(row)

    occupancy_report: List[Dict[str, Any]] = []
    for t in tables:
        tid = t["table_id"]
        seated = table_guests.get(tid, [])
        cap = int(t.get("capacity", 0))
        occupancy_report.append(
            {
                "table_id": tid,
                "table_number": t.get("table_number"),
                "table_name": t.get("table_name"),
                "location": t.get("location"),
                "temperature_zone": t.get("temperature_zone"),
                "wheelchair_accessible": bool(t.get("wheelchair_accessible")),
                "is_available": bool(t.get("is_available", True)),
                "capacity": cap,
                "occupied": len(seated),
                "empty_seats": max(0, cap - len(seated)),
                "occupancy_pct": round((len(seated) / cap) * 100, 1) if cap else 0.0,
            }
        )

    # 4. Wheelchair accessibility report
    wheelchair_guests = [g for g in guests if g.get("wheelchair_required")]
    assign_by_guest = {r["guest_id"]: r for r in seating_chart}
    wheelchair_report = [
        {
            "guest_id": g["guest_id"],
            "full_name": g.get("full_name"),
            "family_id": g.get("family_id"),
            "rsvp_status": g.get("rsvp_status"),
            "table_number": assign_by_guest.get(g["guest_id"], {}).get("table_number"),
            "table_name": assign_by_guest.get(g["guest_id"], {}).get("table_name"),
            "seat_number": assign_by_guest.get(g["guest_id"], {}).get("seat_number"),
            "accessible_table_verified": (
                bool(table_map.get(assign_by_guest[g["guest_id"]]["table_id"], {}).get("wheelchair_accessible"))
                if g["guest_id"] in assign_by_guest
                else False
            ),
        }
        for g in wheelchair_guests
    ]

    # 5. Unassigned guest report
    unassigned_report = [
        {
            "guest_id": g["guest_id"],
            "full_name": g.get("full_name"),
            "family_id": g.get("family_id"),
            "rsvp_status": g.get("rsvp_status"),
            "reason": (
                "RSVP Cancelled"
                if g.get("rsvp_status") == "cancelled"
                else "RSVP Pending"
                if g.get("rsvp_status") == "pending"
                else "Not Seated Yet"
            ),
        }
        for g in guests
        if g["guest_id"] not in assigned_guest_ids
    ]

    return {
        "generated_at": utc_now_iso(),
        "event": {
            "event_id": db.event_id,
            "event_name": settings.get("event_name"),
            "event_date": settings.get("event_date"),
            "venue_name": settings.get("venue_name"),
        },
        "plan_id": (current_plan or {}).get("plan_id"),
        "summary": {
            "total_guests": len(guests),
            "confirmed_guests": sum(1 for g in guests if g.get("rsvp_status") == "confirmed"),
            "seated_guests": len(seating_chart),
            "unassigned_guests": len(unassigned_report),
            "total_tables": len(tables),
            "wheelchair_guests": len(wheelchair_report),
        },
        "seating_chart": seating_chart,
        "guest_list": guests,
        "family_report": family_report,
        "table_occupancy_report": occupancy_report,
        "wheelchair_report": wheelchair_report,
        "unassigned_report": unassigned_report,
    }


def export_seating_csv(report: Dict[str, Any]) -> str:
    """Serialize final seating chart as CSV string."""
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(
        [
            "Event Name",
            "Event Date",
            "Table Number",
            "Table Name",
            "Seat Number",
            "Guest ID",
            "Guest Name",
            "Family ID",
            "Relationship",
            "Dietary Preference",
            "Wheelchair Required",
            "Grandparent",
            "Temperature Zone",
        ]
    )
    for row in report.get("seating_chart", []):
        writer.writerow(
            [
                sanitize_csv_cell(row.get("event_name", "")),
                sanitize_csv_cell(row.get("event_date", "")),
                sanitize_csv_cell(row.get("table_number", "")),
                sanitize_csv_cell(row.get("table_name", "")),
                sanitize_csv_cell(row.get("seat_number", "")),
                sanitize_csv_cell(row.get("guest_id", "")),
                sanitize_csv_cell(row.get("guest_name", "")),
                sanitize_csv_cell(row.get("family_id", "")),
                sanitize_csv_cell(row.get("relationship", "")),
                sanitize_csv_cell(row.get("dietary_preferences", "")),
                "Yes" if row.get("wheelchair_required") else "No",
                "Yes" if row.get("is_grandparent") else "No",
                sanitize_csv_cell(row.get("temperature_zone", "")),
            ]
        )
    return output.getvalue()


def _pdf_escape(text: str) -> str:
    import unicodedata

    normalized = unicodedata.normalize("NFKD", text)
    ascii_chars = []
    for ch in normalized:
        if unicodedata.combining(ch):
            continue
        if ord(ch) < 256:
            ascii_chars.append(ch)
        else:
            ascii_chars.append(" ")
    cleaned = "".join(ascii_chars).encode("latin-1", "replace").decode("latin-1")
    return cleaned.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def export_seating_pdf_bytes(report: Dict[str, Any]) -> bytes:
    """Generate a lightweight, valid multi-page PDF 1.4 printable seating chart."""
    event = report.get("event", {})
    chart = report.get("seating_chart", [])
    summary = report.get("summary", {})

    lines: List[str] = [
        f"SHAADI SEATING SOLVER - FINAL SEATING CHART",
        f"Event: {event.get('event_name', 'Wedding')}  |  Date: {event.get('event_date', '')}",
        f"Venue: {event.get('venue_name', '')}",
        (
            f"Confirmed: {summary.get('confirmed_guests', 0)}  |  "
            f"Seated: {summary.get('seated_guests', 0)}  |  "
            f"Tables: {summary.get('total_tables', 0)}"
        ),
        "-" * 86,
        f"{'Table':<14} {'Seat':<6} {'Guest Name':<26} {'Family':<14} {'Flags':<18}",
        "-" * 86,
    ]

    for row in chart:
        flags = []
        if row.get("is_grandparent"):
            flags.append("GP/Warm")
        if row.get("wheelchair_required"):
            flags.append("Wheelchair")
        flag_str = ",".join(flags) or "-"
        t_label = f"T{row.get('table_number', '?')} {str(row.get('table_name', ''))[:9]}"
        lines.append(
            f"{t_label:<14} {str(row.get('seat_number', '-')):<6} "
            f"{str(row.get('guest_name', ''))[:25]:<26} "
            f"{str(row.get('family_id', ''))[:13]:<14} {flag_str:<18}"
        )

    lines_per_page = 46
    pages = [lines[i : i + lines_per_page] for i in range(0, len(lines), lines_per_page)] or [[]]

    # Build PDF objects cleanly
    objects: List[str] = []
    # 1: Catalog, 2: Pages, 3: Font
    page_obj_ids = []
    next_id = 4
    content_obj_ids = []
    for _ in pages:
        page_obj_ids.append(next_id)
        content_obj_ids.append(next_id + 1)
        next_id += 2

    objects.append("1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n")
    kids = " ".join(f"{pid} 0 R" for pid in page_obj_ids)
    objects.append(f"2 0 obj << /Type /Pages /Kids [ {kids} ] /Count {len(pages)} >> endobj\n")
    objects.append("3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier >> endobj\n")

    for idx, page_lines in enumerate(pages):
        pid = page_obj_ids[idx]
        cid = content_obj_ids[idx]
        stream_cmds = ["BT", "/F1 9 Tf", "40 750 Td", "14 TL"]
        for line_idx, text in enumerate(page_lines):
            safe = _pdf_escape(text)
            if line_idx == 0:
                stream_cmds.append(f"({safe}) Tj")
            else:
                stream_cmds.append(f"T* ({safe}) Tj")
        stream_cmds.append("ET")
        stream_str = "\n".join(stream_cmds)
        objects.append(
            f"{pid} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {cid} 0 R >> endobj\n"
        )
        objects.append(
            f"{cid} 0 obj << /Length {len(stream_str.encode('latin-1'))} >> stream\n"
            f"{stream_str}\nendstream endobj\n"
        )

    buf = io.BytesIO()
    buf.write(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(buf.tell())
        buf.write(obj.encode("latin-1"))

    xref_pos = buf.tell()
    buf.write(f"xref\n0 {len(offsets)}\n".encode("latin-1"))
    buf.write(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        buf.write(f"{off:010d} 00000 n \n".encode("latin-1"))
    buf.write(
        f"trailer << /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "latin-1"
        )
    )
    return buf.getvalue()


def maybe_upload_report_to_s3(
    event_id: str, filename: str, content: bytes, content_type: str
) -> Optional[str]:
    """Upload report artifact to S3 if S3_REPORTS_BUCKET is configured in AWS mode."""
    cfg = get_config()
    if not cfg.s3_reports_bucket or cfg.storage_backend.lower() not in {"aws", "dynamodb"}:
        return None
    s3 = boto3.client("s3", region_name=cfg.aws_region)
    key = f"reports/{event_id}/{filename}"
    s3.put_object(Bucket=cfg.s3_reports_bucket, Key=key, Body=content, ContentType=content_type)
    return f"s3://{cfg.s3_reports_bucket}/{key}"
