"""Agent settings: put a bank's demo cases back to the state before any agent ran.

Used between demos. For every demo case of the bank it removes what running the case
produced: agent runs (live and mock tables), gate decisions, counterparty requests and
replies, generated documents, obligations and customer messages, and sets the case
back to "not started". The case itself and the bank's own records (case_sources) stay.

The demo cases are the bank's seeded cases (created_via = 'sample', five per bank, such as
CASE-PQR-51204): they are the ones handlers run through the agents. The South Africa history
cases (the back-fill, cases.details.source.backfill or created_via = 'import') are not demo
cases and are left alone: they are the closed history Intelligence and the recovery curves use.
(27 Nov: the seeded cases used to be excluded too, on the belief they were never run; they are
the cases that are run, so the reset found nothing to reset.)
"""
from __future__ import annotations

import logging
from typing import Any

from . import db

log = logging.getLogger(__name__)

HISTORY = "(coalesce(details->'source'->>'backfill', 'false') = 'true' or coalesce(created_via, '') = 'import')"
# Child tables first. Each is tried on its own: a table an older database does not have is skipped.
PER_CASE_TABLES = ("document_events", "document_comments", "document_versions", "case_obligations", "documents", "customer_messages",
                   "inbound_messages", "counterparty_updates", "counterparty_requests", "decisions", "agent_runs", "demo_case_runs")
BY_DOCUMENT = ("document_events", "document_comments", "document_versions")


def _cases(client_id: str) -> list[dict]:
    extra = f" and not {HISTORY}"
    return db.query(f"select id, reference, stage, stage_status, status from cases where client_id = %s and suite = 'fraud'{extra} order by reference", (client_id,))


def status(client_id: str) -> dict[str, Any]:
    """How many demo cases the bank has and how many have been run."""
    cases = _cases(client_id)
    ids = [str(c["id"]) for c in cases]
    per_case: dict[str, int] = {}
    for table in ("agent_runs", "demo_case_runs"):
        try:
            for r in db.query(f"select case_id::text as id, count(*) as n from {table} where case_id = any(%s::uuid[]) group by 1", (ids,)):
                per_case[r["id"]] = per_case.get(r["id"], 0) + int(r["n"])
        except Exception:  # noqa: BLE001 - the table may not exist on an older database
            pass
    runs = sum(per_case.values())
    history_rows = db.query(f"select id, reference, stage, stage_status, status from cases where client_id = %s and suite = 'fraud' and {HISTORY} order by reference", (client_id,))
    history = {"n": len(history_rows)}
    detail = _run_details([str(c["id"]) for c in cases + history_rows])
    return {"demo_cases": len(cases), "started": sum(1 for c in cases if int(c.get("stage") or 0) > 0), "agent_runs": runs,
            "history_cases": int((history or {}).get("n") or 0),
            "history": [{"id": str(c["id"]), "reference": c["reference"], "stage": int(c.get("stage") or 0), "stage_status": c.get("stage_status"),
                         "status": c.get("status"), **detail.get(str(c["id"]), {"runs": 0})} for c in history_rows],
            "cases": [{"id": str(c["id"]), "reference": c["reference"], "runs": per_case.get(str(c["id"]), 0), **{k: v for k, v in detail.get(str(c["id"]), {}).items() if k != "runs"}, "stage": int(c.get("stage") or 0), "stage_status": c.get("stage_status"), "status": c.get("status")} for c in cases]}


def _run_details(ids: list[str]) -> dict[str, dict[str, Any]]:
    """Per case, from agent_runs: how many runs, how they ended, which agents, and when the last one started."""
    if not ids:
        return {}
    rows = db.query("""select case_id::text as id, count(*) as runs,
                              count(*) filter (where status = 'succeeded') as succeeded,
                              count(*) filter (where status = 'failed') as failed,
                              count(*) filter (where status in ('queued', 'running')) as running,
                              count(distinct agent_key) as agents, max(coalesce(ended_at, started_at)) as last_run
                         from agent_runs where case_id = any(%s::uuid[]) group by 1""", (ids,))
    return {r["id"]: {"runs": int(r["runs"]), "succeeded": int(r["succeeded"]), "failed": int(r["failed"]), "running": int(r["running"]),
                      "agents": int(r["agents"]), "last_run": r["last_run"].isoformat() if r["last_run"] else None} for r in rows}


def is_demo_case(case_id: str) -> bool:
    """A case the reset may touch: a fraud case that is not a history (back-fill) case."""
    return bool(db.one(f"select 1 from cases where id = %s and suite = 'fraud' and not {HISTORY}", (case_id,)))


def reset(client_id: str) -> dict[str, Any]:
    """Every demo case of the bank back to not started. Returns what was removed."""
    cases = _cases(client_id)
    removed = reset_cases([str(c["id"]) for c in cases])
    return {"cases": len(cases), "references": [c["reference"] for c in cases], "removed": removed}


def reset_cases(ids: list[str]) -> dict[str, int]:
    """The given cases back to not started, with nothing left over from the earlier run.

    One place for both "Rerun case" (one case) and the admin reset (a bank's demo cases), so a rerun
    never shows a document, obligation, message, request or party from the run before it.
    """
    ids = [str(i) for i in ids if i]
    removed: dict[str, int] = {}
    if not ids:
        return removed
    try:                                                        # replies filed as case sources by the money trail
        db.execute("""delete from case_sources where case_id = any(%s::uuid[]) and source_table = 'counterparty_replies'
                         and record_id in (select id::text from counterparty_updates where case_id = any(%s::uuid[]))""", (ids, ids))
    except Exception:  # noqa: BLE001
        log.exception("could not remove filed counterparty replies")
    for table in PER_CASE_TABLES:
        try:
            if table in BY_DOCUMENT:
                n = db.execute(f"delete from {table} where document_id in (select id from documents where case_id = any(%s::uuid[]))", (ids,))
            else:
                n = db.execute(f"delete from {table} where case_id = any(%s::uuid[])", (ids,))
            if n:
                removed[table] = n
        except Exception as exc:  # noqa: BLE001 - one missing table must not stop the reset
            log.warning("reset: skipped %s (%s)", table, str(exc).split("\n")[0])
    try:                                                        # accounts and wallets Funds Trace named; the bank's own records are re-read on the next run
        n = db.execute("delete from case_parties where case_id = any(%s::uuid[]) and source_table = 'funds_trace'", (ids,))
        if n:
            removed["case_parties"] = n
    except Exception as exc:  # noqa: BLE001
        log.warning("reset: skipped case_parties (%s)", str(exc).split("\n")[0])
    db.execute("""update cases set stage = 0, stage_status = 'idle', status = 'open', classification = null, recommended_refund = null,
                     decided_refund = null, escalated_to = null, closed_at = null where id = any(%s::uuid[])""", (ids,))
    return removed
