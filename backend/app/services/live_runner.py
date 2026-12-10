"""Live agent chain in short steps, so it runs on serverless hosts (Vercel) as well as in one process.

Nothing waits for an agent inside a request. Every call of `advance(case_id)` takes at most a
few quick steps and returns:

  queued row, nothing running   start the agent (one POST to Purple Fabric), store its trace id
  running row, no answer yet    look at the trace once; fail it when it is past the time limit
  running row, answer stored    succeed it once the agent's own result row is in the runs table
                                (each agent saves its result itself; the next agent reads it),
                                fail it when that row has not appeared after AGENT_SAVE_WAIT_SECONDS

All state is in the runs table (status, pf_trace_id, input.answered_at), so any instance can take
the next step. One case is stepped by one caller at a time (table `runner_leases`).

Callers: the case list and case reads (the UI polls them every 3 s while agents run), start /
gate / rerun (the first agent starts at once), the cron tick (`tick_all`, every minute on Vercel)
and, outside Vercel, a small loop in the app process (`run_forever`).

The chain rules are the same as before: agents of a stage run one at a time in chain order; when
one fails, the agents after it are cancelled with the reason; a stage whose agents all succeeded
awaits its gate, otherwise the case is stopped until an agent is rerun.
"""
from __future__ import annotations

import asyncio
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from ..config import get_settings
from . import db, purple_fabric, stages
from .stages import RUNS

log = logging.getLogger(__name__)

LEASE_SECONDS = 90               # longer than the slowest call (a few Purple Fabric calls of 25 s at most)
STEPS_PER_CALL = 4               # e.g. finish one agent and start the next within one call
AGENT_SAVE_WAIT_SECONDS = 20     # the agent's Store step runs just before it answers; allow a little lag
START_GRACE_SECONDS = 120        # a running row with no trace id after this was lost while starting

_lease_table_ready = False


def _agent_timeout_seconds() -> float:
    s = get_settings()
    return float(s.poll_interval_seconds) * int(s.poll_max_attempts)       # 270 s, the old polling window


# ----------------------------------------------------------------------------- one caller per case
def _ensure_lease_table() -> None:
    global _lease_table_ready
    if not _lease_table_ready:
        db.execute("create table if not exists runner_leases (case_id uuid primary key, until timestamptz not null)")
        _lease_table_ready = True


def _claim(case_id: str) -> bool:
    _ensure_lease_table()
    row = db.one(
        f"""insert into runner_leases (case_id, until) values (%s, now() + interval '{LEASE_SECONDS} seconds')
            on conflict (case_id) do update set until = excluded.until where runner_leases.until < now()
            returning case_id""",
        (case_id,),
    )
    return bool(row)


def _release(case_id: str) -> None:
    db.execute("update runner_leases set until = now() - interval '1 second' where case_id = %s", (case_id,))


# ----------------------------------------------------------------------------- reading rows
def _chain_index(stage: int | None, agent_key: str) -> int:
    keys = stages.agent_keys(int(stage or 0))
    return keys.index(agent_key) if agent_key in keys else len(keys)


def _active_rows(case_id: str) -> list[dict]:
    rows = db.query(
        f"""select id, case_id, agent_key, stage, status, started_at, input, output, output_text, pf_trace_id,
                   extract(epoch from now() - started_at) as age
              from {RUNS} where case_id = %s and status in ('queued','running') and input->>'mode' = 'live'""",
        (case_id,),
    )
    rows.sort(key=lambda r: (int(r["stage"] or 0), _chain_index(r["stage"], r["agent_key"]), r["started_at"]))
    return rows


def active_case_ids(case_ids: list[str] | None = None) -> list[str]:
    """Cases with live rows still queued or running (optionally only among `case_ids`)."""
    if case_ids is not None:
        if not case_ids:
            return []
        rows = db.query(f"select distinct case_id from {RUNS} where case_id = any(%s::uuid[]) and status in ('queued','running') and input->>'mode' = 'live'",
                        ([str(c) for c in case_ids],))
    else:
        rows = db.query(f"select distinct case_id from {RUNS} where status in ('queued','running') and input->>'mode' = 'live'")
    return [str(r["case_id"]) for r in rows]


# ----------------------------------------------------------------------------- the steps
def _fail(row_id: str, message: str, *, output: Any = None, text: str | None = None) -> None:
    if output is not None or text is not None:
        db.execute(f"update {RUNS} set status = 'failed', ended_at = now(), error = %s, output = %s, output_text = %s where id = %s and status = 'running'",
                   (message[:2000], db.jsonb(output) if output is not None else None, text, row_id))
    else:
        db.execute(f"update {RUNS} set status = 'failed', ended_at = now(), error = %s where id = %s and status = 'running'", (message[:2000], row_id))


def _start(case_id: str, r: dict) -> str:
    from .pipeline import _latest_status, live_agent_keys      # local import: pipeline imports this module
    stage = int(r["stage"] or 0)
    keys = live_agent_keys(stage)
    if r["agent_key"] in keys:
        for earlier in keys[:keys.index(r["agent_key"])]:
            if _latest_status(case_id, earlier) != "succeeded":
                db.execute(f"update {RUNS} set status = 'cancelled', ended_at = now(), error = %s where id = %s and status = 'queued'",
                           (f"Not run: it depends on {stages.agent_title(earlier)}, which did not finish. Rerun {stages.agent_title(earlier)} first.", r["id"]))
                return "progressed"
    if not db.execute(f"update {RUNS} set status = 'running', started_at = now() where id = %s and status = 'queued'", (r["id"],)):
        return "progressed"                                     # cancelled in the meantime
    inputs = {f: str((r["input"] or {}).get(f) or "") for f in purple_fabric.INPUT_FIELDS}
    result = purple_fabric.start_agent(stages.camel(r["agent_key"]), inputs)
    if not result.get("success"):
        message = str(result.get("message") or "The agent could not be started")
        _fail(r["id"], message)
        log.error("live agent %s could not start for case %s: %s", r["agent_key"], case_id, message)
        return "progressed"
    db.execute(f"update {RUNS} set pf_trace_id = %s where id = %s", (str(result["traceId"]), r["id"]))
    log.info("live agent %s started for case %s (trace %s)", r["agent_key"], case_id, result["traceId"])
    return "progressed"


def _saved_by_agent(case_id: str, agent_key: str, run_id: str) -> bool:
    """The agent wrote its own result row for this run (a succeeded row with output, not ours)."""
    return bool(db.one(
        f"""select 1 from {RUNS} a where a.case_id = %s and a.agent_key = %s and a.status = 'succeeded' and a.output is not null
              and coalesce(a.model, '') <> 'purple-fabric' and a.id <> %s
              and a.started_at >= (select started_at from {RUNS} where id = %s) - interval '2 minutes' limit 1""",
        (case_id, agent_key, run_id, run_id)))


def _check(case_id: str, r: dict) -> str:
    from .pipeline import _copy_facts
    meta = r["input"] or {}
    age = float(r["age"] or 0)
    trace = r.get("pf_trace_id")
    if not trace:
        if age > START_GRACE_SECONDS:
            _fail(r["id"], "Lost while starting the agent; rerun the agent")
            return "progressed"
        return "waiting"
    answered_at = meta.get("answered_at")
    output, text = r.get("output"), r.get("output_text")
    if answered_at is None:
        asset_id = meta.get("asset_id") or purple_fabric.asset_id_for(stages.camel(r["agent_key"]))
        seen = purple_fabric.check_trace(asset_id, trace)
        if seen["state"] == "running":
            if age > _agent_timeout_seconds():
                _fail(r["id"], f"Agent execution timed out after {int(_agent_timeout_seconds())}s while polling trace ID '{trace}'.")
                return "progressed"
            return "waiting"
        if seen["state"] == "failed":
            _fail(r["id"], seen["message"])
            log.error("live agent %s failed for case %s", r["agent_key"], case_id)
            return "progressed"
        text = seen.get("outputText") or ""
        output = purple_fabric.parse_output(text)
        answered_at = time.time()
        # keep the answer on the row while the agent's own result row appears
        db.execute(f"""update {RUNS} set output = %s, output_text = %s,
                              input = coalesce(input, '{{}}'::jsonb) || jsonb_build_object('answered_at', %s::float8)
                       where id = %s and status = 'running'""",
                   (db.jsonb(output) if output is not None else None, text, answered_at, r["id"]))
    if _saved_by_agent(case_id, r["agent_key"], r["id"]):
        citations = output.get("citations") if isinstance(output, dict) and isinstance(output.get("citations"), list) else []
        done = db.execute(f"update {RUNS} set status = 'succeeded', ended_at = now(), output = %s, output_text = %s, citations = %s where id = %s and status = 'running'",
                          (db.jsonb(output) if output is not None else None, text, db.jsonb(citations), r["id"]))
        if done:
            _copy_facts(case_id, r["agent_key"], output if isinstance(output, dict) else {})
        return "progressed"
    if time.time() - float(answered_at) > AGENT_SAVE_WAIT_SECONDS:
        message = ("The agent finished but did not save its result to the database, so the next agent cannot read it. "
                   "Rerun this agent. Agent reply: " + ((text or "").strip()[:600] or "(empty)"))
        _fail(r["id"], message, output=output, text=text)
        log.error("live agent %s did not save its result for case %s", r["agent_key"], case_id)
        return "progressed"
    return "waiting"


def _step(case_id: str) -> tuple[str, set[int]]:
    rows = _active_rows(case_id)
    if not rows:
        return "idle", set()
    running = [r for r in rows if r["status"] == "running"]
    r = running[0] if running else rows[0]
    outcome = _check(case_id, r) if running else _start(case_id, r)
    return outcome, {int(r["stage"] or 0)}


def _settle(case_id: str, touched: set[int]) -> None:
    from .pipeline import _extract_parties, _settle_live
    remaining = {int(r["stage"] or 0) for r in _active_rows(case_id)}
    settled = False
    for stage in touched - remaining:
        _settle_live(case_id, stage)
        settled = True
    if settled and not remaining:
        _extract_parties(case_id)


def advance(case_id: str) -> bool:
    """Take the next few steps of one case's live chain. Returns True when anything changed. Never raises."""
    case_id = str(case_id)
    try:
        if not _claim(case_id):
            return False                                        # another caller is stepping this case right now
    except Exception:  # noqa: BLE001
        log.exception("live runner: could not claim case %s", case_id)
        return False
    changed, touched = False, set()
    try:
        for _ in range(STEPS_PER_CALL):
            outcome, stages_seen = _step(case_id)
            touched |= stages_seen
            if outcome != "progressed":
                break
            changed = True
        if changed:
            _settle(case_id, touched)
    except Exception:  # noqa: BLE001
        log.exception("live runner: step failed for case %s", case_id)
    finally:
        try:
            _release(case_id)
        except Exception:  # noqa: BLE001
            log.exception("live runner: could not release case %s", case_id)
    return changed


def advance_many(case_ids: list[str], *, workers: int = 4) -> int:
    """Advance the cases among `case_ids` that have live rows in flight, side by side. Returns cases changed."""
    ids = active_case_ids(case_ids)
    if not ids:
        return 0
    if len(ids) == 1:
        return int(advance(ids[0]))
    with ThreadPoolExecutor(max_workers=min(workers, len(ids))) as pool:
        return sum(1 for changed in pool.map(advance, ids) if changed)


def tick_all() -> int:
    """Every case with live rows in flight takes its next steps (cron / background loop). Returns cases changed."""
    return advance_many(active_case_ids(), workers=6)


async def run_forever(every_seconds: float = 3.0) -> None:
    """Outside Vercel: keep the chain moving with nobody watching (what the cron does on Vercel)."""
    while True:
        try:
            await asyncio.to_thread(tick_all)
        except Exception:  # noqa: BLE001
            log.exception("live runner loop")
        await asyncio.sleep(every_seconds)
