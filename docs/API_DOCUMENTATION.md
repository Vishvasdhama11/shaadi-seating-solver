# API Documentation

All protected endpoints require `Authorization: Bearer <token>` and optional `X-Event-Id: <event_id>`.
- `admin` group: full read/write access.
- `staff` group: read-only (`GET`) access.

## Endpoints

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

### RSVP, Reports & Settings
- `POST /rsvp/update` — Update guest RSVP and automatically recalculate seating.
- `GET /reports/seating?format=json|csv|pdf` — Export final seating chart & sub-reports.
- `GET /dashboard` — Live statistics, notifications, audit logs.
- `GET /settings` | `PUT /settings` — Manage event metadata, conflict pairs, and soft weights.
