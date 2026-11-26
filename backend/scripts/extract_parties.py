"""Rebuild case_parties (F4) for every case, or one bank.

    python scripts/extract_parties.py --all
    python scripts/extract_parties.py --client demo-za
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.services import db, intel  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--all", action="store_true")
ap.add_argument("--client", help="client slug")
a = ap.parse_args()
client_id = None
if a.client:
    row = db.one("select id from clients where slug = %s", (a.client,))
    if not row:
        raise SystemExit(f"no client {a.client}")
    client_id = row["id"]
elif not a.all:
    ap.error("--all or --client")
n = intel.extract_all(client_id)
print(f"{n} party sightings written")
for r in db.query("select party_type, count(*) n, count(distinct case_id) cases from case_parties group by 1 order by 1"):
    print(f"  {r['party_type']:<9} {r['n']:>4} sightings in {r['cases']} cases")
