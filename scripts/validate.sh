#!/usr/bin/env bash
set -euo pipefail

STACK_NAME="${STACK_NAME:-shaadi-seating-solver-dev}"
AWS_REGION="${AWS_REGION:-us-east-1}"

echo "Validating local optimizer & test suite..."
python scripts/validate.py
pytest -q

if command -v aws >/dev/null 2>&1; then
  echo "Checking CloudFormation stack ${STACK_NAME}..."
  aws cloudformation describe-stacks \
    --stack-name "${STACK_NAME}" \
    --region "${AWS_REGION}" \
    --query "Stacks[0].StackStatus"
else
  echo "AWS CLI not installed; skipped live AWS stack verification."
fi
