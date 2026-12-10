"""Cross-suite numbers for the command centre and the governance page.

Everything is scoped to the caller's bank (or the bank a platform admin browses).
"""
from __future__ import annotations

from fastapi import APIRouter, Depends

from ..deps.auth import Actor, current_actor, own_cases_sql
from ..services import db
from ..services.stages import RUNS

router = APIRouter(prefix="/api/overview", tags=["overview"])


@router.get("/dashboard")
def dashboard(actor: Actor = Depends(current_actor)):
    cid = actor.client_id
    mine_sql, mine_args = own_cases_sql(actor)          # F14: a case handler's recent list shows only their cases
    per_suite = db.query(
        """
        select suite,
               count(*) as total,
               count(*) filter (where status in ('open', 'in_progress')) as open,
               count(*) filter (where status in ('closed', 'decided')) as closed,
               count(*) filter (where stage_status = 'escalated') as escalated,
               count(*) filter (where stage_status in ('awaiting_gate', 'gate', 'awaiting')) as awaiting_gate,
               count(*) filter (where vulnerability_flag) as vulnerable
          from cases where client_id = %s group by suite
        """,
        (cid,),
    )
    runs = db.one(
        f"""
        select count(*) as total,
               count(*) filter (where started_at::date = current_date) as today,
               count(*) filter (where status = 'failed' or error is not null) as failed
          from {RUNS} where client_id = %s
        """,
        (cid,),
    )
    dec = db.one(
        """
        select count(*) as total,
               count(*) filter (where decision_type ilike '%%override%%') as overrides,
               count(*) filter (where decided_at::date = current_date) as today
          from decisions where client_id = %s
        """,
        (cid,),
    )
    recent = db.query(
        """
        select k.id, k.reference, k.suite, k.status, k.stage, k.stage_status, k.disputed_total, k.currency, k.urgency,
               k.vulnerability_flag, k.summary, k.opened_at, a.display_name as assigned_to_name
          from cases k left join profiles a on a.user_id = k.assigned_to
         where k.client_id = %s and k.status not in ('closed', 'decided')""" + mine_sql + """
         order by k.urgency desc nulls last, k.opened_at desc nulls last limit 10
        """,
        (cid, *mine_args),
    )
    for r in recent:
        r["currency"] = (r["currency"] or "").strip()
        if r.get("disputed_total") is not None:
            r["disputed_total"] = float(r["disputed_total"])
    members = db.one("select count(*) filter (where status='active') as active, count(*) filter (where status='pending') as pending from memberships where client_id = %s", (cid,))
    return {"client_id": cid, "suites": {r["suite"]: r for r in per_suite}, "agent_runs": runs, "decisions": dec, "recent": recent, "members": members}


@router.get("/decisions")
def decisions(actor: Actor = Depends(current_actor)):
    rows = db.query(
        """
        select d.id, d.decided_at, k.reference, k.suite, d.screen_key, d.decision_type, d.decided_role, d.rationale,
               p.display_name as decided_by_name, d.recommended, d.decided
          from decisions d join cases k on k.id = d.case_id left join profiles p on p.user_id = d.decided_by
         where d.client_id = %s""" + own_cases_sql(actor)[0] + """ order by d.decided_at desc limit 100
        """,
        (actor.client_id, *own_cases_sql(actor)[1]),
    )
    return {"client_id": actor.client_id, "decisions": rows}


@router.get("/admin")
def admin_overview(actor: Actor = Depends(current_actor)):
    cid = actor.client_id
    users = db.one(
        """
        select count(*) as members,
               count(*) filter (where m.status = 'active') as active,
               count(*) filter (where m.status = 'disabled') as disabled,
               count(*) filter (where m.suites @> '{fraud}') as fraud_seats,
               count(*) filter (where m.suites @> '{cdd}') as cdd_seats
          from memberships m where m.client_id = %s
        """,
        (cid,),
    )
    # F15: only this bank's people (invited, not signed in yet); it used to count every bank's pending profiles
    pending = db.one("""select count(*) as n from memberships m where m.client_id = %s and m.status = 'active'
                          and not exists (select 1 from accounts a where a.user_id = m.user_id)""", (cid,))   # invited, no password or Google yet
    client = db.one("select name, suites, settings->'policy' as policy, country_code, currency from clients where id = %s", (cid,))
    by_role = db.query("select role, count(*) as n from memberships where client_id = %s and status = 'active' group by role", (cid,))
    return {"users": users, "pending": pending["n"], "client": client, "by_role": {r["role"]: r["n"] for r in by_role}}
