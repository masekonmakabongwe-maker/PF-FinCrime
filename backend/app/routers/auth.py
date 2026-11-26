"""Sign-in owned by the product backend (PF Uni pattern).

POST /api/auth/login            email + password -> HttpOnly session cookie
POST /api/auth/logout           revoke this session
GET  /api/auth/me               profile, memberships, active bank, permissions, landing
GET  /api/auth/config           what the login page may show (Google button, demo personas)
POST /api/auth/password         change own password (also clears must_change_password)
GET  /api/auth/google/start     redirect to Google (authorization code flow, signed state)
GET  /api/auth/google/callback  Google -> verified email -> existing profile -> session

Lockout: after LOGIN_MAX_FAILURES consecutive failures for an email the sign-in is
refused for LOGIN_LOCK_MINUTES. Unknown emails are answered exactly like a wrong
password, and a dummy hash is verified so timing does not reveal which emails exist.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel

from ..config import get_settings
from ..deps.auth import User, current_user, permissions, resolve_actor
from ..services import db
from ..services.security import DUMMY_HASH, SESSION_COOKIE, hash_password, new_token, password_problem, sign, token_hash, unsign, verify_password

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/auth", tags=["auth"])

GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo"


# ----------------------------------------------------------------------------- helpers
def client_ip(request: Request) -> str | None:
    return request.client.host if request.client else None


def landing_for(user: User) -> str:
    if user.must_change_password:
        return "/password"
    if not user.memberships:
        return "/admin/platform" if user.platform_admin else "/pending"
    m = user.memberships[0]
    if user.platform_admin or m.role == "client_admin":
        return "/home"
    if "fraud" in m.suites:
        return "/fraud/home"
    if "cdd" in m.suites:
        return "/cdd/home"
    return "/home"


def set_session_cookie(response: Response, token: str, remember: bool) -> None:
    s = get_settings()
    max_age = s.session_remember_days * 86400 if remember else s.session_absolute_hours * 3600
    response.set_cookie(SESSION_COOKIE, token, httponly=True, samesite="lax", secure=s.secure_cookies, path="/", max_age=max_age)


def clear_session_cookie(response: Response) -> None:
    s = get_settings()
    response.delete_cookie(SESSION_COOKIE, path="/", secure=s.secure_cookies, httponly=True, samesite="lax")


def create_session(user_id: str, request: Request, remember: bool) -> str:
    s = get_settings()
    token = new_token()
    now = datetime.now(timezone.utc)
    expires = now + (timedelta(days=s.session_remember_days) if remember else timedelta(hours=s.session_absolute_hours))
    idle = s.session_remember_days * 1440 if remember else s.session_idle_minutes
    db.execute(
        "insert into sessions (user_id, token_hash, expires_at, idle_minutes, remember, ip, user_agent) values (%s, %s, %s, %s, %s, %s, %s)",
        (user_id, token_hash(token), expires, idle, remember, client_ip(request), (request.headers.get("user-agent") or "")[:300]),
    )
    return token


def record_attempt(email: str | None, ip: str | None, ok: bool, reason: str) -> None:
    db.execute("insert into login_attempts (email, ip, succeeded, reason) values (%s, %s, %s, %s)", ((email or "").lower(), ip, ok, reason))


def locked_minutes(email: str) -> int:
    """Minutes left on a lock, 0 when not locked. A success resets the count."""
    s = get_settings()
    rows = db.query(
        "select at, succeeded from login_attempts where email = %s order by at desc limit %s",
        (email.lower(), s.login_max_failures),
    )
    if len(rows) < s.login_max_failures or any(r["succeeded"] for r in rows):
        return 0
    until = rows[0]["at"] + timedelta(minutes=s.login_lock_minutes)
    left = until - datetime.now(timezone.utc)
    return max(0, int(left.total_seconds() // 60) + 1) if left.total_seconds() > 0 else 0


def me_payload(user: User, x_client_id: str | None) -> dict:
    out = user.as_dict()
    try:
        actor = resolve_actor(user, x_client_id)
        out["active"] = {"client_id": actor.client_id, "membership": actor.membership.as_dict() if actor.membership else None, "permissions": permissions(actor)}
    except Exception:
        out["active"] = None
    out["landing"] = landing_for(user)
    return out


# ----------------------------------------------------------------------------- routes
@router.get("/config")
def config():
    s = get_settings()
    return {"google": bool(s.google_client_id and s.google_client_secret), "demo_personas": s.demo_personas,
            "password_min_length": s.password_min_length}


class LoginBody(BaseModel):
    email: str
    password: str
    remember: bool = False


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response):
    email = body.email.strip().lower()
    ip = client_ip(request)
    if not email or not body.password or len(body.password) > 1024:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter your work email and password.")
    left = locked_minutes(email)
    if left:
        record_attempt(email, ip, False, "locked")
        raise HTTPException(status.HTTP_423_LOCKED, f"Too many failed sign-ins. Try again in {left} minute{'s' if left != 1 else ''}.")
    row = db.one(
        """select p.user_id, p.status, a.password_hash, a.password_expires_at
             from profiles p left join accounts a on a.user_id = p.user_id and a.provider = 'password'
            where lower(p.email) = %s""",
        (email,),
    )
    ok = verify_password(row["password_hash"] if row else DUMMY_HASH, body.password) and row is not None and row["password_hash"] is not None
    if ok and row["password_expires_at"] and row["password_expires_at"] < datetime.now(timezone.utc):
        record_attempt(email, ip, False, "expired")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "This temporary password has expired. Ask your administrator for a new one.")
    if not ok:
        record_attempt(email, ip, False, "unknown" if not row else "password")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid email or password.")
    if row["status"] == "disabled":
        record_attempt(email, ip, False, "disabled")
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This account is disabled. Contact your administrator.")
    record_attempt(email, ip, True, "password")
    token = create_session(row["user_id"], request, body.remember)
    set_session_cookie(response, token, body.remember)
    user = db_user(row["user_id"])
    return me_payload(user, None)


def db_user(user_id: str) -> User:
    from ..deps.auth import load_user
    user = load_user(user_id=user_id)
    if not user:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Profile not found")
    return user


@router.post("/logout")
def logout(request: Request, response: Response):
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        db.execute("update sessions set revoked_at = now() where token_hash = %s and revoked_at is null", (token_hash(token),))
    clear_session_cookie(response)
    return {"ok": True}


@router.get("/me")
def me(user: User = Depends(current_user), x_client_id: str | None = Header(default=None)):
    return me_payload(user, x_client_id)


class PasswordBody(BaseModel):
    current: Optional[str] = None
    new: str


@router.post("/password")
def change_password(body: PasswordBody, request: Request, user: User = Depends(current_user)):
    """Set a new password. The current one is required unless the account must change it (temporary password)."""
    acct = db.one("select id, password_hash, must_change_password from accounts where user_id = %s and provider = 'password'", (user.id,))
    if acct and not acct["must_change_password"]:
        if not body.current or not verify_password(acct["password_hash"], body.current):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Current password is wrong.")
    problem = password_problem(body.new)
    if problem:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, problem)
    if acct:
        db.execute("update accounts set password_hash = %s, must_change_password = false, password_expires_at = null, updated_at = now() where id = %s", (hash_password(body.new), acct["id"]))
    else:
        db.execute("insert into accounts (user_id, provider, provider_id, password_hash) values (%s, 'password', %s, %s)", (user.id, user.email.lower(), hash_password(body.new)))
    # every other session of this user ends; this one stays
    token = request.cookies.get(SESSION_COOKIE)
    db.execute("update sessions set revoked_at = now() where user_id = %s and revoked_at is null and token_hash <> %s", (user.id, token_hash(token or "")))
    return {"ok": True}


# ----------------------------------------------------------------------------- Google
def _redirect_uri() -> str:
    return get_settings().app_url.rstrip("/") + "/api/auth/google/callback"


@router.get("/google/start")
def google_start(next: str = "/"):
    s = get_settings()
    if not (s.google_client_id and s.google_client_secret):
        raise HTTPException(status.HTTP_501_NOT_IMPLEMENTED, "Google sign-in is not configured (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).")
    state = sign({"next": next if next.startswith("/") else "/"})
    q = urlencode({"client_id": s.google_client_id, "redirect_uri": _redirect_uri(), "response_type": "code",
                   "scope": "openid email profile", "state": state, "prompt": "select_account"})
    return RedirectResponse(f"{GOOGLE_AUTH}?{q}", status_code=302)


def _login_redirect(message: str) -> RedirectResponse:
    return RedirectResponse("/login?" + urlencode({"error": message}), status_code=302)


@router.get("/google/callback")
def google_callback(request: Request, code: str = "", state: str = "", error: str = ""):
    s = get_settings()
    if error or not code:
        return _login_redirect("Google sign-in was cancelled.")
    saved = unsign(state)
    if not saved:
        return _login_redirect("Sign-in state expired. Try again.")
    try:
        tok = httpx.post(GOOGLE_TOKEN, data={"code": code, "client_id": s.google_client_id, "client_secret": s.google_client_secret,
                                             "redirect_uri": _redirect_uri(), "grant_type": "authorization_code"}, timeout=20)
        tok.raise_for_status()
        info = httpx.get(GOOGLE_USERINFO, headers={"Authorization": f"Bearer {tok.json()['access_token']}"}, timeout=20)
        info.raise_for_status()
        info = info.json()
    except Exception as exc:
        log.warning("google sign-in failed: %s", exc)
        return _login_redirect("Google did not confirm the sign-in. Try again.")
    email = (info.get("email") or "").lower()
    if not email or not info.get("email_verified"):
        return _login_redirect("Google did not return a verified email.")
    prof = db.one("select user_id, status from profiles where lower(email) = %s", (email,))
    if not prof:
        record_attempt(email, client_ip(request), False, "not_invited")
        return _login_redirect("This email is not set up on PF FinCrime. Ask your bank's administrator to create your account.")
    if prof["status"] == "disabled":
        record_attempt(email, client_ip(request), False, "disabled")
        return _login_redirect("This account is disabled. Contact your administrator.")
    db.execute(
        """insert into accounts (user_id, provider, provider_id) values (%s, 'google', %s)
           on conflict (provider, provider_id) do update set updated_at = now()""",
        (prof["user_id"], info.get("sub") or email),
    )
    record_attempt(email, client_ip(request), True, "google")
    token = create_session(prof["user_id"], request, False)
    res = RedirectResponse(saved.get("next") or "/", status_code=302)
    set_session_cookie(res, token, False)
    return res
