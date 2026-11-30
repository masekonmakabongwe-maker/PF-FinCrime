"""Rebuild ONE historical back-fill case (ZA-BF-nn) that was knocked back by a reset, without touching the others.

    python scripts/repair_backfill_case.py ZA-BF-04

Why not `load_backfill.py --load`: that reloads all fifteen, re-extracts the parties of every case of the
bank and re-settles every thread. In live mode (AGENT_MODE=live) the extraction reads agent_runs, where the
back-fill has no runs, so the Funds Trace accounts and wallets of the other fourteen would be dropped.

What it does, for the one case only:
  1. clears what the case has now (demo_reset.reset_cases: runs in both tables, decisions, documents, obligations,
     messages, counterparty rows, Funds Trace parties)
  2. reloads it exactly as load_backfill does: sources, mock runs in demo_case_runs (where the back-fill keeps them,
     whatever AGENT_MODE says), gate decisions, final decision, closed
  3. extracts its parties, syncs its obligations, settles its documents, customer thread and money trail
"""
from __future__ import annotations

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))

import load_backfill as lb      # noqa: E402
import load_personas as lp      # noqa: E402
from app.services import customer_messages as cm, db, demo_reset, intel, obligations, stages  # noqa: E402

HISTORY_RUNS = "demo_case_runs"

# the persona bundles: the first "reference" folder above the repo (the repo may sit one level deeper than the scripts assume)
_ref = next((p / "reference" / "Mock Data" / "Mock-Data_15-Personas" / "mock-data" for p in HERE.parents if (p / "reference" / "Mock Data").exists()), None)
if _ref:
    lb.BUNDLES = lp.BUNDLES = _ref


def main(pid: str) -> None:
    spec = next((s for s in lb.SPEC if f"ZA-BF-{s['n']:02d}" == pid), None)
    if not spec:
        raise SystemExit(f"{pid}: not a back-fill persona (ZA-BF-01..{len(lb.SPEC):02d})")
    case = db.one("select id, client_id, reference from cases where reference = %s and details->'source'->>'backfill' = 'true'", (spec["ref"],))
    if not case:
        raise SystemExit(f"{spec['ref']}: no back-fill case in the database")
    cid = str(case["id"])
    print("cleared:", demo_reset.reset_cases([cid]))

    # the back-fill's runs live in demo_case_runs, whatever AGENT_MODE says
    lp.RUNS_TABLE = HISTORY_RUNS
    stages.runs_table = lambda: HISTORY_RUNS
    # keep every bank-wide step to this one case
    intel.extract_all = lambda client_id=None: intel.extract_case(db.one("select id, client_id, reference, currency from cases where id = %s", (cid,)))
    real_sync = obligations.sync_from_outputs
    def sync_this_case(row, outputs=None):          # pipeline.RUNS is fixed at import: hand it the outputs from the history table
        if str(row["id"]) != cid:
            return None
        outs = {r["agent_key"]: r["output"] for r in db.query(f"""select distinct on (agent_key) agent_key, output from {HISTORY_RUNS} where case_id = %s and status = 'succeeded'
                                                                and agent_key in ('obligation-check', 'document-generator') order by agent_key, started_at desc""", (cid,))}
        return real_sync(row, outputs=outs)
    obligations.sync_from_outputs = sync_this_case

    def thread_of_this_case(client_id: str) -> None:
        senior = db.one("select m.user_id from memberships m where m.client_id = %s and m.role = 'senior_case_handler' and m.status = 'active' limit 1", (client_id,))["user_id"]
        k = db.one("""select id, client_id, reference, currency, details, disputed_total, recommended_refund, decided_refund, opened_at, closed_at from cases where id = %s""", (cid,))
        cm.ensure_drafts(k)
        offsets = {"acknowledgement": 0.05, "investigating": 0.5, "recognised": 0.5, "provisional-credit": 2}
        n = 0
        for m in db.query("select id, trigger from customer_messages where case_id = %s and direction = 'out' and status = 'draft'", (cid,)):
            at = k["opened_at"] + lb.timedelta(days=offsets.get(m["trigger"], 1))
            n += db.execute("""update customer_messages set status = 'sent', sent_at = %s, sent_by = %s, delivery_mode = 'historical record',
                               subject = '[Communication] PQR Bank Ltd · ' || subject where id = %s""", (min(at, k["closed_at"] or at), senior, m["id"]))
        print(f"customer thread settled: {n} messages")
    lb.settle_customer_thread = thread_of_this_case

    lb.load([lb.build(spec)])
    after = db.one(f"""select k.status, k.classification, k.stage, k.stage_status, (select count(*) from {HISTORY_RUNS} r where r.case_id = k.id) runs,
                              (select count(*) from case_parties p where p.case_id = k.id) parties, (select count(*) from decisions d where d.case_id = k.id) decisions
                         from cases k where k.id = %s""", (cid,))
    print(pid, case["reference"], "now:", after)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "ZA-BF-04")
