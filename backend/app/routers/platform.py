"""Platform administrator (Intellect operator): banks and their first admin.

Platform admins see every bank, create banks and name the first client admin.
They never approve gates (build guide 4.1).
"""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from ..deps.auth import SUITES, User, platform_admin
from ..services import db

router = APIRouter(prefix="/api/platform", tags=["platform"])


@router.get("/clients")
def list_clients(user: User = Depends(platform_admin)):
    rows = db.query(
        """
        select c.id, c.slug, c.name, c.country_code, c.currency, c.suites, c.is_active, c.created_at,
               c.settings->'policy' as policy,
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


@router.post("/clients", status_code=201)
def create_client(body: ClientBody, user: User = Depends(platform_admin)):
    bad = [s for s in body.suites if s not in SUITES]
    if bad:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"unknown suites {bad}")
    if db.one("select 1 from clients where slug = %s", (body.slug,)):
        raise HTTPException(status.HTTP_409_CONFLICT, "slug already exists")
    row = db.one(
        """
        insert into clients (slug, name, country_code, currency, suites, settings, is_active)
        values (%s, %s, upper(%s), upper(%s), %s, jsonb_build_object('policy', %s::jsonb), true)
        returning id, slug, name, country_code, currency, suites, settings
        """,
        (body.slug, body.name, body.country_code, body.currency, body.suites, db.jsonb(body.policy)),
    )
    first_admin = None
    if body.first_admin_email:
        prof = db.one("select user_id, email from profiles where lower(email) = lower(%s)", (body.first_admin_email,))
        if prof:
            db.execute(
                """
                insert into memberships (user_id, client_id, role, suites, status, approved_by, approved_at)
                values (%s, %s, 'client_admin', %s, 'active', %s, now())
                on conflict (user_id, client_id) do update set role = 'client_admin', suites = excluded.suites, status = 'active'
                """,
                (prof["user_id"], row["id"], body.suites, user.id),
            )
            first_admin = {"user_id": prof["user_id"], "email": prof["email"], "granted": True}
        else:
            first_admin = {"email": body.first_admin_email, "granted": False,
                           "note": "No profile with this email yet. Ask them to sign in once, then grant client_admin on the Users page."}
    row["country_code"] = (row["country_code"] or "").strip()
    row["currency"] = (row["currency"] or "").strip()
    return {"client": row, "first_admin": first_admin}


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
