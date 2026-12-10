"""Stage runner: mock today, Purple Fabric when the agents are live.

AGENT_MODE=mock  Start case / gate approve copy the stage's rows from demo_agent_runs
                 into agent_runs. The rows appear as queued at once, then turn running
                 and succeeded a few seconds apart in a background task, so the screens
                 behave as they will with real agents.
AGENT_MODE=live  Start case / gate approve queue one row per live agent of the stage in
                 agent_runs, then a background task calls each agent on Purple Fabric
                 (services/purple_fabric.py) with three inputs, in this order: case_id
                 (the reference of the selected case), then region_code and bank_name of
                 the bank the user is signed in to. The result is written
                 to the row; a failed agent leaves the case stopped until it is rerun.

Everything else (case-run limit, permissions, stage bookkeeping, the gate rules of
the pipeline contract section 1) is the same in both modes.

Errors the routers map to HTTP: `PipelineError(status, message)` for rule failures
(409 not awaiting the gate, 404 unknown agent ...), `LookupError` when the next stage
has no mock rows (422).
"""
from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from typing import Any

import psycopg2

from ..config import get_settings
from . import db, purple_fabric, stages
from .stages import RUNS

log = logging.getLogger(__name__)

DECISION_TYPES = {"approve": "approve_screen", "override": "override_screen", "escalate": "escalate"}


class PipelineError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def consume_case_run(membership_id: str) -> int:
    """Spend one run atomically. Raises LookupError('CASE_RUN_LIMIT') when none left."""
    try:
        row = db.one("select consume_case_run(%s) as left_", (membership_id,))
        return int(row["left_"]) if row else 0
    except psycopg2.Error as exc:
        if "CASE_RUN_LIMIT" in str(exc):
            raise LookupError("CASE_RUN_LIMIT") from exc
        raise


# ----------------------------------------------------------------------------- queueing and running rows
def queue_stage(case: dict, stage: int, user_id: str) -> list[dict]:
    """Insert queued run rows (the table named by RUNS) for `stage` from demo_agent_runs. Returns the new rows.

    LookupError when the persona has no mock rows for the stage; PipelineError(409)
    when the stage already has queued or running rows (double click, double call).
    """
    live = db.one(f"select count(*) as n from {RUNS} where case_id = %s and stage = %s and status in ('queued','running')", (case["id"], stage))
    if live and int(live["n"]) > 0:
        raise PipelineError(409, f"stage {stage} is already queued or running")
    if mode() == "live":
        inputs = live_inputs(case)
        keys = live_agent_keys(stage)
        if not keys:
            raise LookupError(f"no live agents for stage {stage}")
        rows = [_queue_live_row(case, stage, key, inputs, user_id) for key in keys]
        db.execute("update cases set stage = %s, stage_status = 'running', status = case when status = 'open' then 'in_progress' else status end where id = %s", (stage, case["id"]))
        return rows
    mocks = db.query("select * from demo_agent_runs where case_reference = %s and stage = %s and attempt = 1 order by agent_key", (case["reference"], stage))
    if not mocks:
        raise LookupError(f"no mock outputs for {case['reference']} stage {stage}")
    order = stages.agent_keys(stage)                            # chain order: each agent builds on the one before it
    mocks.sort(key=lambda m: order.index(m["agent_key"]) if m["agent_key"] in order else len(order))
    rows = []
    for m in mocks:
        row = db.one(
            f"""insert into {RUNS} (client_id, case_id, screen_key, agent_key, triggered_by, status, stage, is_fallback, input, model)
               values (%s, %s, %s, %s, %s, 'queued', %s, true, %s, %s) returning id, agent_key""",
            (case["client_id"], case["id"], m["screen_key"], m["agent_key"], user_id, stage, db.jsonb({"mode": "mock", "demo_run": m["id"]}), m["model"]),
        )
        rows.append({**row, "demo_id": m["id"], "seconds": m["seconds"], "stage": stage})
    db.execute("update cases set stage = %s, stage_status = 'running', status = case when status = 'open' then 'in_progress' else status end where id = %s", (stage, case["id"]))
    return rows


def finish_stage(case_id: str, rows: list[dict], *, whole_stage: bool = True) -> None:
    """Background: run the queued mock rows one after another, then mark the stage awaiting its gate.

    whole_stage=False (a rerun of one agent) runs the rows and leaves the case's
    stage_status alone. A row cancelled by `stop` while this runs is skipped and the
    stage is left as `stop` set it.
    """
    stage = rows[0].get("stage") if rows else None
    if rows and rows[0].get("live"):
        # live agents run in short steps (services/live_runner.py); this takes the first ones now
        from . import live_runner
        live_runner.advance(case_id)
        return
    try:
        for r in rows:
            # one agent at a time; started_at moves to the moment it really starts, so the timer on screen is its own
            started = db.execute(f"update {RUNS} set status = 'running', started_at = now() where id = %s and status = 'queued'", (r["id"],))
            if not started:
                continue                                        # cancelled before it started
            time.sleep(min(int(r.get("seconds") or 4), 15))
            m = db.one("select output, output_text, citations from demo_agent_runs where id = %s", (r["demo_id"],))
            output = _rebase_windows(case_id, m["output"]) if r["agent_key"] == "funds-trace" else m["output"]
            done = db.execute(f"update {RUNS} set status = 'succeeded', ended_at = now(), output = %s, output_text = %s, citations = %s where id = %s and status = 'running'",
                              (db.jsonb(output), m["output_text"], db.jsonb(m["citations"]), r["id"]))
            if done and whole_stage:
                _copy_facts(case_id, r["agent_key"], m["output"] or {})
        if whole_stage:
            db.execute("update cases set stage_status = 'awaiting_gate' where id = %s and stage_status = 'running'", (case_id,))
        try:                                                    # F4: parties may have changed (Funds Trace hops)
            from . import intel
            intel.extract_case(db.one("select id, client_id, reference, currency from cases where id = %s", (case_id,)))
        except Exception:  # noqa: BLE001
            log.exception("party extraction after stage failed for %s", case_id)
    except Exception:  # noqa: BLE001
        log.exception("mock stage %s failed for case %s", stage, case_id)
        db.execute(f"update {RUNS} set status = 'failed', ended_at = now(), error = 'mock runner failed' where case_id = %s and status in ('queued','running')", (case_id,))
        if whole_stage:
            db.execute("update cases set stage_status = 'idle' where id = %s", (case_id,))


# ----------------------------------------------------------------------------- live agents (Purple Fabric)
LIVE_STALE_MINUTES = 15          # longer than two agents polled to their limit one after another


def live_agent_keys(stage: int) -> list[str]:
    """The stage's agents that have a live Purple Fabric agent, in chain order."""
    return [k for k in stages.agent_keys(stage) if stages.camel(k) in purple_fabric.LIVE_AGENTS]


def with_login(case: dict, actor: Any) -> dict:
    """Stamp the case row with the region of the signed-in user's bank; the live inputs are built from it."""
    membership = getattr(actor, "membership", None)
    case["login_region"] = purple_fabric.region_for_login(getattr(membership, "country_code", None))
    case["login_bank"] = getattr(membership, "client_name", None)
    return case


def live_inputs(case: dict) -> dict[str, str]:
    """case_id from the selected case; region_code and bank_name from the login (`with_login`).

    PipelineError(422) when the case cannot be sent.
    """
    try:
        return purple_fabric.case_inputs(case.get("reference"), case.get("login_region"), case.get("login_bank"))
    except ValueError as exc:
        raise PipelineError(422, str(exc)) from exc


def _queue_live_row(case: dict, stage: int, agent_key: str, inputs: dict[str, str], user_id: str, *, version: int = 1, rerun: bool = False) -> dict:
    meta = {"mode": "live", **inputs, "asset_id": purple_fabric.asset_id_for(stages.camel(agent_key))}
    if rerun:
        meta["rerun"] = True
    row = db.one(
        f"""insert into {RUNS} (client_id, case_id, screen_key, agent_key, agent_version, triggered_by, status, stage, is_fallback, input, model)
           values (%s, %s, %s, %s, %s, %s, 'queued', %s, false, %s, 'purple-fabric') returning id, agent_key""",
        (case["client_id"], case["id"], stages.screen_key(stage), agent_key, version, user_id, stage, db.jsonb(meta)),
    )
    return {**row, "stage": stage, "live": True, "inputs": inputs, "user_id": user_id, "case": {"id": case["id"], "client_id": case["client_id"]}}


def _finish_live(case_id: str, rows: list[dict], *, whole_stage: bool = True) -> None:
    """Superseded by services/live_runner.py (step runner, works on serverless hosts); kept for reference.

    Background: call the queued live agents strictly one at a time, in chain order, and write each result.

    Each agent of a stage depends on the one before it (Recognition Check reads what
    Case Intake produced), so the next one starts only after the previous one has
    succeeded. A row stays `queued` until its turn; `started_at` is set when it
    really starts. When an agent fails, the ones after it are not run. Rerunning
    the failed agent carries on with the rest of the stage (`_continue_live`).
    Every agent succeeded: the stage awaits its gate. Otherwise the case is stopped.
    """
    stage = rows[0].get("stage") if rows else None
    try:
        if not whole_stage and rows:
            rows = rows + _continue_live(rows[0])               # a rerun also runs the agents that were waiting on it
        failed_key = None
        for r in rows:
            if failed_key:
                db.execute(f"update {RUNS} set status = 'cancelled', ended_at = now(), error = %s where id = %s and status = 'queued'",
                           (f"Not run: it depends on {stages.agent_title(failed_key)}, which did not finish. Rerun {stages.agent_title(failed_key)} first.", r["id"]))
                continue
            if not db.execute(f"update {RUNS} set status = 'running', started_at = now() where id = %s and status = 'queued'", (r["id"],)):
                failed_key = failed_key or (r["agent_key"] if _latest_status(case_id, r["agent_key"]) != "succeeded" else None)
                continue                                        # cancelled before it started
            result = purple_fabric.run_with_inputs(stages.camel(r["agent_key"]), r["inputs"])
            if result.get("traceId"):
                try:
                    db.execute(f"update {RUNS} set pf_trace_id = %s where id = %s", (str(result["traceId"]), r["id"]))
                except Exception:  # noqa: BLE001 - the trace id is for support only
                    log.warning("could not store the trace id of run %s", r["id"])
            if not result.get("success"):
                message = str(result.get("message") or "The digital expert did not return a result")[:2000]
                db.execute(f"update {RUNS} set status = 'failed', ended_at = now(), error = %s where id = %s and status = 'running'", (message, r["id"]))
                log.error("live agent %s failed for case %s: %s", r["agent_key"], case_id, message)
                failed_key = r["agent_key"]
                continue
            text = result.get("outputText") or ""
            output = purple_fabric.parse_output(text)
            citations = output.get("citations") if output and isinstance(output.get("citations"), list) else []
            if not _agent_saved_result(case_id, r["agent_key"], r["id"]):
                # The agent answered but its own result row is not in the runs table: its Store step failed.
                # The next agent in the chain reads that row, so it must not run. The findings we did get
                # (parsed or recovered from the error text) stay on the row for the handler to see.
                message = ("The digital expert finished but did not save its result to the database, so the next digital expert cannot read it. "
                           "Rerun this digital expert. Its reply: " + (text.strip()[:600] or "(empty)"))
                db.execute(f"update {RUNS} set status = 'failed', ended_at = now(), error = %s, output = %s, output_text = %s where id = %s and status = 'running'",
                           (message[:2000], db.jsonb(output) if output is not None else None, text, r["id"]))
                log.error("live agent %s did not save its result for case %s: %s", r["agent_key"], case_id, text[:200])
                failed_key = r["agent_key"]
                continue
            done = db.execute(f"update {RUNS} set status = 'succeeded', ended_at = now(), output = %s, output_text = %s, citations = %s where id = %s and status = 'running'",
                              (db.jsonb(output) if output is not None else None, text, db.jsonb(citations), r["id"]))
            if done:                                            # not stopped while the agent was running
                _copy_facts(case_id, r["agent_key"], output or {})
            else:
                failed_key = r["agent_key"]                     # stopped by the handler: nothing after it runs
        _settle_live(case_id, stage)
        _extract_parties(case_id)
    except Exception:  # noqa: BLE001
        log.exception("live stage %s failed for case %s", stage, case_id)
        db.execute(f"update {RUNS} set status = 'failed', ended_at = now(), error = 'live runner failed' where id = any(%s::uuid[]) and status in ('queued','running')",
                   ([str(r["id"]) for r in rows],))
        db.execute("update cases set stage_status = 'stopped' where id = %s and stage = %s and stage_status = 'running'", (case_id, stage))


AGENT_SAVE_WAIT_SECONDS = 20     # the agent's Store step runs just before it answers; allow a little lag


def _agent_saved_result(case_id: str, agent_key: str, run_id: str) -> bool:
    """True when the agent wrote its own result row for this run (a succeeded row with a JSON output, not ours).

    Each Purple Fabric agent saves its result into the runs table itself, and the next agent in the chain
    reads that row. Our own row (model 'purple-fabric') only records the call. A row counts when it
    started no earlier than two minutes before our call and has a parsed output.
    """
    deadline = time.monotonic() + AGENT_SAVE_WAIT_SECONDS
    while True:
        row = db.one(f"""select 1 from {RUNS} a where a.case_id = %s and a.agent_key = %s and a.status = 'succeeded' and a.output is not null
                          and coalesce(a.model, '') <> 'purple-fabric' and a.id <> %s
                          and a.started_at >= (select started_at from {RUNS} where id = %s) - interval '2 minutes' limit 1""",
                     (case_id, agent_key, run_id, run_id))
        if row:
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(2)


def _latest_status(case_id: str, agent_key: str) -> str | None:
    row = db.one(f"select status from {RUNS} where case_id = %s and agent_key = %s order by started_at desc limit 1", (case_id, agent_key))
    return row["status"] if row else None


def forget_runs(case_id: str, stage: int, agent_key: str) -> int:
    """Before a rerun: delete every run row of the case for `agent_key` and for the agents after it in the same stage.

    The Purple Fabric agents read each other's results from the runs table (and save their own rows there), so an
    earlier attempt left behind could be read instead of the new one. The agents before `agent_key` keep their
    rows: the rerun agent reads them. Both our call rows and the agents' own stored rows go. Returns the count.
    """
    keys = stages.agent_keys(stage)
    if agent_key not in keys:
        return 0
    gone = keys[keys.index(agent_key):]
    # matched by agent key only: the agents number their own rows differently from ours (their stage is one higher),
    # and it is exactly their row that the next agent reads, so it must go with ours
    return db.execute(f"delete from {RUNS} where case_id = %s and agent_key = any(%s) and status not in ('queued', 'running')", (case_id, gone))


def _continue_live(row: dict) -> list[dict]:
    """After a rerun: queue the later agents of the same stage that have not succeeded yet (they were waiting on this one).

    Their earlier rows were removed by `forget_runs` when the rerun was queued, so every one of them is queued again."""
    case, stage = row.get("case"), row.get("stage")
    if not case or stage is None:
        return []
    current = db.one("select stage from cases where id = %s", (case["id"],))
    if not current or int(current.get("stage") or 0) != int(stage):
        return []                                               # an earlier stage was rerun: later stages are not replayed
    keys = live_agent_keys(int(stage))
    if row["agent_key"] not in keys:
        return []
    out = []
    for key in keys[keys.index(row["agent_key"]) + 1:]:
        if _latest_status(case["id"], key) in ("queued", "running"):
            continue
        prev = db.one(f"select coalesce(max(agent_version), 0) as v from {RUNS} where case_id = %s and agent_key = %s", (case["id"], key))
        out.append(_queue_live_row(case, int(stage), key, row["inputs"], row["user_id"], version=int(prev["v"]) + 1, rerun=True))
    return out


def _settle_live(case_id: str, stage: int | None) -> None:
    """After live rows finish: the case's current stage awaits its gate when every live agent's latest run succeeded."""
    case = db.one("select stage, stage_status from cases where id = %s", (case_id,))
    if not case or stage is None or int(case.get("stage") or 0) != int(stage) or case.get("stage_status") not in ("running", "stopped"):
        return
    latest = {r["agent_key"]: r["status"] for r in db.query(
        f"select distinct on (agent_key) agent_key, status from {RUNS} where case_id = %s and stage = %s order by agent_key, started_at desc", (case_id, stage))}
    states = [latest.get(k) for k in live_agent_keys(int(stage))]
    if states and all(st == "succeeded" for st in states):
        db.execute("update cases set stage_status = 'awaiting_gate' where id = %s and stage_status in ('running','stopped')", (case_id,))
    elif not any(st in ("queued", "running") for st in states):
        db.execute("update cases set stage_status = 'stopped' where id = %s and stage_status = 'running'", (case_id,))


def _extract_parties(case_id: str) -> None:
    try:                                                        # F4: parties may have changed (Funds Trace hops)
        from . import intel
        intel.extract_case(db.one("select id, client_id, reference, currency from cases where id = %s", (case_id,)))
    except Exception:  # noqa: BLE001
        log.exception("party extraction after stage failed for %s", case_id)


def fail_stale_live() -> int:
    """Live rows stuck in `running` far past the agent time limit are marked failed, so they can be rerun.

    The step runner (live_runner.py) keeps its state in the runs table, so queued rows simply wait their turn.
    Returns the count.
    """
    lost = db.query(f"""update {RUNS} set status = 'failed', ended_at = now(), error = 'lost while running; rerun the digital expert'
                         where status = 'running' and input->>'mode' = 'live' and started_at < now() - interval '{LIVE_STALE_MINUTES} minutes'
                         returning case_id""")
    for case_id in {r["case_id"] for r in lost}:
        db.execute("update cases set stage_status = 'stopped' where id = %s and stage_status = 'running'", (case_id,))
    return len(lost)


def _copy_facts(case_id: str, agent_key: str, output: dict) -> None:
    """Contract rule 6: facts the chain writes to case columns when a stage finishes."""
    if agent_key == "fraud-assessment":
        db.execute("update cases set classification = 'fraud' where id = %s", (case_id,))
    elif agent_key == "shadow-credit":
        amount = (output.get("recommendation") or {}).get("refundAmount")
        if amount is not None:
            try:
                db.execute("update cases set recommended_refund = %s where id = %s", (float(amount), case_id))
            except (TypeError, ValueError):
                log.warning("shadow-credit refundAmount is not a number for case %s: %r", case_id, amount)
    elif agent_key in ("obligation-check", "document-generator"):
        try:
            from . import obligations                            # local import: obligations reads outputs through this module
            case = db.one("select id, client_id, reference from cases where id = %s", (case_id,))
            if case:
                obligations.sync_from_outputs(case)
        except Exception:  # noqa: BLE001
            log.exception("obligations sync failed for case %s after %s", case_id, agent_key)


# ----------------------------------------------------------------------------- reading outputs
def latest_outputs(case_id: str, agent_keys: list[str] | None = None) -> dict[str, dict]:
    """Latest succeeded output per agent_key: {agent_key: output}."""
    rows = db.query(
        f"""select distinct on (agent_key) agent_key, output from {RUNS}
            where case_id = %s and status = 'succeeded' and output is not null order by agent_key, started_at desc""",
        (case_id,),
    )
    out = {r["agent_key"]: r["output"] for r in rows if isinstance(r["output"], dict)}
    if agent_keys is not None:
        out = {k: v for k, v in out.items() if k in agent_keys}
    return out


def is_recognised(case_id: str) -> bool:
    """Recognition Check says the customer made the payments: earlyExit, or recognitionResult = match."""
    out = latest_outputs(case_id, ["recognition-check"]).get("recognition-check") or {}
    return bool(out.get("earlyExit")) or out.get("recognitionResult") == "match"


# ----------------------------------------------------------------------------- the gate
def gate(case: dict, actor: Any, action: str, rationale: str, decided_refund: float | None = None) -> dict:
    """Contract section 1, gate rules 1-6. Returns the API shape plus `_rows` for the background runner.

    The caller has already checked the role and limit (`can`). Raises PipelineError.
    """
    if action not in DECISION_TYPES:
        raise PipelineError(422, "action must be approve, override or escalate")
    stage = int(case.get("stage") or 0)
    screen_key = stages.screen_key(stage)
    if stage < 1 or not screen_key:
        raise PipelineError(409, "Case has not started; no gate to decide")
    status_now = case.get("stage_status")
    from ..deps.auth import can                                  # local import: deps imports services
    if not (status_now == "awaiting_gate" or (status_now == "escalated" and can(actor, "take_escalated"))):
        raise PipelineError(409, f"Case is not awaiting gate {stage} (stage_status is {status_now})")

    recognised = stage == 1 and is_recognised(case["id"])
    if action != "escalate" and not recognised and stage < stages.LAST_STAGE:
        # the next stage must be runnable before anything is written (mock rows exist, nothing already queued)
        if mode() == "live":
            live_inputs(case)
            if not live_agent_keys(stage + 1):
                raise LookupError(f"no live agents for stage {stage + 1}")
        elif not db.one("select 1 from demo_agent_runs where case_reference = %s and stage = %s and attempt = 1 limit 1", (case["reference"], stage + 1)):
            raise LookupError(f"no mock outputs for {case['reference']} stage {stage + 1}")
        if db.one(f"select 1 from {RUNS} where case_id = %s and stage = %s and status in ('queued','running') limit 1", (case["id"], stage + 1)):
            raise PipelineError(409, f"stage {stage + 1} is already queued or running")

    outputs = latest_outputs(case["id"], stages.agent_keys(stage))
    recommended = {k: (v.get("recommendation") if isinstance(v, dict) else None) for k, v in outputs.items()}
    decided: dict[str, Any] = {"action": action, "stage": stage}
    if stage == 4 and action != "escalate":
        if decided_refund is None:
            decided_refund = case.get("recommended_refund")
        decided["decided_refund"] = decided_refund
    decision = db.one(
        """insert into decisions (client_id, case_id, screen_key, decision_type, recommended, decided, rationale, decided_by, decided_role)
           values (%s, %s, %s, %s, %s, %s, %s, %s, %s) returning id""",
        (case["client_id"], case["id"], screen_key, DECISION_TYPES[action], db.jsonb(recommended), db.jsonb(decided), rationale, actor.user.id, actor.role),
    )
    result: dict[str, Any] = {"stage": stage, "stage_status": None, "status": case.get("status"), "decision_id": decision["id"], "next_runs": [], "_rows": []}

    if action == "escalate":                                     # rule 3
        db.execute("update cases set stage_status = 'escalated' where id = %s", (case["id"],))
        result["stage_status"] = "escalated"
        return result

    if stage == 4 and decided_refund is not None:                # rule 6, gate 4
        db.execute("update cases set decided_refund = %s where id = %s", (float(decided_refund), case["id"]))

    if recognised:                                               # rule 4: deflected, customer made the payments
        db.execute("update cases set status = 'closed', classification = 'genuine', stage_status = 'closed', closed_at = now() where id = %s", (case["id"],))
        result.update(stage_status="closed", status="closed")
        return result

    if stage < stages.LAST_STAGE:                                # rule 5: next stage
        rows = queue_stage(case, stage + 1, actor.user.id)
        result.update(stage=stage + 1, stage_status="running", status="in_progress" if case.get("status") == "open" else case.get("status"),
                      next_runs=[r["agent_key"] for r in rows], _rows=rows)
        return result

    db.execute("update cases set status = 'decided', stage_status = 'closed', closed_at = now() where id = %s", (case["id"],))
    result.update(stage_status="closed", status="decided")
    return result


# ----------------------------------------------------------------------------- other actions
def take(case: dict, actor: Any) -> dict:
    """A senior takes an escalated case: assigned to them, back to awaiting the gate."""
    if case.get("stage_status") != "escalated":
        raise PipelineError(409, f"Case is not escalated (stage_status is {case.get('stage_status')})")
    db.execute("update cases set assigned_to = %s, escalated_to = %s, stage_status = 'awaiting_gate' where id = %s", (actor.user.id, actor.user.id, case["id"]))
    db.execute(
        """insert into decisions (client_id, case_id, screen_key, decision_type, decided, rationale, decided_by, decided_role)
           values (%s, %s, %s, 'take_escalation', %s, %s, %s, %s)""",
        (case["client_id"], case["id"], stages.screen_key(int(case.get("stage") or 0)), db.jsonb({"action": "take", "stage": case.get("stage")}),
         "Took the escalated case", actor.user.id, actor.role),
    )
    return {"stage_status": "awaiting_gate", "assigned_to": actor.user.id}


def rerun(case: dict, agent_key: str, user_id: str) -> dict:
    """One more attempt of one agent from the same demo row. Returns {run_id, row} (row for the runner).

    The earlier attempts of this agent, and of the agents after it in the stage, are deleted first (`forget_runs`)."""
    stage = stages.stage_of(agent_key)
    if stage is None:
        raise PipelineError(404, f"Unknown digital expert {agent_key}")
    if stage > int(case.get("stage") or 0):
        raise PipelineError(409, f"{agent_key} belongs to stage {stage}; the case is at stage {case.get('stage')}")
    live = mode() == "live"
    if live:
        if agent_key not in live_agent_keys(stage):
            raise PipelineError(404, f"{agent_key} has no live Purple Fabric digital expert")
        inputs = live_inputs(case)
        fail_stale_live()
        keys = live_agent_keys(stage)
        for earlier in keys[:keys.index(agent_key)]:
            if _latest_status(case["id"], earlier) != "succeeded":
                raise PipelineError(409, f"{stages.agent_title(agent_key)} depends on {stages.agent_title(earlier)}. Rerun {stages.agent_title(earlier)} first.")
    if db.one(f"select 1 from {RUNS} where case_id = %s and agent_key = %s and status in ('queued','running')", (case["id"], agent_key)):
        raise PipelineError(409, f"{agent_key} is already running")
    forgotten = forget_runs(case["id"], stage, agent_key)
    if forgotten:
        log.info("rerun of %s on case %s: %d earlier run rows removed", agent_key, case["id"], forgotten)
    if live:
        prev = db.one(f"select coalesce(max(agent_version), 0) as v from {RUNS} where case_id = %s and agent_key = %s", (case["id"], agent_key))
        row = _queue_live_row(case, stage, agent_key, inputs, user_id, version=int(prev["v"]) + 1, rerun=True)
        _continue_live(row)                                      # the later agents that were waiting on this one run after it
        if stage == int(case.get("stage") or 0) and case.get("stage_status") == "stopped":
            db.execute("update cases set stage_status = 'running' where id = %s and stage_status = 'stopped'", (case["id"],))
        return {"run_id": row["id"], "row": row}
    m = db.one("select * from demo_agent_runs where case_reference = %s and agent_key = %s order by attempt limit 1", (case["reference"], agent_key))
    if not m:
        raise LookupError(f"no mock outputs for {case['reference']} agent {agent_key}")
    prev = db.one(f"select coalesce(max(agent_version), 0) as v from {RUNS} where case_id = %s and agent_key = %s", (case["id"], agent_key))
    row = db.one(
        f"""insert into {RUNS} (client_id, case_id, screen_key, agent_key, agent_version, triggered_by, status, stage, is_fallback, input, model)
           values (%s, %s, %s, %s, %s, %s, 'queued', %s, true, %s, %s) returning id, agent_key""",
        (case["client_id"], case["id"], m["screen_key"], agent_key, int(prev["v"]) + 1, user_id, stage,
         db.jsonb({"mode": "mock", "demo_run": m["id"], "rerun": True}), m["model"]),
    )
    return {"run_id": row["id"], "row": {**row, "demo_id": m["id"], "seconds": m["seconds"], "stage": stage}}


def stop(case: dict) -> dict:
    """Cancel the queued and running rows; the case is `stopped` until reset or rerun."""
    n = db.execute(f"update {RUNS} set status = 'cancelled', ended_at = now(), error = 'stopped by the handler' where case_id = %s and status in ('queued','running')", (case["id"],))
    if not n and case.get("stage_status") != "running":
        raise PipelineError(409, f"Nothing is running (stage_status is {case.get('stage_status')})")
    db.execute("update cases set stage_status = 'stopped' where id = %s", (case["id"],))
    return {"stage_status": "stopped", "cancelled": n}


def reset(case: dict) -> dict:
    """Back to not started, with nothing left over: agent runs (live and mock), decisions, counterparty requests and
    replies, inbound mail, documents, obligations, customer messages and the parties Funds Trace named.
    The case run is not refunded."""
    from . import demo_reset                                     # local import: demo_reset is also used by the admin reset
    removed = demo_reset.reset_cases([case["id"]])
    return {"stage": 0, "stage_status": "idle", "removed": removed}


def repair_wrapped_outputs() -> int:
    """Runs whose answer was stored as text only because it arrived inside an error message: read the answer out of it.

    Without this the card shows the raw error text, and the screens that read the structured answer (obligations,
    money trail) see nothing for that agent. Returns the number of runs repaired.
    """
    fixed = 0
    for r in db.query(f"select id, case_id, agent_key, output_text from {RUNS} where status = 'succeeded' and output is null and output_text like '%%{{%%' limit 500"):
        output = purple_fabric.recover_output(r.get("output_text"))
        if output is None:
            continue
        citations = output.get("citations") if isinstance(output.get("citations"), list) else []
        fixed += db.execute(f"update {RUNS} set output = %s, citations = %s where id = %s and output is null", (db.jsonb(output), db.jsonb(citations), r["id"]))
        try:
            _copy_facts(r["case_id"], r["agent_key"], output)
        except Exception:  # noqa: BLE001
            log.exception("facts of repaired run %s could not be copied", r["id"])
    return fixed


def mirror_history_runs() -> int:
    """Live mode: the closed history cases keep their agent outputs on screen.

    The history cases (the South Africa back-fill) were loaded with their runs in the mock runs table. In live
    mode the product reads the live runs table, so those fully-run cases would look as if no agent ever ran.
    This copies their runs across once (rows already there are skipped). Returns the number of rows copied.
    """
    if RUNS != "agent_runs":
        return 0
    cols = [r["column_name"] for r in db.query(
        """select a.column_name from information_schema.columns a
             join information_schema.columns d on d.table_schema = a.table_schema and d.table_name = 'demo_case_runs' and d.column_name = a.column_name
            where a.table_schema = 'public' and a.table_name = 'agent_runs' and a.is_generated = 'NEVER' order by a.ordinal_position""")]
    if "id" not in cols or "case_id" not in cols:
        return 0
    names = ", ".join(cols)
    return db.execute(
        f"""insert into agent_runs ({names})
            select {', '.join('d.' + c for c in cols)} from demo_case_runs d join cases k on k.id = d.case_id
             where (coalesce(k.details->'source'->>'backfill', 'false') = 'true' or coalesce(k.created_via, '') = 'import')
               and not exists (select 1 from agent_runs a where a.id = d.id)
               and not exists (select 1 from agent_runs a where a.case_id = d.case_id)""")


def mode() -> str:
    return (get_settings().agent_mode or "mock").lower()


def summary_for(case: dict) -> dict[str, Any]:
    stage = int(case.get("stage") or 0)
    return {"mode": mode(), "stage": stage, "stage_status": case.get("stage_status"), "screen_key": stages.screen_key(stage),
            "stages": [{"stage": s["stage"], "screen_key": s["screen_key"], "title": s["title"], "agents": s["agent_keys"], "gate_rule": s["gate_rule"]} for s in stages.STAGES]}


def _rebase_windows(case_id: str, output: Any) -> Any:
    """Mock mode only: recovery windows count from the moment the case was started here.

    The persona bundles are dated; by the time a demo runs, a 72-hour recall window
    from the bundle's payment time has long closed. Each hop's `windowClosesAt` is
    shifted by (first stage-1 run − case reported time) so the countdown on screen
    is the one a handler would have seen. The original value is kept beside it.
    """
    if not isinstance(output, dict) or not output.get("hops"):
        return output
    row = db.one(f"""select k.reported_at, k.created_at, (select min(started_at) from {RUNS} where case_id = k.id) as started
                      from cases k where k.id = %s""", (case_id,))
    if not row or not row.get("started"):
        return output
    anchor = row.get("reported_at") or row.get("created_at")
    shift = row["started"] - anchor
    for h in output["hops"]:
        w = h.get("windowClosesAt")
        if not w or h.get("windowRebased"):
            continue
        try:
            closes = datetime.fromisoformat(str(w))
            if closes.tzinfo is None:
                closes = closes.replace(tzinfo=timezone.utc)
        except ValueError:
            continue
        h["windowOriginalClosesAt"] = w
        h["windowClosesAt"] = (closes + shift).isoformat()
        h["windowRebased"] = True
    output["windowsRebasedFrom"] = anchor.isoformat()
    return output


# ----------------------------------------------------------------------------- self-healing (mock mode)
STALE_MINUTES = 3


def _actor_for(case: dict) -> str | None:
    """A user id to attribute healed rows to: the assignee, else the last decider, else any active member of the bank."""
    if case.get("assigned_to"):
        return case["assigned_to"]
    row = db.one("select decided_by from decisions where case_id = %s order by decided_at desc limit 1", (case["id"],))
    if row:
        return row["decided_by"]
    row = db.one("select user_id from memberships where client_id = %s and status = 'active' order by role limit 1", (case["client_id"],))
    return row["user_id"] if row else None


def heal(case: dict) -> list[dict]:
    """Bring a started case back to a consistent state and return rows still to finish.

    Two things can leave the rows behind the case's stage missing: the backend was
    restarted while a stage was running (the background task died), or another
    writer cleared the run rows on the shared database. In mock mode both are
    repairable from demo_agent_runs: earlier stages are re-inserted as succeeded
    (their gates are already decided), the current stage is queued again and
    finished in the background. Returns [] when nothing needed doing.
    """
    stage = int(case.get("stage") or 0)
    status = case.get("stage_status") or "idle"
    if mode() != "mock" or stage < 1 or status == "stopped":
        return []
    finished = status == "closed" or case.get("status") in ("decided", "closed")
    uid = _actor_for(case)
    if not uid:
        return []
    have = {int(r["stage"]): int(r["n"]) for r in db.query(f"select stage, count(*) as n from {RUNS} where case_id = %s and stage is not null group by stage", (case["id"],))}
    for s in range(1, stage + 1 if finished else stage):        # gates already decided: restore the rows instantly
        if have.get(s):
            continue
        for m in db.query("select * from demo_agent_runs where case_reference = %s and stage = %s and attempt = 1 order by agent_key", (case["reference"], s)):
            output = _rebase_windows(case["id"], m["output"]) if m["agent_key"] == "funds-trace" else m["output"]
            db.execute(
                f"""insert into {RUNS} (client_id, case_id, screen_key, agent_key, triggered_by, status, stage, is_fallback, input, output, output_text, citations, model, started_at, ended_at)
                   values (%s, %s, %s, %s, %s, 'succeeded', %s, true, %s, %s, %s, %s, %s, now() - interval '1 minute', now())""",
                (case["client_id"], case["id"], m["screen_key"], m["agent_key"], uid, s, db.jsonb({"mode": "mock", "demo_run": m["id"], "healed": True}),
                 db.jsonb(output), m["output_text"], db.jsonb(m["citations"]), m["model"]),
            )
            _copy_facts(case["id"], m["agent_key"], m["output"] or {})
            log.warning("healed case %s: stage %s row %s restored", case["reference"], s, m["agent_key"])
    if finished:
        return []
    # the current stage: stale rows (task died) are re-run, a wiped stage is queued again
    stale = db.query(f"""select id, agent_key, stage, input->>'demo_run' as demo_id from agent_runs
                          where case_id = %s and status in ('queued','running') and started_at < now() - interval '{STALE_MINUTES} minutes'""", (case["id"],))
    if stale:
        rows = []
        for r in stale:
            m = db.one("select seconds from demo_agent_runs where id = %s", (r["demo_id"],)) if r["demo_id"] else None
            if not m:
                db.execute(f"update {RUNS} set status = 'failed', ended_at = now(), error = 'lost while running' where id = %s", (r["id"],))
                continue
            db.execute(f"update {RUNS} set status = 'queued', started_at = now() where id = %s", (r["id"],))
            rows.append({"id": r["id"], "agent_key": r["agent_key"], "demo_id": r["demo_id"], "seconds": m["seconds"], "stage": r["stage"]})
        if rows:
            db.execute("update cases set stage_status = 'running' where id = %s", (case["id"],))
            log.warning("healed case %s: %d stale rows re-run", case["reference"], len(rows))
            return rows
    if not have.get(stage) and status in ("awaiting_gate", "running", "idle", "escalated"):
        try:
            rows = queue_stage(case, stage, uid)
        except (LookupError, PipelineError):
            return []
        if status == "escalated":                              # keep the escalation once the rows are back
            db.execute("update cases set stage_status = 'escalated' where id = %s", (case["id"],))
        log.warning("healed case %s: stage %s queued again", case["reference"], stage)
        return rows
    return []


def heal_all() -> int:
    """Startup sweep: heal every started case of every bank; runs the rows in threads. Returns the number of cases touched."""
    import threading
    if mode() == "live":
        return fail_stale_live()
    n = 0
    for case in db.query("select id, client_id, reference, stage, stage_status, status, assigned_to from cases where suite = 'fraud' and coalesce(stage, 0) > 0"):
        try:
            rows = heal(case)
        except Exception:  # noqa: BLE001
            log.exception("heal failed for case %s", case["reference"])
            continue
        if rows:
            n += 1
            threading.Thread(target=finish_stage, args=(case["id"], rows), daemon=True).start()
    return n
