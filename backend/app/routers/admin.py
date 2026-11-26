"""Client admin: users of my bank, grants, limits, bank policy.

All routes act for one bank (the caller's membership, or X-Client-Id). Platform
admins may read everything here for any bank and may change case-run limits, but
grants and policy edits belong to the bank's client admin (build guide 4.1).
"""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from ..config import get_settings
from ..deps.auth import ROLES, SUITES, Actor, current_actor, current_membership, require
from ..services import db
from ..services.security import hash_password

router = APIRouter(prefix="/api/admin", tags=["admin"])


def _admin_or_platform(actor: Actor = Depends(current_actor)) -> Actor:
    if actor.user.platform_admin or (actor.membership and actor.membership.role == "client_admin"):
        return actor
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Client administrator only")


# ----------------------------------------------------------------------------- users
@router.get("/users")
def list_users(actor: Actor = Depends(_admin_or_platform)):
    """Members of my bank plus every profile that is still pending (no membership anywhere)."""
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
    pending = db.query(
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
        values (%s, %s, %s, %s, 'active', %s, now(), %s)
        on conflict (user_id, client_id) do update
           set role = excluded.role, suites = excluded.suites, status = 'active',
               approved_by = excluded.approved_by, approved_at = now(),
               case_run_limit = coalesce(excluded.case_run_limit, memberships.case_run_limit)
        returning id, role, suites, status, case_run_limit, case_runs_used
        """,
        (user_id, actor.client_id, body.role, body.suites, actor.user.id, body.case_run_limit),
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
    password: str = Field(min_length=8)
    role: str
    suites: list[str] = Field(min_length=1)
    case_run_limit: Optional[int] = None


@router.post("/users/invite", status_code=201)
def invite(body: InviteBody, actor: Actor = Depends(current_membership(min_role="client_admin"))):
    """Create the person (profile + temporary password) and grant access in one step.

    The temporary password expires after TEMP_PASSWORD_DAYS and must be changed at the
    first sign-in. The person can also sign in with Google on the same email.
    """
    require(actor, "admin_users")
    s = get_settings()
    email = body.email.strip().lower()
    if "@" not in email:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter a valid work email")
    if body.role not in ROLES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"role must be one of {ROLES}")
    prof = db.one("select user_id from profiles where lower(email) = %s", (email,))
    if prof:
        user_id = prof["user_id"]
        if body.display_name:
            db.execute("update profiles set display_name = %s where user_id = %s", (body.display_name, user_id))
    else:
        user_id = db.one(
            "insert into profiles (email, display_name, status) values (%s, %s, 'pending') returning user_id",
            (email, body.display_name or email.split("@")[0]),
        )["user_id"]
    db.execute(
        """insert into accounts (user_id, provider, provider_id, password_hash, must_change_password, password_expires_at)
           values (%s, 'password', %s, %s, true, now() + make_interval(days => %s))
           on conflict (provider, provider_id) do update
             set password_hash = excluded.password_hash, must_change_password = true,
                 password_expires_at = excluded.password_expires_at, updated_at = now()""",
        (user_id, email, hash_password(body.password), s.temp_password_days),
    )
    return grant(user_id, GrantBody(role=body.role, suites=body.suites, case_run_limit=body.case_run_limit), actor)


class ResetBody(BaseModel):
    password: str = Field(min_length=8)


@router.post("/users/{user_id}/reset-password")
def reset_password(user_id: str, body: ResetBody, actor: Actor = Depends(current_membership(min_role="client_admin"))):
    """Give a member of my bank a new temporary password (must be changed at next sign-in)."""
    require(actor, "admin_users")
    s = get_settings()
    row = db.one("select p.email from profiles p join memberships m on m.user_id = p.user_id where p.user_id = %s and m.client_id = %s", (user_id, actor.client_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No membership of this client for that user")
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
