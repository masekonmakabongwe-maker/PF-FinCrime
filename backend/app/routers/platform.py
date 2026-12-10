"""Platform administrator (Intellect operator): banks and their first admin.

Platform admins see every bank, create banks and name the first client admin.
They never approve gates (build guide 4.1).
"""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from ..deps.auth import SUITES, User, platform_admin
from ..services import db, invites

router = APIRouter(prefix="/api/platform", tags=["platform"])


@router.get("/clients")
def list_clients(user: User = Depends(platform_admin)):
    rows = db.query(
        """
        select c.id, c.slug, c.name, c.country_code, c.currency, c.suites, c.is_active, c.created_at,
               c.settings->'policy' as policy,
               (c.settings->>'case_run_limit')::int as case_run_limit,
               (select coalesce(sum(m.case_runs_used), 0) from memberships m where m.client_id = c.id) as case_runs_used,
               (select count(distinct coalesce(m.case_run_limit, -1)) from memberships m where m.client_id = c.id) as limit_variants,
               (select count(*) from memberships m where m.client_id = c.id and m.status = 'active') as members,
               (select count(*) from cases k where k.client_id = c.id) as cases
          from clients c order by c.name
        """
    )
    for r in rows:
        r["country_code"] = (r["country_code"] or "").strip()
        r["currency"] = (r["currency"] or "").strip()
    return rows


class ClientBody(BaseModel):
    slug: str = Field(pattern=r"^[a-z0-9-]{2,40}$")
    name: str = Field(min_length=2)
    country_code: str = Field(min_length=2, max_length=2)
    currency: str = Field(min_length=3, max_length=3)
    suites: list[str] = Field(min_length=1)
    policy: dict[str, Any] = {}
    first_admin_email: Optional[str] = None
    first_admin_name: Optional[str] = None
    case_run_limit: Optional[int] = Field(default=None, ge=0, le=100000)   # case runs per user; None = unlimited


@router.post("/clients", status_code=201)
def create_client(body: ClientBody, user: User = Depends(platform_admin)):
    bad = [s for s in body.suites if s not in SUITES]
    if bad:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"unknown suites {bad}")
    if db.one("select 1 from clients where slug = %s", (body.slug,)):
        raise HTTPException(status.HTTP_409_CONFLICT, "slug already exists")
    email = (body.first_admin_email or "").strip().lower()
    if email and ("@" not in email or len(email) > 254):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter a valid email for the first administrator")
    if email and db.one("select 1 from profiles where lower(email) = %s and platform_admin", (email,)):
        raise HTTPException(status.HTTP_409_CONFLICT, "A platform administrator cannot be a bank's administrator")
    row = db.one(
        """
        insert into clients (slug, name, country_code, currency, suites, settings, is_active)
        values (%s, %s, upper(%s), upper(%s), %s, jsonb_build_object('policy', %s::jsonb, 'case_run_limit', %s::int), true)
        returning id, slug, name, country_code, currency, suites, settings
        """,
        (body.slug, body.name, body.country_code, body.currency, body.suites, db.jsonb(body.policy), body.case_run_limit),
    )
    first_admin = None
    if email:
        prof = db.one("select user_id, email, display_name from profiles where lower(email) = %s", (email,))
        if not prof:
            name = (body.first_admin_name or "").strip() or email.split("@")[0]
            prof = db.one("insert into profiles (email, display_name, status) values (%s, %s, 'pending') returning user_id, email, display_name", (email, name))
        db.execute(
            """
            insert into memberships (user_id, client_id, role, suites, status, approved_by, approved_at, case_run_limit)
            values (%s, %s, 'client_admin', %s, 'active', %s, now(), %s)
            on conflict (user_id, client_id) do update set role = 'client_admin', suites = excluded.suites, status = 'active'
            """,
            (prof["user_id"], row["id"], body.suites, user.id, body.case_run_limit),
        )
        db.execute("update profiles set status = 'active' where user_id = %s and status = 'pending'", (prof["user_id"],))
        sent = invites.send(client_id=str(row["id"]), user_id=prof["user_id"], email=prof["email"], name=prof["display_name"], bank=row["name"],
                            role="client_admin", inviter=user.display_name or "The PF FinCrime team", created_by=user.id)
        first_admin = {"user_id": prof["user_id"], "email": prof["email"], "granted": True, "invite": sent}
    row["country_code"] = (row["country_code"] or "").strip()
    row["currency"] = (row["currency"] or "").strip()
    return {"client": row, "first_admin": first_admin}


class RunLimitBody(BaseModel):
    case_run_limit: Optional[int] = Field(default=None, ge=0, le=100000)   # None = unlimited
    apply_to_members: bool = True     # also set it on everyone already at the bank
    reset_used: bool = False          # and start their count again from 0


@router.post("/clients/{client_id}/case-run-limit")
def set_case_run_limit(client_id: str, body: RunLimitBody, user: User = Depends(platform_admin)):
    """The bank's case runs per user. New members get it; apply_to_members sets it on everyone already there
    (a client admin can still change one person on the Users page)."""
    n = db.execute("""update clients set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('case_run_limit', %s::int)
                       where id = %s""", (body.case_run_limit, client_id))
    if not n:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Client not found")
    members = 0
    if body.apply_to_members:
        members = db.execute(f"""update memberships set case_run_limit = %s{', case_runs_used = 0' if body.reset_used else ''}
                                  where client_id = %s""", (body.case_run_limit, client_id))
    return {"ok": True, "case_run_limit": body.case_run_limit, "members_updated": members, "reset_used": body.reset_used and body.apply_to_members}


@router.get("/clients/{client_id}/members")
def client_members(client_id: str, user: User = Depends(platform_admin)):
    """Everyone at a bank with their own case-run limit and how many case runs they have used."""
    return db.query(
        """select m.id as membership_id, p.user_id, p.display_name, p.email, m.role, m.status, m.case_run_limit, m.case_runs_used
             from memberships m join profiles p on p.user_id = m.user_id where m.client_id = %s order by m.role, p.display_name""",
        (client_id,),
    )


class MemberLimitBody(BaseModel):
    case_run_limit: Optional[int] = Field(default=None, ge=0, le=100000)   # None = unlimited
    reset_used: bool = False


@router.post("/memberships/{membership_id}/case-run-limit")
def set_member_limit(membership_id: str, body: MemberLimitBody, user: User = Depends(platform_admin)):
    """One person's case-run limit at one bank (and optionally start their count again from 0)."""
    row = db.one(f"""update memberships set case_run_limit = %s{', case_runs_used = 0' if body.reset_used else ''}
                      where id = %s returning id, case_run_limit, case_runs_used""", (body.case_run_limit, membership_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Membership not found")
    return row


@router.post("/clients/{client_id}/active")
def set_active(client_id: str, active: bool, user: User = Depends(platform_admin)):
    n = db.execute("update clients set is_active = %s where id = %s", (active, client_id))
    if not n:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Client not found")
    return {"ok": True, "is_active": active}


@router.get("/users")
def all_users(user: User = Depends(platform_admin)):
    """Every profile with its memberships, for the platform overview."""
    return db.query(
        """
        select p.user_id, p.email, p.display_name, p.platform_admin, p.status, p.created_at,
               coalesce(json_agg(json_build_object('client_id', m.client_id, 'client', c.name, 'role', m.role,
                                                   'suites', m.suites, 'status', m.status))
                        filter (where m.id is not null), '[]') as memberships
          from profiles p
          left join memberships m on m.user_id = p.user_id
          left join clients c on c.id = m.client_id
         group by p.user_id order by p.display_name
        """
    )
