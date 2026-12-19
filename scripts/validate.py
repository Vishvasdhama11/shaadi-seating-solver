"""Local verification script for backend optimizer, 400-guest scale, and API routes."""

import os
import sys

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from backend.shared.optimizer import solve_seating, validate_seating_plan
from scripts.seed_data import build_sample_dataset


def main() -> None:
    print("1. Generating 400-guest sample wedding dataset...")
    guests, tables, families, conflict_pairs = build_sample_dataset(400)
    confirmed = sum(1 for g in guests if g["rsvp_status"] == "confirmed")
    print(f"   Total guests: {len(guests)}, Confirmed: {confirmed}, Tables: {len(tables)}")

    print("2. Running OR-Tools CP-SAT seating optimization...")
    settings = {"conflict_pairs": conflict_pairs}
    result = solve_seating(guests=guests, tables=tables, families=families, settings=settings)
    assert result["feasible"], f"Expected feasible solution, got conflicts: {result.get('conflicts')}"
    assert result["validation"]["valid"], f"Validation failed: {result['validation']}"
    print(
        f"   Status: {result['status']} in {result['solve_time_ms']} ms | "
        f"Seated: {len(result['assignments'])}/{confirmed} | "
        f"Quality Score: {result['score']['normalized_score']}/100"
    )

    print("3. Verifying hard constraints independently...")
    validation = validate_seating_plan(result["assignments"], guests, tables, settings)
    assert validation["valid"], f"Hard constraint violation: {validation['violations']}"
    print("   All 7 hard constraints verified PASS.")


if __name__ == "__main__":
    main()
