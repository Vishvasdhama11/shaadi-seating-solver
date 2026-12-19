# Shaadi Seating Solver 2.0

**Smart Guests. Smarter Seating. Stress-Free Weddings.**

An enterprise-grade, AWS-native Smart Wedding Guest & Seating Management Platform upgraded from **Shaadi Seating Solver**. Engineered to handle **400+ guests** across venue tables using **Google OR-Tools CP-SAT**, **AWS Amplify**, **Amazon Cognito**, **Amazon API Gateway**, **AWS Lambda**, **Amazon DynamoDB**, **AWS Step Functions**, **Amazon SNS**, **Amazon S3**, **Amazon CloudWatch**, **Amazon EventBridge**, and optional **Amazon Bedrock**.

---

## Core Capabilities

### 1. Smart RSVP & Digital Invitation System
- **Unique Family Invitation Links**: Each family receives an unguessable `rsvp_token` URL (`/?invite=<token>`) with 1-click **Share via WhatsApp** and **Copy Invite Link**.
- **Self-Service Guest Portal (`GUEST` role)**: Families can confirm or decline attendance, specify **adults and children counts**, update dietary/wheelchair/warm-seating needs, add extra family members (duplicate-protected), and immediately view their **Digital QR Seat Passes**.
- **Multi-Role Security**:
  - **Admin**: Full guest/family/table CRUD, OR-Tools optimizer, manual drag-and-drop, capacity override approvals, demo simulator, analytics, settings, and **AWS Cognito Staff Account Management** (create/delete `staff` accounts in **Settings**).
  - **Staff**: Search guests/families, scan & verify QR seat passes, check in guests/families, mark no-shows, and register walk-in guests (restricted from admin overrides, deletions, or settings changes). Staff cannot self-register; accounts are provisioned by Admin and support **AWS Cognito Email OTP Password Reset** directly from the Sign In screen.
  - **Guest**: Token-scoped access solely to their own family invitation, RSVP updates, and QR passes.

### 2. AI Smart Seating Allocation Engine (OR-Tools CP-SAT)
- **Hard Constraints (Never Violated)**:
  - Table capacity limits (`TABLE_CAPACITY`)
  - Grandparents placed strictly in warm zones (`GRANDPARENT_WARM_ZONE`)
  - Wheelchair users placed exclusively at accessible tables (`WHEELCHAIR_ACCESSIBLE`)
  - Conflicting guests/uncles never share a table (`CONFLICTING_GUESTS`)
  - Children seated with their guardian or an accompanying adult (`CHILD_WITH_GUARDIAN`)
  - Cancelled/declined guests excluded (`NO_CANCELLED_GUESTS`)
  - Single seat per guest (`SINGLE_SEAT_PER_GUEST`) & all confirmed seated (`CONFIRMED_GUEST_SEATED`)
- **Soft Preferences (Scored 0–100)**: Family grouping, warm-comfort & section preferences, minimal seat-move stability on late updates, and proportional table balance.
- **Interactive Planner**: HTML5 **drag-and-drop** guest reassignment with live constraint-eligibility highlighting, seat swapping, 3-strategy comparison, undo/redo, plan history restore, and conflict diagnostics.

### 3. Real-Time Gate Check-In, Walk-In & Capacity Guard
- Search guests or families for individual or whole-family check-in.
- Mark **No-Shows** and optionally reclaim their seats for walk-ins.
- Register unexpected **Walk-In Guests** and **Extra Adults/Children**; the engine assigns constraint-compliant seats immediately.
- **Zero Silent Overbooking**: If tables lack capacity or eligible seats, a clear capacity warning is shown with alternative table suggestions and a pending **Admin Approval Request** (to add chairs, open an overflow table, or reclaim no-show seats).

### 4. Zero-PII QR Code Digital Seat Passes
- Generates compact HMAC-SHA256 signed opaque QR tokens (`SSS2.<guest_id>.<event_tag>.<hmac>`, backward-compatible with `SSS1`) containing **no personal information** in the QR code or URL.
- Renders crisp, high-resolution **1080×1520 PNG Digital Seat Pass cards** with Table, Seat, Section, Venue, and optional guest WhatsApp sharing.
- Gate staff scan via camera (`BarcodeDetector` + `jsQR` dual engine in a focused square viewfinder), QR image upload, or token input — automatically blocking **duplicate QR check-ins**.

### 5. Live Wedding Command Center & Hackathon Demo Mode
- Real-time KPIs: Invited, Confirmed, Declined, Pending, Actual Arrivals, No-Shows, Walk-Ins, Extra Guests, Available/Occupied Seats, Utilization %.
- Interactive SVG Attendance Donut Chart, Table Utilization Bars, and Family Distribution feed.
- **One-Click Demo Scenarios** (clearly labeled as Demo Data): Simulate a 400-guest wedding day (declines + no-shows + QR arrivals + walk-ins + capacity crunch).

---

## AWS Cloud Architecture

```
  [React + Vite + Tailwind (AWS Amplify Hosting)]
                         │
      Cognito JWT / Signed Invite Token
                         ▼
     [Amazon API Gateway + Cognito Authorizer]
            │                        │
            ▼                        ▼
   [AWS Lambda Handlers]   [AWS Step Functions (8-Step)]
     │   │   │   │                   │
     ▼   ▼   ▼   ▼                   ▼
 [DynamoDB (6 Tables)]  [S3]  [SNS]  [Bedrock (Optional)]
                                 ▲
                    [Amazon EventBridge]
                 (Daily RSVP Reminder Rule)
```

| AWS Service | Implementation |
|---|---|
| **AWS Amplify** | `amplify.yml` frontend hosting & build pipeline |
| **Amazon Cognito** | `CognitoUserPool`, `admin` & `staff` groups, JWT validation (`backend/shared/auth.py`) |
| **Amazon API Gateway** | REST API (`ShaadiApi` in `infrastructure/template.yaml`) with Cognito Authorizer + token-scoped `/public/invite*` |
| **AWS Lambda** | Serverless Python 3.12 zip & OR-Tools/QR container image handlers |
| **Amazon DynamoDB** | 6 tables (`ShaadiGuests`, `ShaadiFamilies`, `ShaadiTables`, `ShaadiSeatingPlans`, `ShaadiSeatingAssignments`, `ShaadiEventSettings`) |
| **AWS Step Functions** | 8-step constrained seating state machine (`infrastructure/state-machine.asl.json`) |
| **Amazon SNS** | Admin alerts on infeasibility, walk-in capacity warnings, and scheduled reminders (`backend/shared/notifications.py`) |
| **Amazon S3** | Encrypted bucket (`ReportsBucket`) for exported CSV/PDF seating charts |
| **Amazon CloudWatch** | Structured JSON logging, 14-day LogGroups, and `Api5xxAlarm` |
| **Amazon EventBridge** | `DailyRsvpReminderSchedule` triggering `RsvpReminderFunction` |
| **Amazon Bedrock** | Optional `bedrock-runtime` Converse advisor (`BEDROCK_MODEL_ID`); strictly advisory and never overrides hard constraints |

> **Local Demo Mode vs AWS Mode**: When AWS credentials or `STORAGE_BACKEND=dynamodb` are not configured, the backend runs in **Local Mode** (`STORAGE_BACKEND=local`) backed by disk-persisted DynamoDB-structured JSON stores in `backend/.local_data/`. In Local Mode, the AI Advisor uses the deterministic local constraint engine (`bedrock_configured: false`) and SNS/S3/Step Functions record locally rather than calling live AWS endpoints.

---

## Local Setup & Verification

### 1. Environment Setup
```bash
cp .env.example .env
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt pytest moto
```

### 2. Seed 400-Guest Demo Dataset & Start Local API
```bash
python scripts/seed_data.py
python backend/local_server.py
```
API listens on `http://localhost:8000`.

### 3. Start Frontend
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`. Sign in as **Wedding Admin**, **Event Staff**, or open the **Guest RSVP & Digital QR Seat Pass Portal**.

### 4. Run All Tests
```bash
# Backend unit, constraint, security & Moto DynamoDB integration tests
pytest -v

# 400-guest OR-Tools validation
python scripts/validate.py

# Frontend tests, lint & production build
cd frontend
npm test
npm run lint
npm run build
```

---

## AWS Deployment
Review IAM least-privilege policies in `infrastructure/iam/least-privilege-policy.json` and deploy with AWS SAM:
```bash
./scripts/deploy.sh
```
Set `QR_SIGNING_SECRET` (required in production), `BEDROCK_MODEL_ID` (optional, e.g., `amazon.nova-lite-v1:0`), and Cognito/API env vars in Amplify. Never hardcode AWS access keys in source code or frontend bundles.

For detailed guides, see [docs/AWS_SETUP.md](docs/AWS_SETUP.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md).
