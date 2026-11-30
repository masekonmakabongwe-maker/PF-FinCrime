"""Email: the provider webhook for inbound replies, and the admin Email screen.

POST /api/inbound/email                          provider webhook (header X-Inbound-Token, or ?token=); JSON, form or raw MIME
GET  /api/admin/mail                             outbound and inbound configuration, delivery counts, recent inbound mail
POST /api/admin/mail/test                        {to} send a test email
POST /api/admin/mail/poll                        poll the IMAP mailbox now
POST /api/admin/mail/messages/{id}/assign        {case_reference, hop_id} attach an unmatched email to a request
POST /api/admin/mail/messages/{id}/ignore        {reason} set an unmatched email aside
GET  /api/admin/counterparties                   the bank's counterparty directory
PUT  /api/admin/counterparties/{id}              {contact_email, verified_domains, typical_reply_hours}

Admin routes: client administrator of the bank (a platform administrator reads, and also
sees mail that matched no bank).
"""
from __future__ import annotations

import email
import email.policy
import hmac
import json
import logging
import os
import re
from typing import Optional
from urllib.parse import parse_qs

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import BaseModel

from ..config import get_settings
from ..deps.auth import Actor, current_actor
from ..services import db, mailbox, outbox

log = logging.getLogger(__name__)
router = APIRouter(tags=["mail"])
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
DOMAIN_RE = re.compile(r"^[a-z0-9.-]+\.[a-z]{2,}$")


# ----------------------------------------------------------------------------- webhook
def _form(raw: bytes, content_type: str) -> dict:
    if "application/x-www-form-urlencoded" in content_type:
        return {k: v[0] for k, v in parse_qs(raw.decode("utf-8", "replace")).items()}
    if "multipart/form-data" in content_type:
        msg = email.message_from_bytes(b"Content-Type: " + content_type.encode() + b"\r\n\r\n" + raw, policy=email.policy.default)
        out: dict = {}
        for part in msg.iter_parts():
            name = part.get_param("name", header="content-disposition")
            if not name:
                continue
            if part.get_filename():
                out.setdefault("attachments", []).append({"filename": part.get_filename(), "content_type": part.get_content_type(),
                                                          "content": __import__("base64").b64encode(part.get_payload(decode=True) or b"").decode()})
            else:
                out[name] = part.get_content()
        return out
    return {}


@router.post("/api/inbound/email")
async def inbound_email(request: Request):
    s = get_settings()
    if "webhook" not in mailbox.modes():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    token = request.headers.get("x-inbound-token") or request.query_params.get("token") or ""
    if not s.inbound_webhook_secret or not hmac.compare_digest(token, s.inbound_webhook_secret):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Bad inbound token")
    raw = await request.body()
    ctype = request.headers.get("content-type", "")
    payload = None
    if "json" in ctype:
        try:
            payload = json.loads(raw or b"{}")
        except ValueError:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Body is not JSON")
    elif "form" in ctype:
        payload = _form(raw, ctype)
    m = mailbox.normalize_webhook(payload, raw, ctype)
    row = mailbox.receive(m, "webhook")
    return {"id": str(row.get("id")) if row.get("id") else None, "status": row.get("status"), "reason": row.get("reason"), "duplicate": bool(row.get("duplicate"))}


# ----------------------------------------------------------------------------- admin
def _admin(actor: Actor = Depends(current_actor)) -> Actor:
    if actor.user.platform_admin or (actor.membership and actor.membership.role == "client_admin"):
        return actor
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Client administrator or platform administrator")


def _writer(actor: Actor) -> None:
    if not (actor.membership and actor.membership.role == "client_admin"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the bank's client administrator changes email settings")


def _msg_view(r: dict) -> dict:
    return {"id": str(r["id"]), "received_at": r["received_at"].isoformat() if r.get("received_at") else None, "source": r["source"], "sender": r.get("sender"),
            "sender_name": r.get("sender_name"), "subject": r.get("subject"), "body": (r.get("body") or "")[:4000], "status": r["status"], "reason": r.get("reason"),
            "case_reference": r.get("reference"), "hop_id": r.get("hop_id"), "update_status": r.get("update_status"), "handled_by_name": r.get("handled_by_name")}


@router.get("/api/admin/mail")
def mail_status(actor: Actor = Depends(_admin)):
    cid = actor.client_id
    stats = db.one("""select count(*) filter (where delivery_status = 'delivered') as delivered, count(*) filter (where delivery_status = 'recorded') as recorded,
                             count(*) filter (where status = 'failed') as failed, max(sent_at) as last_sent
                        from counterparty_requests where client_id = %s and sent_at > now() - interval '30 days'""", (cid,)) or {}
    where = "(m.client_id = %s or m.client_id is null)" if actor.user.platform_admin else "m.client_id = %s"
    msgs = db.query(f"""select m.*, k.reference, r.hop_id, u.status as update_status, p.display_name as handled_by_name
                          from inbound_messages m left join cases k on k.id = m.case_id left join counterparty_requests r on r.id = m.request_id
                          left join counterparty_updates u on u.id = m.update_id left join profiles p on p.user_id = m.handled_by
                         where {where} order by m.received_at desc limit 50""", (cid,))
    counts = db.one(f"select count(*) filter (where status = 'ingested') as ingested, count(*) filter (where status = 'unmatched') as unmatched from inbound_messages m where {where}", (cid,)) or {}
    return {"outbound": outbox.configured(), "inbound": mailbox.configured(),
            "stats": {"delivered": stats.get("delivered") or 0, "recorded": stats.get("recorded") or 0, "failed": stats.get("failed") or 0,
                      "last_sent": stats["last_sent"].isoformat() if stats.get("last_sent") else None,
                      "ingested": counts.get("ingested") or 0, "unmatched": counts.get("unmatched") or 0},
            "messages": [_msg_view(m) for m in msgs], "can_edit": bool(actor.membership and actor.membership.role == "client_admin")}


class TestBody(BaseModel):
    to: str


@router.post("/api/admin/mail/test")
def mail_test(body: TestBody, actor: Actor = Depends(_admin)):
    _writer(actor)
    to = body.to.strip()
    if not EMAIL_RE.match(to):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Enter one email address")
    res = outbox.send_test(to)
    if res.get("message_id"):
        mailbox.TEST_SENT[res["message_id"]] = str(actor.client_id)
    return res


@router.post("/api/admin/mail/poll")
def mail_poll(actor: Actor = Depends(_admin)):
    if "imap" not in mailbox.modes():
        raise HTTPException(status.HTTP_409_CONFLICT, "IMAP is not switched on (INBOX_MODE)")
    return mailbox.imap_poll()


@router.get("/api/cron/mail-poll", include_in_schema=False)
def mail_poll_cron(authorization: str = Header(default="")):
    """For a scheduler, where the server cannot keep its own mailbox poller running (Vercel: see DEPLOY-VERCEL.md).

    Vercel Cron Jobs call this with `Authorization: Bearer <CRON_SECRET>`. Without CRON_SECRET set the route answers 404.
    """
    secret = os.environ.get("CRON_SECRET", "")
    if not secret:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    if not hmac.compare_digest(authorization, f"Bearer {secret}"):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authorised")
    if "imap" not in mailbox.modes():
        return {"skipped": "IMAP is not switched on (INBOX_MODE)"}
    return mailbox.imap_poll()


class AssignBody(BaseModel):
    case_reference: str
    hop_id: str


@router.post("/api/admin/mail/messages/{msg_id}/assign")
def assign(msg_id: str, body: AssignBody, actor: Actor = Depends(_admin)):
    _writer(actor)
    row = db.one("select * from inbound_messages where id = %s and (client_id = %s or client_id is null)", (msg_id, actor.client_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Email not found")
    if row["status"] == "ingested":
        raise HTTPException(status.HTTP_409_CONFLICT, "This email is already attached to a case")
    req = db.one("""select r.id, r.hop_id, r.case_id, k.client_id, k.reference, k.details from counterparty_requests r join cases k on k.id = r.case_id
                     where k.client_id = %s and k.reference = %s and upper(r.hop_id) = upper(%s) and r.status in ('sent', 'replied', 'closed')
                     order by r.sent_at desc nulls last limit 1""", (actor.client_id, body.case_reference.strip().upper(), body.hop_id.strip()))
    if not req:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No request was sent for that case and hop in your bank")
    out = mailbox.attach(row, req, f"assigned by {actor.user.display_name}", by_user=actor.user.id)
    return {"status": out["status"], "case_reference": req["reference"], "hop_id": req["hop_id"]}


class IgnoreBody(BaseModel):
    reason: Optional[str] = None


@router.post("/api/admin/mail/messages/{msg_id}/ignore")
def ignore(msg_id: str, body: IgnoreBody, actor: Actor = Depends(_admin)):
    _writer(actor)
    n = db.execute("""update inbound_messages set status = 'ignored', reason = %s, client_id = coalesce(client_id, %s), handled_by = %s, handled_at = now()
                      where id = %s and (client_id = %s or client_id is null) and status = 'unmatched'""",
                   ((body.reason or "Not a counterparty reply").strip()[:300], actor.client_id, actor.user.id, msg_id, actor.client_id))
    if not n:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No unmatched email with that id")
    return {"status": "ignored"}


@router.get("/api/admin/counterparties")
def counterparties(actor: Actor = Depends(_admin)):
    return {"counterparties": db.query("""select id, name, type, rail, contact_email, verified_domains, typical_reply_hours from counterparties
                                            where client_id = %s order by type, name""", (actor.client_id,))}


class CounterpartyBody(BaseModel):
    contact_email: Optional[str] = None
    verified_domains: Optional[list[str]] = None
    typical_reply_hours: Optional[float] = None


@router.put("/api/admin/counterparties/{cp_id}")
def update_counterparty(cp_id: str, body: CounterpartyBody, actor: Actor = Depends(_admin)):
    _writer(actor)
    sets, params = [], []
    if body.contact_email is not None:
        e = body.contact_email.strip()
        if e and not EMAIL_RE.match(e):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Contact email is not an email address")
        sets.append("contact_email = %s"); params.append(e or None)
    if body.verified_domains is not None:
        doms = sorted({d.strip().lower().lstrip("@") for d in body.verified_domains if d and d.strip()})
        # a domain, or one exact mailbox for a desk on a shared provider (name@gmail.com)
        bad = [d for d in doms if not (DOMAIN_RE.match(d) or ("@" in d and DOMAIN_RE.match(d.rsplit("@", 1)[1]) and d.rsplit("@", 1)[0]))]
        if bad:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Not a domain or mailbox: {', '.join(bad)}")
        sets.append("verified_domains = %s"); params.append(doms)
    if body.typical_reply_hours is not None:
        sets.append("typical_reply_hours = %s"); params.append(body.typical_reply_hours)
    if not sets:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Nothing to change")
    row = db.one(f"update counterparties set {', '.join(sets)} where id = %s and client_id = %s returning id, name, type, rail, contact_email, verified_domains, typical_reply_hours",
                 (*params, cp_id, actor.client_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Counterparty not in your directory")
    return row
