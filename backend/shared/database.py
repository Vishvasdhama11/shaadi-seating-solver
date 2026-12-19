"""DynamoDB data access layer with conditional writes, GSIs, transactions, and local persistence."""

import json
import os
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

import boto3
from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError

from backend.shared.config import get_config
from backend.shared.errors import ConflictError, NotFoundError
from backend.shared.tokens import generate_invite_token

_LOCAL_LOCK = threading.RLock()


def utc_now_iso() -> str:
    """Return ISO-8601 UTC timestamp."""
    return datetime.now(timezone.utc).isoformat()


def _to_dynamo(value: Any) -> Any:
    """Recursively convert floats to Decimal for DynamoDB compatibility."""
    if isinstance(value, float):
        return Decimal(str(value))
    if isinstance(value, dict):
        return {k: _to_dynamo(v) for k, v in value.items() if v is not None}
    if isinstance(value, list):
        return [_to_dynamo(v) for v in value]
    return value


def _from_dynamo(value: Any) -> Any:
    """Recursively convert Decimal back to int/float for JSON serialization."""
    if isinstance(value, Decimal):
        if value % 1 == 0:
            return int(value)
        return float(value)
    if isinstance(value, dict):
        return {k: _from_dynamo(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_from_dynamo(v) for v in value]
    return value


class LocalTableStore:
    """Disk-backed DynamoDB-compatible table supporting PK/SK, GSIs, and conditional writes."""

    def __init__(self, file_path: str):
        self.file_path = file_path
        os.makedirs(os.path.dirname(file_path), exist_ok=True)
        if not os.path.exists(file_path):
            with open(file_path, "w", encoding="utf-8") as fh:
                json.dump({}, fh)

    def _load(self) -> Dict[str, Dict[str, Any]]:
        with open(self.file_path, "r", encoding="utf-8") as fh:
            return json.load(fh)

    def _save(self, data: Dict[str, Dict[str, Any]]) -> None:
        tmp_path = f"{self.file_path}.{uuid.uuid4().hex[:6]}.tmp"
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2)
        for attempt in range(8):
            try:
                os.replace(tmp_path, self.file_path)
                return
            except PermissionError:
                if attempt == 7:
                    if os.path.exists(tmp_path):
                        os.remove(tmp_path)
                    raise
                time.sleep(0.02 * (attempt + 1))

    @staticmethod
    def _key(pk: str, sk: str) -> str:
        return f"{pk}||{sk}"

    def get_item(self, pk: str, sk: str) -> Optional[Dict[str, Any]]:
        with _LOCAL_LOCK:
            data = self._load()
            item = data.get(self._key(pk, sk))
            return dict(item) if item else None

    def put_item(
        self,
        item: Dict[str, Any],
        must_not_exist: bool = False,
        must_exist: bool = False,
    ) -> Dict[str, Any]:
        pk, sk = item["PK"], item["SK"]
        key = self._key(pk, sk)
        with _LOCAL_LOCK:
            data = self._load()
            exists = key in data
            if must_not_exist and exists:
                raise ConflictError(f"Item already exists for key {pk}/{sk}.")
            if must_exist and not exists:
                raise NotFoundError(f"Item not found for key {pk}/{sk}.")
            stored = _from_dynamo(item)
            data[key] = stored
            self._save(data)
            return dict(stored)

    def delete_item(self, pk: str, sk: str, must_exist: bool = False) -> None:
        key = self._key(pk, sk)
        with _LOCAL_LOCK:
            data = self._load()
            if must_exist and key not in data:
                raise NotFoundError(f"Item not found for key {pk}/{sk}.")
            if key in data:
                del data[key]
                self._save(data)

    def query(
        self,
        pk_value: str,
        sk_prefix: Optional[str] = None,
        index_name: Optional[str] = None,
        pk_field: str = "PK",
        sk_field: str = "SK",
        reverse: bool = False,
        limit: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        with _LOCAL_LOCK:
            data = self._load()
            results = []
            for item in data.values():
                if item.get(pk_field) != pk_value:
                    continue
                if sk_prefix is not None:
                    sk_val = str(item.get(sk_field, ""))
                    if not sk_val.startswith(sk_prefix):
                        continue
                results.append(dict(item))
            results.sort(key=lambda x: str(x.get(sk_field, "")), reverse=reverse)
            if limit is not None:
                results = results[:limit]
            return results

    def batch_replace_pk(self, pk_value: str, items: List[Dict[str, Any]]) -> None:
        with _LOCAL_LOCK:
            data = self._load()
            keys_to_del = [k for k, v in data.items() if v.get("PK") == pk_value]
            for k in keys_to_del:
                del data[k]
            for item in items:
                data[self._key(item["PK"], item["SK"])] = _from_dynamo(item)
            self._save(data)

    def batch_upsert(self, items: List[Dict[str, Any]]) -> None:
        if not items:
            return
        with _LOCAL_LOCK:
            data = self._load()
            for item in items:
                data[self._key(item["PK"], item["SK"])] = _from_dynamo(item)
            self._save(data)


class DatabaseClient:
    """Unified repository supporting Amazon DynamoDB (Boto3) and local persistent storage."""

    def __init__(self, event_id: Optional[str] = None):
        self.cfg = get_config()
        self.event_id = event_id or self.cfg.default_event_id
        self.use_aws = self.cfg.storage_backend.lower() in {"aws", "dynamodb"}

        if self.use_aws:
            kwargs: Dict[str, Any] = {"region_name": self.cfg.aws_region}
            if self.cfg.dynamodb_endpoint_url:
                kwargs["endpoint_url"] = self.cfg.dynamodb_endpoint_url
            self._ddb = boto3.resource("dynamodb", **kwargs)
            self._client = boto3.client("dynamodb", **kwargs)
            self._tables = {
                "guests": self._ddb.Table(self.cfg.guests_table),
                "families": self._ddb.Table(self.cfg.families_table),
                "tables": self._ddb.Table(self.cfg.tables_table),
                "plans": self._ddb.Table(self.cfg.plans_table),
                "assignments": self._ddb.Table(self.cfg.assignments_table),
                "settings": self._ddb.Table(self.cfg.settings_table),
            }
        else:
            base = self.cfg.local_data_dir
            self._local = {
                "guests": LocalTableStore(os.path.join(base, f"{self.cfg.guests_table}.json")),
                "families": LocalTableStore(os.path.join(base, f"{self.cfg.families_table}.json")),
                "tables": LocalTableStore(os.path.join(base, f"{self.cfg.tables_table}.json")),
                "plans": LocalTableStore(os.path.join(base, f"{self.cfg.plans_table}.json")),
                "assignments": LocalTableStore(
                    os.path.join(base, f"{self.cfg.assignments_table}.json")
                ),
                "settings": LocalTableStore(os.path.join(base, f"{self.cfg.settings_table}.json")),
            }

    @property
    def pk(self) -> str:
        return f"EVENT#{self.event_id}"

    # ------------------------------------------------------------------
    # Low-level primitives
    # ------------------------------------------------------------------
    def _get(self, table_key: str, pk: str, sk: str) -> Optional[Dict[str, Any]]:
        if not self.use_aws:
            return self._local[table_key].get_item(pk, sk)
        resp = self._tables[table_key].get_item(Key={"PK": pk, "SK": sk})
        item = resp.get("Item")
        return _from_dynamo(item) if item else None

    def _put(
        self,
        table_key: str,
        item: Dict[str, Any],
        must_not_exist: bool = False,
        must_exist: bool = False,
    ) -> Dict[str, Any]:
        if not self.use_aws:
            return self._local[table_key].put_item(
                item, must_not_exist=must_not_exist, must_exist=must_exist
            )
        kwargs: Dict[str, Any] = {"Item": _to_dynamo(item)}
        if must_not_exist:
            kwargs["ConditionExpression"] = "attribute_not_exists(SK)"
        elif must_exist:
            kwargs["ConditionExpression"] = "attribute_exists(SK)"
        try:
            self._tables[table_key].put_item(**kwargs)
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code")
            if code == "ConditionalCheckFailedException":
                if must_not_exist:
                    raise ConflictError("Record already exists.") from exc
                raise NotFoundError("Record not found.") from exc
            raise
        return _from_dynamo(item)

    def _delete(self, table_key: str, pk: str, sk: str, must_exist: bool = False) -> None:
        if not self.use_aws:
            self._local[table_key].delete_item(pk, sk, must_exist=must_exist)
            return
        kwargs: Dict[str, Any] = {"Key": {"PK": pk, "SK": sk}}
        if must_exist:
            kwargs["ConditionExpression"] = "attribute_exists(SK)"
        try:
            self._tables[table_key].delete_item(**kwargs)
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                raise NotFoundError("Record not found.") from exc
            raise

    def _query(
        self,
        table_key: str,
        pk_value: str,
        sk_prefix: Optional[str] = None,
        index_name: Optional[str] = None,
        pk_field: str = "PK",
        sk_field: str = "SK",
        reverse: bool = False,
        limit: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        if not self.use_aws:
            return self._local[table_key].query(
                pk_value=pk_value,
                sk_prefix=sk_prefix,
                index_name=index_name,
                pk_field=pk_field,
                sk_field=sk_field,
                reverse=reverse,
                limit=limit,
            )

        key_expr = Key(pk_field).eq(pk_value)
        if sk_prefix is not None:
            key_expr = key_expr & Key(sk_field).begins_with(sk_prefix)

        kwargs: Dict[str, Any] = {
            "KeyConditionExpression": key_expr,
            "ScanIndexForward": not reverse,
        }
        if index_name:
            kwargs["IndexName"] = index_name
        if limit is not None:
            kwargs["Limit"] = limit

        items: List[Dict[str, Any]] = []
        table = self._tables[table_key]
        while True:
            resp = table.query(**kwargs)
            items.extend(_from_dynamo(i) for i in resp.get("Items", []))
            if limit is not None and len(items) >= limit:
                items = items[:limit]
                break
            last_key = resp.get("LastEvaluatedKey")
            if not last_key:
                break
            kwargs["ExclusiveStartKey"] = last_key
        return items

    # ------------------------------------------------------------------
    # Guests
    # ------------------------------------------------------------------
    def _decorate_guest_keys(self, guest: Dict[str, Any]) -> Dict[str, Any]:
        gid = guest["guest_id"]
        fam = guest.get("family_id") or "FAM-GENERAL"
        rsvp = guest.get("rsvp_status") or "pending"
        tid = guest.get("assigned_table_id") or "UNASSIGNED"
        return {
            **guest,
            "PK": self.pk,
            "SK": f"GUEST#{gid}",
            "event_id": self.event_id,
            "GSI1PK": f"{self.pk}#FAMILY#{fam}",
            "GSI1SK": f"GUEST#{gid}",
            "GSI2PK": f"{self.pk}#RSVP#{rsvp}",
            "GSI2SK": f"GUEST#{gid}",
            "GSI3PK": f"{self.pk}#TABLE#{tid}",
            "GSI3SK": f"GUEST#{gid}",
        }

    def list_guests(
        self,
        family_id: Optional[str] = None,
        rsvp_status: Optional[str] = None,
        table_id: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        if family_id:
            items = self._query(
                "guests",
                pk_value=f"{self.pk}#FAMILY#{family_id}",
                index_name="GSI1",
                pk_field="GSI1PK",
                sk_field="GSI1SK",
            )
            if rsvp_status:
                items = [g for g in items if g.get("rsvp_status") == rsvp_status]
            return items
        if rsvp_status:
            return self._query(
                "guests",
                pk_value=f"{self.pk}#RSVP#{rsvp_status}",
                index_name="GSI2",
                pk_field="GSI2PK",
                sk_field="GSI2SK",
            )
        if table_id:
            return self._query(
                "guests",
                pk_value=f"{self.pk}#TABLE#{table_id}",
                index_name="GSI3",
                pk_field="GSI3PK",
                sk_field="GSI3SK",
            )
        return self._query("guests", pk_value=self.pk, sk_prefix="GUEST#")

    def get_guest(self, guest_id: str) -> Optional[Dict[str, Any]]:
        return self._get("guests", self.pk, f"GUEST#{guest_id}")

    def create_guest(self, guest_data: Dict[str, Any]) -> Dict[str, Any]:
        now = utc_now_iso()
        gid = guest_data.get("guest_id") or f"GST-{uuid.uuid4().hex[:8].upper()}"
        age = int(guest_data.get("age", 30))
        is_child = bool(guest_data.get("is_child", age < 13))
        guest_type = guest_data.get("guest_type") or ("child" if is_child else "adult")
        record = {
            "guest_id": gid,
            "full_name": guest_data["full_name"],
            "age": age,
            "guest_type": guest_type,
            "is_child": is_child,
            "guardian_guest_id": guest_data.get("guardian_guest_id"),
            "family_id": guest_data.get("family_id", "FAM-GENERAL"),
            "relationship": guest_data.get("relationship", "guest"),
            "rsvp_status": guest_data.get("rsvp_status", "pending"),
            "checkin_status": guest_data.get("checkin_status", "not_arrived"),
            "checked_in_at": guest_data.get("checked_in_at"),
            "checked_in_by": guest_data.get("checked_in_by"),
            "is_walk_in": bool(guest_data.get("is_walk_in", False)),
            "is_extra_guest": bool(guest_data.get("is_extra_guest", False)),
            "qr_pass_id": guest_data.get("qr_pass_id") or uuid.uuid4().hex[:12].upper(),
            "dietary_preferences": guest_data.get("dietary_preferences", "vegetarian"),
            "wheelchair_required": bool(guest_data.get("wheelchair_required", False)),
            "mobility_required": bool(guest_data.get("mobility_required", False)),
            "warm_seating_preference": bool(guest_data.get("warm_seating_preference", False)),
            "is_grandparent": bool(guest_data.get("is_grandparent", False)),
            "phone": guest_data.get("phone", ""),
            "special_notes": guest_data.get("special_notes", ""),
            "assigned_table_id": guest_data.get("assigned_table_id"),
            "assigned_seat_number": guest_data.get("assigned_seat_number"),
            "created_at": now,
            "updated_at": now,
        }
        return self._put("guests", self._decorate_guest_keys(record), must_not_exist=True)

    def update_guest(self, guest_id: str, updates: Dict[str, Any]) -> Dict[str, Any]:
        existing = self.get_guest(guest_id)
        if not existing:
            raise NotFoundError(f"Guest '{guest_id}' not found.")
        merged = {**existing, **updates, "guest_id": guest_id, "updated_at": utc_now_iso()}
        return self._put("guests", self._decorate_guest_keys(merged), must_exist=True)

    def delete_guest(self, guest_id: str) -> None:
        self._delete("guests", self.pk, f"GUEST#{guest_id}", must_exist=True)

    # ------------------------------------------------------------------
    # Families
    # ------------------------------------------------------------------
    def list_families(self) -> List[Dict[str, Any]]:
        return self._query("families", pk_value=self.pk, sk_prefix="FAMILY#")

    def get_family(self, family_id: str) -> Optional[Dict[str, Any]]:
        return self._get("families", self.pk, f"FAMILY#{family_id}")

    def save_family(self, family_data: Dict[str, Any], is_new: bool = False) -> Dict[str, Any]:
        now = utc_now_iso()
        fid = family_data.get("family_id") or f"FAM-{uuid.uuid4().hex[:6].upper()}"
        existing = self.get_family(fid)
        if is_new and existing:
            raise ConflictError(f"Family '{fid}' already exists.")
        record = {
            **(existing or {}),
            **family_data,
            "family_id": fid,
            "rsvp_token": (
                family_data.get("rsvp_token")
                or (existing or {}).get("rsvp_token")
                or generate_invite_token()
            ),
            "event_id": self.event_id,
            "PK": self.pk,
            "SK": f"FAMILY#{fid}",
            "created_at": (existing or {}).get("created_at", now),
            "updated_at": now,
        }
        return self._put("families", record)

    def get_family_by_token(self, rsvp_token: str) -> Optional[Dict[str, Any]]:
        """Look up a family record by its opaque rsvp_token."""
        if not rsvp_token:
            return None
        for fam in self.list_families():
            if fam.get("rsvp_token") == rsvp_token:
                return fam
        return None

    # ------------------------------------------------------------------
    # Tables
    # ------------------------------------------------------------------
    def list_tables(self) -> List[Dict[str, Any]]:
        tables = self._query("tables", pk_value=self.pk, sk_prefix="TABLE#")
        tables.sort(key=lambda t: (int(t.get("table_number", 9999)), str(t.get("table_id", ""))))
        return tables

    def get_table(self, table_id: str) -> Optional[Dict[str, Any]]:
        return self._get("tables", self.pk, f"TABLE#{table_id}")

    def create_table(self, table_data: Dict[str, Any]) -> Dict[str, Any]:
        now = utc_now_iso()
        existing_tables = self.list_tables()
        next_num = max([int(t.get("table_number", 0)) for t in existing_tables], default=0) + 1
        table_num = int(table_data.get("table_number") or next_num)
        tid = table_data.get("table_id") or f"TBL-{table_num:02d}"
        if self.get_table(tid):
            tid = f"TBL-{uuid.uuid4().hex[:6].upper()}"
        record = {
            "table_id": tid,
            "table_number": table_num,
            "table_name": table_data.get("table_name", f"Table {table_num}"),
            "capacity": int(table_data["capacity"]),
            "location": table_data.get("location", "main_hall"),
            "temperature_zone": table_data.get("temperature_zone", "moderate"),
            "wheelchair_accessible": bool(table_data.get("wheelchair_accessible", False)),
            "is_available": bool(table_data.get("is_available", True)),
            "x_pos": float(table_data.get("x_pos", 120 + ((table_num - 1) % 5) * 180)),
            "y_pos": float(table_data.get("y_pos", 120 + ((table_num - 1) // 5) * 150)),
            "event_id": self.event_id,
            "PK": self.pk,
            "SK": f"TABLE#{tid}",
            "created_at": now,
            "updated_at": now,
        }
        return self._put("tables", record, must_not_exist=True)

    def update_table(self, table_id: str, updates: Dict[str, Any]) -> Dict[str, Any]:
        existing = self.get_table(table_id)
        if not existing:
            raise NotFoundError(f"Table '{table_id}' not found.")
        merged = {
            **existing,
            **updates,
            "table_id": table_id,
            "PK": self.pk,
            "SK": f"TABLE#{table_id}",
            "updated_at": utc_now_iso(),
        }
        return self._put("tables", merged, must_exist=True)

    def delete_table(self, table_id: str) -> None:
        existing = self.get_table(table_id)
        if not existing:
            raise NotFoundError(f"Table '{table_id}' not found.")
        assigned = self.list_guests(table_id=table_id)
        if assigned:
            raise ConflictError(
                f"Cannot delete table '{table_id}' because {len(assigned)} guest(s) are currently assigned to it."
            )
        self._delete("tables", self.pk, f"TABLE#{table_id}", must_exist=True)

    # ------------------------------------------------------------------
    # Event Settings, Audit Logs, Notifications, Workflow Tracking
    # ------------------------------------------------------------------
    def get_settings(self) -> Dict[str, Any]:
        item = self._get("settings", self.pk, "SETTINGS#MAIN")
        if item:
            return item
        defaults = {
            "PK": self.pk,
            "SK": "SETTINGS#MAIN",
            "event_id": self.event_id,
            "event_name": "Kapoor & Verma Royal Shaadi",
            "event_date": "2026-12-20",
            "venue_name": "Grand Durbar Ballroom, Udaipur Palace",
            "conflict_pairs": [],
            "weights": {
                "family_together": 100,
                "guest_preferences": 40,
                "stability": 35,
                "balance": 15,
            },
            "updated_at": utc_now_iso(),
        }
        return self._put("settings", defaults)

    def update_settings(self, updates: Dict[str, Any]) -> Dict[str, Any]:
        current = self.get_settings()
        merged = {
            **current,
            **updates,
            "PK": self.pk,
            "SK": "SETTINGS#MAIN",
            "event_id": self.event_id,
            "updated_at": utc_now_iso(),
        }
        return self._put("settings", merged)

    def add_audit_log(self, actor: str, action: str, details: Dict[str, Any]) -> Dict[str, Any]:
        now = utc_now_iso()
        log_id = uuid.uuid4().hex[:8]
        record = {
            "PK": self.pk,
            "SK": f"AUDIT#{now}#{log_id}",
            "audit_id": log_id,
            "actor": actor,
            "action": action,
            "details": details,
            "created_at": now,
        }
        return self._put("settings", record)

    def list_audit_logs(self, limit: int = 50) -> List[Dict[str, Any]]:
        return self._query("settings", pk_value=self.pk, sk_prefix="AUDIT#", reverse=True, limit=limit)

    def add_notification(self, title: str, message: str, severity: str = "info") -> Dict[str, Any]:
        now = utc_now_iso()
        nid = uuid.uuid4().hex[:8]
        record = {
            "PK": self.pk,
            "SK": f"NOTIF#{now}#{nid}",
            "notification_id": nid,
            "title": title,
            "message": message,
            "severity": severity,
            "read": False,
            "created_at": now,
        }
        return self._put("settings", record)

    def list_notifications(self, limit: int = 30) -> List[Dict[str, Any]]:
        return self._query("settings", pk_value=self.pk, sk_prefix="NOTIF#", reverse=True, limit=limit)

    def save_workflow_run(self, execution_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
        now = utc_now_iso()
        record = {
            **data,
            "PK": self.pk,
            "SK": f"WORKFLOW#{execution_id}",
            "execution_id": execution_id,
            "updated_at": now,
        }
        return self._put("settings", record)

    def list_workflow_runs(self, limit: int = 20) -> List[Dict[str, Any]]:
        return self._query(
            "settings", pk_value=self.pk, sk_prefix="WORKFLOW#", reverse=True, limit=limit
        )

    def add_checkin_event(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        now = utc_now_iso()
        cid = uuid.uuid4().hex[:8].upper()
        record = {
            **payload,
            "PK": self.pk,
            "SK": f"CHECKIN#{now}#{cid}",
            "checkin_id": cid,
            "created_at": now,
        }
        return self._put("settings", record)

    def list_checkin_events(self, limit: int = 50) -> List[Dict[str, Any]]:
        return self._query(
            "settings", pk_value=self.pk, sk_prefix="CHECKIN#", reverse=True, limit=limit
        )

    def create_capacity_request(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        now = utc_now_iso()
        rid = f"CAP-{uuid.uuid4().hex[:8].upper()}"
        record = {
            **payload,
            "PK": self.pk,
            "SK": f"CAPREQ#{rid}",
            "request_id": rid,
            "status": payload.get("status", "pending_admin_approval"),
            "created_at": now,
            "updated_at": now,
        }
        return self._put("settings", record)

    def list_capacity_requests(self, limit: int = 30) -> List[Dict[str, Any]]:
        reqs = self._query(
            "settings", pk_value=self.pk, sk_prefix="CAPREQ#", reverse=True, limit=limit
        )
        reqs.sort(key=lambda r: str(r.get("created_at", "")), reverse=True)
        return reqs

    def get_capacity_request(self, request_id: str) -> Optional[Dict[str, Any]]:
        return self._get("settings", self.pk, f"CAPREQ#{request_id}")

    def update_capacity_request(self, request_id: str, updates: Dict[str, Any]) -> Dict[str, Any]:
        existing = self.get_capacity_request(request_id)
        if not existing:
            raise NotFoundError(f"Capacity request '{request_id}' not found.")
        merged = {
            **existing,
            **updates,
            "PK": self.pk,
            "SK": f"CAPREQ#{request_id}",
            "request_id": request_id,
            "updated_at": utc_now_iso(),
        }
        return self._put("settings", merged, must_exist=True)

    def get_idempotency_record(self, idempotency_key: str) -> Optional[Dict[str, Any]]:
        if not idempotency_key:
            return None
        return self._get("settings", self.pk, f"IDEMP#{idempotency_key}")

    def save_idempotency_record(self, idempotency_key: str, payload: Dict[str, Any]) -> None:
        if not idempotency_key:
            return
        self._put(
            "settings",
            {
                "PK": self.pk,
                "SK": f"IDEMP#{idempotency_key}",
                "idempotency_key": idempotency_key,
                "response": payload,
                "created_at": utc_now_iso(),
            },
        )

    # ------------------------------------------------------------------
    # Seating Plans & Transactional Assignments (with Optimistic Locking)
    # ------------------------------------------------------------------
    def list_seating_plans(self, limit: int = 25) -> List[Dict[str, Any]]:
        return self._query("plans", pk_value=self.pk, sk_prefix="PLAN#", reverse=True, limit=limit)

    def get_seating_plan_by_id(self, plan_id: str) -> Optional[Dict[str, Any]]:
        plan = self._get("plans", self.pk, f"PLAN#{plan_id}")
        if not plan:
            return None
        plan["assignments"] = self.get_plan_assignments(plan_id)
        return plan

    def get_current_seating_plan(self) -> Optional[Dict[str, Any]]:
        pointer = self._get("plans", self.pk, "CURRENT_PLAN")
        if pointer and pointer.get("plan_id"):
            plan = self._get("plans", self.pk, f"PLAN#{pointer['plan_id']}")
            if plan:
                assignments = self.get_plan_assignments(pointer["plan_id"])
                plan["assignments"] = assignments
                plan["plan_version"] = pointer.get("plan_version", plan.get("plan_version", 1))
                return plan
        return None

    def get_plan_assignments(self, plan_id: str) -> List[Dict[str, Any]]:
        return self._query("assignments", pk_value=f"{self.pk}#PLAN#{plan_id}", sk_prefix="ASSIGN#")

    def _parallel_batch_put(self, table_key: str, items: List[Dict[str, Any]]) -> None:
        if not items:
            return
        table = self._tables[table_key]
        chunks = [items[i : i + 100] for i in range(0, len(items), 100)]

        def _write_chunk(chunk: List[Dict[str, Any]]) -> None:
            with table.batch_writer() as batch:
                for row in chunk:
                    batch.put_item(Item=_to_dynamo(row))

        if len(chunks) == 1:
            _write_chunk(chunks[0])
            return
        with ThreadPoolExecutor(max_workers=min(6, len(chunks))) as pool:
            list(pool.map(_write_chunk, chunks))

    def save_valid_seating_plan(
        self,
        plan_metadata: Dict[str, Any],
        assignments: List[Dict[str, Any]],
        actor: str = "system",
        expected_version: Optional[int] = None,
        known_guests: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """Atomically persist a validated seating plan with optimistic concurrency control."""
        now = utc_now_iso()
        current_pointer = self._get("plans", self.pk, "CURRENT_PLAN")
        current_version = int((current_pointer or {}).get("plan_version", 0))
        if expected_version is not None and current_version != int(expected_version):
            raise ConflictError(
                f"Concurrent seating update detected (expected version {expected_version}, current is {current_version}). Refresh and retry.",
                details={"expected_version": expected_version, "current_version": current_version},
            )
        next_version = current_version + 1
        plan_id = plan_metadata.get("plan_id") or f"PLN-{now[:19].replace(':', '')}-{uuid.uuid4().hex[:4].upper()}"
        plan_record = {
            **plan_metadata,
            "PK": self.pk,
            "SK": f"PLAN#{plan_id}",
            "plan_id": plan_id,
            "plan_version": next_version,
            "event_id": self.event_id,
            "is_valid": True,
            "created_by": actor,
            "created_at": now,
        }
        pointer_record = {
            "PK": self.pk,
            "SK": "CURRENT_PLAN",
            "plan_id": plan_id,
            "plan_version": next_version,
            "updated_at": now,
        }

        assignment_items: List[Dict[str, Any]] = []
        assign_by_guest: Dict[str, Dict[str, Any]] = {}
        for item in assignments:
            gid = item["guest_id"]
            assign_by_guest[gid] = item
            assignment_items.append(
                {
                    **item,
                    "PK": f"{self.pk}#PLAN#{plan_id}",
                    "SK": f"ASSIGN#{gid}",
                    "plan_id": plan_id,
                    "event_id": self.event_id,
                    "updated_at": now,
                }
            )

        if not self.use_aws:
            with _LOCAL_LOCK:
                latest_pointer = self._local["plans"].get_item(self.pk, "CURRENT_PLAN")
                latest_ver = int((latest_pointer or {}).get("plan_version", 0))
                if expected_version is not None and latest_ver != int(expected_version):
                    raise ConflictError(
                        f"Concurrent seating update conflict (expected version {expected_version}, found {latest_ver})."
                    )
                self._local["plans"].put_item(plan_record)
                self._local["plans"].put_item(pointer_record)
                self._local["assignments"].batch_replace_pk(
                    f"{self.pk}#PLAN#{plan_id}", assignment_items
                )
        else:
            # Write plan and assignment rows before atomically activating CURRENT_PLAN pointer
            self._put("plans", plan_record)
            self._parallel_batch_put("assignments", assignment_items)

            pointer_put: Dict[str, Any] = {
                "TableName": self.cfg.plans_table,
                "Item": self._serialize_low_level(_to_dynamo(pointer_record)),
            }
            if expected_version is not None:
                if int(expected_version) == 0:
                    pointer_put["ConditionExpression"] = "attribute_not_exists(SK)"
                else:
                    pointer_put["ConditionExpression"] = "plan_version = :expected_ver"
                    pointer_put["ExpressionAttributeValues"] = {
                        ":expected_ver": {"N": str(int(expected_version))}
                    }
            try:
                self._client.transact_write_items(
                    TransactItems=[{"Put": pointer_put}]
                )
            except ClientError as exc:
                if "ConditionalCheckFailed" in str(exc) or "TransactionCanceledException" in str(exc):
                    raise ConflictError(
                        "Concurrent seating update detected in DynamoDB; refresh and retry."
                    ) from exc
                raise

        # Sync assigned_table_id / assigned_seat_number onto Guests table in parallel batches
        all_guests = known_guests if known_guests is not None else self.list_guests()
        updated_guests: List[Dict[str, Any]] = []
        for guest in all_guests:
            gid = guest["guest_id"]
            assigned = assign_by_guest.get(gid)
            new_tid = assigned["table_id"] if assigned else None
            new_seat = assigned["seat_number"] if assigned else None
            if guest.get("assigned_table_id") != new_tid or guest.get("assigned_seat_number") != new_seat:
                merged_guest = {
                    **guest,
                    "assigned_table_id": new_tid,
                    "assigned_seat_number": new_seat,
                    "updated_at": now,
                }
                updated_guests.append(self._decorate_guest_keys(merged_guest))

        if updated_guests:
            if not self.use_aws:
                self._local["guests"].batch_upsert(updated_guests)
            else:
                self._parallel_batch_put("guests", updated_guests)

        plan_record["assignments"] = [_from_dynamo(a) for a in assignment_items]
        return plan_record

    @staticmethod
    def _serialize_low_level(item: Dict[str, Any]) -> Dict[str, Any]:
        from boto3.dynamodb.types import TypeSerializer

        serializer = TypeSerializer()
        return {k: serializer.serialize(v) for k, v in item.items()}
