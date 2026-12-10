"""Invitations: the email a person gets when an administrator adds them to a bank.

A new person gets a one-time link (`/welcome?token=...`, valid INVITE_DAYS) where they
either sign in with Google on the invited email or choose a password. A person who
already has an account only gets a notice; their password is never touched.

Links live in `password_resets` (token hash only, single use, expiry). Opening a link
again after it was used, or after the person signed in with Google, is refused.
"""
from __future__ import annotations

import logging
from urllib.parse import urlencode

from ..config import get_settings
from . import db, outbox
from .security import new_token, token_hash

log = logging.getLogger(__name__)

ROLE_NAMES = {"case_handler": "Case handler", "senior_case_handler": "Senior case handler", "client_admin": "Client administrator"}


def has_sign_in(user_id: str) -> bool:
    """True when the person can already sign in (a password or a Google account linked)."""
    return bool(db.one("select 1 from accounts where user_id = %s and (provider = 'google' or password_hash is not null) limit 1", (user_id,)))


def new_link(user_id: str, created_by: str | None) -> str:
    """A fresh one-time link; earlier unused links of this person stop working."""
    s = get_settings()
    db.execute("update password_resets set used_at = now() where user_id = %s and used_at is null", (user_id,))
    token = new_token()
    db.execute(
        "insert into password_resets (user_id, token_hash, expires_at, created_by) values (%s, %s, now() + make_interval(days => %s), %s)",
        (user_id, token_hash(token), s.invite_days, created_by),
    )
    return s.app_url.rstrip("/") + "/welcome?" + urlencode({"token": token})


def lookup(token: str) -> dict | None:
    """The open invitation behind a token: user, email, name, bank. None when unknown, used or expired."""
    if not token or len(token) > 200:
        return None
    return db.one(
        """select r.id, r.user_id, p.email, p.display_name, p.status,
                  (select c.name from memberships m join clients c on c.id = m.client_id
                    where m.user_id = p.user_id order by m.approved_at desc nulls last limit 1) as bank
             from password_resets r join profiles p on p.user_id = r.user_id
            where r.token_hash = %s and r.used_at is null and r.expires_at > now()""",
        (token_hash(token),),
    )


def close_all(user_id: str) -> None:
    db.execute("update password_resets set used_at = now() where user_id = %s and used_at is null", (user_id,))


def send(*, client_id: str, user_id: str, email: str, name: str, bank: str, role: str, inviter: str, created_by: str | None) -> dict:
    """Email the person. New people get a one-time link; people who can already sign in get a notice.
    Returns the delivery outcome, plus the link itself only when email is not configured (local testing)."""
    s = get_settings()
    first = (name or email).split(" ")[0]
    role_name = ROLE_NAMES.get(role, role)
    if has_sign_in(user_id):
        link = s.app_url.rstrip("/") + "/login"
        subject = f"You now have access to {bank} on PF FinCrime"
        body = (f"Hello {first},\n\n{inviter} has given you access to {bank} on PF FinCrime as {role_name}.\n\n"
                f"Sign in as usual: {link}\n\nIf you did not expect this, tell your administrator.\n\nPF FinCrime")
        kind = "notice"
    else:
        link = new_link(user_id, created_by)
        subject = f"{inviter} invited you to {bank} on PF FinCrime"
        body = (f"Hello {first},\n\n{inviter} has invited you to {bank} on PF FinCrime as {role_name}.\n\n"
                f"Open this link to get started: {link}\n\n"
                f"Sign in with Google using {email}, or choose a password. "
                f"The link works once and expires in {s.invite_days} days.\n\n"
                "If you did not expect this invitation, you can ignore this email.\n\nPF FinCrime")
        kind = "invite"
    res = outbox.send(client_id, email, subject, body, f"INVITE/{str(user_id)[:8]}", tag=False)
    out = {"kind": kind, "delivered": res.get("delivered", False), "mode": res.get("mode"), "to": res.get("to"), "error": res.get("error")}
    if res.get("mode") == "recorded" and kind == "invite":
        out["link"] = link          # no mail server: the administrator passes the link on
    log.info("invite %s for %s: %s", kind, email, out["mode"])
    return out
