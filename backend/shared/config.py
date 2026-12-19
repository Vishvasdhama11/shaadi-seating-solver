"""Environment-based configuration for Shaadi Seating Solver."""

import os
from dataclasses import dataclass, field
from typing import List


@dataclass(frozen=True)
class AppConfig:
    """Central configuration loaded from environment variables."""

    app_env: str = field(default_factory=lambda: os.getenv("APP_ENV", "local"))
    storage_backend: str = field(default_factory=lambda: os.getenv("STORAGE_BACKEND", "local"))
    local_data_dir: str = field(
        default_factory=lambda: os.getenv("LOCAL_DATA_DIR", os.path.join("backend", ".local_data"))
    )
    aws_region: str = field(default_factory=lambda: os.getenv("AWS_REGION", "us-east-1"))
    default_event_id: str = field(
        default_factory=lambda: os.getenv("EVENT_ID", "shaadi-2026-royal-palace")
    )

    guests_table: str = field(
        default_factory=lambda: os.getenv("DYNAMODB_GUESTS_TABLE", "ShaadiGuests")
    )
    families_table: str = field(
        default_factory=lambda: os.getenv("DYNAMODB_FAMILIES_TABLE", "ShaadiFamilies")
    )
    tables_table: str = field(
        default_factory=lambda: os.getenv("DYNAMODB_TABLES_TABLE", "ShaadiTables")
    )
    plans_table: str = field(
        default_factory=lambda: os.getenv("DYNAMODB_PLANS_TABLE", "ShaadiSeatingPlans")
    )
    assignments_table: str = field(
        default_factory=lambda: os.getenv("DYNAMODB_ASSIGNMENTS_TABLE", "ShaadiSeatingAssignments")
    )
    settings_table: str = field(
        default_factory=lambda: os.getenv("DYNAMODB_SETTINGS_TABLE", "ShaadiEventSettings")
    )
    dynamodb_endpoint_url: str = field(
        default_factory=lambda: os.getenv("DYNAMODB_ENDPOINT_URL", "")
    )

    s3_reports_bucket: str = field(
        default_factory=lambda: os.getenv("S3_REPORTS_BUCKET", "")
    )
    sns_admin_topic_arn: str = field(
        default_factory=lambda: os.getenv("SNS_ADMIN_TOPIC_ARN", "")
    )
    step_functions_arn: str = field(
        default_factory=lambda: os.getenv("STEP_FUNCTIONS_STATE_MACHINE_ARN", "")
    )
    bedrock_model_id: str = field(
        default_factory=lambda: os.getenv("BEDROCK_MODEL_ID", "")
    )
    bedrock_region: str = field(
        default_factory=lambda: os.getenv("BEDROCK_REGION", os.getenv("AWS_REGION", "us-east-1"))
    )
    qr_signing_secret: str = field(
        default_factory=lambda: os.getenv(
            "QR_SIGNING_SECRET",
            "local-dev-shaadi-qr-hmac-secret-not-for-prod"
            if os.getenv("APP_ENV", "local").lower() == "local"
            else "",
        )
    )
    frontend_base_url: str = field(
        default_factory=lambda: os.getenv("FRONTEND_BASE_URL", "http://localhost:5173").rstrip("/")
    )

    cognito_user_pool_id: str = field(
        default_factory=lambda: os.getenv("COGNITO_USER_POOL_ID", "")
    )
    cognito_client_id: str = field(
        default_factory=lambda: os.getenv("COGNITO_CLIENT_ID", "")
    )
    cognito_region: str = field(
        default_factory=lambda: os.getenv("COGNITO_REGION", "us-east-1")
    )
    allow_dev_auth: bool = field(
        default_factory=lambda: os.getenv(
            "ALLOW_DEV_AUTH",
            "true" if os.getenv("APP_ENV", "local").lower() == "local" else "false",
        ).lower()
        == "true"
    )
    cors_allowed_origins: List[str] = field(
        default_factory=lambda: [
            origin.strip()
            for origin in os.getenv(
                "CORS_ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
            ).split(",")
            if origin.strip()
        ]
    )


def get_config() -> AppConfig:
    """Return a fresh AppConfig instance reflecting current environment variables."""
    return AppConfig()
