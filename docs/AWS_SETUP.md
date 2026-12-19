# AWS Setup & Deployment Guide (Shaadi Seating Solver 2.0)

## Prerequisites
- AWS Account with IAM permissions for CloudFormation, Lambda, API Gateway, DynamoDB, Cognito, Step Functions, S3, SNS, EventBridge, ECR, and CloudWatch
- AWS CLI v2 (`brew install awscli` + `aws configure`)
- AWS SAM CLI (`brew install aws-sam-cli`)
- Docker Desktop running locally (`docker info`) for container-image Lambdas (`OR-Tools` & `qrcode`)
- Node.js 20+ and Python 3.12+

## Resources Provisioned & Cost Awareness
Deploying `infrastructure/template.yaml` creates:
- **Amazon Cognito**: User Pool, App Client, `admin` and `staff` groups.
- **Amazon DynamoDB**: 6 On-Demand (`PAY_PER_REQUEST`) tables (`ShaadiGuests` with 3 GSIs, `ShaadiFamilies`, `ShaadiTables`, `ShaadiSeatingPlans`, `ShaadiSeatingAssignments`, `ShaadiEventSettings`).
- **AWS Lambda + API Gateway**: Serverless handlers (zip CRUD + container-image OR-Tools/QR handlers) + Cognito-protected REST API (with token-scoped `/public/invite*` routes).
- **AWS Step Functions**: `ShaadiSeatingWorkflow` 8-step state machine.
- **Amazon EventBridge**: `DailyRsvpReminderSchedule` triggering `RsvpReminderFunction` -> SNS.
- **Amazon S3 + SNS + CloudWatch**: Encrypted private bucket, admin alerts topic, 14-day LogGroups, and API 5XX alarm.
- **Amazon Bedrock (Optional)**: Scoped `bedrock:InvokeModel` permission when `BedrockModelId` is set (e.g. `amazon.nova-lite-v1:0`).

## Step 1: Deploy Backend via AWS SAM
```bash
chmod +x scripts/deploy.sh
./scripts/deploy.sh
```
Copy the `ApiEndpoint`, `CognitoUserPoolId`, and `CognitoClientId` values printed in CloudFormation Outputs.

## Step 2: Seed DynamoDB on AWS (Optional for Live Demo)
```bash
STORAGE_BACKEND=dynamodb AWS_REGION=us-east-1 .venv/bin/python scripts/seed_data.py
```

## Step 3: Host Frontend on AWS Amplify
1. Push your repo to GitHub.
2. Open **AWS Amplify Console → Create new app → Host web app**, connect the repo (`amplify.yml` is already configured).
3. Add these environment variables in Amplify (never place AWS secret keys in frontend):
   - `VITE_API_BASE_URL` = `<ApiEndpoint output from SAM>`
   - `VITE_EVENT_ID` = `shaadi-2026-royal-palace`
   - `VITE_AUTH_MODE` = `cognito`
   - `VITE_COGNITO_DOMAIN` = `<Your Cognito Hosted UI Domain>`
   - `VITE_COGNITO_USER_POOL_ID` = `<CognitoUserPoolId>`
   - `VITE_COGNITO_CLIENT_ID` = `<CognitoClientId>`
   - `VITE_COGNITO_REGION` = `us-east-1`
4. Update `CORS_ALLOWED_ORIGINS` on your SAM deployment to your Amplify `https://...amplifyapp.com` URL and re-run `./scripts/deploy.sh`.

## Step 4: Admin & Staff Accounts (Amazon Cognito)
Self-registration is disabled (`AllowAdminCreateUserOnly: true`).
- Create initial Admin accounts in Cognito (`admin` group).
- Once signed in as Admin, open **Settings → Event Staff Accounts (Amazon Cognito)** to create or delete `staff` accounts directly from the UI (provisioned with verified email and permanent initial passwords).
- Staff members can reset forgotten passwords anytime on the Login page via **Forgot or Reset Password via AWS Cognito?** (6-digit email OTP verification).
