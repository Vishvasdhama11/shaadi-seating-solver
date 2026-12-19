#!/usr/bin/env bash
set -euo pipefail

STACK_NAME="${STACK_NAME:-shaadi-seating-solver-dev}"
AWS_REGION="${AWS_REGION:-us-east-1}"
ENVIRONMENT="${ENVIRONMENT:-dev}"
CORS_ALLOWED_ORIGINS="${CORS_ALLOWED_ORIGINS:-http://localhost:5173}"
BEDROCK_MODEL_ID="${BEDROCK_MODEL_ID:-}"
if [[ -z "${QR_SIGNING_SECRET:-}" ]]; then
  if [[ -f ".aws-sam/.qr_secret" ]]; then
    QR_SIGNING_SECRET="$(cat .aws-sam/.qr_secret)"
  else
    QR_SIGNING_SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"
    mkdir -p .aws-sam
    printf '%s' "${QR_SIGNING_SECRET}" > .aws-sam/.qr_secret
  fi
fi

echo "============================================================"
echo "SHAADI SEATING SOLVER 2.0 - AWS SAM DEPLOYMENT"
echo "============================================================"
echo "This script will create or update the following AWS resources:"
echo "  - Amazon Cognito User Pool, Client, and Admin/Staff Groups"
echo "  - 6 Amazon DynamoDB Tables (Pay-Per-Request billing)"
echo "  - 13 AWS Lambda Functions (1 OR-Tools/QR container + 12 zip CRUD) + API Gateway"
echo "  - 1 AWS Step Functions State Machine (8-step seating pipeline)"
echo "  - 1 Amazon EventBridge Daily RSVP Reminder Rule"
echo "  - 1 Private Amazon S3 Bucket (AES-256) + SNS Topic + CloudWatch Logs/Alarm"
echo ""
echo "Estimated AWS Charges: Covered largely under AWS Free Tier for"
echo "hackathon demos; small charges may apply for ECR container storage,"
echo "DynamoDB requests, Step Functions transitions, and CloudWatch logs."
echo "============================================================"

if [[ "${AUTO_APPROVE:-false}" != "true" ]]; then
  read -r -p "Proceed with sam build and sam deploy? (y/N): " CONFIRM
  if [[ "${CONFIRM}" != "y" && "${CONFIRM}" != "Y" ]]; then
    echo "Deployment cancelled."
    exit 0
  fi
fi

if [[ -d "/Applications/Docker.app/Contents/Resources/bin" ]]; then
  export PATH="/Applications/Docker.app/Contents/Resources/bin:${PATH}"
fi

if [[ -z "${DOCKER_HOST:-}" ]]; then
  if [[ ! -S /var/run/docker.sock ]]; then
    if [[ -S "${HOME}/.docker/run/docker.sock" ]]; then
      export DOCKER_HOST="unix://${HOME}/.docker/run/docker.sock"
    elif [[ -S "${HOME}/.colima/default/docker.sock" ]]; then
      export DOCKER_HOST="unix://${HOME}/.colima/default/docker.sock"
    fi
  fi
fi

echo "[1/3] Validating SAM template..."
sam validate --template-file infrastructure/template.yaml

echo "[2/3] Building SAM application (Docker must be running for container Lambdas)..."
sam build --use-buildkit --cached --template-file infrastructure/template.yaml

# Strip non-runtime directories from zip Lambda build artifacts for fast deployment
for fn_dir in .aws-sam/build/*Function; do
  if [[ -d "${fn_dir}/frontend" ]]; then
    rm -rf "${fn_dir}/frontend" "${fn_dir}/tests" "${fn_dir}/docs" "${fn_dir}/infrastructure"
  fi
done

echo "[3/3] Deploying stack ${STACK_NAME} to ${AWS_REGION}..."
PARAM_OVERRIDES=(
  "EnvironmentName=${ENVIRONMENT}"
  "CorsAllowedOrigins=${CORS_ALLOWED_ORIGINS}"
  "QrSigningSecret=${QR_SIGNING_SECRET}"
)
if [[ -n "${BEDROCK_MODEL_ID}" ]]; then
  PARAM_OVERRIDES+=("BedrockModelId=${BEDROCK_MODEL_ID}")
fi

sam deploy \
  --stack-name "${STACK_NAME}" \
  --region "${AWS_REGION}" \
  --capabilities CAPABILITY_IAM \
  --resolve-s3 \
  --resolve-image-repos \
  --parameter-overrides "${PARAM_OVERRIDES[@]}"

echo "Deployment complete. Stack outputs:"
aws cloudformation describe-stacks \
  --stack-name "${STACK_NAME}" \
  --region "${AWS_REGION}" \
  --query "Stacks[0].Outputs" \
  --output table
