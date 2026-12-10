"""Sign-in owned by the product backend (PF Uni pattern).

POST /api/auth/login            email + password -> HttpOnly session cookie
POST /api/auth/logout           revoke this session
GET  /api/auth/me               profile, memberships, active bank, permissions, landing
GET  /api/auth/config           what the login page may show (Google button, demo personas)
POST /api/auth/password         change own password (also clears must_change_password)
GET  /api/auth/google/start     redirect to Google (code flow + PKCE, state in a signed cookie)
GET  /api/auth/google/callback  Google -> verified email -> existing profile -> session
GET  /api/auth/invite/{token}   what an invitation link is for (email, bank)
POST /api/auth/invite/{token}/accept  choose a password from the link -> session

Lockout: after LOGIN_MAX_FAILURES consecutive failures for an email the sign-in is
refused for LOGIN_LOCK_MINUTES. Per address (F8): after LOGIN_IP_MAX_FAILURES failed sign-ins
or wrong invitation links within LOGIN_IP_WINDOW_MINUTES, that address waits (429). Unknown emails are answered exactly like a wrong
password, and a dummy hash is verified so timing does not reveal which emails exist.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel

from ..config import get_settings
from ..deps.auth import User, current_user, permissions, resolve_actor
from ..services import db, invites
from ..services.security import DUMMY_HASH, SESSION_COOKIE, hash_password, new_token, password_problem, sign, token_hash, unsign, verify_password

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/auth", tags=["auth"])

GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo"


# ----------------------------------------------------------------------------- helpers
def client_ip(request: Request) -> str | None:
    """The caller's address. On Vercel every request comes through Vercel's proxy, which writes the
    real address into x-real-ip / x-forwarded-for itself. Off Vercel those headers are ignored,
    because anyone can send them; the socket's address is used instead."""
    if getattr(get_settings(), "on_vercel", False):
        ip = (request.headers.get("x-real-ip") or request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
        if ip:
            return ip[:64]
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
    idle = s.session_remember_idle_hours * 60 if remember else s.session_idle_minutes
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
    # Tries refused while locked ('locked', 'ip-limit') do not count (F8), so someone hammering an
    # email cannot keep its owner locked out for ever: the lock ends after the last real failure.
    rows = db.query(
        """select at, succeeded from login_attempts where email = %s and reason not in ('locked', 'ip-limit')
            order by at desc limit %s""",
        (email.lower(), s.login_max_failures),
    )
    if len(rows) < s.login_max_failures or any(r["succeeded"] for r in rows):
        return 0
    until = rows[0]["at"] + timedelta(minutes=s.login_lock_minutes)
    left = until - datetime.now(timezone.utc)
    return max(0, int(left.total_seconds() // 60) + 1) if left.total_seconds() > 0 else 0


def ip_wait_minutes(ip: str | None) -> int:
    """Security fix F8: minutes this address must wait, 0 when it may try. Counts failed sign-ins and
    wrong invitation links from the address in the last window, across all emails, because the
    per-email lock never triggers for a script that tries one password on many emails."""
    s = get_settings()
    if not ip or s.login_ip_max_failures <= 0:
        return 0
    rows = db.query(
        """select at from login_attempts where ip = %s and not succeeded and reason <> 'ip-limit'
              and at > now() - make_interval(mins => %s) order by at desc limit %s""",
        (ip, s.login_ip_window_minutes, s.login_ip_max_failures),
    )
    if len(rows) < s.login_ip_max_failures:
        return 0
    left = rows[-1]["at"] + timedelta(minutes=s.login_ip_window_minutes) - datetime.now(timezone.utc)
    return max(1, int(left.total_seconds() // 60) + 1)


def stop_if_ip_waits(ip: str | None, email: str | None) -> None:
    wait = ip_wait_minutes(ip)
    if wait:
        record_attempt(email, ip, False, "ip-limit")
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS,
                            f"Too many failed sign-ins from your network. Try again in {wait} minute{'s' if wait != 1 else ''}.")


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
    stop_if_ip_waits(ip, email)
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


# Demo personas (security fix F4): the login page's persona picker signs in through here, so no
# password ships in the browser bundle. Only while DEMO_PERSONAS is on, only the seeded demo-bank
# people (never the platform administrator, who always needs its password), never a real bank.
DEMO_EMAIL = re.compile(r"^(handler\.(fraud|cdd)|senior|head)@demo-(za|in|uk)\.test$")


class DemoBody(BaseModel):
    email: str
    remember: bool = False


@router.post("/demo")
def demo_login(body: DemoBody, request: Request, response: Response):
    if not get_settings().demo_personas:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    email = body.email.strip().lower()
    if not DEMO_EMAIL.match(email):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the demo personas can sign in this way.")
    row = db.one("select user_id, status, platform_admin from profiles where lower(email) = %s", (email,))
    if not row or row["platform_admin"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the demo personas can sign in this way.")
    if row["status"] == "disabled":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This account is disabled. Contact your administrator.")
    record_attempt(email, client_ip(request), True, "demo")
    token = create_session(row["user_id"], request, body.remember)
    set_session_cookie(response, token, body.remember)
    return me_payload(db_user(row["user_id"]), None)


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


# ----------------------------------------------------------------------------- invitations
def _invite_or_stop(token: str, request: Request):
    """The invitation, or None. A wrong link counts as a failed sign-in for the address (F8)."""
    ip = client_ip(request)
    stop_if_ip_waits(ip, None)
    inv = invites.lookup(token)
    if not inv:
        record_attempt(None, ip, False, "invite")
    return inv


@router.get("/invite/{token}")
def invite_preview(token: str, request: Request):
    """What the welcome page shows: who is invited, to which bank, and whether Google is offered."""
    inv = _invite_or_stop(token, request)
    if not inv:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This invitation link has expired or was already used. Ask your administrator to send a new one.")
    return {"email": inv["email"], "display_name": inv["display_name"], "bank": inv["bank"],
            "google": bool(get_settings().google_client_id and get_settings().google_client_secret),
            "password_min_length": get_settings().password_min_length}


class AcceptBody(BaseModel):
    password: str


@router.post("/invite/{token}/accept")
def invite_accept(token: str, body: AcceptBody, request: Request, response: Response):
    """Choose a password from the invitation link; signs the person in."""
    inv = _invite_or_stop(token, request)
    if not inv:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This invitation link has expired or was already used. Ask your administrator to send a new one.")
    if inv["status"] == "disabled":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This account is disabled. Contact your administrator.")
    problem = password_problem(body.password)
    if problem:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, problem)
    db.execute(
        """insert into accounts (user_id, provider, provider_id, password_hash) values (%s, 'password', %s, %s)
           on conflict (provider, provider_id) do update
             set password_hash = excluded.password_hash, must_change_password = false, password_expires_at = null, updated_at = now()
           where accounts.user_id = excluded.user_id""",
        (inv["user_id"], inv["email"].lower(), hash_password(body.password)),
    )
    invites.close_all(inv["user_id"])
    record_attempt(inv["email"], client_ip(request), True, "invite")
    token_ = create_session(inv["user_id"], request, False)
    set_session_cookie(response, token_, False)
    return me_payload(db_user(inv["user_id"]), None)


# ----------------------------------------------------------------------------- Google
# Authorization code flow with PKCE. The state, PKCE verifier, return path and any invitation
# token travel in a signed HttpOnly cookie scoped to /api/auth (10 minutes), so a callback
# that did not start in this browser is refused. Redirects are built from APP_URL, which keeps
# the flow working behind the Vite proxy and the Vercel rewrite.
OAUTH_COOKIE = "pf_oauth"


def _redirect_uri() -> str:
    return get_settings().app_url.rstrip("/") + "/api/auth/google/callback"


def _app(path: str) -> str:
    return get_settings().app_url.rstrip("/") + path


def safe_next(value: str | None) -> str:
    """Only same-site paths: '/x', never '//host', backslashes or control characters."""
    v = value or "/"
    if not v.startswith("/") or v.startswith("//") or "\\" in v or any(ord(c) < 32 for c in v) or len(v) > 300:
        return "/"
    return v


def _login_redirect(message: str) -> RedirectResponse:
    res = RedirectResponse(_app("/login?" + urlencode({"error": message})), status_code=303)
    res.delete_cookie(OAUTH_COOKIE, path="/api/auth")
    return res


@router.get("/google/start")
def google_start(next: str = "/", invite: str = ""):
    s = get_settings()
    if not (s.google_client_id and s.google_client_secret):
        raise HTTPException(status.HTTP_501_NOT_IMPLEMENTED, "Google sign-in is not configured (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).")
    state, verifier = new_token(), secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    q = urlencode({"client_id": s.google_client_id, "redirect_uri": _redirect_uri(), "response_type": "code",
                   "scope": "openid email profile", "state": state, "prompt": "select_account",
                   "code_challenge": challenge, "code_challenge_method": "S256"})
    res = RedirectResponse(f"{GOOGLE_AUTH}?{q}", status_code=302)
    res.set_cookie(OAUTH_COOKIE, sign({"state": state, "verifier": verifier, "next": safe_next(next), "invite": (invite or "")[:200]}),
                   httponly=True, samesite="lax", secure=s.secure_cookies, path="/api/auth", max_age=600)
    return res


def google_identity(code: str, verifier: str) -> dict:
    """Exchange the code (with the PKCE verifier) and read the verified identity from Google."""
    s = get_settings()
    tok = httpx.post(GOOGLE_TOKEN, data={"code": code, "client_id": s.google_client_id, "client_secret": s.google_client_secret,
                                         "redirect_uri": _redirect_uri(), "grant_type": "authorization_code", "code_verifier": verifier}, timeout=20)
    tok.raise_for_status()
    info = httpx.get(GOOGLE_USERINFO, headers={"Authorization": f"Bearer {tok.json()['access_token']}"}, timeout=20)
    info.raise_for_status()
    return info.json()


def google_finish(request: Request, info: dict, invite_token: str, next_path: str) -> RedirectResponse:
    """Who this Google identity is on PF FinCrime, then a session. Nobody is created here:
    the Google account id, else the email, must belong to a profile an administrator created."""
    email = (info.get("email") or "").lower()
    sub = str(info.get("sub") or "")
    if not email or not sub or info.get("email_verified") is not True:
        return _login_redirect("Google did not return a verified email.")
    if invite_token:
        inv = invites.lookup(invite_token)
        if inv and inv["email"].lower() != email:
            record_attempt(email, client_ip(request), False, "invite_email_mismatch")
            return _login_redirect(f"This invitation is for {inv['email']}. Sign in with that Google account.")
    linked = db.one("select p.user_id, p.status from accounts a join profiles p on p.user_id = a.user_id where a.provider = 'google' and a.provider_id = %s", (sub,))
    prof = linked or db.one("select user_id, status from profiles where lower(email) = %s", (email,))
    if not prof:
        record_attempt(email, client_ip(request), False, "not_invited")
        return _login_redirect("This email is not set up on PF FinCrime. Ask your bank's administrator to invite you.")
    if prof["status"] == "disabled":
        record_attempt(email, client_ip(request), False, "disabled")
        return _login_redirect("This account is disabled. Contact your administrator.")
    if not linked:
        db.execute(
            """insert into accounts (user_id, provider, provider_id) values (%s, 'google', %s)
               on conflict (provider, provider_id) do update set updated_at = now()""",
            (prof["user_id"], sub),
        )
    # Google proves the email: a temporary password is no longer needed, open invitation links close
    db.execute("update accounts set must_change_password = false, updated_at = now() where user_id = %s and provider = 'password' and must_change_password", (prof["user_id"],))
    invites.close_all(prof["user_id"])
    record_attempt(email, client_ip(request), True, "google")
    token = create_session(prof["user_id"], request, False)
    if next_path in ("", "/"):
        # no page asked for: the person's own start page (on Vercel "/" is the landing site, not the product)
        try:
            next_path = landing_for(db_user(prof["user_id"]))
        except Exception:  # noqa: BLE001 - the session exists; the product's home will route them on
            next_path = "/home"
    res = RedirectResponse(_app(next_path), status_code=303)
    set_session_cookie(res, token, False)
    res.delete_cookie(OAUTH_COOKIE, path="/api/auth")
    return res


@router.get("/google/callback")
def google_callback(request: Request, code: str = "", state: str = "", error: str = ""):
    if error or not code:
        return _login_redirect("Google sign-in was cancelled.")
    saved = unsign(request.cookies.get(OAUTH_COOKIE) or "")
    if not saved or not state or not hmac.compare_digest(str(saved.get("state", "")), state):
        return _login_redirect("Sign-in state expired. Try again.")
    try:
        info = google_identity(code, saved["verifier"])
    except Exception as exc:
        log.warning("google sign-in failed: %s", exc)
        return _login_redirect("Google did not confirm the sign-in. Try again.")
    return google_finish(request, info, saved.get("invite") or "", safe_next(saved.get("next")))
