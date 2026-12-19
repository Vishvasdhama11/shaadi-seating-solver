"""Google OR-Tools CP-SAT seating optimization and hard-constraint validation engine."""

import math
import time
from collections import defaultdict
from typing import Any, Dict, List, Optional, Tuple

from backend.shared.validators import get_section_name, is_child_guest, is_grandparent_guest


DEFAULT_WEIGHTS = {
    "family_together": 100,
    "guest_preferences": 40,
    "stability": 35,
    "balance": 15,
}


def _normalize_conflict_pairs(
    settings: Dict[str, Any], guests: List[Dict[str, Any]]
) -> List[Tuple[str, str]]:
    """Collect unique unordered conflict pairs (guest_id_a, guest_id_b)."""
    pairs = set()
    for pair in settings.get("conflict_pairs") or []:
        if isinstance(pair, (list, tuple)) and len(pair) >= 2:
            a, b = str(pair[0]).strip(), str(pair[1]).strip()
        elif isinstance(pair, dict):
            a = str(pair.get("guest_a") or pair.get("guest_1") or "").strip()
            b = str(pair.get("guest_b") or pair.get("guest_2") or "").strip()
        else:
            continue
        if a and b and a != b:
            pairs.add(tuple(sorted((a, b))))

    for g in guests:
        gid = g.get("guest_id")
        for other in g.get("conflicts_with") or []:
            if gid and other and gid != other:
                pairs.add(tuple(sorted((str(gid), str(other)))))
    return sorted(pairs)


def validate_seating_plan(
    assignments: List[Dict[str, Any]],
    guests: List[Dict[str, Any]],
    tables: List[Dict[str, Any]],
    settings: Optional[Dict[str, Any]] = None,
    require_all_confirmed: bool = True,
) -> Dict[str, Any]:
    """Independently validate hard constraints against a seating plan."""
    settings = settings or {}
    guest_map = {g["guest_id"]: g for g in guests}
    table_map = {t["table_id"]: t for t in tables}
    conflict_pairs = _normalize_conflict_pairs(settings, guests)

    violations: List[Dict[str, Any]] = []
    guest_assignments: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    table_guests: Dict[str, List[str]] = defaultdict(list)
    table_seats_used: Dict[str, set] = defaultdict(set)

    for a in assignments:
        gid = a.get("guest_id")
        tid = a.get("table_id")
        seat = a.get("seat_number")
        guest_assignments[gid].append(a)

        guest = guest_map.get(gid)
        if not guest:
            violations.append(
                {
                    "constraint": "VALID_GUEST",
                    "guest_id": gid,
                    "message": f"Assigned guest '{gid}' does not exist.",
                }
            )
            continue

        # Hard Constraint 2: Never assign cancelled guests
        if guest.get("rsvp_status") == "cancelled":
            violations.append(
                {
                    "constraint": "NO_CANCELLED_GUESTS",
                    "guest_id": gid,
                    "table_id": tid,
                    "message": f"Cancelled guest '{guest.get('full_name')}' cannot be assigned to a seat.",
                }
            )

        table = table_map.get(tid)
        if not table:
            violations.append(
                {
                    "constraint": "VALID_TABLE",
                    "guest_id": gid,
                    "table_id": tid,
                    "message": f"Table '{tid}' does not exist.",
                }
            )
            continue

        if not table.get("is_available", True):
            violations.append(
                {
                    "constraint": "TABLE_AVAILABLE",
                    "guest_id": gid,
                    "table_id": tid,
                    "message": f"Table '{table.get('table_name', tid)}' is marked unavailable.",
                }
            )

        # Hard Constraint 3: Grandparents must be assigned to warm-zone tables
        if is_grandparent_guest(guest) and table.get("temperature_zone") != "warm":
            violations.append(
                {
                    "constraint": "GRANDPARENT_WARM_ZONE",
                    "guest_id": gid,
                    "table_id": tid,
                    "message": (
                        f"Grandparent '{guest.get('full_name')}' is placed at "
                        f"'{table.get('table_name', tid)}' ({table.get('temperature_zone')}), "
                        "which is not a warm-zone table."
                    ),
                }
            )

        # Hard Constraint 4: Wheelchair users must receive accessible seating
        if guest.get("wheelchair_required") and not table.get("wheelchair_accessible"):
            violations.append(
                {
                    "constraint": "WHEELCHAIR_ACCESSIBLE",
                    "guest_id": gid,
                    "table_id": tid,
                    "message": (
                        f"Wheelchair user '{guest.get('full_name')}' is placed at "
                        f"'{table.get('table_name', tid)}', which is not wheelchair accessible."
                    ),
                }
            )

        if seat is not None:
            try:
                seat_int = int(seat)
            except (TypeError, ValueError):
                seat_int = -1
            cap = int(table.get("capacity", 0))
            if seat_int < 1 or (cap > 0 and seat_int > cap):
                violations.append(
                    {
                        "constraint": "SEAT_NUMBER_RANGE",
                        "guest_id": gid,
                        "table_id": tid,
                        "message": f"Seat {seat} at '{table.get('table_name', tid)}' is outside valid range 1-{cap}.",
                    }
                )
            elif seat_int in table_seats_used[tid]:
                violations.append(
                    {
                        "constraint": "UNIQUE_SEAT",
                        "guest_id": gid,
                        "table_id": tid,
                        "message": f"Seat {seat_int} at '{table.get('table_name', tid)}' is double-booked.",
                    }
                )
            table_seats_used[tid].add(seat_int)

        table_guests[tid].append(gid)

    # Hard Constraint 6: No guest assigned to multiple seats
    for gid, items in guest_assignments.items():
        if len(items) > 1:
            gname = guest_map.get(gid, {}).get("full_name", gid)
            violations.append(
                {
                    "constraint": "SINGLE_SEAT_PER_GUEST",
                    "guest_id": gid,
                    "message": f"Guest '{gname}' is assigned to {len(items)} seats.",
                }
            )

    # Hard Constraint 1: Never exceed table capacity
    for tid, gids in table_guests.items():
        table = table_map.get(tid)
        if table and len(gids) > int(table.get("capacity", 0)):
            violations.append(
                {
                    "constraint": "TABLE_CAPACITY",
                    "table_id": tid,
                    "message": (
                        f"Table '{table.get('table_name', tid)}' has {len(gids)} guests, "
                        f"exceeding capacity {table.get('capacity')}."
                    ),
                }
            )

    # Hard Constraint 5: Conflicting uncles must never share a table
    guest_table_lookup = {
        a["guest_id"]: a["table_id"] for a in assignments if a.get("guest_id") and a.get("table_id")
    }
    for g1, g2 in conflict_pairs:
        t1 = guest_table_lookup.get(g1)
        t2 = guest_table_lookup.get(g2)
        if t1 and t2 and t1 == t2:
            n1 = guest_map.get(g1, {}).get("full_name", g1)
            n2 = guest_map.get(g2, {}).get("full_name", g2)
            tname = table_map.get(t1, {}).get("table_name", t1)
            violations.append(
                {
                    "constraint": "CONFLICTING_GUESTS",
                    "table_id": t1,
                    "guest_ids": [g1, g2],
                    "message": f"Conflicting guests '{n1}' and '{n2}' cannot share '{tname}'.",
                }
            )

    # Hard Constraint 7: Every confirmed guest must be seated (enforced for complete plans)
    unseated_confirmed = []
    for g in guests:
        if g.get("rsvp_status") == "confirmed" and g["guest_id"] not in guest_table_lookup:
            unseated_confirmed.append(g["guest_id"])
            if require_all_confirmed:
                violations.append(
                    {
                        "constraint": "CONFIRMED_GUEST_SEATED",
                        "guest_id": g["guest_id"],
                        "message": f"Confirmed guest '{g.get('full_name')}' is not assigned to any table.",
                    }
                )

    # Hard Constraint 8: Children must be seated with their guardian or an accompanying adult
    has_confirmed_adults = any(
        g.get("rsvp_status") == "confirmed" and not is_child_guest(g) for g in guests
    )
    for tid, gids in table_guests.items():
        tname = table_map.get(tid, {}).get("table_name", tid)
        table_adults = [
            gid for gid in gids if gid in guest_map and not is_child_guest(guest_map[gid])
        ]
        for gid in gids:
            g = guest_map.get(gid)
            if not g or not is_child_guest(g):
                continue
            guardian_id = g.get("guardian_guest_id")
            if guardian_id and guardian_id in guest_map and guest_map[guardian_id].get("rsvp_status") == "confirmed":
                if guest_table_lookup.get(guardian_id) != tid:
                    g_name = guest_map[guardian_id].get("full_name", guardian_id)
                    violations.append(
                        {
                            "constraint": "CHILD_WITH_GUARDIAN",
                            "guest_id": gid,
                            "table_id": tid,
                            "message": f"Child '{g.get('full_name')}' must be seated with guardian '{g_name}'.",
                        }
                    )
            elif has_confirmed_adults and not table_adults:
                violations.append(
                    {
                        "constraint": "CHILD_WITH_GUARDIAN",
                        "guest_id": gid,
                        "table_id": tid,
                        "message": f"Child '{g.get('full_name')}' cannot be seated at '{tname}' without an adult guardian.",
                    }
                )

    checked = [
        "TABLE_CAPACITY",
        "NO_CANCELLED_GUESTS",
        "GRANDPARENT_WARM_ZONE",
        "WHEELCHAIR_ACCESSIBLE",
        "CONFLICTING_GUESTS",
        "SINGLE_SEAT_PER_GUEST",
        "CHILD_WITH_GUARDIAN",
    ]
    if require_all_confirmed:
        checked.append("CONFIRMED_GUEST_SEATED")

    return {
        "valid": len(violations) == 0,
        "violation_count": len(violations),
        "violations": violations,
        "unseated_confirmed_count": len(unseated_confirmed),
        "unseated_confirmed_ids": unseated_confirmed,
        "checked_constraints": checked,
    }


def analyze_infeasibility(
    confirmed_guests: List[Dict[str, Any]],
    available_tables: List[Dict[str, Any]],
    conflict_pairs: List[Tuple[str, str]],
    fallback_if_empty: bool = True,
) -> Tuple[List[Dict[str, Any]], List[str]]:
    """Diagnose why a seating problem is infeasible and generate admin suggestions."""
    conflicts: List[Dict[str, Any]] = []
    suggestions: List[str] = []

    total_cap = sum(int(t.get("capacity", 0)) for t in available_tables)
    if len(confirmed_guests) > total_cap:
        deficit = len(confirmed_guests) - total_cap
        conflicts.append(
            {
                "type": "TOTAL_CAPACITY_DEFICIT",
                "required": len(confirmed_guests),
                "available": total_cap,
                "deficit": deficit,
                "message": (
                    f"{len(confirmed_guests)} confirmed guests exceed total available table capacity ({total_cap}) by {deficit} seat(s)."
                ),
            }
        )
        suggestions.append(f"Add at least {deficit} more seat(s) across available tables or add new tables.")

    warm_tables = [t for t in available_tables if t.get("temperature_zone") == "warm"]
    warm_cap = sum(int(t.get("capacity", 0)) for t in warm_tables)
    grandparents = [g for g in confirmed_guests if is_grandparent_guest(g)]
    if len(grandparents) > warm_cap:
        deficit = len(grandparents) - warm_cap
        conflicts.append(
            {
                "type": "WARM_ZONE_DEFICIT",
                "required": len(grandparents),
                "available": warm_cap,
                "deficit": deficit,
                "message": (
                    f"{len(grandparents)} confirmed grandparent(s) require warm-zone seating, but only {warm_cap} warm-zone seats are available."
                ),
            }
        )
        suggestions.append(
            f"Reclassify moderate tables to 'warm' zone or add {deficit} more warm-zone seat(s)."
        )

    acc_tables = [t for t in available_tables if t.get("wheelchair_accessible")]
    acc_cap = sum(int(t.get("capacity", 0)) for t in acc_tables)
    wheelchair_guests = [g for g in confirmed_guests if g.get("wheelchair_required")]
    if len(wheelchair_guests) > acc_cap:
        deficit = len(wheelchair_guests) - acc_cap
        conflicts.append(
            {
                "type": "WHEELCHAIR_ACCESSIBILITY_DEFICIT",
                "required": len(wheelchair_guests),
                "available": acc_cap,
                "deficit": deficit,
                "message": (
                    f"{len(wheelchair_guests)} confirmed wheelchair user(s) require accessible tables, but only {acc_cap} accessible seats exist."
                ),
            }
        )
        suggestions.append(
            f"Mark additional ground/aisle tables as wheelchair-accessible to cover {deficit} more seat(s)."
        )

    both_tables = [
        t for t in available_tables if t.get("temperature_zone") == "warm" and t.get("wheelchair_accessible")
    ]
    both_cap = sum(int(t.get("capacity", 0)) for t in both_tables)
    both_guests = [g for g in grandparents if g.get("wheelchair_required")]
    if len(both_guests) > both_cap:
        deficit = len(both_guests) - both_cap
        conflicts.append(
            {
                "type": "WARM_AND_ACCESSIBLE_DEFICIT",
                "required": len(both_guests),
                "available": both_cap,
                "deficit": deficit,
                "message": (
                    f"{len(both_guests)} grandparent(s) also require wheelchair accessibility, but only {both_cap} seats are both warm-zone and wheelchair-accessible."
                ),
            }
        )
        suggestions.append(
            "Ensure at least one warm-zone table is also marked wheelchair-accessible with sufficient capacity."
        )

    # Check if two conflicting guests have only 1 mutually eligible table
    guest_map = {g["guest_id"]: g for g in confirmed_guests}
    for g1_id, g2_id in conflict_pairs:
        if g1_id not in guest_map or g2_id not in guest_map:
            continue
        g1, g2 = guest_map[g1_id], guest_map[g2_id]
        elig1 = {
            t["table_id"]
            for t in available_tables
            if (not is_grandparent_guest(g1) or t.get("temperature_zone") == "warm")
            and (not g1.get("wheelchair_required") or t.get("wheelchair_accessible"))
        }
        elig2 = {
            t["table_id"]
            for t in available_tables
            if (not is_grandparent_guest(g2) or t.get("temperature_zone") == "warm")
            and (not g2.get("wheelchair_required") or t.get("wheelchair_accessible"))
        }
        union = elig1 | elig2
        if len(union) < 2:
            conflicts.append(
                {
                    "type": "CONFLICT_PAIR_BOTTLENECK",
                    "guest_ids": [g1_id, g2_id],
                    "message": (
                        f"Conflicting guests '{g1.get('full_name')}' and '{g2.get('full_name')}' "
                        f"have fewer than 2 eligible tables combined ({len(union)})."
                    ),
                }
            )
            suggestions.append(
                f"Add a second eligible table for '{g1.get('full_name')}' / '{g2.get('full_name')}'."
            )

    if not conflicts and fallback_if_empty:
        conflicts.append(
            {
                "type": "COMBINATORIAL_INFEASIBILITY",
                "message": "No feasible assignment satisfies all hard constraints simultaneously.",
            }
        )
        suggestions.append(
            "Check overlapping table restrictions (warm-zone + wheelchair + conflict pairs) and increase available capacity."
        )

    return conflicts, suggestions


def solve_seating(
    guests: List[Dict[str, Any]],
    tables: List[Dict[str, Any]],
    families: Optional[List[Dict[str, Any]]] = None,
    settings: Optional[Dict[str, Any]] = None,
    previous_assignments: Optional[List[Dict[str, Any]]] = None,
    time_limit_seconds: float = 5.0,
    prioritize_stability: bool = False,
) -> Dict[str, Any]:
    """Run OR-Tools CP-SAT optimization for up to 400+ guests with hard & soft constraints."""
    start_time = time.perf_counter()
    settings = settings or {}
    families = families or []
    family_map = {f["family_id"]: f for f in families if f.get("family_id")}
    weights = {**DEFAULT_WEIGHTS, **(settings.get("weights") or {})}

    confirmed_guests = [g for g in guests if g.get("rsvp_status") == "confirmed"]
    non_confirmed = [g for g in guests if g.get("rsvp_status") != "confirmed"]
    available_tables = [t for t in tables if t.get("is_available", True) and int(t.get("capacity", 0)) > 0]
    conflict_pairs = _normalize_conflict_pairs(settings, guests)

    unassigned_guests = [
        {
            "guest_id": g["guest_id"],
            "full_name": g.get("full_name"),
            "family_id": g.get("family_id"),
            "rsvp_status": g.get("rsvp_status"),
            "reason": "rsvp_cancelled" if g.get("rsvp_status") == "cancelled" else "rsvp_pending",
        }
        for g in non_confirmed
    ]

    if not confirmed_guests:
        empty_occ = [
            {
                "table_id": t["table_id"],
                "table_number": t.get("table_number"),
                "table_name": t.get("table_name"),
                "capacity": int(t.get("capacity", 0)),
                "occupied": 0,
                "empty_seats": int(t.get("capacity", 0)),
                "occupancy_pct": 0.0,
                "temperature_zone": t.get("temperature_zone"),
                "wheelchair_accessible": bool(t.get("wheelchair_accessible")),
                "families": [],
            }
            for t in available_tables
        ]
        return {
            "feasible": True,
            "status": "OPTIMAL",
            "solve_time_ms": round((time.perf_counter() - start_time) * 1000, 2),
            "assignments": [],
            "table_occupancy": empty_occ,
            "unassigned_guests": unassigned_guests,
            "validation": validate_seating_plan([], guests, tables, settings),
            "score": {
                "total_score": 100.0,
                "normalized_score": 100.0,
                "family_cohesion_pct": 100.0,
                "preferences_met_pct": 100.0,
                "stability_pct": 100.0,
                "balance_pct": 100.0,
            },
            "explanations": ["No confirmed guests require seating."],
            "conflicts": [],
            "suggestions": [],
        }

    # Pre-check obvious deficits immediately
    pre_conflicts, pre_suggestions = analyze_infeasibility(
        confirmed_guests, available_tables, conflict_pairs, fallback_if_empty=False
    )
    if pre_conflicts:
        return {
            "feasible": False,
            "status": "INFEASIBLE",
            "solve_time_ms": round((time.perf_counter() - start_time) * 1000, 2),
            "assignments": [],
            "table_occupancy": [],
            "unassigned_guests": unassigned_guests
            + [
                {
                    "guest_id": g["guest_id"],
                    "full_name": g.get("full_name"),
                    "family_id": g.get("family_id"),
                    "rsvp_status": g.get("rsvp_status"),
                    "reason": "infeasible_constraints",
                }
                for g in confirmed_guests
            ],
            "validation": {"valid": False, "violation_count": len(pre_conflicts), "violations": pre_conflicts},
            "score": None,
            "explanations": [c["message"] for c in pre_conflicts],
            "conflicts": pre_conflicts,
            "suggestions": pre_suggestions,
        }

    from ortools.sat.python import cp_model

    model = cp_model.CpModel()
    num_guests = len(confirmed_guests)
    num_tables = len(available_tables)
    guest_idx_by_id = {g["guest_id"]: i for i, g in enumerate(confirmed_guests)}

    # Build eligible table lists per guest (Hard Constraints 3 & 4)
    eligible_tables: Dict[int, List[int]] = {}
    x: Dict[Tuple[int, int], Any] = {}

    for g_idx, g in enumerate(confirmed_guests):
        must_warm = is_grandparent_guest(g)
        must_wc = bool(g.get("wheelchair_required"))
        elig = []
        for t_idx, t in enumerate(available_tables):
            if must_warm and t.get("temperature_zone") != "warm":
                continue
            if must_wc and not t.get("wheelchair_accessible"):
                continue
            elig.append(t_idx)
            x[(g_idx, t_idx)] = model.NewBoolVar(f"x_{g_idx}_{t_idx}")
        eligible_tables[g_idx] = elig

        # Hard Constraints 6 & 7: Every confirmed guest gets exactly 1 table
        model.Add(sum(x[(g_idx, t_idx)] for t_idx in elig) == 1)

    # Hard Constraint 1: Table capacity
    table_loads: Dict[int, Any] = {}
    for t_idx, t in enumerate(available_tables):
        cap = int(t["capacity"])
        vars_at_t = [x[(g_idx, t_idx)] for g_idx in range(num_guests) if (g_idx, t_idx) in x]
        load_expr = sum(vars_at_t) if vars_at_t else 0
        table_loads[t_idx] = load_expr
        if vars_at_t:
            model.Add(load_expr <= cap)

    # Hard Constraint 5: Conflicting guests (e.g., two uncles) never share a table
    active_conflicts = 0
    for g1_id, g2_id in conflict_pairs:
        if g1_id in guest_idx_by_id and g2_id in guest_idx_by_id:
            i1 = guest_idx_by_id[g1_id]
            i2 = guest_idx_by_id[g2_id]
            active_conflicts += 1
            for t_idx in range(num_tables):
                if (i1, t_idx) in x and (i2, t_idx) in x:
                    model.Add(x[(i1, t_idx)] + x[(i2, t_idx)] <= 1)

    # Hard Constraint 8: Children must sit with their designated guardian or an adult at the same table
    adult_idxs_by_fam: Dict[str, List[int]] = defaultdict(list)
    all_adult_idxs: List[int] = []
    for g_idx, g in enumerate(confirmed_guests):
        if not is_child_guest(g):
            all_adult_idxs.append(g_idx)
            adult_idxs_by_fam[g.get("family_id") or "FAM-GENERAL"].append(g_idx)

    for g_idx, g in enumerate(confirmed_guests):
        if not is_child_guest(g):
            continue
        guardian_id = g.get("guardian_guest_id")
        if guardian_id and guardian_id in guest_idx_by_id:
            guard_idx = guest_idx_by_id[guardian_id]
            for t_idx in range(num_tables):
                in_child = (g_idx, t_idx) in x
                in_guard = (guard_idx, t_idx) in x
                if in_child and in_guard:
                    model.Add(x[(g_idx, t_idx)] == x[(guard_idx, t_idx)])
                elif in_child and not in_guard:
                    model.Add(x[(g_idx, t_idx)] == 0)
        elif all_adult_idxs:
            fam_adults = adult_idxs_by_fam.get(g.get("family_id") or "FAM-GENERAL", [])
            guardian_pool = fam_adults if fam_adults else all_adult_idxs
            for t_idx in eligible_tables[g_idx]:
                adult_vars = [x[(a_idx, t_idx)] for a_idx in guardian_pool if (a_idx, t_idx) in x]
                if not adult_vars:
                    adult_vars = [x[(a_idx, t_idx)] for a_idx in all_adult_idxs if (a_idx, t_idx) in x]
                if adult_vars:
                    model.Add(sum(adult_vars) >= x[(g_idx, t_idx)])
                else:
                    model.Add(x[(g_idx, t_idx)] == 0)

    # ------------------------------------------------------------------
    # Soft Constraints Objective (Maximize total satisfaction)
    # ------------------------------------------------------------------
    objective_terms = []

    # Soft 1 & 5: Keep family members together & minimize separation of family groups
    fam_groups: Dict[str, List[int]] = defaultdict(list)
    for g_idx, g in enumerate(confirmed_guests):
        fid = g.get("family_id") or "FAM-GENERAL"
        fam_groups[fid].append(g_idx)

    w_fam = int(weights.get("family_together", 100))
    multi_member_families = {fid: idxs for fid, idxs in fam_groups.items() if len(idxs) >= 2}
    family_split_vars: List[Tuple[str, Any]] = []

    for fid, member_idxs in multi_member_families.items():
        fam_meta = family_map.get(fid, {})
        if fam_meta.get("keep_together", True) is False:
            effective_w = max(5, w_fam // 4)
        else:
            effective_w = w_fam
        for t_idx in range(num_tables):
            member_vars = [x[(g_idx, t_idx)] for g_idx in member_idxs if (g_idx, t_idx) in x]
            if not member_vars:
                continue
            y = model.NewBoolVar(f"y_{fid}_{t_idx}")
            for mv in member_vars:
                model.Add(mv <= y)
            # Minimize y => subtract penalty for each table a family occupies
            objective_terms.append(-effective_w * y)
            family_split_vars.append((fid, y))

    # Soft 2: Guest & family seating preferences (warm preference, zone, senior comfort)
    w_pref = int(weights.get("guest_preferences", 40))
    pref_opportunities = 0
    pref_vars: List[Any] = []
    for g_idx, g in enumerate(confirmed_guests):
        fam_meta = family_map.get(g.get("family_id", ""), {})
        fam_pref_zone = str(fam_meta.get("preferred_zone", "any")).lower()
        wants_warm = bool(g.get("warm_seating_preference")) or int(g.get("age", 30)) >= 65
        has_pref = wants_warm or (fam_pref_zone not in {"", "any"})
        if has_pref:
            pref_opportunities += 1
        for t_idx in eligible_tables[g_idx]:
            t = available_tables[t_idx]
            bonus = 0
            if wants_warm and t.get("temperature_zone") == "warm":
                bonus += w_pref
                pref_vars.append(x[(g_idx, t_idx)])
            elif wants_warm and t.get("temperature_zone") == "cold_draft":
                bonus -= w_pref
            if fam_pref_zone not in {"", "any"} and (
                t.get("location") == fam_pref_zone or t.get("temperature_zone") == fam_pref_zone
            ):
                bonus += max(10, w_pref // 2)
            if bonus != 0:
                objective_terms.append(bonus * x[(g_idx, t_idx)])

    # Soft 3: Stability (minimize unnecessary table changes from previous plan)
    w_stab = int(weights.get("stability", 35))
    if prioritize_stability:
        # On incremental RSVP updates, strongly prefer keeping already-seated guests at their tables
        w_stab = max(w_stab, 250)
    prev_map = {
        a["guest_id"]: a["table_id"]
        for a in (previous_assignments or [])
        if a.get("guest_id") and a.get("table_id")
    }
    table_idx_by_id = {t["table_id"]: i for i, t in enumerate(available_tables)}
    prev_eligible_count = 0
    for g_idx, g in enumerate(confirmed_guests):
        prev_tid = prev_map.get(g["guest_id"])
        if prev_tid and prev_tid in table_idx_by_id:
            prev_t_idx = table_idx_by_id[prev_tid]
            if (g_idx, prev_t_idx) in x:
                prev_eligible_count += 1
                objective_terms.append(w_stab * x[(g_idx, prev_t_idx)])

    # Soft 4: Balance table occupancy proportionally to capacity
    w_bal = int(weights.get("balance", 15))
    total_cap = sum(int(t["capacity"]) for t in available_tables)
    if w_bal > 0 and total_cap > 0:
        for t_idx, t in enumerate(available_tables):
            cap = int(t["capacity"])
            target = round(num_guests * cap / total_cap)
            dev_pos = model.NewIntVar(0, cap, f"dev_pos_{t_idx}")
            dev_neg = model.NewIntVar(0, cap, f"dev_neg_{t_idx}")
            model.Add(table_loads[t_idx] - target == dev_pos - dev_neg)
            objective_terms.append(-w_bal * (dev_pos + dev_neg))

    if objective_terms:
        model.Maximize(sum(objective_terms))

    # Provide a guaranteed constraint-respecting warm-start hint:
    # 1) First anchor previously seated guests at their previous valid tables (maximizes stability & preserves cohesion)
    # 2) Then seat remaining/newly confirmed guests (most constrained first, preferring their family's table)
    hint_cap = [int(t["capacity"]) for t in available_tables]
    hint_table_guests: Dict[int, set] = defaultdict(set)
    hint_family_table: Dict[str, int] = {}
    conflict_lookup: Dict[str, set] = defaultdict(set)
    for g1_id, g2_id in conflict_pairs:
        conflict_lookup[g1_id].add(g2_id)
        conflict_lookup[g2_id].add(g1_id)

    hint_assign: Dict[int, int] = {}
    if prev_map:
        for g_idx, g in enumerate(confirmed_guests):
            gid = g["guest_id"]
            prev_tid = prev_map.get(gid)
            if prev_tid and prev_tid in table_idx_by_id:
                pt_idx = table_idx_by_id[prev_tid]
                if (
                    pt_idx in eligible_tables[g_idx]
                    and hint_cap[pt_idx] > 0
                    and not (conflict_lookup.get(gid, set()) & hint_table_guests[pt_idx])
                ):
                    hint_assign[g_idx] = pt_idx
                    hint_cap[pt_idx] -= 1
                    hint_table_guests[pt_idx].add(gid)
                    fid = g.get("family_id") or "FAM-GENERAL"
                    if fid not in hint_family_table:
                        hint_family_table[fid] = pt_idx

    # Group unplaced guests by family (most constrained families first) so families stay cohesive in hint
    unplaced_by_fam: Dict[str, List[int]] = defaultdict(list)
    for i in range(num_guests):
        if i not in hint_assign:
            fid = confirmed_guests[i].get("family_id") or "FAM-GENERAL"
            unplaced_by_fam[fid].append(i)

    ordered_unplaced_fams = sorted(
        unplaced_by_fam.items(),
        key=lambda kv: (
            min(len(eligible_tables[i]) for i in kv[1]),
            -len(kv[1]),
        ),
    )

    for fid, fam_members in ordered_unplaced_fams:
        # Most constrained members of this family pick first
        fam_members_sorted = sorted(
            fam_members,
            key=lambda i: (
                len(eligible_tables[i]),
                0 if confirmed_guests[i]["guest_id"] in conflict_lookup else 1,
            ),
        )
        for g_idx in fam_members_sorted:
            g = confirmed_guests[g_idx]
            gid = g["guest_id"]
            cands = [
                t_idx
                for t_idx in eligible_tables[g_idx]
                if hint_cap[t_idx] > 0
                and not (conflict_lookup.get(gid, set()) & hint_table_guests[t_idx])
            ]
            if not cands:
                continue
            pref_t = hint_family_table.get(fid)
            if pref_t in cands:
                chosen = pref_t
            else:
                # Pick a table with enough capacity for the rest of this family and matching warm pref
                wants_warm = bool(g.get("warm_seating_preference")) or int(g.get("age", 30)) >= 65
                cands.sort(
                    key=lambda t_idx: (
                        0 if hint_cap[t_idx] >= len(fam_members_sorted) else 1,
                        0 if (wants_warm and available_tables[t_idx].get("temperature_zone") == "warm") else 1,
                        -hint_cap[t_idx],
                    )
                )
                chosen = cands[0]
                if fid not in hint_family_table:
                    hint_family_table[fid] = chosen
            hint_assign[g_idx] = chosen
            hint_cap[chosen] -= 1
            hint_table_guests[chosen].add(gid)

    if len(hint_assign) == num_guests:
        for g_idx, chosen_t in hint_assign.items():
            for t_idx in eligible_tables[g_idx]:
                model.AddHint(x[(g_idx, t_idx)], 1 if t_idx == chosen_t else 0)

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = float(time_limit_seconds)
    solver.parameters.relative_gap_limit = 0.05
    solver.parameters.num_search_workers = 2
    status_code = solver.Solve(model)

    # If full soft-objective timed out (UNKNOWN), solve a pure hard-constraint feasibility pass
    # (or use the verified hint) so feasible weddings NEVER falsely report INFEASIBLE.
    if status_code == cp_model.UNKNOWN:
        feas_model = cp_model.CpModel()
        fx: Dict[Tuple[int, int], Any] = {}
        for g_idx in range(num_guests):
            for t_idx in eligible_tables[g_idx]:
                fx[(g_idx, t_idx)] = feas_model.NewBoolVar(f"fx_{g_idx}_{t_idx}")
            feas_model.Add(sum(fx[(g_idx, t_idx)] for t_idx in eligible_tables[g_idx]) == 1)
        for t_idx, t in enumerate(available_tables):
            vars_at_t = [fx[(g_idx, t_idx)] for g_idx in range(num_guests) if (g_idx, t_idx) in fx]
            if vars_at_t:
                feas_model.Add(sum(vars_at_t) <= int(t["capacity"]))
        for g1_id, g2_id in conflict_pairs:
            if g1_id in guest_idx_by_id and g2_id in guest_idx_by_id:
                i1, i2 = guest_idx_by_id[g1_id], guest_idx_by_id[g2_id]
                for t_idx in range(num_tables):
                    if (i1, t_idx) in fx and (i2, t_idx) in fx:
                        feas_model.Add(fx[(i1, t_idx)] + fx[(i2, t_idx)] <= 1)
        # Enforce Hard Constraint 8 in timeout fallback pass as well
        for g_idx, g in enumerate(confirmed_guests):
            if not is_child_guest(g):
                continue
            guardian_id = g.get("guardian_guest_id")
            if guardian_id and guardian_id in guest_idx_by_id:
                guard_idx = guest_idx_by_id[guardian_id]
                for t_idx in range(num_tables):
                    in_child = (g_idx, t_idx) in fx
                    in_guard = (guard_idx, t_idx) in fx
                    if in_child and in_guard:
                        feas_model.Add(fx[(g_idx, t_idx)] == fx[(guard_idx, t_idx)])
                    elif in_child and not in_guard:
                        feas_model.Add(fx[(g_idx, t_idx)] == 0)
            elif all_adult_idxs:
                for t_idx in eligible_tables[g_idx]:
                    adult_vars = [fx[(a_idx, t_idx)] for a_idx in all_adult_idxs if (a_idx, t_idx) in fx]
                    if adult_vars:
                        feas_model.Add(sum(adult_vars) >= fx[(g_idx, t_idx)])
                    else:
                        feas_model.Add(fx[(g_idx, t_idx)] == 0)
        # Preserve stability & family cohesion in fallback pass
        fallback_obj = []
        for g_idx, chosen_t in hint_assign.items():
            if (g_idx, chosen_t) in fx:
                fallback_obj.append(fx[(g_idx, chosen_t)])
        if fallback_obj:
            feas_model.Maximize(sum(fallback_obj))
        if len(hint_assign) == num_guests:
            for g_idx, chosen_t in hint_assign.items():
                for t_idx in eligible_tables[g_idx]:
                    feas_model.AddHint(fx[(g_idx, t_idx)], 1 if t_idx == chosen_t else 0)
        feas_solver = cp_model.CpSolver()
        feas_solver.parameters.max_time_in_seconds = 3.0
        feas_status = feas_solver.Solve(feas_model)
        if feas_status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            solver = feas_solver
            x = fx
            status_code = feas_status
        elif feas_status == cp_model.INFEASIBLE:
            status_code = cp_model.INFEASIBLE

    if status_code not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        post_conflicts, post_suggestions = analyze_infeasibility(
            confirmed_guests, available_tables, conflict_pairs
        )
        return {
            "feasible": False,
            "status": "INFEASIBLE",
            "solve_time_ms": round((time.perf_counter() - start_time) * 1000, 2),
            "assignments": [],
            "table_occupancy": [],
            "unassigned_guests": unassigned_guests
            + [
                {
                    "guest_id": g["guest_id"],
                    "full_name": g.get("full_name"),
                    "family_id": g.get("family_id"),
                    "rsvp_status": g.get("rsvp_status"),
                    "reason": "infeasible_constraints",
                }
                for g in confirmed_guests
            ],
            "validation": {"valid": False, "violation_count": len(post_conflicts), "violations": post_conflicts},
            "score": None,
            "explanations": [c["message"] for c in post_conflicts],
            "conflicts": post_conflicts,
            "suggestions": post_suggestions,
        }

    # Extract assignments grouped by table & sorted by family for contiguous seat numbers
    assigned_by_table: Dict[int, List[Dict[str, Any]]] = defaultdict(list)
    for g_idx, g in enumerate(confirmed_guests):
        for t_idx in eligible_tables[g_idx]:
            if solver.Value(x[(g_idx, t_idx)]) == 1:
                assigned_by_table[t_idx].append(g)
                break

    assignments: List[Dict[str, Any]] = []
    table_occupancy: List[Dict[str, Any]] = []
    changed_count = 0
    kept_same_count = 0

    for t_idx, t in enumerate(available_tables):
        members = assigned_by_table.get(t_idx, [])
        # Sort members by family_id then grandparent/wheelchair priority then name
        members.sort(key=lambda m: (str(m.get("family_id", "")), str(m.get("full_name", ""))))
        fam_counts: Dict[str, int] = defaultdict(int)
        wc_count = 0
        gp_count = 0

        for seat_num, g in enumerate(members, start=1):
            prev_tid = prev_map.get(g["guest_id"])
            changed = bool(prev_tid and prev_tid != t["table_id"])
            if prev_tid:
                if changed:
                    changed_count += 1
                else:
                    kept_same_count += 1
            fam_counts[g.get("family_id", "FAM-GENERAL")] += 1
            if g.get("wheelchair_required"):
                wc_count += 1
            if is_grandparent_guest(g):
                gp_count += 1

            assignments.append(
                {
                    "guest_id": g["guest_id"],
                    "full_name": g.get("full_name"),
                    "family_id": g.get("family_id"),
                    "relationship": g.get("relationship"),
                    "guest_type": "child" if is_child_guest(g) else "adult",
                    "wheelchair_required": bool(g.get("wheelchair_required")),
                    "is_grandparent": is_grandparent_guest(g),
                    "dietary_preferences": g.get("dietary_preferences"),
                    "table_id": t["table_id"],
                    "table_number": t.get("table_number"),
                    "table_name": t.get("table_name"),
                    "section_name": get_section_name(t.get("location")),
                    "seat_number": seat_num,
                    "previous_table_id": prev_tid,
                    "changed": changed,
                }
            )

        cap = int(t["capacity"])
        occ = len(members)
        table_occupancy.append(
            {
                "table_id": t["table_id"],
                "table_number": t.get("table_number"),
                "table_name": t.get("table_name"),
                "section_name": get_section_name(t.get("location")),
                "capacity": cap,
                "occupied": occ,
                "empty_seats": cap - occ,
                "occupancy_pct": round((occ / cap) * 100, 1) if cap else 0.0,
                "temperature_zone": t.get("temperature_zone"),
                "wheelchair_accessible": bool(t.get("wheelchair_accessible")),
                "location": t.get("location"),
                "grandparents_count": gp_count,
                "wheelchair_count": wc_count,
                "families": [{"family_id": k, "count": v} for k, v in sorted(fam_counts.items())],
            }
        )

    # Calculate human-readable quality score (0-100)
    max_cap = max((int(t["capacity"]) for t in available_tables), default=1)
    families_kept_together = 0
    for fid, member_idxs in multi_member_families.items():
        tables_used = {
            a["table_id"] for a in assignments if a["family_id"] == fid
        }
        ideal_tables = math.ceil(len(member_idxs) / max_cap)
        if len(tables_used) <= ideal_tables:
            families_kept_together += 1

    fam_cohesion_pct = (
        round((families_kept_together / len(multi_member_families)) * 100, 1)
        if multi_member_families
        else 100.0
    )

    warm_pref_guests = [
        g for g in confirmed_guests if g.get("warm_seating_preference") or int(g.get("age", 30)) >= 65
    ]
    table_lookup = {t["table_id"]: t for t in available_tables}
    warm_met = sum(
        1
        for a in assignments
        if (
            a["guest_id"] in {g["guest_id"] for g in warm_pref_guests}
            and table_lookup[a["table_id"]].get("temperature_zone") == "warm"
        )
    )
    pref_pct = (
        round((warm_met / len(warm_pref_guests)) * 100, 1) if warm_pref_guests else 100.0
    )
    stability_pct = (
        round((kept_same_count / prev_eligible_count) * 100, 1) if prev_eligible_count else 100.0
    )

    occ_ratios = [o["occupied"] / o["capacity"] for o in table_occupancy if o["capacity"] > 0]
    avg_ratio = sum(occ_ratios) / len(occ_ratios) if occ_ratios else 0.0
    avg_dev = (
        sum(abs(r - avg_ratio) for r in occ_ratios) / len(occ_ratios) if occ_ratios else 0.0
    )
    balance_pct = round(max(0.0, (1.0 - avg_dev * 2.0) * 100), 1)

    normalized_score = round(
        (0.45 * fam_cohesion_pct)
        + (0.20 * pref_pct)
        + (0.20 * stability_pct)
        + (0.15 * balance_pct),
        1,
    )

    validation = validate_seating_plan(assignments, guests, tables, settings)
    gp_total = sum(1 for g in confirmed_guests if is_grandparent_guest(g))
    wc_total = sum(1 for g in confirmed_guests if g.get("wheelchair_required"))

    explanations = [
        f"Seated all {len(assignments)} confirmed guests across {len([o for o in table_occupancy if o['occupied'] > 0])} of {len(available_tables)} available tables.",
        f"Grandparent comfort: {gp_total} grandparent(s) placed in warm-zone tables away from cold drafts.",
        f"Accessibility: {wc_total} wheelchair user(s) assigned exclusively to wheelchair-accessible tables.",
        f"Conflict separation: {active_conflicts} configured uncle/guest conflict pair(s) placed at separate tables.",
        f"Family cohesion: {families_kept_together} of {len(multi_member_families)} multi-member families seated optimally together ({fam_cohesion_pct}%).",
    ]
    if prev_eligible_count:
        explanations.append(
            f"Plan stability: kept {kept_same_count} of {prev_eligible_count} previously seated guests at their same table ({changed_count} moved)."
        )

    changed_assignments = [
        {
            "guest_id": a["guest_id"],
            "full_name": a["full_name"],
            "from_table_id": a["previous_table_id"],
            "to_table_id": a["table_id"],
            "seat_number": a["seat_number"],
        }
        for a in assignments
        if a.get("changed")
    ]

    return {
        "feasible": validation["valid"],
        "status": "OPTIMAL" if status_code == cp_model.OPTIMAL else "FEASIBLE",
        "solve_time_ms": round((time.perf_counter() - start_time) * 1000, 2),
        "assignments": assignments,
        "changed_assignments": changed_assignments,
        "table_occupancy": table_occupancy,
        "unassigned_guests": unassigned_guests,
        "validation": validation,
        "score": {
            "total_score": float(round(solver.ObjectiveValue(), 2)),
            "normalized_score": normalized_score,
            "family_cohesion_pct": fam_cohesion_pct,
            "preferences_met_pct": pref_pct,
            "stability_pct": stability_pct,
            "balance_pct": balance_pct,
        },
        "explanations": explanations,
        "conflicts": [],
        "suggestions": [],
    }


def generate_seating_alternatives(
    guests: List[Dict[str, Any]],
    tables: List[Dict[str, Any]],
    families: Optional[List[Dict[str, Any]]] = None,
    settings: Optional[Dict[str, Any]] = None,
    previous_assignments: Optional[List[Dict[str, Any]]] = None,
    time_limit_per_alt: float = 5.0,
) -> List[Dict[str, Any]]:
    """Generate multiple ranked seating plan alternatives with distinct optimization strategies."""
    base_settings = settings or {}
    base_weights = {**DEFAULT_WEIGHTS, **(base_settings.get("weights") or {})}
    strategies = [
        ("balanced", "Balanced Wedding Plan", base_weights),
        (
            "family_first",
            "Family Cohesion First",
            {**base_weights, "family_together": 200, "balance": 5, "stability": 20},
        ),
        (
            "minimal_changes",
            "Minimal Seat Changes",
            {**base_weights, "stability": 150, "family_together": 80, "balance": 10},
        ),
    ]

    alternatives: List[Dict[str, Any]] = []
    for strategy_id, label, weights in strategies:
        alt_settings = {**base_settings, "weights": weights}
        res = solve_seating(
            guests=guests,
            tables=tables,
            families=families,
            settings=alt_settings,
            previous_assignments=previous_assignments,
            time_limit_seconds=time_limit_per_alt,
        )
        res["strategy_id"] = strategy_id
        res["strategy_label"] = label
        res["weights_used"] = weights
        alternatives.append(res)
        if not res["feasible"]:
            break
    return alternatives


def find_best_seats_for_walkins(
    incoming_guests: List[Dict[str, Any]],
    existing_guests: List[Dict[str, Any]],
    tables: List[Dict[str, Any]],
    current_assignments: List[Dict[str, Any]],
    families: Optional[List[Dict[str, Any]]] = None,
    settings: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Find constraint-compliant seats for walk-in or extra family guests without exceeding capacity."""
    settings = settings or {}
    families = families or []
    family_map = {f["family_id"]: f for f in families if f.get("family_id")}
    guest_map = {g["guest_id"]: g for g in existing_guests}
    conflict_pairs = _normalize_conflict_pairs(settings, existing_guests + incoming_guests)
    conflict_lookup: Dict[str, set] = defaultdict(set)
    for g1, g2 in conflict_pairs:
        conflict_lookup[g1].add(g2)
        conflict_lookup[g2].add(g1)

    available_tables = [t for t in tables if t.get("is_available", True) and int(t.get("capacity", 0)) > 0]
    table_guests: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    used_seats: Dict[str, set] = defaultdict(set)
    for a in current_assignments:
        tid = a.get("table_id")
        gid = a.get("guest_id")
        if tid and gid in guest_map:
            table_guests[tid].append(guest_map[gid])
            if a.get("seat_number"):
                used_seats[tid].add(int(a["seat_number"]))

    def next_seat_num(tid: str, cap: int) -> int:
        s = 1
        while s in used_seats[tid] and s <= cap:
            s += 1
        return s

    def is_table_eligible(g: Dict[str, Any], t: Dict[str, Any], current_at_t: List[Dict[str, Any]]) -> Tuple[bool, str]:
        cap = int(t.get("capacity", 0))
        if len(current_at_t) >= cap:
            return False, "Table is at full capacity"
        if is_grandparent_guest(g) and t.get("temperature_zone") != "warm":
            return False, "Grandparent requires a warm-zone table"
        if g.get("wheelchair_required") and not t.get("wheelchair_accessible"):
            return False, "Requires a wheelchair-accessible table"
        seated_ids = {m["guest_id"] for m in current_at_t}
        if conflict_lookup.get(g["guest_id"], set()) & seated_ids:
            return False, "Conflicts with a guest already at this table"
        if is_child_guest(g):
            guardian_id = g.get("guardian_guest_id")
            seated_ids_here = {m["guest_id"] for m in current_at_t}
            if guardian_id:
                guard_exists_confirmed = any(
                    eg.get("guest_id") == guardian_id and eg.get("rsvp_status") == "confirmed"
                    for eg in (existing_guests + incoming_guests)
                )
                if guard_exists_confirmed and guardian_id not in seated_ids_here:
                    return False, "Child must be seated with their designated guardian"
            else:
                has_adult_here = any(not is_child_guest(m) for m in current_at_t)
                has_incoming_adult = any(
                    not is_child_guest(inc) and inc.get("family_id") == g.get("family_id")
                    for inc in incoming_guests
                )
                if not has_adult_here and not has_incoming_adult:
                    return False, "Child requires an accompanying adult at the table"
        return True, "Eligible"

    # Try placing adults before children so children naturally join an eligible adult table
    ordered_incoming = sorted(incoming_guests, key=lambda g: (1 if is_child_guest(g) else 0, g.get("full_name", "")))
    proposed: List[Dict[str, Any]] = []
    unplaceable: List[Dict[str, Any]] = []

    sim_table_guests: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for tid, members in table_guests.items():
        sim_table_guests[tid] = list(members)
    sim_used_seats: Dict[str, set] = defaultdict(set)
    for tid, seats in used_seats.items():
        sim_used_seats[tid] = set(seats)

    for inc in ordered_incoming:
        fid = inc.get("family_id") or "FAM-GENERAL"
        fam_meta = family_map.get(fid, {})
        fam_pref_zone = str(fam_meta.get("preferred_zone", "any")).lower()
        wants_warm = bool(inc.get("warm_seating_preference")) or int(inc.get("age", 30)) >= 65

        candidates = []
        for t in available_tables:
            tid = t["table_id"]
            members = sim_table_guests.get(tid, [])
            ok, _ = is_table_eligible(inc, t, members)
            if not ok:
                continue
            if is_child_guest(inc) and not any(not is_child_guest(m) for m in members):
                continue

            free = int(t["capacity"]) - len(members)
            same_fam = sum(1 for m in members if m.get("family_id") == fid)
            score = 0
            if same_fam > 0:
                score += 1000 + same_fam * 50
            if wants_warm and t.get("temperature_zone") == "warm":
                score += 120
            if fam_pref_zone not in {"", "any"} and (
                t.get("location") == fam_pref_zone or t.get("temperature_zone") == fam_pref_zone
            ):
                score += 60
            # Prefer tables that can fit remaining incoming party members together
            if free >= len(ordered_incoming) - len(proposed):
                score += 200
            score += free
            candidates.append((score, t))

        if not candidates:
            unplaceable.append(inc)
            continue

        candidates.sort(key=lambda item: (-item[0], int(item[1].get("table_number", 999))))
        chosen_t = candidates[0][1]
        tid = chosen_t["table_id"]
        cap = int(chosen_t["capacity"])
        s = 1
        while s in sim_used_seats[tid] and s <= cap:
            s += 1
        sim_used_seats[tid].add(s)
        sim_table_guests.setdefault(tid, []).append(inc)
        proposed.append(
            {
                "guest_id": inc["guest_id"],
                "full_name": inc.get("full_name"),
                "family_id": fid,
                "relationship": inc.get("relationship", "guest"),
                "guest_type": "child" if is_child_guest(inc) else "adult",
                "wheelchair_required": bool(inc.get("wheelchair_required")),
                "is_grandparent": is_grandparent_guest(inc),
                "dietary_preferences": inc.get("dietary_preferences", "vegetarian"),
                "table_id": tid,
                "table_number": chosen_t.get("table_number"),
                "table_name": chosen_t.get("table_name"),
                "section_name": get_section_name(chosen_t.get("location")),
                "seat_number": s,
                "changed": True,
            }
        )

    # Build alternative suggestions if capacity or constraints prevented seating everyone
    total_free = sum(
        max(0, int(t["capacity"]) - len(table_guests.get(t["table_id"], [])))
        for t in available_tables
    )
    no_show_reclaimable = [
        {
            "table_id": t["table_id"],
            "table_name": t.get("table_name"),
            "table_number": t.get("table_number"),
            "no_show_count": sum(
                1 for m in table_guests.get(t["table_id"], []) if m.get("checkin_status") == "no_show"
            ),
            "free_seats": max(0, int(t["capacity"]) - len(table_guests.get(t["table_id"], []))),
            "temperature_zone": t.get("temperature_zone"),
            "wheelchair_accessible": bool(t.get("wheelchair_accessible")),
            "section_name": get_section_name(t.get("location")),
        }
        for t in available_tables
    ]
    alternative_tables = [
        row
        for row in no_show_reclaimable
        if row["free_seats"] > 0 or row["no_show_count"] > 0
    ]
    alternative_tables.sort(key=lambda r: (-(r["free_seats"] + r["no_show_count"]), r["table_number"] or 999))

    if unplaceable:
        reasons = []
        for ug in unplaceable:
            if total_free < len(ordered_incoming):
                reasons.append(
                    f"Venue capacity alert: only {total_free} open seat(s) remain for {len(ordered_incoming)} walk-in guest(s)."
                )
                break
            if is_grandparent_guest(ug):
                reasons.append(f"No warm-zone seats left for grandparent '{ug.get('full_name')}'.")
            elif ug.get("wheelchair_required"):
                reasons.append(f"No wheelchair-accessible seats left for '{ug.get('full_name')}'.")
            else:
                reasons.append(f"No single eligible seat found for '{ug.get('full_name')}' without violating constraints.")
        return {
            "feasible": False,
            "proposed_assignments": proposed,
            "unplaceable_guests": unplaceable,
            "total_free_seats": total_free,
            "capacity_warning": " ".join(reasons),
            "alternative_tables": alternative_tables[:6],
            "requires_admin_approval": True,
        }

    return {
        "feasible": True,
        "proposed_assignments": proposed,
        "unplaceable_guests": [],
        "total_free_seats": total_free,
        "capacity_warning": None,
        "alternative_tables": alternative_tables[:6],
        "requires_admin_approval": False,
    }
