"""Outbound mail for counterparty requests.

Works with any provider that offers SMTP (Resend, Postmark, Amazon SES, SendGrid,
Microsoft 365, Gmail with an app password, a bank relay). Configure in backend/.env:

    SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM
    SMTP_SECURITY   auto (465 = implicit TLS, otherwise STARTTLS when offered) | ssl | starttls | none
    MAIL_REPLY_TO   the mailbox replies should go to (the one the IMAP poll or the provider webhook reads);
                    defaults to SMTP_FROM
    SMTP_SANDBOX_TO when set, every email goes to this one mailbox instead of the counterparty
                    (demo safety net); the intended recipient is written at the top of the body
    MAIL_ALLOW_TO   comma list of real test mailboxes that are sent to directly even with the sandbox on
                    (CUSTOMER_TEST_TO is always on it)

Without SMTP_HOST nothing is transmitted: the request is recorded and the screen says so.

Every email gets a Message-ID we keep on the request row and a tag in the subject,
[CASE-PQR-51890/H-A]. A reply finds its request through In-Reply-To / References
(standard mail clients copy them) and, failing that, through the subject tag.

`send` never raises for a mail failure; it returns the outcome and the caller stores it.
"""
from __future__ import annotations

import logging
import smtplib
import ssl
import uuid
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parseaddr

from ..config import get_settings

log = logging.getLogger(__name__)


def subject_tag(thread_key: str) -> str:
    return f"[{thread_key}]"


def tagged(subject: str, thread_key: str) -> str:
    tag = subject_tag(thread_key)
    return subject if tag in subject else f"{subject} {tag}"


def configured() -> dict:
    """What the outbound side will do, for the status screen (no secrets)."""
    s = get_settings()
    return {"mode": "smtp" if s.smtp_host else "recorded", "host": s.smtp_host or None, "port": s.smtp_port if s.smtp_host else None,
            "security": _security(s) if s.smtp_host else None, "from": s.smtp_from or s.smtp_user or None,
            "reply_to": s.mail_reply_to or s.smtp_from or None, "sandbox_to": s.smtp_sandbox_to or None,
            "allow_to": [a.strip() for a in f"{s.mail_allow_to},{s.customer_test_to}".split(",") if "@" in a], "customer_test_to": s.customer_test_to or None, "user_set": bool(s.smtp_user)}


def _security(s) -> str:
    sec = (s.smtp_security or "auto").lower()
    if sec == "auto":
        return "ssl" if int(s.smtp_port) == 465 else "starttls"
    return sec


def _domain(addr: str) -> str:
    _, a = parseaddr(addr or "")
    return a.split("@", 1)[1] if "@" in a else "pf-fincrime.local"


def _allowed(s, to: str) -> bool:
    """A real test mailbox listed in MAIL_ALLOW_TO or CUSTOMER_TEST_TO gets the email itself."""
    allow = {a.strip().lower() for a in f"{s.mail_allow_to},{s.customer_test_to}".split(",") if "@" in a}
    return parseaddr(to or "")[1].lower() in allow


def send(client_id: str, to: str, subject: str, body: str, thread_key: str, *, cc: list[str] | None = None, tag: bool = True) -> dict:
    """Send one email. Returns {delivered, mode, to, message_id, subject, error?}.
    tag=False leaves the [thread key] out of the subject (account emails nobody replies to)."""
    s = get_settings()
    sender = s.smtp_from or s.smtp_user or "fraud-desk@localhost"
    message_id = make_msgid(idstring=thread_key.replace("/", ".") + "." + uuid.uuid4().hex[:8], domain=_domain(sender))
    subject = tagged(subject, thread_key) if tag else subject
    if not s.smtp_host:
        log.info("email not configured: request %s for %s recorded, not sent", thread_key, to)
        return {"delivered": False, "mode": "recorded", "to": to, "message_id": message_id, "subject": subject}
    recipient = to if _allowed(s, to) else (s.smtp_sandbox_to or to)
    msg = EmailMessage()
    msg["From"] = sender
    msg["To"] = recipient
    if cc and recipient == to:
        msg["Cc"] = ", ".join(cc)
    msg["Reply-To"] = s.mail_reply_to or sender
    msg["Subject"] = subject
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = message_id
    msg["X-Thread-Key"] = thread_key
    msg["X-PF-Client"] = str(client_id)
    if s.smtp_sandbox_to and recipient != to:
        msg["X-Original-To"] = to
        body = f"[Sandbox: this request is addressed to {to}. Reply to it as that desk would.]\n\n{body}"
    msg.set_content(body)
    sec = _security(s)
    try:
        if sec == "ssl":
            smtp = smtplib.SMTP_SSL(s.smtp_host, int(s.smtp_port), timeout=20, context=ssl.create_default_context())
        else:
            smtp = smtplib.SMTP(s.smtp_host, int(s.smtp_port), timeout=20)
        with smtp:
            smtp.ehlo()
            if sec == "starttls" or (sec == "auto" and smtp.has_extn("starttls")):
                if smtp.has_extn("starttls"):
                    smtp.starttls(context=ssl.create_default_context())
                    smtp.ehlo()
                elif sec == "starttls":
                    raise smtplib.SMTPNotSupportedError("server does not offer STARTTLS")
            if s.smtp_user:
                smtp.login(s.smtp_user, s.smtp_password)
            smtp.send_message(msg)
        return {"delivered": True, "mode": "smtp", "to": recipient, "intended_to": to, "message_id": message_id, "subject": subject}
    except (smtplib.SMTPException, OSError, ssl.SSLError) as exc:
        log.warning("SMTP delivery failed for %s: %s", thread_key, exc)
        return {"delivered": False, "mode": "smtp", "to": recipient, "intended_to": to, "message_id": message_id, "subject": subject, "error": str(exc)[:300]}


def send_test(to: str) -> dict:
    """A plain test email for the status screen."""
    return send("test", to, "PF FinCrime email test", "This is a test from PF FinCrime. If you can read it, outbound email works.\n\n"
                "Reply to this message to test the inbound side: the reply should appear under Admin console > Email within a minute.", "TEST/" + uuid.uuid4().hex[:6])
