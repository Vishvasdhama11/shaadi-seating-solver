# API Documentation

All protected endpoints require `Authorization: Bearer <token>` (Amazon Cognito ID token in AWS mode) and optional `X-Event-Id: <event_id>`.
- `admin` group: full read/write access, optimization, overrides, settings, and Cognito staff account management.
- `staff` group: gate check-in, walk-in registration, QR pass verification, and read access to guests/families/tables/seating charts.
- `public`: token-scoped family invitation (`/public/invite*`) and Cognito password reset (`/auth/forgot-password`, `/auth/confirm-forgot-password`).

## Endpoints

### Authentication & Staff Provisioning
- `POST /auth/forgot-password` — Public endpoint initiating AWS Cognito email OTP password reset.
- `POST /auth/confirm-forgot-password` — Public endpoint confirming OTP and setting new password in Cognito.
- `GET /staff` — Admin-only: list `staff` group users in Amazon Cognito.
- `POST /staff` — Admin-only: create a Cognito `staff` user (`email_verified=true`).
- `DELETE /staff?username=<id>` — Admin-only: delete a `staff` user (blocks self/admin deletion).

### Guests
- `GET /guests?search=&family_id=&rsvp_status=` — List/filter guests.
- `POST /guests` — Create single guest (duplicate check enforced).
- `POST /guests/import` — Bulk import `{ csv_text }` or `{ guests: [...] }`.
- `GET /guests/{id}` — Get guest details.
- `PUT /guests/{id}` — Update guest details.
- `DELETE /guests/{id}` — Delete guest.

### Families
- `GET /families` — List families with enriched member lists.
- `POST /families` — Create family group and preferences.
- `PUT /families/{id}` — Update family preferences / split approval.

### Tables
- `GET /tables` — List tables with live occupied/empty seat counts.
- `POST /tables` — Create table (`capacity`, `temperature_zone`, `wheelchair_accessible`, `location`).
- `PUT /tables/{id}` — Update table attributes or floor plan `(x_pos, y_pos)`.
- `DELETE /tables/{id}` — Delete an empty table (409 Conflict if occupied).

### Seating & Validation
- `POST /seating/generate` — Run 8-step Step Functions + OR-Tools CP-SAT pipeline (`save_plan: true|false`).
- `GET /seating/current` — Retrieve active validated plan, history, and workflow runs.
- `POST /seating/validate` — Independently validate assignments against all 7 hard constraints.
- `POST /seating/manual-update` — Move `{ guest_id, table_id }` with hard-constraint guard.

### RSVP, Check-In, QR Passes, Reports & Settings
- `POST /rsvp/update` — Update guest RSVP and automatically recalculate seating.
- `POST /checkin` | `POST /checkin/walkin` | `POST /checkin/approve-override` — Gate check-in, walk-in placement, no-show reclaim, and capacity override approval.
- `GET /qr/pass` | `POST /qr/verify` — Issue and verify Zero-PII HMAC-signed (`SSS2`) QR seat passes.
- `GET /public/invite` | `POST /public/invite/rsvp` — Unauthenticated token-scoped family invitation & RSVP submission.
- `POST /ai/assistant` | `POST /demo/scenario` | `POST /reminders/trigger` — Advisory Bedrock/local conflict assistant, 400-guest demo simulation, and RSVP reminder trigger.
- `GET /reports/seating?format=json|csv|pdf` — Export final seating chart & sub-reports.
- `GET /dashboard` — Live statistics, notifications, audit logs.
- `GET /settings` | `PUT /settings` — Manage event metadata, conflict pairs, and soft weights.
