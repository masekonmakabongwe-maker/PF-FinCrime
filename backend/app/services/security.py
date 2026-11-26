"""Passwords, session tokens and the signed state used by the Google flow.

Same shape as PF Uni: PBKDF2-SHA256 password hashes, random session tokens whose
SHA-256 is stored, an HttpOnly cookie, and HMAC-signed short-lived state values.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time

from ..config import get_settings

SESSION_COOKIE = "pf_session"
PBKDF2_ITERATIONS = 310_000


# ----------------------------------------------------------------------------- passwords
def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return "pbkdf2_sha256$%d$%s$%s" % (PBKDF2_ITERATIONS, base64.b64encode(salt).decode(), base64.b64encode(digest).decode())


def verify_password(stored: str | None, password: str) -> bool:
    try:
        algo, iters, salt_b64, hash_b64 = (stored or "").split("$")
        if algo != "pbkdf2_sha256":
            return False
        expected = base64.b64decode(hash_b64)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), base64.b64decode(salt_b64), int(iters), len(expected))
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


# used for unknown users so the response time does not reveal which emails exist
DUMMY_HASH = hash_password("dummy-password-for-timing")


def password_problem(pw: str) -> str | None:
    s = get_settings()
    if len(pw) < s.password_min_length:
        return f"Use at least {s.password_min_length} characters."
    if pw.lower() == pw or pw.upper() == pw or not any(c.isdigit() for c in pw):
        return "Mix upper and lower case letters and at least one digit."
    return None


# ----------------------------------------------------------------------------- session tokens
def new_token() -> str:
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


# ----------------------------------------------------------------------------- signed state (Google flow)
def _key() -> bytes:
    return get_settings().auth_secret.encode("utf-8")


def sign(payload: dict, ttl_seconds: int = 600) -> str:
    body = dict(payload, exp=int(time.time()) + ttl_seconds)
    raw = base64.urlsafe_b64encode(json.dumps(body, separators=(",", ":")).encode()).decode().rstrip("=")
    mac = hmac.new(_key(), raw.encode(), hashlib.sha256).hexdigest()[:32]
    return f"{raw}.{mac}"


def unsign(value: str) -> dict | None:
    try:
        raw, mac = value.split(".", 1)
        if not hmac.compare_digest(mac, hmac.new(_key(), raw.encode(), hashlib.sha256).hexdigest()[:32]):
            return None
        body = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
        if body.get("exp", 0) < time.time():
            return None
        return body
    except Exception:
        return None
