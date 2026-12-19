"""Lambda handler: export_report (GET /reports/seating)."""

import base64
from typing import Any, Dict

from backend.shared.errors import ValidationError, cors_headers, success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.reports import (
    build_all_reports,
    export_seating_csv,
    export_seating_pdf_bytes,
    maybe_upload_report_to_s3,
)


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    def _run(evt, db, user):
        origin = get_origin(evt)
        params = evt.get("queryStringParameters") or {}
        fmt = str(params.get("format", "json")).strip().lower()
        if fmt not in {"json", "csv", "pdf"}:
            raise ValidationError(f"Unsupported report format '{fmt}'. Use 'json', 'csv', or 'pdf'.")
        report = build_all_reports(db)

        if fmt == "csv":
            csv_text = export_seating_csv(report)
            s3_uri = maybe_upload_report_to_s3(
                db.event_id, "seating-chart.csv", csv_text.encode("utf-8"), "text/csv"
            )
            headers = cors_headers(origin)
            headers["Content-Type"] = "text/csv; charset=utf-8"
            headers["Content-Disposition"] = 'attachment; filename="shaadi-seating-chart.csv"'
            if s3_uri:
                headers["X-S3-Artifact"] = s3_uri
            return {"statusCode": 200, "headers": headers, "body": csv_text}

        if fmt == "pdf":
            pdf_bytes = export_seating_pdf_bytes(report)
            s3_uri = maybe_upload_report_to_s3(
                db.event_id, "seating-chart.pdf", pdf_bytes, "application/pdf"
            )
            headers = cors_headers(origin)
            headers["Content-Type"] = "application/pdf"
            headers["Content-Disposition"] = 'attachment; filename="shaadi-seating-chart.pdf"'
            if s3_uri:
                headers["X-S3-Artifact"] = s3_uri
            return {
                "statusCode": 200,
                "headers": headers,
                "isBase64Encoded": True,
                "body": base64.b64encode(pdf_bytes).decode("ascii"),
            }

        return success_response(report, origin=origin)

    return handle_lambda(event, context, _run, required_roles=["admin", "staff"])
