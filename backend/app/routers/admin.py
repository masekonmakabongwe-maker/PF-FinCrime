"""Client admin: users of my bank, grants, limits, bank policy.

All routes act for one bank (the caller's membership, or X-Client-Id). Platform
admins may read everything here for any bank and may change case-run limits, but
grants and policy edits belong to the bank's client admin (build guide 4.1).
"""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from ..config import get_settings
from ..deps.auth import ROLES, SUITES, Actor, User, current_actor, current_membership, current_user, platform_admin, require, resolve_actor
from ..services import audit, db, demo_reset, invites, pipeline, policy_admin, policy_docs, purple_fabric
from ..services.security import hash_password, password_problem

router = APIRouter(prefix="/api/admin", tags=["admin"])


def _admin_or_platform(actor: Actor = Depends(current_actor)) -> Actor:
    if actor.user.platform_admin or (actor.membership and actor.membership.role == "client_admin"):
        return actor
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Client administrator only")


def actor_any_bank(user: User = Depends(current_user), x_client_id: Optional[str] = Header(default=None)) -> Actor:
    """The caller for the screens that are not about one bank (Bank policies, Agent settings): a platform
    administrator needs no bank chosen (they used to get "send X-Client-Id"); everyone else as current_actor."""
    if user.platform_admin and not x_client_id and not user.memberships:
        return Actor(user=user, membership=None, client_id="", read_only=True)
    return resolve_actor(user, x_client_id)


def _admin_any_bank(actor: Actor = Depends(actor_any_bank)) -> Actor:
    return _admin_or_platform(actor)


# ----------------------------------------------------------------------------- users
@router.get("/users")
def list_users(actor: Actor = Depends(_admin_or_platform)):
    """Members of my bank, plus (platform administrators only) every profile still pending (no membership anywhere).
    Security fix F15: a bank admin used to see the pending emails of people at every bank."""
    members = db.query(
        """
        select p.user_id, p.email, p.display_name, p.status as profile_status, p.platform_admin,
               m.id as membership_id, m.role, m.suites, m.status, m.case_run_limit, m.case_runs_used,
               m.approved_at, a.display_name as approved_by_name
          from memberships m
          join profiles p on p.user_id = m.user_id
          left join profiles a on a.user_id = m.approved_by
         where m.client_id = %s
         order by m.status, p.display_name
        """,
        (actor.client_id,),
    )
    pending = [] if not actor.user.platform_admin else db.query(
        """
        select p.user_id, p.email, p.display_name, p.status as profile_status, p.created_at
          from profiles p
         where not p.platform_admin
           and not exists (select 1 from memberships m where m.user_id = p.user_id)
         order by p.created_at desc
        """
    )
    return {"client_id": actor.client_id, "members": members, "pending": pending}


class GrantBody(BaseModel):
    role: str
    suites: list[str] = Field(min_length=1)
    case_run_limit: Optional[int] = None


@router.post("/users/{user_id}/grant")
def grant(user_id: str, body: GrantBody, actor: Actor = Depends(current_membership(min_role="client_admin"))):
    """Create or update the user's membership of my bank and activate the profile."""
    require(actor, "admin_users")
    if body.role not in ROLES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"role must be one of {ROLES}")
    bad = [s for s in body.suites if s not in SUITES]
    if bad:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"unknown suites {bad}")
    client = db.one("select suites from clients where id = %s", (actor.client_id,))
    missing = [s for s in body.suites if s not in (client["suites"] or [])]
    if missing:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"this client does not have the suites {missing}")
    if not db.one("select 1 from profiles where user_id = %s", (user_id,)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User has not signed in yet (no profile)")
    row = db.one(
        """
        insert into memberships (user_id, client_id, role, suites, status, approved_by, approved_at, case_run_limit)
        values (%s, %s, %s, %s, 'active', %s, now(),
                coalesce(%s, (select (settings->>'case_run_limit')::int from clients where id = %s)))   -- new member: the bank's default
        on conflict (user_id, client_id) do update
           set role = excluded.role, suites = excluded.suites, status = 'active',
               approved_by = excluded.approved_by, approved_at = now(),
               case_run_limit = coalesce(%s, memberships.case_run_limit)                                  -- existing member: unchanged unless set
        returning id, role, suites, status, case_run_limit, case_runs_used
        """,
        (user_id, actor.client_id, body.role, body.suites, actor.user.id, body.case_run_limit, actor.client_id, body.case_run_limit),
    )
    # the memberships_activate trigger sets profiles.status = active; do it here too so the
    # response is right even if the trigger is ever dropped
    db.execute("update profiles set status = 'active' where user_id = %s and status <> 'active'", (user_id,))
    return {"ok": True, "membership": row}


@router.post("/users/{user_id}/disable")
def disable(user_id: str, actor: Actor = Depends(current_membership(min_role="client_admin"))):
    require(actor, "admin_users")
    if user_id == actor.user.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "You cannot disable yourself")
    n = db.execute("update memberships set status = 'disabled' where user_id = %s and client_id = %s", (user_id, actor.client_id))
    if not n:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No membership of this client for that user")
    # no active membership anywhere: the person is signed out everywhere and the profile is disabled
    if not db.one("select 1 from memberships where user_id = %s and status = 'active'", (user_id,)):
        db.execute("update profiles set status = 'disabled' where user_id = %s", (user_id,))
        db.execute("update sessions set revoked_at = now() where user_id = %s and revoked_at is null", (user_id,))
    return {"ok": True}


class LimitBody(BaseModel):
    case_run_limit: Optional[int] = None   # null = unlimited
    reset: bool = False


@router.post("/users/{user_id}/limit")
def set_limit(user_id: str, body: LimitBody, actor: Actor = Depends(_admin_or_platform)):
    sets = ["case_run_limit = %s"]
    params: list[Any] = [body.case_run_limit]
    if body.reset:
        sets.append("case_runs_used = 0")
    params += [user_id, actor.client_id]
    row = db.one(
        f"update memberships set {', '.join(sets)} where user_id = %s and client_id = %s returning case_run_limit, case_runs_used",
        tuple(params),
    )
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No membership of this client for that user")
    return {"ok": True, **row}


# ----------------------------------------------------------------------------- client (bank) settings
@router.get("/client")
def get_client(actor: Actor = Depends(_admin_or_platform)):
    row = db.one("select id, slug, name, country_code, currency, suites, settings, is_active, created_at from clients where id = %s", (actor.client_id,))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Client not found")
    row["country_code"] = (row["country_code"] or "").strip()
    row["currency"] = (row["currency"] or "").strip()
    return row


class PolicyBody(BaseModel):
    policy: dict[str, Any]


@router.put("/client")
def put_policy(body: PolicyBody, actor: Actor = Depends(current_membership(min_role="client_admin"))):
    """Replace settings.policy (the per-bank rules: limits, regulator, days). Other keys are kept."""
    require(actor, "admin_client")
    for k in ("handler_limit", "senior_limit"):
        if k in body.policy:
            try:
                float(body.policy[k])
            except (TypeError, ValueError):
                raise HTTPException(status.HTTP_400_BAD_REQUEST, f"{k} must be a number")
    row = db.one(
        "update clients set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('policy', %s::jsonb) where id = %s returning settings",
        (db.jsonb(body.policy), actor.client_id),
    )
    return {"ok": True, "settings": row["settings"]}

# ----------------------------------------------------------------------------- invite (create the account)
class InviteBody(BaseModel):
    email: str
    display_name: str = ""
    role: str
    suites: list[str] = Field(min_length=1)
    case_run_limit: Optional[int] = None


def _bank_name(client_id: str) -> str:
    row = db.one("select name from clients where id = %s", (client_id,))
    return row["name"] if row else "your bank"


@router.post("/users/invite", status_code=201)
def invite(body: InviteBody, actor: Actor = Depends(current_membership(min_role="client_admin"))):
    """Add a person to my bank and email them.

    A new person gets a profile and an invitation link (sign in with Google on that email,
    or choose a password). Someone who already has an account, at this bank or another,
    only gains the membership and a notice: their password and name are never changed here.
    """
    require(actor, "admin_users")
    email = body.email.strip().lower()
    if "@" not in email or len(email) > 254:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter a valid work email")
    if body.role not in ROLES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"role must be one of {ROLES}")
    prof = db.one("select user_id, display_name, platform_admin from profiles where lower(email) = %s", (email,))
    if prof and prof["platform_admin"]:
        raise HTTPException(status.HTTP_409_CONFLICT, "This email belongs to a platform administrator")
    if prof:
        user_id, name = prof["user_id"], prof["display_name"]
    else:
        name = body.display_name.strip() or email.split("@")[0]
        user_id = db.one("insert into profiles (email, display_name, status) values (%s, %s, 'pending') returning user_id", (email, name))["user_id"]
    out = grant(user_id, GrantBody(role=body.role, suites=body.suites, case_run_limit=body.case_run_limit), actor)
    out["email"] = invites.send(client_id=actor.client_id, user_id=user_id, email=email, name=name, bank=_bank_name(actor.client_id),
                                role=body.role, inviter=actor.user.display_name or actor.user.email, created_by=actor.user.id)
    out["existing"] = bool(prof)
    return out


@router.post("/users/{user_id}/resend-invite")
def resend_invite(user_id: str, actor: Actor = Depends(current_membership(min_role="client_admin"))):
    """Send the invitation again (a new link; the old one stops working). Only for members of my bank."""
    require(actor, "admin_users")
    row = db.one("""select p.email, p.display_name, m.role from profiles p join memberships m on m.user_id = p.user_id
                     where p.user_id = %s and m.client_id = %s""", (user_id, actor.client_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No membership of this client for that user")
    return {"ok": True, "email": invites.send(client_id=actor.client_id, user_id=user_id, email=row["email"], name=row["display_name"],
                                              bank=_bank_name(actor.client_id), role=row["role"],
                                              inviter=actor.user.display_name or actor.user.email, created_by=actor.user.id)}


class ResetBody(BaseModel):
    password: str = Field(min_length=8, max_length=1024)


@router.post("/users/{user_id}/reset-password")
def reset_password(user_id: str, body: ResetBody, actor: Actor = Depends(current_membership(min_role="client_admin"))):
    """Give a member of my bank a new temporary password (must be changed at next sign-in)."""
    require(actor, "admin_users")
    s = get_settings()
    row = db.one("""select p.email, p.platform_admin,
                           (select count(*) from memberships o where o.user_id = p.user_id and o.client_id <> m.client_id) as other_banks
                      from profiles p join memberships m on m.user_id = p.user_id where p.user_id = %s and m.client_id = %s""",
                 (user_id, actor.client_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No membership of this client for that user")
    # Security fix F17: one sign-in serves every bank a person belongs to, so a bank admin may only reset
    # someone who belongs to this bank alone (never a platform admin), and only to a strong password.
    if row["platform_admin"] or row["other_banks"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This person also has access outside your bank, so only they can change their own password.")
    problem = password_problem(body.password)
    if problem:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, problem)
    db.execute(
        """insert into accounts (user_id, provider, provider_id, password_hash, must_change_password, password_expires_at)
           values (%s, 'password', %s, %s, true, now() + make_interval(days => %s))
           on conflict (provider, provider_id) do update
             set password_hash = excluded.password_hash, must_change_password = true,
                 password_expires_at = excluded.password_expires_at, updated_at = now()""",
        (user_id, row["email"].lower(), hash_password(body.password), s.temp_password_days),
    )
    db.execute("update sessions set revoked_at = now() where user_id = %s and revoked_at is null", (user_id,))
    return {"ok": True}


# ----------------------------------------------------------------------------- bank policies (the tables the agents read)
def _policy_scope(actor: Actor) -> tuple[str | None, bool]:
    """(region of the caller's bank, whether rows are limited to it). Platform administrators see every region."""
    region = purple_fabric.region_for_login(actor.membership.country_code if actor.membership else None)
    return region, not actor.user.platform_admin


def _policy_error(exc: policy_admin.PolicyError) -> HTTPException:
    return HTTPException(exc.status, exc.message)


def _may_edit_policies(actor: Actor) -> None:
    """A bank's client administrator, or a platform administrator (who is read-only on cases but owns the platform's settings)."""
    if not (actor.user.platform_admin or (actor.membership and actor.membership.role == "client_admin")):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only an administrator can do this")


@router.get("/policies")
def list_policies(table: Optional[str] = None, actor: Actor = Depends(_admin_any_bank)):
    """The policy tables and the rows of one of them (the first by default)."""
    names = policy_admin.tables()
    if not names:
        return {"tables": [], "table": None, "exists": False, "columns": [], "rows": [], "count": 0}
    region, restrict = _policy_scope(actor)
    try:
        data = policy_admin.list_rows(table or names[0], region, restrict)
    except policy_admin.PolicyError as exc:
        raise _policy_error(exc)
    return {"tables": names, "region": region, **data}


class PolicyRowBody(BaseModel):
    key: Optional[dict[str, Any]] = None
    values: dict[str, Any] = Field(default_factory=dict)


@router.post("/policies/{table}", status_code=201)
def add_policy(table: str, body: PolicyRowBody, actor: Actor = Depends(_admin_any_bank)):
    _may_edit_policies(actor)
    region, restrict = _policy_scope(actor)
    try:
        return policy_admin.create(table, body.values, region, restrict)
    except policy_admin.PolicyError as exc:
        raise _policy_error(exc)


@router.post("/policies/{table}/update")
def update_policy(table: str, body: PolicyRowBody, actor: Actor = Depends(_admin_any_bank)):
    _may_edit_policies(actor)
    region, restrict = _policy_scope(actor)
    try:
        return policy_admin.update(table, body.key or {}, body.values, region, restrict)
    except policy_admin.PolicyError as exc:
        raise _policy_error(exc)


@router.post("/policies/{table}/delete")
def delete_policy(table: str, body: PolicyRowBody, actor: Actor = Depends(_admin_any_bank)):
    """Deletes one policy row for good. The deleted row is returned so the screen can show what was removed."""
    _may_edit_policies(actor)
    region, restrict = _policy_scope(actor)
    try:
        return {"deleted": policy_admin.delete(table, body.key or {}, region, restrict)}
    except policy_admin.PolicyError as exc:
        raise _policy_error(exc)


# ----------------------------------------------------------------------------- agent settings (demo reset)
def _banks_for(actor: Actor) -> list[dict]:
    """The banks this administrator may reset: their own, or every active bank for a platform administrator."""
    if actor.user.platform_admin:
        return db.query("select id, name, country_code, currency from clients where is_active order by name")
    return db.query("select id, name, country_code, currency from clients where id = %s", (actor.client_id,))


@router.get("/agent-settings")
def agent_settings(actor: Actor = Depends(_admin_any_bank)):
    banks = []
    for b in _banks_for(actor):
        banks.append({"client_id": b["id"], "name": b["name"], "country_code": b["country_code"],
                      "region": purple_fabric.region_for_login(b["country_code"]), **demo_reset.status(b["id"])})
    return {"mode": pipeline.mode(), "banks": banks, "can_reset": bool(actor.user.platform_admin or (actor.membership and actor.membership.role == "client_admin"))}


class ResetOutputsBody(BaseModel):
    client_id: Optional[str] = None      # one bank; left out, every bank the caller may reset
    confirm: bool = False


@router.post("/agent-settings/reset")
def reset_agent_outputs(body: ResetOutputsBody, actor: Actor = Depends(_admin_any_bank)):
    """Demo cases back to "not started": agent outputs, decisions, requests, documents and obligations are removed."""
    _may_edit_policies(actor)
    if not body.confirm:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Confirm the reset")
    allowed = {str(b["id"]): b for b in _banks_for(actor)}
    targets = [str(body.client_id)] if body.client_id else list(allowed)
    if any(t not in allowed for t in targets):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You cannot reset that bank")
    results = []
    for cid in targets:
        results.append({"client_id": cid, "name": allowed[cid]["name"], **demo_reset.reset(cid)})
    return {"reset": results, "cases": sum(r["cases"] for r in results)}


class ResetCaseBody(BaseModel):
    case_id: str
    confirm: bool = False


@router.post("/agent-settings/reset-case")
def reset_one_case(body: ResetCaseBody, actor: Actor = Depends(_admin_any_bank)):
    """One case back to "not started": every agent run of the case (live and mock tables) and everything the
    runs produced (decisions, requests and replies, documents, obligations, customer messages) are removed.
    The case and the bank's own records stay; handlers and the client see it as a new case to start."""
    _may_edit_policies(actor)
    if not body.confirm:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Confirm the reset")
    case = db.one("select id, client_id, reference from cases where id::text = %s", (body.case_id,))
    if not case:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown case")
    if str(case["client_id"]) not in {str(b["id"]) for b in _banks_for(actor)}:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You cannot reset that case")
    if not demo_reset.is_demo_case(str(case["id"])):
        raise HTTPException(status.HTTP_409_CONFLICT, "This is a history case (kept for Intelligence and the recovery curves); it cannot be reset")
    removed = demo_reset.reset_cases([str(case["id"])])
    return {"reference": case["reference"], "removed": removed, "agent_runs": removed.get("agent_runs", 0) + removed.get("demo_case_runs", 0)}


# ----------------------------------------------------------------------------- policy documents (platform administrator)
def _docs(fn, *args):
    try:
        return fn(*args)
    except policy_docs.PolicyDocError as exc:
        raise HTTPException(exc.status, exc.message)


@router.get("/policy-documents")
def list_policy_documents(user: User = Depends(platform_admin)):
    return {"documents": _docs(policy_docs.list_documents), "banks": policy_docs.banks()}


@router.post("/policy-documents", status_code=201)
async def upload_policy_document(request: Request, file_name: str, document_code: str = "", document_version: str = "",
                                 client_id: str = "", user: User = Depends(platform_admin)):
    """The file is the raw request body (the page sends it as is); its name, code and version travel in the query."""
    data = await request.body()
    if len(data) > policy_docs.core.MAX_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "The file is larger than 4 MB")
    return _docs(policy_docs.upload, data, file_name, document_code, document_version, user.id, client_id or None)


class BankBody(BaseModel):
    name: str
    country_code: str
    currency: str
    region_code: str = ""


@router.post("/policy-documents/banks", status_code=201)
def add_policy_bank(body: BankBody, user: User = Depends(platform_admin)):
    """A new bank, created from the upload of its first policy document."""
    return _docs(policy_docs.add_bank, body.name, body.country_code, body.currency, body.region_code)


@router.get("/policy-documents/{doc_id}")
def get_policy_document(doc_id: str, user: User = Depends(platform_admin)):
    return _docs(policy_docs.document, doc_id)


@router.get("/policy-documents/{doc_id}/file")
def policy_document_file(doc_id: str, user: User = Depends(platform_admin)):
    return RedirectResponse(_docs(policy_docs.file_link, doc_id), status_code=302)


class DocStatusBody(BaseModel):
    status: str


@router.post("/policy-documents/{doc_id}/status")
def set_policy_document_status(doc_id: str, body: DocStatusBody, user: User = Depends(platform_admin)):
    return _docs(policy_docs.set_status, doc_id, body.status, user.id)


@router.post("/policy-documents/{doc_id}/delete")
def delete_policy_document(doc_id: str, user: User = Depends(platform_admin)):
    return {"deleted": _docs(policy_docs.delete_document, doc_id)}


class PartBody(BaseModel):
    values: dict[str, Any] = Field(default_factory=dict)
    after_seq: Optional[int] = None


@router.post("/policy-documents/{doc_id}/rules", status_code=201)
def add_policy_rule(doc_id: str, body: PartBody, user: User = Depends(platform_admin)):
    return _docs(policy_docs.add_rule, doc_id, body.values, body.after_seq)


@router.post("/policy-documents/{doc_id}/rules/{rule_id}")
def update_policy_rule(doc_id: str, rule_id: str, body: PartBody, user: User = Depends(platform_admin)):
    return _docs(policy_docs.update_rule, doc_id, rule_id, body.values)


@router.post("/policy-documents/{doc_id}/rules/{rule_id}/delete")
def delete_policy_rule(doc_id: str, rule_id: str, user: User = Depends(platform_admin)):
    return {"deleted": _docs(policy_docs.delete_rule, doc_id, rule_id)}


@router.post("/policy-documents/{doc_id}/templates", status_code=201)
def add_policy_template(doc_id: str, body: PartBody, user: User = Depends(platform_admin)):
    return _docs(policy_docs.add_template, doc_id, body.values)


@router.post("/policy-documents/{doc_id}/templates/{template_id}")
def update_policy_template(doc_id: str, template_id: str, body: PartBody, user: User = Depends(platform_admin)):
    return _docs(policy_docs.update_template, doc_id, template_id, body.values)


@router.post("/policy-documents/{doc_id}/templates/{template_id}/delete")
def delete_policy_template(doc_id: str, template_id: str, user: User = Depends(platform_admin)):
    return {"deleted": _docs(policy_docs.delete_template, doc_id, template_id)}


# ----------------------------------------------------------------------------- admin activity (security fix F12)
@router.get("/audit")
def admin_activity(limit: int = 200, actor: Actor = Depends(_admin_any_bank)):
    """Who changed what. A client admin sees their own bank; a platform admin sees the bank chosen, or every bank."""
    if actor.user.platform_admin and not actor.client_id:
        return {"rows": audit.recent(None, limit)}
    return {"rows": audit.recent(actor.client_id, limit)}
