"""Agent settings: put a bank's demo cases back to the state before any agent ran.

Used between demos. For every demo case of the bank it removes what running the case
produced: agent runs (live and mock tables), gate decisions, counterparty requests and
replies, generated documents, obligations and customer messages, and sets the case
back to "not started". The case itself and the bank's own records (case_sources) stay.

Two kinds of case are not demo cases and are left alone:
  - the South Africa history cases (the back-fill, cases.details.source.backfill or
    created_via = 'import'): the closed history Intelligence and the recovery curves use;
  - the seeded sample rows (created_via = 'sample'), which were never run by agents.
"""
from __future__ import annotations

import logging
from typing import Any

from . import db

log = logging.getLogger(__name__)

HISTORY = "(coalesce(details->'source'->>'backfill', 'false') = 'true' or coalesce(created_via, '') = 'import')"
SEEDED = "coalesce(created_via, '') = 'sample'"
# Child tables first. Each is tried on its own: a table an older database does not have is skipped.
PER_CASE_TABLES = ("document_events", "document_comments", "document_versions", "case_obligations", "documents", "customer_messages",
                   "inbound_messages", "counterparty_updates", "counterparty_requests", "decisions", "agent_runs", "demo_case_runs")
BY_DOCUMENT = ("document_events", "document_comments", "document_versions")


def _cases(client_id: str) -> list[dict]:
    extra = f" and not {HISTORY} and not {SEEDED}"
    return db.query(f"select id, reference, stage, stage_status, status from cases where client_id = %s and suite = 'fraud'{extra} order by reference", (client_id,))


def status(client_id: str) -> dict[str, Any]:
    """How many demo cases the bank has and how many have been run."""
    cases = _cases(client_id)
    ids = [str(c["id"]) for c in cases]
    runs = 0
    for table in ("agent_runs", "demo_case_runs"):
        try:
            runs += int((db.one(f"select count(*) as n from {table} where case_id = any(%s::uuid[])", (ids,)) or {}).get("n") or 0)
        except Exception:  # noqa: BLE001 - the table may not exist on an older database
            pass
    history = db.one(f"select count(*) as n from cases where client_id = %s and suite = 'fraud' and {HISTORY}", (client_id,))
    return {"demo_cases": len(cases), "started": sum(1 for c in cases if int(c.get("stage") or 0) > 0), "agent_runs": runs,
            "history_cases": int((history or {}).get("n") or 0),
            "cases": [{"reference": c["reference"], "stage": int(c.get("stage") or 0), "stage_status": c.get("stage_status"), "status": c.get("status")} for c in cases]}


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
