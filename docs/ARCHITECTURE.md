# Architecture — Shaadi Seating Solver

## Overview
Shaadi Seating Solver is a serverless, constraint-driven wedding seating platform built for up to 400+ guests.

```
[React + Vite + Tailwind (AWS Amplify Hosting)]
                    │
        Cognito JWT (Authorization: Bearer)
                    ▼
[Amazon API Gateway + Cognito Authorizer]
                    │
        ┌───────────┴───────────┐
        ▼                       ▼
[Lambda CRUD Handlers]   [AWS Step Functions (8-Step Workflow)]
        │                       │
        │                1. ValidateGuestData
        │                2. FetchConfirmedGuests
        │                3. FetchAvailableTables
        │                4. RunSeatingOptimizer (OR-Tools CP-SAT)
        │                5. ValidateSeatingConstraints
        │                6. SaveValidSeatingPlan (Atomic Commit)
        │                7. GenerateReport (CSV / PDF -> S3)
        │                8. NotifyAdmin (Amazon SNS + EventSettings)
        ▼                       ▼
[Amazon DynamoDB (6 Tables + 3 GSIs)]
```

## Hard Constraints vs. Soft Preferences
### Hard Constraints (Strictly Enforced)
1. Never exceed table capacity.
2. Never assign cancelled guests.
3. Grandparents must be assigned to `warm` temperature-zone tables.
4. Wheelchair users must receive `wheelchair_accessible` tables.
5. Configured conflicting uncles never share a table.
6. Every guest is assigned to at most one seat.
7. Children are seated together with their assigned guardian or an eligible accompanying adult (`CHILD_WITH_GUARDIAN`).
8. Every confirmed guest is seated whenever a feasible solution exists; otherwise, an explicit conflict report and actionable admin suggestions are returned without overwriting the last valid plan.

### Soft Preferences (Configurable Weights)
1. Keep family members together (`family_together`).
2. Honor guest warm-zone & family zone preferences (`guest_preferences`).
3. Minimize unnecessary seat/table moves during RSVP replanning (`stability`).
4. Balance table occupancy proportionally (`balance`).
