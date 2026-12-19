"""Seed realistic 400-guest wedding dataset, tables, families, and conflict pairs."""

import csv
import os
import random
import sys
from typing import Dict, List, Tuple

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from backend.shared.database import DatabaseClient
from backend.shared.workflow import run_seating_workflow

FIRST_NAMES_M = [
    "Aarav", "Vivaan", "Aditya", "Vihaan", "Arjun", "Sai", "Reyansh", "Ayaan",
    "Krishna", "Ishaan", "Shaurya", "Atharv", "Kabir", "Rohan", "Dev", "Karan",
    "Siddharth", "Manish", "Rajesh", "Suresh", "Ramesh", "Harish", "Vikram", "Nikhil",
    "Pranav", "Varun", "Gaurav", "Anand", "Deepak", "Tarun",
]
FIRST_NAMES_F = [
    "Aadhya", "Ananya", "Diya", "Pari", "Saanvi", "Aarohi", "Anika", "Navya",
    "Myra", "Sara", "Ira", "Meera", "Kavya", "Priya", "Neha", "Pooja",
    "Sunita", "Anita", "Rekha", "Geeta", "Shobha", "Lata", "Kamla", "Radha",
    "Nandini", "Riya", "Sneha", "Shruti", "Pallavi", "Divya",
]
FAMILY_SURNAMES = [
    ("FAM-KAPOOR", "Kapoor Family", "bride", "warm"),
    ("FAM-VERMA", "Verma Family", "groom", "warm"),
    ("FAM-MEHTA", "Mehta Family", "bride", "moderate"),
    ("FAM-SHARMA", "Sharma Family", "groom", "moderate"),
    ("FAM-MALHOTRA", "Malhotra Family", "bride", "stage_front"),
    ("FAM-KHANNA", "Khanna Family", "groom", "stage_front"),
    ("FAM-PATEL", "Patel Family", "bride", "main_hall"),
    ("FAM-SINGHANIA", "Singhania Family", "groom", "vip_pavilion"),
    ("FAM-JOSHI", "Joshi Family", "bride", "main_hall"),
    ("FAM-AGARWAL", "Agarwal Family", "groom", "main_hall"),
    ("FAM-NAIR", "Nair Family", "bride", "garden_patio"),
    ("FAM-IYER", "Iyer Family", "groom", "garden_patio"),
    ("FAM-CHOPRA", "Chopra Family", "bride", "main_hall"),
    ("FAM-BANSAL", "Bansal Family", "groom", "main_hall"),
    ("FAM-GUPTA", "Gupta Family", "bride", "moderate"),
    ("FAM-RAO", "Rao Family", "groom", "moderate"),
    ("FAM-BHATIA", "Bhatia Family", "bride", "main_hall"),
    ("FAM-SETHI", "Sethi Family", "groom", "main_hall"),
    ("FAM-KULKARNI", "Kulkarni Family", "bride", "garden_patio"),
    ("FAM-DESAI", "Desai Family", "groom", "main_hall"),
    ("FAM-SAXENA", "Saxena Family", "bride", "main_hall"),
    ("FAM-TIWARI", "Tiwari Family", "groom", "main_hall"),
    ("FAM-MENON", "Menon Family", "bride", "moderate"),
    ("FAM-REDDY", "Reddy Family", "groom", "moderate"),
    ("FAM-OBERAI", "Oberoi Family", "bride", "vip_pavilion"),
    ("FAM-TANDON", "Tandon Family", "groom", "main_hall"),
    ("FAM-MITTAL", "Mittal Family", "bride", "main_hall"),
    ("FAM-SINHA", "Sinha Family", "groom", "main_hall"),
    ("FAM-PANDEY", "Pandey Family", "bride", "main_hall"),
    ("FAM-KUMAR", "Kumar Family", "groom", "main_hall"),
    ("FAM-AHUJA", "Ahuja Family", "bride", "main_hall"),
    ("FAM-BAJAJ", "Bajaj Family", "groom", "main_hall"),
    ("FAM-GROVER", "Grover Family", "bride", "main_hall"),
    ("FAM-SONI", "Soni Family", "groom", "main_hall"),
    ("FAM-DUTT", "Dutt Family", "bride", "main_hall"),
    ("FAM-KOHLI", "Kohli Family", "groom", "stage_front"),
    ("FAM-CHAWLA", "Chawla Family", "bride", "main_hall"),
    ("FAM-GOEL", "Goel Family", "groom", "main_hall"),
    ("FAM-MAHAJAN", "Mahajan Family", "bride", "main_hall"),
    ("FAM-SINGH", "Singh Family", "groom", "main_hall"),
]
DIETARY_OPTIONS = ["vegetarian", "jain", "vegan", "non_vegetarian", "gluten_free"]


def build_sample_dataset(total_guests: int = 400, seed: int = 2026) -> Tuple[List[Dict], List[Dict], List[Dict], List[List[str]]]:
    """Build deterministic 400-guest wedding dataset with tables, families, and conflict pairs."""
    rng = random.Random(seed)

    # 45 tables * 10 seats = 450 total seats (enough slack for 400 guests + late additions)
    tables: List[Dict] = []
    for idx in range(1, 46):
        # Warm zones near the inner pavilion / stage; cold drafts near patio/entry doors
        if idx <= 12:
            temp_zone = "warm"
            location = "vip_pavilion" if idx <= 4 else "stage_front"
            w_idx = idx - 1
            x_pos = 130 + (w_idx % 6) * 185
            y_pos = 135 + (w_idx // 6) * 100
        elif idx <= 36:
            temp_zone = "moderate"
            location = "main_hall"
            m_idx = idx - 13
            x_pos = 115 + (m_idx % 8) * 140
            y_pos = 375 + (m_idx // 8) * 105
        else:
            temp_zone = "cold_draft"
            location = "garden_patio" if idx <= 41 else "window_side"
            c_idx = idx - 37
            x_pos = 100 + c_idx * 125
            y_pos = 715

        wheelchair_acc = idx in {1, 2, 3, 5, 6, 13, 14, 15, 22, 23, 37}
        tables.append(
            {
                "table_id": f"TBL-{idx:02d}",
                "table_number": idx,
                "table_name": f"Mandap Table {idx}" if idx <= 4 else f"Royal Table {idx}",
                "capacity": 10,
                "location": location,
                "temperature_zone": temp_zone,
                "wheelchair_accessible": wheelchair_acc,
                "is_available": True,
                "x_pos": x_pos,
                "y_pos": y_pos,
            }
        )

    families: List[Dict] = [
        {
            "family_id": fid,
            "family_name": fname,
            "side": side,
            "keep_together": True,
            "preferred_zone": zone,
            "allow_split_exception": fid in {"FAM-KAPOOR", "FAM-VERMA"},
        }
        for fid, fname, side, zone in FAMILY_SURNAMES
    ]

    guests: List[Dict] = []

    # Key demo personas: Grandparents, Wheelchair users, Two Conflicting Uncles
    special_guests = [
        {
            "guest_id": "GST-0001",
            "full_name": "Dada Harishchandra Kapoor",
            "age": 82,
            "family_id": "FAM-KAPOOR",
            "relationship": "grandfather",
            "rsvp_status": "confirmed",
            "dietary_preferences": "jain",
            "wheelchair_required": True,
            "mobility_required": True,
            "warm_seating_preference": True,
            "is_grandparent": True,
            "special_notes": "Bride's paternal grandfather - needs warm zone & wheelchair access.",
        },
        {
            "guest_id": "GST-0002",
            "full_name": "Dadi Savitri Kapoor",
            "age": 78,
            "family_id": "FAM-KAPOOR",
            "relationship": "grandmother",
            "rsvp_status": "confirmed",
            "dietary_preferences": "jain",
            "wheelchair_required": False,
            "mobility_required": True,
            "warm_seating_preference": True,
            "is_grandparent": True,
            "special_notes": "Keep away from cold AC drafts.",
        },
        {
            "guest_id": "GST-0003",
            "full_name": "Nana Raghuveer Verma",
            "age": 80,
            "family_id": "FAM-VERMA",
            "relationship": "grandfather",
            "rsvp_status": "confirmed",
            "dietary_preferences": "vegetarian",
            "wheelchair_required": False,
            "mobility_required": True,
            "warm_seating_preference": True,
            "is_grandparent": True,
            "special_notes": "Groom's grandfather - warm zone required.",
        },
        {
            "guest_id": "GST-0004",
            "full_name": "Nani Kaushalya Verma",
            "age": 76,
            "family_id": "FAM-VERMA",
            "relationship": "grandmother",
            "rsvp_status": "confirmed",
            "dietary_preferences": "vegetarian",
            "wheelchair_required": True,
            "mobility_required": True,
            "warm_seating_preference": True,
            "is_grandparent": True,
            "special_notes": "Wheelchair accessible & warm table.",
        },
        {
            "guest_id": "GST-0005",
            "full_name": "Uncle Rajendra Kapoor",
            "age": 56,
            "family_id": "FAM-KAPOOR",
            "relationship": "uncle",
            "rsvp_status": "confirmed",
            "dietary_preferences": "vegetarian",
            "wheelchair_required": False,
            "mobility_required": False,
            "warm_seating_preference": False,
            "is_grandparent": False,
            "special_notes": "CONFLICT: Never seat with Uncle Mahendra Verma.",
        },
        {
            "guest_id": "GST-0006",
            "full_name": "Uncle Mahendra Verma",
            "age": 59,
            "family_id": "FAM-VERMA",
            "relationship": "uncle",
            "rsvp_status": "confirmed",
            "dietary_preferences": "non_vegetarian",
            "wheelchair_required": False,
            "mobility_required": False,
            "warm_seating_preference": False,
            "is_grandparent": False,
            "special_notes": "CONFLICT: Never seat with Uncle Rajendra Kapoor.",
        },
    ]
    guests.extend(special_guests)

    used_names = {g["full_name"] for g in special_guests}
    for idx in range(len(special_guests) + 1, total_guests + 1):
        fam_id, fam_name, _, _ = FAMILY_SURNAMES[(idx - 1) % len(FAMILY_SURNAMES)]
        surname = fam_name.replace(" Family", "")
        is_female = idx % 2 == 0
        first_pool = FIRST_NAMES_F if is_female else FIRST_NAMES_M

        # Ensure unique full_name + family + age
        for attempt in range(20):
            first = rng.choice(first_pool)
            middle = rng.choice(["Kumar", "Devi", "Lal", "Singh", "Kaur", "Prasad", "Chandra", ""])
            full_name = f"{first} {middle} {surname}".replace("  ", " ").strip()
            if full_name not in used_names:
                used_names.add(full_name)
                break
        else:
            full_name = f"{rng.choice(first_pool)} {surname} {idx}"

        # Make ~85% confirmed, ~10% pending, ~5% cancelled
        roll = rng.random()
        if roll < 0.85:
            rsvp = "confirmed"
        elif roll < 0.95:
            rsvp = "pending"
        else:
            rsvp = "cancelled"

        is_gp = idx <= 22  # ~16 additional grandparents
        is_child = (not is_gp) and (idx > 46) and (idx % 16 == 0)
        rel = (
            rng.choice(["grandfather", "grandmother"])
            if is_gp
            else "child"
            if is_child
            else rng.choice(["cousin", "aunt", "uncle", "sibling", "parent", "friend"])
        )
        age = rng.randint(72, 88) if is_gp else rng.randint(5, 11) if is_child else rng.randint(18, 68)
        wc = (idx % 28 == 0) and not is_child
        mob = wc or (age >= 68)
        warm_pref = is_gp or (age >= 65)
        checkin_st = "not_arrived"
        if rsvp == "confirmed" and idx > 30:
            if idx % 19 == 0:
                checkin_st = "no_show"
            elif idx % 3 == 0:
                checkin_st = "checked_in"

        guests.append(
            {
                "guest_id": f"GST-{idx:04d}",
                "full_name": full_name,
                "age": age,
                "guest_type": "child" if is_child else "adult",
                "is_child": is_child,
                "family_id": fam_id,
                "relationship": rel,
                "rsvp_status": rsvp,
                "checkin_status": checkin_st,
                "dietary_preferences": rng.choice(DIETARY_OPTIONS),
                "wheelchair_required": wc,
                "mobility_required": mob,
                "warm_seating_preference": warm_pref,
                "is_grandparent": is_gp,
                "special_notes": "Senior warm seating" if is_gp else ("Child seated with family guardian" if is_child else ""),
            }
        )

    conflict_pairs = [["GST-0005", "GST-0006"]]
    return guests, tables, families, conflict_pairs


def write_sample_csv(guests: List[Dict], output_path: str) -> None:
    fieldnames = [
        "guest_id",
        "full_name",
        "age",
        "family_id",
        "relationship",
        "rsvp_status",
        "dietary_preferences",
        "wheelchair_required",
        "mobility_required",
        "warm_seating_preference",
        "is_grandparent",
        "special_notes",
    ]
    with open(output_path, "w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        for g in guests:
            writer.writerow({k: g.get(k, "") for k in fieldnames})


def seed_database(event_id: str = "shaadi-2026-royal-palace", run_solver: bool = True) -> None:
    db = DatabaseClient(event_id=event_id)
    guests, tables, families, conflict_pairs = build_sample_dataset(400)

    # Clear existing local files if seeding fresh in local mode
    if not db.use_aws:
        data_dir = db.cfg.local_data_dir
        if os.path.exists(data_dir):
            for fname in os.listdir(data_dir):
                if fname.endswith(".json"):
                    os.remove(os.path.join(data_dir, fname))
        db = DatabaseClient(event_id=event_id)

    for fam in families:
        db.save_family(fam)

    for tbl in tables:
        if not db.get_table(tbl["table_id"]):
            db.create_table(tbl)

    existing_ids = {g["guest_id"] for g in db.list_guests()} if db.use_aws else set()
    for g in guests:
        if g["guest_id"] not in existing_ids:
            db.create_guest(g)

    db.update_settings(
        {
            "event_name": "Kapoor & Verma Royal Shaadi",
            "event_date": "2026-12-20",
            "venue_name": "Grand Durbar Ballroom, Udaipur Palace",
            "conflict_pairs": conflict_pairs,
            "is_demo_data": True,
        }
    )

    csv_path = os.path.join(os.path.dirname(__file__), "sample_400_guests.csv")
    write_sample_csv(guests, csv_path)
    print(f"Seeded {len(guests)} guests, {len(tables)} tables, {len(families)} families.")
    print(f"Sample CSV written to: {csv_path}")

    if run_solver:
        res = run_seating_workflow(db, actor="seed_script", trigger="initial_seed", save_plan=True)
        print(
            f"Optimizer {res['status']} in {res['solve_time_ms']}ms | "
            f"Seated: {len(res['assignments'])} | Score: {res['score']['normalized_score']}/100"
        )


if __name__ == "__main__":
    seed_database()
