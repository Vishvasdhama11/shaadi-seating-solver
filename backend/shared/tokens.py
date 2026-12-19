"""Opaque HMAC-signed QR pass tokens and SVG QR code generation (zero PII in tokens)."""

import base64
import hashlib
import hmac
import io
import json
import secrets
from typing import Any, Dict, Optional

from backend.shared.config import get_config
from backend.shared.errors import AuthenticationError, ValidationError


_LOCAL_DEV_PLACEHOLDERS = {
    "local-dev-shaadi-qr-hmac-secret-not-for-prod",
    "change-me-in-production-32-byte-secret",
}


def _get_signing_key() -> bytes:
    cfg = get_config()
    secret = (cfg.qr_signing_secret or "").strip()
    is_local = cfg.app_env.strip().lower() == "local"

    if not secret:
        if is_local:
            return b"local-dev-shaadi-qr-hmac-secret-not-for-prod"
        raise RuntimeError(
            "QR_SIGNING_SECRET environment variable must be set (min 32 chars) in non-local environments."
        )

    if not is_local and (len(secret) < 32 or secret in _LOCAL_DEV_PLACEHOLDERS):
        raise RuntimeError(
            "QR_SIGNING_SECRET must be a strong unique secret (at least 32 characters) in non-local environments."
        )
    return secret.encode("utf-8")


def generate_invite_token() -> str:
    """Generate an unguessable URL-safe invitation token for a family."""
    return secrets.token_urlsafe(18)


def _event_tag(event_id: str) -> str:
    return hashlib.sha256(event_id.encode("utf-8")).hexdigest()[:8]


def generate_qr_token(
    event_id: str,
    guest_id: str,
    family_id: str,
    pass_id: Optional[str] = None,
    scope: str = "guest",
) -> str:
    """Generate a compact HMAC-SHA256 signed opaque QR token containing NO PII (fast scan on any camera)."""
    ev8 = _event_tag(event_id)
    msg = f"{event_id}|{guest_id}|{ev8}".encode("utf-8")
    sig = hmac.new(_get_signing_key(), msg, hashlib.sha256).hexdigest()[:20]
    return f"SSS2.{guest_id}.{ev8}.{sig}"


def verify_qr_token(token: str, expected_event_id: Optional[str] = None) -> Dict[str, Any]:
    """Verify HMAC signature and structure of an opaque QR seat pass token (supports SSS2 and SSS1)."""
    if not token or not isinstance(token, str):
        raise ValidationError("QR token is required.")
    cleaned = token.strip()
    parts = cleaned.split(".")

    if len(parts) == 4 and parts[0] == "SSS2":
        _, gid, ev8, sig = parts
        if not gid or not ev8 or not sig:
            raise ValidationError("Invalid QR pass token format.")
        eid = expected_event_id or get_config().default_event_id
        if _event_tag(eid) != ev8:
            raise AuthenticationError("QR pass does not belong to this wedding event.")
        msg = f"{eid}|{gid}|{ev8}".encode("utf-8")
        expected_sig = hmac.new(_get_signing_key(), msg, hashlib.sha256).hexdigest()[:20]
        if not hmac.compare_digest(sig, expected_sig):
            raise AuthenticationError("QR pass signature verification failed.")
        return {"v": 2, "eid": eid, "gid": gid, "scp": "guest"}

    if len(parts) != 3 or parts[0] != "SSS1":
        raise ValidationError("Invalid QR pass token format.")

    _, b64, sig = parts
    expected_sig = hmac.new(_get_signing_key(), b64.encode("ascii"), hashlib.sha256).hexdigest()[:24]
    if not hmac.compare_digest(sig, expected_sig):
        raise AuthenticationError("QR pass signature verification failed.")

    try:
        padded = b64 + "=" * (-len(b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
    except Exception as exc:
        raise ValidationError("Corrupted QR pass payload.") from exc

    if expected_event_id and payload.get("eid") != expected_event_id:
        raise AuthenticationError("QR pass does not belong to this wedding event.")

    return payload


def generate_qr_svg(data: str) -> str:
    """Render a crisp, high-contrast SVG QR code string with proper quiet zone (border=4)."""
    import qrcode
    import qrcode.image.svg

    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=10,
        border=4,
    )
    qr.add_data(data)
    qr.make(fit=True)
    img = qr.make_image(image_factory=qrcode.image.svg.SvgPathImage)
    buf = io.BytesIO()
    img.save(buf)
    svg_text = buf.getvalue().decode("utf-8")
    if 'viewBox="' in svg_text and "style=" not in svg_text:
        svg_text = svg_text.replace("<svg ", '<svg style="background:#ffffff;border-radius:12px" ', 1)
    return svg_text


def qr_svg_data_uri(data: str) -> str:
    """Return a base64 SVG data URI suitable for <img> tags and download."""
    svg = generate_qr_svg(data)
    encoded = base64.b64encode(svg.encode("utf-8")).decode("ascii")
    return f"data:image/svg+xml;base64,{encoded}"
