"""Cases of the caller's bank: the contract the suites build on.

List and get, with the bank, suite and role checks, plus the permission flags each
case carries for the UI. The chain actions (start, gate, take, rerun, stop, reset)
follow the pipeline contract section 1; `services/pipeline.py` holds the rules,
this file holds the HTTP checks and status codes.
"""
from __future__ import annotations

import logging
import re
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from pydantic import BaseModel

from ..deps.auth import Actor, can, case_access, current_membership, require, guard_case
from ..services import live_runner, intel, db, pipeline, stages, timeline
from ..services.stages import RUNS

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


def _case_where(case_id: str) -> tuple[str, str]:
    """Routes accept the uuid or the human reference (CASE-PQR-51204)."""
    return ("k.id = %s", case_id) if UUID_RE.match(case_id) else ("k.reference = %s", case_id)

router = APIRouter(prefix="/api/cases", tags=["cases"])

CASE_COLS = """
    k.id, k.client_id, k.reference, k.suite, k.status, k.classification, k.disputed_total, k.currency,
    k.recommended_refund, k.decided_refund, k.country_code, k.assigned_to, k.created_via, k.is_sample,
    k.summary, k.opened_at, k.closed_at, k.created_at, k.updated_at, k.stage, k.stage_status,
    k.escalated_to, k.region_code, k.channel, k.reported_at, k.urgency, k.vulnerability_flag,
    k.details->'customers'->>'name' as customer_name, k.details->'source'->>'personaId' as persona_id,
    k.details->'_meta'->>'archetype' as archetype,
    a.display_name as assigned_to_name, e.display_name as escalated_to_name
"""
CASE_FROM = """
    from cases k
    left join profiles a on a.user_id = k.assigned_to
    left join profiles e on e.user_id = k.escalated_to
"""
RUN_COLS = """id, case_id, screen_key, agent_key, agent_version, status, started_at, ended_at, output, output_text,
              citations, error, model, stage, is_fallback, pf_trace_id"""
DECISION_SQL = """
        select d.id, d.case_id, d.screen_key, d.decision_type, d.recommended, d.decided, d.rationale, d.agent_run_id,
               d.decided_by, p.display_name as decided_by_name, d.decided_role, d.decided_at
          from decisions d left join profiles p on p.user_id = d.decided_by
"""


def _clean(row: dict) -> dict:
    for k in ("currency", "country_code"):
        if row.get(k):
            row[k] = row[k].strip()
    for k in ("disputed_total", "recommended_refund", "decided_refund"):
        if row.get(k) is not None:
            row[k] = float(row[k])
    return row


def _allowed(actor: Actor, row: dict) -> dict:
    """What this person may do on the case. A case handler reading a case they worked on but someone
    else handles now (F14) may do nothing; the screen says who handles it."""
    out = _allowed_by_role(actor, row)
    access = case_access(actor, row.get("id"))
    out["view_only"], out["handled_by"] = access["view_only"], access["handled_by"]
    if access["view_only"]:
        out = {**out, "start": False, "start_blocked_by": "view_only", "escalate": False, "take": False, "reassign": False,
               "gates": {g: False for g in (out.get("gates") or {})}}
    return out


def _allowed_by_role(actor: Actor, row: dict) -> dict:
    amount = row.get("recommended_refund") or row.get("disputed_total")
    m = actor.membership
    left = None if (m is None or m.case_run_limit is None) else max(0, m.case_run_limit - m.case_runs_used)
    return {
        "start": can(actor, "start_case"),
        "start_blocked_by": None if can(actor, "start_case") else ("read_only" if m is None else "case_run_limit"),
        "case_runs_left": left,
        "case_run_limit": None if m is None else m.case_run_limit,
        "gates": {g: can(actor, "gate", gate=g, amount=amount) for g in range(1, 7)},
        "escalate": can(actor, "escalate"),
        "take": can(actor, "take_escalated") and row.get("stage_status") == "escalated",
        "reassign": can(actor, "reassign"),
    }


def _load_case(case_id: str, actor: Actor, *, details: bool = False) -> dict:
    where, param = _case_where(case_id)
    cols = CASE_COLS + (", k.details" if details else "")
    row = db.one(f"select {cols} {CASE_FROM} where {where} and k.client_id = %s", (param, actor.client_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Case not found in your client")
    require(actor, "open_suite", suite=row["suite"])
    guard_case(actor, row["id"])
    return _clean(row)


def _run_list(case_ids: list[str]) -> dict[str, list[dict]]:
    """Latest row per agent_key for each case, in stage order."""
    if not case_ids:
        return {}
    rows = db.query(
        f"""select * from (select distinct on (case_id, agent_key) {RUN_COLS} from {RUNS}
                            where case_id = any(%s::uuid[]) order by case_id, agent_key, started_at desc) r
            order by r.stage nulls last, r.started_at""",
        (case_ids,),
    )
    out: dict[str, list[dict]] = {}
    for r in rows:
        r["screen_key"] = r.get("screen_key") or stages.screen_key(stages.stage_of(r["agent_key"]) or 0)
        out.setdefault(r["case_id"], []).append(r)
    return out


def _decision_list(case_ids: list[str]) -> dict[str, list[dict]]:
    if not case_ids:
        return {}
    rows = db.query(f"{DECISION_SQL} where d.case_id = any(%s::uuid[]) order by d.decided_at", (case_ids,))
    out: dict[str, list[dict]] = {}
    for d in rows:
        out.setdefault(d["case_id"], []).append(d)
    return out


def _run_rows(background: BackgroundTasks, case_id: str, rows: list[dict], **kw) -> None:
    """Live rows: the first agent starts now and later steps come from polling and the cron (no
    background work after the response, which serverless hosts do not keep). Mock rows: as before."""
    if rows and rows[0].get("live"):
        live_runner.advance(case_id)
    elif rows:
        background.add_task(pipeline.finish_stage, case_id, rows, **kw)


@router.get("")
def list_cases(
    suite: str = Query(..., pattern="^(fraud|cdd)$"),
    status_: Optional[str] = Query(default=None, alias="status"),
    queue: Optional[str] = Query(default=None, pattern="^(mine|escalated|all)$"),
    include: Optional[str] = Query(default=None, pattern="^(state)$"),
    background: BackgroundTasks = None,
    actor: Actor = Depends(current_membership()),
):
    """Cases of my bank in one suite.

    queue=mine: assigned to me or unassigned (the handler's queue).
    queue=escalated: stage_status = 'escalated' (seniors and client admins).
    Default: handlers see `mine`, seniors and above see everything.
    include=state: each case also carries `runs` (latest per agent), `decisions` and `allowed`.
    """
    require(actor, "open_suite", suite=suite)
    where = ["k.client_id = %s", "k.suite = %s"]
    params: list = [actor.client_id, suite]
    if status_:
        where.append("k.status = %s"); params.append(status_)
    m = actor.membership
    if queue == "escalated":
        if not can(actor, "take_escalated"):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Escalated queue is for senior case handlers and above")
        where.append("k.stage_status = 'escalated'")
    elif queue == "mine" or (m and m.role == "case_handler"):          # a case handler only ever lists their own (F14)
        where.append("(k.assigned_to = %s or k.assigned_to is null)"); params.append(actor.user.id)
    rows = [_clean(r) for r in db.query(f"select {CASE_COLS} {CASE_FROM} where {' and '.join(where)} order by k.opened_at desc nulls last, k.created_at desc", tuple(params))]
    if include == "state":
        # a started case whose rows were lost (restart, external wipe) is repaired here too,
        # because the suite's screens read this list, not get_case
        broken = {x["id"] for x in db.query(
            f"""select k.id from cases k where k.id = any(%s::uuid[]) and coalesce(k.stage, 0) > 0 and coalesce(k.stage_status, '') <> 'stopped'
                  and (not exists (select 1 from {RUNS} r where r.case_id = k.id and r.stage = k.stage)
                       or exists (select 1 from {RUNS} r where r.case_id = k.id and r.status in ('queued','running') and r.started_at < now() - interval '3 minutes'))""",
            ([r["id"] for r in rows],))} if rows else set()
        for r in rows:
            if r["id"] in broken:
                try:
                    healed = pipeline.heal(r)
                except Exception:  # noqa: BLE001
                    logging.getLogger(__name__).exception("heal failed for %s", r.get("reference"))
                    healed = []
                if healed and background is not None:
                    background.add_task(pipeline.finish_stage, r["id"], healed)
        ids = [r["id"] for r in rows]
        if pipeline.mode() == "live":                  # the UI polls this list: live agents take their next step here
            live_runner.advance_many(ids)
        runs, decisions = _run_list(ids), _decision_list(ids)
        for r in rows:
            r["runs"] = runs.get(r["id"], [])
            r["decisions"] = decisions.get(r["id"], [])
            r["allowed"] = _allowed(actor, r)
    return {"client_id": actor.client_id, "suite": suite, "count": len(rows), "cases": rows}


@router.get("/{case_id}")
def get_case(case_id: str, background: BackgroundTasks, actor: Actor = Depends(current_membership())):
    """One case with its details, the latest run per screen and agent, and every decision.

    Opening a case also repairs it (pipeline.heal): rows lost to a restart or an
    external wipe are restored from the demo rows, so the screen never shows a
    stage without its agents.
    """
    row = _load_case(case_id, actor, details=True)
    case_id = row["id"]
    intel.ensure_extracted(row)
    if pipeline.mode() == "live" and live_runner.advance(case_id):
        row = _load_case(case_id, actor, details=True)
    healed = pipeline.heal(row)
    if healed:
        background.add_task(pipeline.finish_stage, case_id, healed)
        row = _load_case(case_id, actor, details=True)
    runs = db.query(
        f"""select distinct on (screen_key, agent_key) {RUN_COLS}
              from {RUNS} where case_id = %s order by screen_key, agent_key, started_at desc""",
        (case_id,),
    )
    decisions = db.query(f"{DECISION_SQL} where d.case_id = %s order by d.decided_at", (case_id,))
    return {"case": row, "runs": runs, "decisions": decisions, "pipeline": pipeline.summary_for(row), "allowed": _allowed(actor, row)}


# ----------------------------------------------------------------------------- chain actions
class GateBody(BaseModel):
    screen_key: Optional[str] = None
    action: str                      # approve | override | escalate
    rationale: Optional[str] = None
    decided_refund: Optional[float] = None


def _not_yet(what: str):
    raise HTTPException(status.HTTP_501_NOT_IMPLEMENTED, f"{what}: the suite owner wires this to the agent pipeline (build guide section 9)")


def _pipeline_error(exc: pipeline.PipelineError):
    return HTTPException(exc.status, exc.message)


@router.get("/{case_id}/timeline")
def case_timeline(case_id: str, actor: Actor = Depends(current_membership())):
    """F1 Forensic timeline: sources, agent runs and decisions in one ordered list, key events marked, gaps computed."""
    where, param = _case_where(case_id)
    row = db.one(f"select k.id, k.suite, k.reference, k.stage, k.stage_status, k.region_code from cases k where {where} and k.client_id = %s", (param, actor.client_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Case not found in your client")
    require(actor, "open_suite", suite=row["suite"])
    guard_case(actor, row["id"])
    data = timeline.build(row["id"])
    data["case"] = {"id": row["id"], "reference": row["reference"], "stage": row["stage"], "stage_status": row["stage_status"],
                    "tz": stages.zone_for(row.get("region_code"))}
    base = _allowed(actor, row)
    data["allowed"] = {**base, "start": base["start"] and (row.get("stage") or 0) == 0 and row.get("stage_status") in (None, "idle"),
                       "not_started": (row.get("stage") or 0) == 0 and row.get("stage_status") in (None, "idle")}
    return data


@router.get("/{case_id}/sources/{table}/{record_id}")
def case_source(case_id: str, table: str, record_id: str, actor: Actor = Depends(current_membership())):
    """One raw record behind a timeline event (click-through to the source)."""
    where, param = _case_where(case_id)
    row = db.one(f"""select s.case_id, s.source_table, s.record_id, s.occurred_at, s.record from case_sources s join cases k on k.id = s.case_id
                      where {where} and k.client_id = %s and s.source_table = %s and s.record_id = %s""", (param, actor.client_id, table, record_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Record not found")
    guard_case(actor, row.pop("case_id"))
    return row


@router.post("/{case_id}/start")
def start_case(case_id: str, background: BackgroundTasks, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """Spends one case run (consume_case_run) then runs stage 1 (mock rows, or the Purple Fabric agents when AGENT_MODE=live)."""
    if not can(actor, "start_case"):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Case-run limit reached, ask your admin")
    row = pipeline.with_login(_load_case(case_id, actor), actor)
    if (row.get("stage") or 0) > 0 or row.get("stage_status") not in (None, "idle"):
        raise HTTPException(status.HTTP_409_CONFLICT, f"Case already started (stage {row.get('stage')}, {row.get('stage_status')})")
    if pipeline.mode() == "live":
        try:
            pipeline.live_inputs(row)                      # before a case run is spent
        except pipeline.PipelineError as exc:
            raise _pipeline_error(exc)
    try:
        left = pipeline.consume_case_run(actor.membership.id)
    except LookupError:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Case-run limit reached, ask your admin")
    try:
        rows = pipeline.queue_stage(row, 1, actor.user.id)
    except LookupError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc))
    except pipeline.PipelineError as exc:
        raise _pipeline_error(exc)
    _run_rows(background, row["id"], rows)
    return {"case_id": row["id"], "reference": row["reference"], "stage": 1, "mode": pipeline.mode(), "runs": [r["agent_key"] for r in rows], "case_runs_left": left}


@router.post("/{case_id}/gate")
def gate(case_id: str, body: GateBody, background: BackgroundTasks, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """Insert a decision and advance, close or escalate (contract section 1). Role and limit checks are done here.

    422 rationale missing or unknown action, 403 above authority, 409 not awaiting that gate,
    422 when the next stage has no mock rows yet.
    """
    row = pipeline.with_login(_load_case(case_id, actor), actor)
    if body.action not in pipeline.DECISION_TYPES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "action must be approve, override or escalate")
    rationale = (body.rationale or "").strip()
    if not rationale:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "A rationale is required for every gate decision")
    stage = int(row.get("stage") or 0)
    if stage < 1:
        raise HTTPException(status.HTTP_409_CONFLICT, "Case has not started; no gate to decide")
    if body.screen_key and body.screen_key != stages.screen_key(stage):
        raise HTTPException(status.HTTP_409_CONFLICT, f"Case is at {stages.screen_key(stage) or 'stage 0'}, not {body.screen_key}")
    if body.action == "escalate":
        require(actor, "escalate")
    else:
        amount = body.decided_refund if body.decided_refund is not None else (row.get("recommended_refund") or row.get("disputed_total"))
        if not can(actor, "gate", gate=stage, amount=amount):
            raise HTTPException(status.HTTP_403_FORBIDDEN, f"Gate {stage} is above your authority; escalate instead")
    try:
        result = pipeline.gate(row, actor, body.action, rationale, body.decided_refund)
    except LookupError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc))
    except pipeline.PipelineError as exc:
        raise _pipeline_error(exc)
    rows = result.pop("_rows", [])
    _run_rows(background, row["id"], rows)
    return result


@router.post("/{case_id}/take")
def take(case_id: str, actor: Actor = Depends(current_membership(min_role="senior_case_handler"))):
    """A senior (or client admin) takes an escalated case. 409 unless the case is escalated."""
    require(actor, "take_escalated")
    row = _load_case(case_id, actor)
    try:
        return pipeline.take(row, actor)
    except pipeline.PipelineError as exc:
        raise _pipeline_error(exc)


@router.post("/{case_id}/rerun/{agent_key}")
def rerun(case_id: str, agent_key: str, background: BackgroundTasks, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """One more attempt of one agent (attempt + 1, same demo row). 404 unknown agent, 409 already running or beyond the case's stage."""
    row = pipeline.with_login(_load_case(case_id, actor), actor)
    key = stages.kebab(agent_key) if "-" not in agent_key and any(c.isupper() for c in agent_key) else agent_key
    try:
        result = pipeline.rerun(row, key, actor.user.id)
    except LookupError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc))
    except pipeline.PipelineError as exc:
        raise _pipeline_error(exc)
    _run_rows(background, row["id"], [result["row"]], whole_stage=False)
    return {"run_id": result["run_id"], "agent_key": key}


@router.post("/{case_id}/stop")
def stop(case_id: str, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """Cancel the queued and running rows of the current stage. 409 when nothing is running."""
    row = _load_case(case_id, actor)
    try:
        return pipeline.stop(row)
    except pipeline.PipelineError as exc:
        raise _pipeline_error(exc)


@router.post("/{case_id}/reset")
def reset(case_id: str, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """Back to not started: runs, decisions, counterparty requests and updates removed. The case run is not given back."""
    row = _load_case(case_id, actor)
    return pipeline.reset(row)
