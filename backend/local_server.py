"""Local HTTP API Gateway emulator routing directly to AWS Lambda handlers."""

import base64
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Dict, Optional, Tuple
from urllib.parse import parse_qs, urlparse

# Ensure repository root is importable when running as `python backend/local_server.py`
REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from backend.functions.ai.assistant import lambda_handler as ai_handler
from backend.functions.checkin.manage_checkin import lambda_handler as checkin_handler
from backend.functions.families.create_family import lambda_handler as families_handler
from backend.functions.guests.create_guest import lambda_handler as create_guest_handler
from backend.functions.guests.delete_guest import lambda_handler as delete_guest_handler
from backend.functions.guests.list_guests import lambda_handler as list_guests_handler
from backend.functions.guests.update_guest import lambda_handler as update_guest_handler
from backend.functions.invite.public_invite import lambda_handler as public_invite_handler
from backend.functions.qr.manage_qr import lambda_handler as qr_handler
from backend.functions.reminders.rsvp_reminder import lambda_handler as reminder_handler
from backend.functions.reports.export_report import lambda_handler as export_report_handler
from backend.functions.rsvp.update_rsvp import lambda_handler as update_rsvp_handler
from backend.functions.seating.generate_seating import lambda_handler as generate_seating_handler
from backend.functions.seating.get_seating_plan import lambda_handler as get_seating_handler
from backend.functions.seating.validate_seating import lambda_handler as validate_seating_handler
from backend.functions.settings.manage_settings import lambda_handler as settings_handler
from backend.functions.tables.create_table import lambda_handler as tables_handler
from backend.functions.tables.update_table import lambda_handler as update_table_handler
from backend.shared.errors import PayloadTooLargeError, cors_headers, error_response, json_response

MAX_BODY_BYTES = 2 * 1024 * 1024  # 2 MB request size cap


def _extract_origin(headers: Dict[str, str]) -> Optional[str]:
    for k, v in (headers or {}).items():
        if k.lower() == "origin":
            return v
    return None


def resolve_route(method: str, path: str) -> Tuple[Optional[Callable], Dict[str, str]]:
    """Match HTTP method and path to Lambda handler and pathParameters."""
    clean = path.rstrip("/") or "/"
    parts = [p for p in clean.split("/") if p]

    if method == "OPTIONS":
        return list_guests_handler, {}

    if clean == "/health":
        return None, {}

    if clean in {"/auth/login", "/auth/forgot-password", "/auth/confirm-forgot-password"} and method == "POST":
        return settings_handler, {}
    if clean == "/staff" and method in {"GET", "POST", "DELETE", "OPTIONS"}:
        return settings_handler, {}
    if clean == "/dashboard" and method == "GET":
        return settings_handler, {}
    if clean == "/settings" and method in {"GET", "PUT"}:
        return settings_handler, {}

    if clean == "/guests":
        return (list_guests_handler if method == "GET" else create_guest_handler), {}
    if clean == "/guests/import" and method == "POST":
        return create_guest_handler, {}
    if clean == "/guests/bulk-update" and method in {"PUT", "POST"}:
        return create_guest_handler, {}
    if len(parts) == 2 and parts[0] == "guests":
        gid = parts[1]
        if method == "GET":
            return list_guests_handler, {"id": gid}
        if method == "PUT":
            return update_guest_handler, {"id": gid}
        if method == "DELETE":
            return delete_guest_handler, {"id": gid}

    if clean == "/families" and method in {"GET", "POST"}:
        return families_handler, {}
    if len(parts) == 2 and parts[0] == "families" and method in {"GET", "PUT"}:
        return families_handler, {"id": parts[1]}

    if clean == "/tables" and method in {"GET", "POST"}:
        return tables_handler, {}
    if len(parts) == 2 and parts[0] == "tables":
        tid = parts[1]
        if method in {"GET", "DELETE"}:
            return tables_handler, {"id": tid}
        if method == "PUT":
            return update_table_handler, {"id": tid}

    if clean in {"/seating/generate", "/seating/alternatives"} and method == "POST":
        return generate_seating_handler, {}
    if clean in {"/seating/current", "/seating/history"} and method == "GET":
        return get_seating_handler, {}
    if clean == "/seating/restore" and method == "POST":
        return get_seating_handler, {}
    if clean in {"/seating/validate", "/seating/manual-update"} and method == "POST":
        return validate_seating_handler, {}

    if clean == "/rsvp/update" and method == "POST":
        return update_rsvp_handler, {}
    if clean == "/reports/seating" and method == "GET":
        return export_report_handler, {}

    # Check-In, Walk-Ins & Capacity Overrides
    if clean in {"/checkin", "/checkin/walkin", "/checkin/approve-override"} and method == "POST":
        return checkin_handler, {}
    if clean == "/checkin/events" and method == "GET":
        return checkin_handler, {}

    # QR Passes & Verification
    if clean == "/qr/pass" and method == "GET":
        return qr_handler, {}
    if clean == "/qr/verify" and method == "POST":
        return qr_handler, {}

    # Public Token-Scoped Family Invitation, RSVP & Digital QR Pass Portal
    if clean in {"/public/invite", "/public/pass"} and method == "GET":
        return public_invite_handler, {}
    if clean == "/public/invite/rsvp" and method == "POST":
        return public_invite_handler, {}

    # AI Assistant, Demo Scenarios & EventBridge Reminders
    if clean in {"/ai/assistant", "/demo/scenario"} and method == "POST":
        return ai_handler, {}
    if clean == "/reminders/trigger" and method == "POST":
        return reminder_handler, {}

    return None, {}


def dispatch_http_to_lambda(
    method: str,
    raw_path: str,
    headers: Dict[str, str],
    body_text: str,
) -> Dict[str, Any]:
    """Dispatch a raw HTTP request through the exact API Gateway -> Lambda event schema."""
    origin = _extract_origin(headers)
    if len(body_text.encode("utf-8")) > MAX_BODY_BYTES:
        return error_response(
            PayloadTooLargeError("Request body exceeds 2 MB maximum size limit."),
            origin=origin,
        )

    parsed = urlparse(raw_path)
    if parsed.path.rstrip("/") == "/health":
        return json_response(200, {"ok": True, "service": "shaadi-seating-solver"}, origin=origin)

    handler, path_params = resolve_route(method.upper(), parsed.path)
    if handler is None:
        return {
            "statusCode": 404,
            "headers": cors_headers(origin),
            "body": '{"ok": false, "error": {"code": "NOT_FOUND", "message": "Endpoint not found."}}',
        }

    qs = parse_qs(parsed.query, keep_blank_values=True)
    flat_qs = {k: v[-1] for k, v in qs.items()} if qs else {}
    event = {
        "httpMethod": method.upper(),
        "path": parsed.path,
        "pathParameters": path_params or None,
        "queryStringParameters": flat_qs or None,
        "headers": headers,
        "body": body_text,
        "requestContext": {},
    }
    return handler(event, None)


class LambdaProxyHandler(BaseHTTPRequestHandler):
    """HTTP server handler translating requests to Lambda proxy events."""

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        print(f"[API] {self.address_string()} - {format % args}")

    def _handle(self, method: str) -> None:
        headers = {k: v for k, v in self.headers.items()}
        origin = _extract_origin(headers)
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length > MAX_BODY_BYTES:
            resp = error_response(
                PayloadTooLargeError("Request body exceeds 2 MB maximum size limit."),
                origin=origin,
            )
        else:
            raw_body = self.rfile.read(length).decode("utf-8") if length > 0 else ""
            resp = dispatch_http_to_lambda(method, self.path, headers, raw_body)

        status = int(resp.get("statusCode", 200))
        self.send_response(status)
        for k, v in (resp.get("headers") or {}).items():
            self.send_header(k, v)
        self.end_headers()

        body = resp.get("body", "")
        if resp.get("isBase64Encoded"):
            self.wfile.write(base64.b64decode(body))
        else:
            self.wfile.write(body.encode("utf-8") if isinstance(body, str) else body)

    def do_GET(self) -> None:
        self._handle("GET")

    def do_POST(self) -> None:
        self._handle("POST")

    def do_PUT(self) -> None:
        self._handle("PUT")

    def do_DELETE(self) -> None:
        self._handle("DELETE")

    def do_OPTIONS(self) -> None:
        self._handle("OPTIONS")


def run_server(host: str = "127.0.0.1", port: Optional[int] = None) -> None:
    resolved_port = port or int(os.getenv("LOCAL_API_PORT", "8000"))
    server = ThreadingHTTPServer((host, resolved_port), LambdaProxyHandler)
    print(f"Shaadi Seating Solver API listening on http://{host}:{resolved_port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()


if __name__ == "__main__":
    run_server()
