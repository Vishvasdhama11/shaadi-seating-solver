"""Lambda handler: ai_assistant & demo scenarios (POST /ai/assistant, POST /demo/scenario)."""

import json
import logging
import random
import uuid
from typing import Any, Dict, List

import boto3

from backend.shared.config import get_config
from backend.shared.database import utc_now_iso
from backend.shared.errors import ValidationError, parse_json_body, success_response
from backend.shared.handler_utils import get_origin, handle_lambda
from backend.shared.notifications import notify_admin
from backend.shared.optimizer import _normalize_conflict_pairs, analyze_infeasibility, find_best_seats_for_walkins, validate_seating_plan
from backend.shared.validators import get_section_name, is_child_guest, is_grandparent_guest, sanitize_text
from backend.shared.workflow import run_seating_workflow
from scripts.seed_data import build_sample_dataset

logger = logging.getLogger("shaadi.ai")
logger.setLevel(logging.INFO)


def _gather_wedding_context(db) -> Dict[str, Any]:
    guests = db.list_guests()
    tables = db.list_tables()
    families = db.list_families()
    settings = db.get_settings()
    current_plan = db.get_current_seating_plan()
    cap_requests = db.list_capacity_requests(limit=10)

    confirmed = [g for g in guests if g.get("rsvp_status") == "confirmed"]
    declined = [g for g in guests if g.get("rsvp_status") == "cancelled"]
    pending = [g for g in guests if g.get("rsvp_status") == "pending"]
    checked_in = [g for g in guests if g.get("checkin_status") == "checked_in"]
    no_shows = [g for g in guests if g.get("checkin_status") == "no_show"]
    walk_ins = [g for g in guests if g.get("is_walk_in")]
    extras = [g for g in guests if g.get("is_extra_guest")]
    seated = [g for g in guests if g.get("assigned_table_id")]
    unseated_confirmed = [g for g in confirmed if not g.get("assigned_table_id")]

    avail_tables = [t for t in tables if t.get("is_available", True)]
    total_cap = sum(int(t.get("capacity", 0)) for t in avail_tables)
    warm_cap = sum(int(t.get("capacity", 0)) for t in avail_tables if t.get("temperature_zone") == "warm")
    wc_cap = sum(int(t.get("capacity", 0)) for t in avail_tables if t.get("wheelchair_accessible"))

    gp_confirmed = [g for g in confirmed if is_grandparent_guest(g)]
    wc_confirmed = [g for g in confirmed if g.get("wheelchair_required")]
    children_confirmed = [g for g in confirmed if is_child_guest(g)]

    assignments = (current_plan or {}).get("assignments", [])
    validation = validate_seating_plan(assignments, guests, tables, settings, require_all_confirmed=False)
    conflict_pairs = _normalize_conflict_pairs(settings, guests)
    pre_conflicts, pre_suggestions = analyze_infeasibility(
        confirmed, avail_tables, conflict_pairs, fallback_if_empty=False
    )

    # Identify tables with open seats or reclaimable no-show seats
    by_table: Dict[str, List[Dict[str, Any]]] = {}
    for g in seated:
        by_table.setdefault(g["assigned_table_id"], []).append(g)

    underutilized = []
    reclaimable_tables = []
    for t in avail_tables:
        tid = t["table_id"]
        members = by_table.get(tid, [])
        cap = int(t.get("capacity", 0))
        free = max(0, cap - len(members))
        ns_cnt = sum(1 for m in members if m.get("checkin_status") == "no_show")
        if free >= 3:
            underutilized.append(
                {
                    "table_name": t.get("table_name"),
                    "section": get_section_name(t.get("location")),
                    "free_seats": free,
                    "zone": t.get("temperature_zone"),
                }
            )
        if ns_cnt > 0:
            reclaimable_tables.append(
                {
                    "table_name": t.get("table_name"),
                    "no_shows": ns_cnt,
                    "free_seats": free,
                }
            )

    return {
        "counts": {
            "total_invited": len(guests),
            "confirmed": len(confirmed),
            "declined": len(declined),
            "pending": len(pending),
            "checked_in": len(checked_in),
            "no_shows": len(no_shows),
            "walk_ins": len(walk_ins),
            "extra_guests": len(extras),
            "seated": len(seated),
            "unseated_confirmed": len(unseated_confirmed),
            "total_capacity": total_cap,
            "available_seats": max(0, total_cap - len(seated)),
            "warm_zone_capacity": warm_cap,
            "grandparents_confirmed": len(gp_confirmed),
            "wheelchair_capacity": wc_cap,
            "wheelchair_confirmed": len(wc_confirmed),
            "children_confirmed": len(children_confirmed),
            "families": len(families),
            "pending_capacity_approvals": len([r for r in cap_requests if r.get("status") == "pending_admin_approval"]),
        },
        "validation": validation,
        "capacity_conflicts": pre_conflicts,
        "capacity_suggestions": pre_suggestions,
        "underutilized_tables": underutilized[:5],
        "reclaimable_tables": reclaimable_tables[:5],
        "plan_score": (current_plan or {}).get("score"),
    }


def _build_local_assistant_reply(question: str, mode: str, ctx: Dict[str, Any]) -> Dict[str, Any]:
    c = ctx["counts"]
    utilization = round((c["seated"] / c["total_capacity"]) * 100, 1) if c["total_capacity"] else 0.0

    insights = [
        f"Attendance Pulse: {c['confirmed']} confirmed, {c['declined']} declined, {c['pending']} pending out of {c['total_invited']} invited.",
        f"Live Gate Check-In: {c['checked_in']} checked in, {c['no_shows']} marked no-show, {c['walk_ins']} walk-in(s), and {c['extra_guests']} extra family member(s).",
        f"Venue Capacity: {c['seated']}/{c['total_capacity']} seats occupied ({utilization}% utilization, {c['available_seats']} open seats).",
        f"Hard-Constraint Safety: {c['grandparents_confirmed']} grandparent(s) protected in {c['warm_zone_capacity']} warm-zone seats; {c['wheelchair_confirmed']} wheelchair guest(s) in {c['wheelchair_capacity']} accessible seats.",
    ]

    recommendations = []
    if c["unseated_confirmed"] > 0:
        recommendations.append(
            f"{c['unseated_confirmed']} confirmed guest(s) are currently unseated. Run CP-SAT Auto-Seating to place them without violating hard constraints."
        )
    if c["no_shows"] > 0 and ctx["reclaimable_tables"]:
        top_ns = ctx["reclaimable_tables"][0]
        recommendations.append(
            f"{c['no_shows']} confirmed guest(s) are marked no-show (e.g., {top_ns['no_shows']} at {top_ns['table_name']}). Reclaiming no-show seats frees capacity for walk-ins without adding chairs."
        )
    if c["pending_capacity_approvals"] > 0:
        recommendations.append(
            f"{c['pending_capacity_approvals']} walk-in capacity request(s) await Admin approval in the Check-In Desk."
        )
    if ctx["capacity_conflicts"]:
        recommendations.extend(ctx["capacity_suggestions"])
    if not ctx["validation"]["valid"]:
        recommendations.append(
            f"{ctx['validation']['violation_count']} hard-constraint violation(s) detected in the current plan. Re-run CP-SAT Auto-Seating to resolve safely."
        )
    if not recommendations:
        recommendations.append(
            "All hard constraints (capacity, grandparent warm zones, wheelchair accessibility, conflict pairs, and child-guardian rules) are 100% satisfied."
        )

    q_lower = question.lower()
    if mode == "conflicts" or "conflict" in q_lower or "issue" in q_lower or "problem" in q_lower:
        if ctx["capacity_conflicts"] or not ctx["validation"]["valid"]:
            summary = "Seating Constraint Diagnostic: " + " ".join(
                [x["message"] for x in ctx["capacity_conflicts"]]
                + [v["message"] for v in ctx["validation"].get("violations", [])]
            )
        else:
            summary = (
                f"Zero hard-constraint conflicts detected across {c['seated']} seated guests. "
                f"All {c['grandparents_confirmed']} grandparents are in warm zones, {c['wheelchair_confirmed']} wheelchair guests have accessible tables, "
                f"and {c['children_confirmed']} children are seated with adult guardians."
            )
    elif mode == "patterns" or "pattern" in q_lower or "attendance" in q_lower or "no-show" in q_lower:
        no_show_rate = round((c["no_shows"] / max(1, c["confirmed"])) * 100, 1)
        summary = (
            f"Attendance Pattern Summary: {c['checked_in']} of {c['confirmed']} confirmed guests have arrived "
            f"({c['no_shows']} no-shows, {no_show_rate}% no-show rate), alongside {c['walk_ins']} unexpected walk-in(s) and "
            f"{c['extra_guests']} extra family member(s). Declined RSVPs freed {c['declined']} seats."
        )
    else:
        summary = (
            f"Wedding Operations Summary: {c['seated']} guests seated at {utilization}% venue utilization ({c['available_seats']} seats open). "
            + recommendations[0]
        )

    return {
        "answer": summary,
        "insights": insights,
        "recommendations": recommendations,
        "guardrail_note": "Advisory only: Generative AI cannot override OR-Tools hard seating constraints.",
        "provider": "local_rule_engine",
        "bedrock_configured": False,
    }


def _invoke_bedrock(question: str, mode: str, ctx: Dict[str, Any], cfg) -> Dict[str, Any]:
    client = boto3.client("bedrock-runtime", region_name=cfg.bedrock_region)
    system_prompt = (
        "You are an AI Wedding Seating & Operations Assistant for Shaadi Seating Solver. "
        "Explain seating conflicts, summarize attendance patterns, and suggest safe seating adjustments. "
        "CRITICAL RULE: Never suggest or authorize violating hard constraints (table capacity, grandparent warm-zone, "
        "wheelchair accessibility, conflicting guest separation, or child-guardian co-seating). Be concise and actionable."
    )
    user_prompt = (
        f"Mode: {mode}\n"
        f"Question: {question}\n"
        f"Live Aggregated Wedding Metrics (no PII): {json.dumps(ctx, default=str)}"
    )
    resp = client.converse(
        modelId=cfg.bedrock_model_id,
        system=[{"text": system_prompt}],
        messages=[{"role": "user", "content": [{"text": user_prompt}]}],
        inferenceConfig={"maxTokens": 450, "temperature": 0.2},
    )
    text_blocks = resp.get("output", {}).get("message", {}).get("content", [])
    answer = "\n".join(b.get("text", "") for b in text_blocks if b.get("text")).strip()
    local_base = _build_local_assistant_reply(question, mode, ctx)
    return {
        **local_base,
        "answer": answer or local_base["answer"],
        "provider": "amazon_bedrock",
        "model_id": cfg.bedrock_model_id,
        "bedrock_configured": True,
    }


def _run_demo_scenario(db, scenario: str, actor: str) -> Dict[str, Any]:
    # Always start from deterministic 400-guest baseline so scenario is repeatable for hackathon judges
    guests, tables, families, conflict_pairs = build_sample_dataset(400)

    if not db.use_aws:
        import os

        from backend.shared.database import DatabaseClient

        data_dir = db.cfg.local_data_dir
        if os.path.exists(data_dir):
            for fname in os.listdir(data_dir):
                if fname.endswith(".json"):
                    os.remove(os.path.join(data_dir, fname))
        db = DatabaseClient(event_id=db.event_id)
    else:
        for existing_g in db.list_guests():
            db.delete_guest(existing_g["guest_id"])

    for fam in families:
        db.save_family(fam)
    for tbl in tables:
        if not db.get_table(tbl["table_id"]):
            db.create_table(tbl)
    for g in guests:
        if not db.get_guest(g["guest_id"]):
            db.create_guest(g)

    db.update_settings(
        {
            "event_name": "Kapoor & Verma Royal Shaadi (Demo)",
            "event_date": "2026-12-20",
            "venue_name": "Grand Durbar Ballroom, Udaipur Palace",
            "conflict_pairs": conflict_pairs,
            "is_demo_data": True,
        }
    )

    # Solve baseline 400-guest plan
    initial_res = run_seating_workflow(db, actor=actor, trigger="demo_baseline_400", save_plan=True)

    if scenario == "reset_400":
        return {
            "scenario": "reset_400",
            "is_demo_data": True,
            "summary": "Reset to 400-guest baseline dataset with optimal OR-Tools CP-SAT plan.",
            "seated_count": len(initial_res.get("assignments", [])),
            "score": initial_res.get("score"),
        }

    # Simulate Wedding Day Dynamics (declines + no-shows + arrivals + unexpected walk-ins & extra children)
    rng = random.Random(202612)
    all_guests = db.list_guests()
    confirmed = [g for g in all_guests if g.get("rsvp_status") == "confirmed"]
    now = utc_now_iso()

    # 1. Late declines (12 confirmed guests cancel last-minute)
    late_declines = confirmed[10:22]
    for g in late_declines:
        db.update_guest(g["guest_id"], {"rsvp_status": "cancelled", "assigned_table_id": None, "assigned_seat_number": None})

    # 2. Confirmed no-shows (30 guests who confirmed but did not arrive)
    no_shows = confirmed[22:52]
    for g in no_shows:
        db.update_guest(g["guest_id"], {"checkin_status": "no_show"})

    # 3. Real-time arrivals (~180 guests checked in via QR & gate desk)
    arrivals = confirmed[52:232]
    for g in arrivals:
        db.update_guest(
            g["guest_id"],
            {"checkin_status": "checked_in", "checked_in_at": now, "checked_in_by": "gate-scanner@demo"},
        )

    # Recalculate seating after late declines so freed seats open cleanly
    recalc = run_seating_workflow(db, actor=actor, trigger="demo_wedding_day_recalc", save_plan=True)

    # 4. Unexpected walk-ins & extra family members (adults + children)
    walkin_specs = [
        {"full_name": "Vikramaditya Mehta (Walk-in)", "age": 41, "family_id": "FAM-MEHTA", "relationship": "cousin", "is_extra_guest": True},
        {"full_name": "Anvi Mehta (Extra Child)", "age": 8, "guest_type": "child", "is_child": True, "family_id": "FAM-MEHTA", "relationship": "child", "is_extra_guest": True},
        {"full_name": "Suhana Khanna (Walk-in)", "age": 33, "family_id": "FAM-KHANNA", "relationship": "friend", "is_extra_guest": False},
        {"full_name": "Kabir Singhania (Walk-in)", "age": 46, "family_id": "FAM-SINGHANIA", "relationship": "uncle", "is_extra_guest": False},
        {"full_name": "Riya Singhania (Extra Child)", "age": 6, "guest_type": "child", "is_child": True, "family_id": "FAM-SINGHANIA", "relationship": "child", "is_extra_guest": True},
        {"full_name": "Devika Patel (Extra Adult)", "age": 37, "family_id": "FAM-PATEL", "relationship": "aunt", "is_extra_guest": True},
        {"full_name": "Dada Premchand Malhotra (Walk-in Senior)", "age": 79, "family_id": "FAM-MALHOTRA", "relationship": "grandfather", "is_grandparent": True, "wheelchair_required": True, "is_extra_guest": True},
    ]

    walkin_guests = []
    for spec in walkin_specs:
        created = db.create_guest(
            {
                **spec,
                "guest_id": f"WLK-{uuid.uuid4().hex[:6].upper()}",
                "rsvp_status": "confirmed",
                "checkin_status": "checked_in",
                "checked_in_at": now,
                "checked_in_by": actor,
                "is_walk_in": True,
            }
        )
        walkin_guests.append(created)

    current_plan = db.get_current_seating_plan()
    base_assignments = list((current_plan or {}).get("assignments", []))
    placement = find_best_seats_for_walkins(
        incoming_guests=walkin_guests,
        existing_guests=db.list_guests(),
        tables=db.list_tables(),
        current_assignments=base_assignments,
        families=db.list_families(),
        settings=db.get_settings(),
    )

    if placement["proposed_assignments"]:
        new_assigns = base_assignments + placement["proposed_assignments"]
        val = validate_seating_plan(new_assigns, db.list_guests(), db.list_tables(), db.get_settings(), require_all_confirmed=False)
        if val["valid"]:
            db.save_valid_seating_plan(
                plan_metadata={
                    "status": "DEMO_WALKINS_SEATED",
                    "trigger": "demo_wedding_day_400",
                    "score": recalc.get("score"),
                    "explanations": [
                        f"Handled {len(late_declines)} late declines, {len(no_shows)} no-shows, {len(arrivals)} QR check-ins, and seated {len(placement['proposed_assignments'])} walk-in/extra guests without exceeding table capacity."
                    ],
                    "table_occupancy": recalc.get("table_occupancy", []),
                    "unassigned_guests": recalc.get("unassigned_guests", []),
                    "validation": val,
                },
                assignments=new_assigns,
                actor=actor,
            )

    if scenario == "capacity_crunch_demo":
        # Add a large unexpected 14-person baraat overflow party to trigger real Capacity Warning + Admin Approval flow
        crunch_specs = [
            {
                "full_name": f"Baraat Surprise Guest {i}",
                "age": 30 if i > 2 else 7,
                "guest_type": "adult" if i > 2 else "child",
                "is_child": i <= 2,
                "family_id": "FAM-VERMA",
                "rsvp_status": "confirmed",
                "is_walk_in": True,
                "is_extra_guest": True,
            }
            for i in range(1, 15)
        ]
        # Force a realistic full-hall check by disabling 8 empty overflow tables temporarily
        for t in db.list_tables()[37:]:
            db.update_table(t["table_id"], {"is_available": False})
        crunch_check = find_best_seats_for_walkins(
            incoming_guests=[{**s, "guest_id": f"CRUNCH-{idx}"} for idx, s in enumerate(crunch_specs, 1)],
            existing_guests=db.list_guests(),
            tables=db.list_tables(),
            current_assignments=(db.get_current_seating_plan() or {}).get("assignments", []),
            families=db.list_families(),
            settings=db.get_settings(),
        )
        if not crunch_check["feasible"]:
            db.create_capacity_request(
                {
                    "family_id": "FAM-VERMA",
                    "requested_by": "gate-staff@demo",
                    "party_size": len(crunch_specs),
                    "capacity_warning": crunch_check["capacity_warning"],
                    "alternative_tables": crunch_check["alternative_tables"],
                    "pending_guests": crunch_specs,
                }
            )

    notify_admin(
        db,
        event_type="DEMO_SCENARIO",
        title="400-Guest Wedding-Day Simulation Active",
        message=f"Simulated {len(late_declines)} declines, {len(no_shows)} no-shows, {len(arrivals)} check-ins, and {len(walkin_guests)} walk-ins.",
        severity="info",
    )

    return {
        "scenario": scenario,
        "is_demo_data": True,
        "late_declines": len(late_declines),
        "no_shows": len(no_shows),
        "checked_in": len(arrivals) + len(placement["proposed_assignments"]),
        "walk_ins_seated": len(placement["proposed_assignments"]),
        "score": recalc.get("score"),
        "summary": (
            f"Demo Scenario Complete: {len(late_declines)} late declines recalculated, "
            f"{len(no_shows)} confirmed no-shows tracked, {len(arrivals)} arrivals checked in, "
            f"and {len(placement['proposed_assignments'])} walk-in/extra guests seated safely within capacity."
        ),
    }


def lambda_handler(event: Dict[str, Any], context: Any = None) -> Dict[str, Any]:
    path = str(event.get("path", ""))

    if path.endswith("/demo/scenario"):
        def _demo(evt, db, user):
            origin = get_origin(evt)
            payload = parse_json_body(evt)
            scenario = str(payload.get("scenario") or "wedding_day_400").strip().lower()
            if scenario not in {"wedding_day_400", "capacity_crunch_demo", "reset_400"}:
                raise ValidationError("scenario must be wedding_day_400, capacity_crunch_demo, or reset_400.")
            actor = user.email if user else "admin"
            res = _run_demo_scenario(db, scenario, actor)
            return success_response(res, message=res["summary"], origin=origin)

        return handle_lambda(event, context, _demo, required_roles=["admin"])

    def _assist(evt, db, user):
        origin = get_origin(evt)
        payload = parse_json_body(evt)
        question = sanitize_text(payload.get("question") or "Summarize attendance and seating health.", max_len=400)
        mode = str(payload.get("mode") or "chat").strip().lower()
        ctx = _gather_wedding_context(db)
        cfg = get_config()

        if cfg.bedrock_model_id and cfg.storage_backend.lower() in {"aws", "dynamodb"}:
            try:
                reply = _invoke_bedrock(question, mode, ctx, cfg)
                return success_response({**reply, "metrics": ctx["counts"]}, origin=origin)
            except Exception as exc:
                logger.warning("Bedrock invocation failed, falling back to local diagnostic engine: %s", exc)

        reply = _build_local_assistant_reply(question, mode, ctx)
        return success_response({**reply, "metrics": ctx["counts"]}, origin=origin)

    return handle_lambda(event, context, _assist, required_roles=["admin", "staff"])
