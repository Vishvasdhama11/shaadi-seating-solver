"""Extensible administrator notification service (in-app DynamoDB log + Amazon SNS)."""

import json
import logging
from typing import Any, Dict, Optional

import boto3

from backend.shared.config import get_config
from backend.shared.database import DatabaseClient

logger = logging.getLogger("shaadi.notifications")
logger.setLevel(logging.INFO)


def notify_admin(
    db: DatabaseClient,
    event_type: str,
    title: str,
    message: str,
    severity: str = "info",
    metadata: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Persist notification in EventSettings and publish to Amazon SNS if configured."""
    record = db.add_notification(title=title, message=message, severity=severity)
    cfg = get_config()

    if cfg.sns_admin_topic_arn and cfg.storage_backend.lower() in {"aws", "dynamodb"}:
        try:
            sns = boto3.client("sns", region_name=cfg.aws_region)
            sns.publish(
                TopicArn=cfg.sns_admin_topic_arn,
                Subject=f"[Shaadi Seating Solver] {title}"[:100],
                Message=json.dumps(
                    {
                        "event_id": db.event_id,
                        "event_type": event_type,
                        "title": title,
                        "message": message,
                        "severity": severity,
                        "metadata": metadata or {},
                    },
                    default=str,
                ),
            )
            record["sns_published"] = True
        except Exception as exc:  # pragma: no cover - external AWS call
            logger.warning("SNS publish failed for %s: %s", event_type, exc)
            record["sns_published"] = False
    else:
        record["sns_published"] = False

    logger.info("Admin notification [%s] %s: %s", severity, title, message)
    return record
