"""Who is calling, which bank they act for, and what they may do.

Sign-in is owned by this backend (PF Uni pattern): the browser holds an HttpOnly
session cookie, `current_user` looks the session up in the `sessions` table, loads
`profiles` and the active `memberships`, and the request carries on. No vendor
identity service is involved, so the whole thing moves with the database.

  1. `current_user`        cookie -> session row -> User (profile + memberships)
  2. `current_actor`       picks the bank: the only membership, X-Client-Id, or a
                           platform admin browsing a bank read-only
  3. `current_membership`  dependency factory with suite and minimum-role checks
  4. `can(...)`            the permission table (build guide 4.1) in one place
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional

from fastapi import Depends, Header, HTTPException, Request, status

from ..services import db
from ..services.security import SESSION_COOKIE, token_hash

log = logging.getLogger(__name__)

ROLES = ("case_handler", "senior_case_handler", "client_admin")
SUITES = ("fraud", "cdd")
ROLE_RANK = {"case_handler": 1, "senior_case_handler": 2, "client_admin": 3}


# ----------------------------------------------------------------------------- models
@dataclass
class Membership:
    id: str
    client_id: str
    client_slug: str
    client_name: str
    country_code: str
    currency: str
    client_suites: list[str]
    role: str
    suites: list[str]
    status: str
    case_run_limit: Optional[int]
    case_runs_used: int
    policy: dict[str, Any] = field(default_factory=dict)

    @property
    def rank(self) -> int:
        return ROLE_RANK.get(self.role, 0)

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "client": {
                "id": self.client_id, "slug": self.client_slug, "name": self.client_name,
                "country_code": self.country_code, "currency": self.currency, "suites": self.client_suites,
            },
            "role": self.role, "suites": self.suites, "status": self.status,
            "case_run_limit": self.case_run_limit, "case_runs_used": self.case_runs_used,
            "policy": self.policy,
        }


@dataclass
class User:
    id: str
    email: str
    display_name: str
    platform_admin: bool
    status: str
    memberships: list[Membership]
    must_change_password: bool = False
    session_id: Optional[str] = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "user": {"id": self.id, "email": self.email, "display_name": self.display_name, "status": self.status,
                     "must_change_password": self.must_change_password},
            "platform_admin": self.platform_admin,
            "memberships": [m.as_dict() for m in self.memberships],
        }


@dataclass
class Actor:
    """A user acting for one bank. What every suite route receives."""
    user: User
    membership: Optional[Membership]      # None only for a platform admin browsing a bank
    client_id: str
    read_only: bool                       # platform admin without a membership

    @property
    def role(self) -> str:
        return self.membership.role if self.membership else "platform_admin"

    @property
    def suites(self) -> list[str]:
        return self.membership.suites if self.membership else SUITES_ALL(self.client_id)


def SUITES_ALL(client_id: str) -> list[str]:
    row = db.one("select suites from clients where id = %s", (client_id,))
    return list(row["suites"]) if row else []


# ----------------------------------------------------------------------------- loading the user
def load_user(user_id: str | None = None, email: str | None = None) -> User | None:
    where, param = ("p.user_id = %s", user_id) if user_id else ("lower(p.email) = lower(%s)", email)
    prof = db.one(
        f"""select p.user_id, p.email, p.display_name, p.platform_admin, p.status,
                   coalesce((select bool_or(a.must_change_password) from accounts a where a.user_id = p.user_id and a.provider = 'password'), false) as must_change_password
              from profiles p where {where}""",
        (param,),
    )
    if not prof:
        return None
    rows = db.query(
        """
        select m.id, m.client_id, c.slug, c.name, c.country_code, c.currency, c.suites as client_suites,
               m.role, m.suites, m.status, m.case_run_limit, m.case_runs_used, c.settings
          from memberships m join clients c on c.id = m.client_id
         where m.user_id = %s and m.status = 'active' and c.is_active
         order by c.name
        """,
        (prof["user_id"],),
    )
    ms = [
        Membership(
            id=r["id"], client_id=r["client_id"], client_slug=r["slug"], client_name=r["name"],
            country_code=(r["country_code"] or "").strip(), currency=(r["currency"] or "").strip(),
            client_suites=list(r["client_suites"] or []), role=r["role"], suites=list(r["suites"] or []),
            status=r["status"], case_run_limit=r["case_run_limit"], case_runs_used=r["case_runs_used"] or 0,
            policy=(r["settings"] or {}).get("policy", {}),
        )
        for r in rows
    ]
    return User(
        id=prof["user_id"], email=prof["email"], display_name=prof["display_name"] or prof["email"],
        platform_admin=bool(prof["platform_admin"]), status=prof["status"], memberships=ms,
        must_change_password=bool(prof["must_change_password"]),
    )


# ----------------------------------------------------------------------------- the session
def session_user(token: str | None) -> User | None:
    """Resolve the cookie token to a user; touch last_seen; None when invalid, idle or expired."""
    if not token:
        return None
    now = datetime.now(timezone.utc)
    row = db.one(
        "select id, user_id, last_seen_at, expires_at, idle_minutes from sessions where token_hash = %s and revoked_at is null",
        (token_hash(token),),
    )
    if not row:
        return None
    if row["expires_at"] < now or row["last_seen_at"] + timedelta(minutes=row["idle_minutes"]) < now:
        db.execute("update sessions set revoked_at = now() where id = %s", (row["id"],))
        return None
    if now - row["last_seen_at"] > timedelta(seconds=60):
        db.execute("update sessions set last_seen_at = now() where id = %s", (row["id"],))
    user = load_user(user_id=row["user_id"])
    if user:
        user.session_id = row["id"]
    return user


def current_user(request: Request) -> User:
    try:
        user = session_user(request.cookies.get(SESSION_COOKIE))
    except Exception as exc:
        log.warning("database error while resolving the session: %s", exc)
        # Security fix F11: the database's own error text stays in the server log, never in the answer
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "The database is not reachable right now. Try again in a minute.")
    if not user:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in required")
    if user.status == "disabled":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This account is disabled")
    request.state.user = user
    return user


def optional_user(request: Request) -> User | None:
    try:
        return session_user(request.cookies.get(SESSION_COOKIE))
    except Exception:
        return None


# ----------------------------------------------------------------------------- picking the bank
def resolve_actor(user: User, client_id: str | None) -> Actor:
    if client_id:
        m = next((m for m in user.memberships if m.client_id == client_id), None)
        if m:
            return Actor(user=user, membership=m, client_id=m.client_id, read_only=False)
        if user.platform_admin:
            if not db.one("select 1 from clients where id = %s", (client_id,)):
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown client")
            return Actor(user=user, membership=None, client_id=client_id, read_only=True)
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You are not a member of that client")
    if len(user.memberships) == 1:
        m = user.memberships[0]
        return Actor(user=user, membership=m, client_id=m.client_id, read_only=False)
    if not user.memberships:
        if user.platform_admin:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Platform admin: send X-Client-Id to choose a client")
        raise HTTPException(status.HTTP_403_FORBIDDEN, "No active membership. An administrator must grant your access.")
    raise HTTPException(status.HTTP_400_BAD_REQUEST, "Several memberships: send X-Client-Id to choose the client")


def current_actor(
    user: User = Depends(current_user),
    x_client_id: str | None = Header(default=None),
) -> Actor:
    return resolve_actor(user, x_client_id)


def current_membership(suite: str | None = None, min_role: str | None = None) -> Callable[..., Actor]:
    """Dependency factory: `Depends(current_membership('fraud'))`."""
    def dep(actor: Actor = Depends(current_actor)) -> Actor:
        if suite:
            if suite not in SUITES:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Unknown suite {suite}")
            if suite not in actor.suites:
                raise HTTPException(status.HTTP_403_FORBIDDEN, f"Your access does not include the {suite} suite")
        if min_role:
            if actor.read_only or actor.membership is None:
                raise HTTPException(status.HTTP_403_FORBIDDEN, "Platform admin has read-only access to client data")
            if actor.membership.rank < ROLE_RANK[min_role]:
                raise HTTPException(status.HTTP_403_FORBIDDEN, f"Requires {min_role.replace('_', ' ')} or above")
        return actor
    return dep


def platform_admin(user: User = Depends(current_user)) -> User:
    if not user.platform_admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Platform administrator only")
    return user


# ----------------------------------------------------------------------------- the permission table
def can(actor: Actor, action: str, *, suite: str | None = None, gate: int | None = None, amount: float | None = None) -> bool:
    """Build guide section 4.1 as one function. Suite code calls this, never inspects roles.

    actions: open_suite, list_cases, start_case, gate, escalate, take_escalated, reassign,
             admin_users, admin_client, platform
    """
    m = actor.membership
    if action == "platform":
        return actor.user.platform_admin
    if m is None:                                    # platform admin browsing a bank
        return action in ("open_suite", "list_cases") and (suite is None or suite in actor.suites)
    if m.status != "active":
        return False
    if action in ("open_suite", "list_cases"):
        return suite is None or suite in m.suites
    if action == "start_case":
        return m.case_run_limit is None or m.case_runs_used < m.case_run_limit
    if action == "escalate":
        return True
    if action == "gate":
        if gate in (1, 2, 3, 5):
            return True
        if gate == 4:
            if m.role == "client_admin":
                return True
            limit = m.policy.get("senior_limit" if m.role == "senior_case_handler" else "handler_limit")
            try:
                return amount is None or float(amount) <= float(limit)
            except (TypeError, ValueError):
                return False
        if gate == 6:
            return m.rank >= 2
        return False
    if action in ("take_escalated", "reassign"):
        return m.rank >= 2
    if action in ("admin_users", "admin_client"):
        return m.role == "client_admin"
    return False


def require(actor: Actor, action: str, **kw: Any) -> None:
    if not can(actor, action, **kw):
        raise HTTPException(status.HTTP_403_FORBIDDEN, f"Not allowed: {action}")


def permissions(actor: Actor) -> dict[str, Any]:
    """What the UI may show for this actor. Mirrors can() so buttons can be hidden."""
    m = actor.membership
    return {
        "role": actor.role,
        "read_only": actor.read_only,
        "suites": actor.suites,
        "start_case": can(actor, "start_case"),
        "gates_1_2_3_5": can(actor, "gate", gate=1),
        "gate_4_limit": None if (m and m.role == "client_admin") else (m.policy.get("senior_limit" if m and m.role == "senior_case_handler" else "handler_limit") if m else 0),
        "gate_6": can(actor, "gate", gate=6),
        "escalate": can(actor, "escalate"),
        "take_escalated": can(actor, "take_escalated"),
        "reassign": can(actor, "reassign"),
        "admin_users": can(actor, "admin_users"),
        "admin_client": can(actor, "admin_client"),
        "platform": can(actor, "platform"),
        "case_runs_left": None if (m is None or m.case_run_limit is None) else max(0, m.case_run_limit - m.case_runs_used),
    }


# ----------------------------------------------------------------------------- whose cases (F14, role-based access)
# A case handler works only their own cases: the ones assigned to them, plus unassigned ones they can
# pick up from the queue. A case they worked on (made a gate decision, escalated it, or started its
# agents) but that someone else handles now stays readable for them, never changeable.
# Senior case handlers, client admins and platform admins (read-only) see all of the bank's cases,
# because they take escalations and sign gates. Intelligence still shows every linked case of the
# bank, with who handles it, so a handler knows whom to contact.
from contextvars import ContextVar

# the current request's method and path, set by main.py, so guard_case can tell reading from changing
REQUEST_LINE: ContextVar[tuple[str, str]] = ContextVar("request_line", default=("GET", ""))
READ_ONLY_POSTS = ("/messages/read",)          # POSTs that only mark something as seen


def own_cases_user(actor: Actor) -> Optional[str]:
    """The user id a person is limited to, or None when they see every case of the bank."""
    m = actor.membership
    return actor.user.id if (m is not None and m.role == "case_handler") else None


WORKED_ON_SQL = """(exists (select 1 from decisions wd where wd.case_id = {a}.id and wd.decided_by = %s)
                    or exists (select 1 from agent_runs wr where wr.case_id = {a}.id and wr.triggered_by = %s))"""


def own_cases_sql(actor: Actor, alias: str = "k") -> tuple[str, tuple]:
    """(' and ...', params) to add to a query on cases: their own, unassigned, or worked-on cases.
    Empty for people who see all cases."""
    uid = own_cases_user(actor)
    if not uid:
        return "", ()
    return (f" and ({alias}.assigned_to = %s or {alias}.assigned_to is null or {WORKED_ON_SQL.format(a=alias)})", (uid, uid, uid))


def case_access(actor: Actor, case_id: Any) -> dict:
    """{'view_only': bool, 'handled_by': name|None} for this person and case; raises 403 when they may not open it."""
    uid = own_cases_user(actor)
    if not uid or case_id is None:
        return {"view_only": False, "handled_by": None}
    row = db.one(f"""select k.assigned_to, p.display_name, {WORKED_ON_SQL.format(a='k')} as worked_on
                       from cases k left join profiles p on p.user_id = k.assigned_to where k.id = %s""", (uid, uid, str(case_id)))
    if not row or not row.get("assigned_to") or str(row["assigned_to"]) == str(uid):
        return {"view_only": False, "handled_by": None}
    who = row.get("display_name") or "another case handler"
    if not row.get("worked_on"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, f"This case is handled by {who}. Ask {who} or a senior case handler if you need it.")
    method, path = REQUEST_LINE.get()
    if method not in ("GET", "HEAD") and not path.endswith(READ_ONLY_POSTS):
        raise HTTPException(status.HTTP_403_FORBIDDEN, f"{who} handles this case now. You worked on it, so you can read it, but only {who} or a senior can change it.")
    return {"view_only": True, "handled_by": who}


def guard_case(actor: Actor, case_id: Any) -> None:
    """403 when a case handler may not open (or, for a case they only worked on, change) this case."""
    case_access(actor, case_id)
