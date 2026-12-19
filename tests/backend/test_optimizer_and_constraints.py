"""Comprehensive backend tests for OR-Tools CP-SAT optimizer and hard/soft constraints."""

import pytest

from backend.shared.errors import ConflictError
from backend.shared.optimizer import solve_seating, validate_seating_plan
from backend.shared.validators import (
    ensure_no_duplicate_guest,
    is_grandparent_guest,
    validate_guest_payload,
)
from scripts.seed_data import build_sample_dataset


def _make_table(tid, num, cap=10, zone="moderate", wc=False, avail=True):
    return {
        "table_id": tid,
        "table_number": num,
        "table_name": f"Table {num}",
        "capacity": cap,
        "location": "main_hall",
        "temperature_zone": zone,
        "wheelchair_accessible": wc,
        "is_available": avail,
    }


def _make_guest(
    gid,
    name,
    fam="FAM-A",
    rel="cousin",
    rsvp="confirmed",
    age=32,
    wc=False,
    gp=False,
    warm_pref=False,
):
    return {
        "guest_id": gid,
        "full_name": name,
        "age": age,
        "family_id": fam,
        "relationship": rel,
        "rsvp_status": rsvp,
        "dietary_preferences": "vegetarian",
        "wheelchair_required": wc,
        "mobility_required": wc or gp,
        "warm_seating_preference": warm_pref or gp,
        "is_grandparent": gp,
    }


def test_400_guest_allocation_and_hard_constraints():
    guests, tables, families, conflict_pairs = build_sample_dataset(400)
    settings = {"conflict_pairs": conflict_pairs}
    result = solve_seating(guests=guests, tables=tables, families=families, settings=settings)

    assert result["feasible"] is True
    assert result["validation"]["valid"] is True

    confirmed_ids = {g["guest_id"] for g in guests if g["rsvp_status"] == "confirmed"}
    assigned_ids = {a["guest_id"] for a in result["assignments"]}
    assert assigned_ids == confirmed_ids

    table_map = {t["table_id"]: t for t in tables}
    guest_map = {g["guest_id"]: g for g in guests}

    # Verify grandparents warm zone & wheelchair accessibility
    for a in result["assignments"]:
        g = guest_map[a["guest_id"]]
        t = table_map[a["table_id"]]
        if is_grandparent_guest(g):
            assert t["temperature_zone"] == "warm"
        if g["wheelchair_required"]:
            assert t["wheelchair_accessible"] is True

    # Verify conflicting uncles are separated
    assign_by_guest = {a["guest_id"]: a["table_id"] for a in result["assignments"]}
    assert assign_by_guest["GST-0005"] != assign_by_guest["GST-0006"]


def test_table_capacity_validation():
    guests = [_make_guest(f"G{i}", f"Guest {i}") for i in range(1, 6)]
    tables = [_make_table("T1", 1, cap=4)]
    bad_assignments = [
        {"guest_id": f"G{i}", "table_id": "T1", "seat_number": i} for i in range(1, 6)
    ]
    val = validate_seating_plan(bad_assignments, guests, tables, {})
    assert val["valid"] is False
    assert any(v["constraint"] == "TABLE_CAPACITY" for v in val["violations"])


def test_grandparents_warm_zone_placement():
    guests = [
        _make_guest("GP1", "Dada Kapoor", rel="grandfather", gp=True, age=82),
        _make_guest("C1", "Cousin Aarav"),
    ]
    tables = [
        _make_table("T_COLD", 1, cap=4, zone="cold_draft"),
        _make_table("T_WARM", 2, cap=4, zone="warm"),
    ]
    res = solve_seating(guests, tables)
    assert res["feasible"] is True
    by_g = {a["guest_id"]: a["table_id"] for a in res["assignments"]}
    assert by_g["GP1"] == "T_WARM"


def test_wheelchair_accessibility_enforcement():
    guests = [
        _make_guest("WC1", "Wheelchair Guest", wc=True),
        _make_guest("C1", "Standard Guest"),
    ]
    tables = [
        _make_table("T_STD", 1, cap=4, wc=False),
        _make_table("T_ACC", 2, cap=4, wc=True),
    ]
    res = solve_seating(guests, tables)
    assert res["feasible"] is True
    by_g = {a["guest_id"]: a["table_id"] for a in res["assignments"]}
    assert by_g["WC1"] == "T_ACC"


def test_conflicting_uncles_never_share_table():
    guests = [
        _make_guest("U1", "Uncle Rajendra", fam="FAM-KAPOOR", rel="uncle"),
        _make_guest("U2", "Uncle Mahendra", fam="FAM-KAPOOR", rel="uncle"),
    ]
    tables = [
        _make_table("T1", 1, cap=10),
        _make_table("T2", 2, cap=10),
    ]
    settings = {"conflict_pairs": [["U1", "U2"]]}
    res = solve_seating(guests, tables, settings=settings)
    assert res["feasible"] is True
    by_g = {a["guest_id"]: a["table_id"] for a in res["assignments"]}
    assert by_g["U1"] != by_g["U2"]


def test_family_seating_preferences_and_oversized_family_split():
    # Family of 6 when each table holds 4 -> should split across minimum 2 tables, not 3
    guests = [_make_guest(f"F{i}", f"Kapoor Member {i}", fam="FAM-BIG") for i in range(1, 7)]
    tables = [
        _make_table("T1", 1, cap=4),
        _make_table("T2", 2, cap=4),
        _make_table("T3", 3, cap=4),
    ]
    families = [{"family_id": "FAM-BIG", "keep_together": True, "allow_split_exception": True}]
    res = solve_seating(guests, tables, families=families)
    assert res["feasible"] is True
    used_tables = {a["table_id"] for a in res["assignments"]}
    assert len(used_tables) == 2


def test_infeasible_seating_diagnostics():
    guests = [
        _make_guest("GP1", "Dada", rel="grandfather", gp=True),
        _make_guest("GP2", "Dadi", rel="grandmother", gp=True),
        _make_guest("GP3", "Nana", rel="grandfather", gp=True),
    ]
    tables = [
        _make_table("T_WARM", 1, cap=2, zone="warm"),
        _make_table("T_COLD", 2, cap=10, zone="cold_draft"),
    ]
    res = solve_seating(guests, tables)
    assert res["feasible"] is False
    assert res["status"] == "INFEASIBLE"
    assert any(c["type"] == "WARM_ZONE_DEFICIT" for c in res["conflicts"])
    assert len(res["suggestions"]) >= 1


def test_duplicate_guest_prevention():
    existing = [_make_guest("GST-1", "Aarav Kapoor", fam="FAM-KAPOOR", age=30)]
    candidate = validate_guest_payload(
        {"full_name": "  aarav   kapoor ", "age": 30, "family_id": "FAM-KAPOOR", "rsvp_status": "confirmed"}
    )
    with pytest.raises(ConflictError):
        ensure_no_duplicate_guest(candidate, existing)


def test_incremental_rsvp_preserves_existing_table_assignments():
    guests = [
        _make_guest("G1", "Dada Ji", fam="FAM-A", rel="grandfather", gp=True),
        _make_guest("G2", "Aarav", fam="FAM-A", rel="cousin"),
        _make_guest("G3", "Meera", fam="FAM-B", rel="cousin"),
        _make_guest("G4", "Late Guest", fam="FAM-A", rel="cousin", rsvp="pending"),
    ]
    tables = [
        _make_table("T1", 1, cap=4, zone="warm"),
        _make_table("T2", 2, cap=4, zone="moderate"),
    ]
    initial = solve_seating(guests, tables)
    assert initial["feasible"] is True
    prev_assigns = initial["assignments"]

    # Late guest confirms -> existing 3 guests must NOT change tables unnecessarily
    guests[3]["rsvp_status"] = "confirmed"
    replan = solve_seating(
        guests,
        tables,
        previous_assignments=prev_assigns,
        prioritize_stability=True,
    )
    assert replan["feasible"] is True
    assert replan["changed_assignments"] == []
    assert replan["score"]["stability_pct"] == 100.0
