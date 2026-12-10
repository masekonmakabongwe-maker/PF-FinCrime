"""Money trail (F2) routes under /api/cases/{id}/money-trail.

GET                              the trail (services/money_trail.build)
POST hops/{hop}/request          a person sends the request to the counterparty
POST pack                        a person approves and sends every ready request at once (gate 5)
POST hops/{hop}/upload          a pasted or uploaded reply, through inbox.ingest
POST hops/{hop}/simulate         the demo desk answers with the next canned reply
POST updates/{uid}/confirm       the human confirms the parsed status
POST updates/{uid}/reject        or rejects it

{id} is the case uuid or its reference. Status codes: 404 unknown case, hop or
update; 422 when Funds Trace has not run or a required field is missing; 403 when
the actor may not act; 409 when a request was already sent for the hop.
"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from ..config import BACKEND_DIR
from ..deps.auth import Actor, current_membership, require, guard_case
from ..services import db, inbox, mailbox, money_trail, outbox
from .cases import _case_where

router = APIRouter(prefix="/api/cases/{case_id}/money-trail", tags=["money-trail"])

MOCK_DIR = BACKEND_DIR.parent / "db" / "mock"


def _delivery_cols(delivery: dict, channel: str) -> tuple:
    """(status, message_id, delivery_mode, delivery_status, delivery_error, subject) for a request row."""
    if channel != "email":
        return ("sent", None, channel, "recorded", None)
    if delivery.get("delivered"):
        return ("sent", delivery.get("message_id"), "smtp", "delivered", None)
    if delivery.get("mode") == "recorded":
        return ("sent", delivery.get("message_id"), "recorded", "recorded", None)
    return ("failed", delivery.get("message_id"), "smtp", "failed", delivery.get("error"))


# ----------------------------------------------------------------------------- helpers
def _load_case(case_id: str, actor: Actor) -> dict:
    where, param = _case_where(case_id)
    row = db.one(
        f"""select k.id, k.client_id, k.reference, k.suite, k.stage, k.stage_status, k.currency, k.disputed_total, k.details, k.region_code, k.reported_at
              from cases k where {where} and k.client_id = %s""",
        (param, actor.client_id),
    )
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Case not found in your client")
    require(actor, "open_suite", suite=row["suite"])
    guard_case(actor, row["id"])
    row["currency"] = (row.get("currency") or "").strip()
    return row


def _trail_and_hop(case: dict, actor: Actor, hop_id: str) -> tuple[dict, dict]:
    trail = money_trail.build(case, actor)
    if not trail["available"]:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, trail["reason"] or "Money trail not available")
    hop = next((h for h in trail["hops"] if h["hopId"] == hop_id), None)
    if not hop:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Hop {hop_id} is not in the Funds Trace of this case")
    return trail, hop


def _must_act(trail: dict, key: str) -> None:
    if not trail["allowed"].get(key):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Money-trail actions need an active membership and a case at stage 3 or later")


def _update_row(update_id: str, case_id: str) -> dict:
    row = db.one(
        """select u.*, p.display_name as confirmed_by_name from counterparty_updates u left join profiles p on p.user_id = u.confirmed_by
            where u.id = %s and u.case_id = %s""", (update_id, case_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Update not found on this case")
    return row


def _sandbox_mailbox(client_id: str) -> str | None:
    row = db.one("select settings->'smtp'->>'sandbox_mailbox' as mailbox from clients where id = %s", (client_id,))
    return (row or {}).get("mailbox")


# ----------------------------------------------------------------------------- routes
@router.get("")
def get_money_trail(case_id: str, actor: Actor = Depends(current_membership())):
    case = _load_case(case_id, actor)
    # the screen polls this while a request waits for its reply: the mailbox is read here too
    # (at most once per INBOX_POLL_SECONDS), as nothing runs between requests on Vercel
    mailbox.poll_if_due()
    return money_trail.build(case, actor)


class RequestBody(BaseModel):
    channel: str = "email"             # email | portal | api | manual
    subject: Optional[str] = None
    body: Optional[str] = None
    counterparty_id: Optional[str] = None
    to: Optional[str] = None           # recipient address; defaults to the counterparty desk, else the sandbox mailbox
    force: bool = False


@router.post("/hops/{hop_id}/request")
def send_request(case_id: str, hop_id: str, body: RequestBody, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """Store the request as sent and deliver it (SMTP when configured, else the sandbox). 409 if one was already sent unless force."""
    case = _load_case(case_id, actor)
    trail, hop = _trail_and_hop(case, actor, hop_id)
    _must_act(trail, "request")
    if body.channel not in ("email", "portal", "api", "manual"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "channel must be email, portal, api or manual")
    if hop.get("request") and hop["request"]["status"] in ("sent", "replied") and not body.force:
        raise HTTPException(status.HTTP_409_CONFLICT, f"A request was already sent for hop {hop_id} on {hop['request']['sent_at']}; send force=true to send another")
    counterparty = None
    if body.counterparty_id:
        counterparty = db.one("select id, name, type, contact_email, rail, portal_url from counterparties where id = %s and client_id = %s", (body.counterparty_id, actor.client_id))
        if not counterparty:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Counterparty not in your directory")
    counterparty = counterparty or hop.get("counterparty")
    subject = (body.subject or "").strip() or hop["draft"]["subject"]
    text = (body.body or "").strip() or hop["draft"]["body"]
    to = (body.to or "").strip() or (counterparty or {}).get("contact_email") or _sandbox_mailbox(actor.client_id) or "sandbox@localhost"
    if "@" not in to:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Recipient must be an email address")
    thread_key = f"{case['reference']}/{hop_id}"
    delivery = outbox.send(actor.client_id, to, subject, text, thread_key) if body.channel == "email" else {"delivered": False, "mode": body.channel, "to": to}
    st, mid, mode, dstat, derr = _delivery_cols(delivery, body.channel)
    attempts = 1 + (db.one("select count(*) as n from counterparty_requests where case_id = %s and hop_id = %s and status = 'failed'", (case["id"], hop_id)) or {"n": 0})["n"]
    row = db.one(
        """insert into counterparty_requests (client_id, case_id, hop_id, counterparty_id, counterparty_name, action, channel, subject, body, status, thread_key, sent_by, sent_at, to_address,
                                              message_id, delivery_mode, delivery_status, delivery_error, delivered_at, attempts)
           values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now(), %s, %s, %s, %s, %s, case when %s = 'delivered' then now() end, %s) returning *""",
        (actor.client_id, case["id"], hop_id, (counterparty or {}).get("id"), (counterparty or {}).get("name") or hop.get("institution"),
         hop.get("recommendedAction"), body.channel, delivery.get("subject") or subject, text, st, thread_key, actor.user.id, to, mid, mode, dstat, derr, dstat, attempts),
    )
    row["sent_by_name"] = actor.user.display_name
    row["delivery"] = {**delivery, "to": to}
    return row


class PackBody(BaseModel):
    rationale: str
    hops: Optional[list[str]] = None   # subset of pack.ready; default all
    channel: str = "email"


@router.post("/pack")
def send_pack(case_id: str, body: PackBody, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """Send every ready request (hops identified, nothing sent yet) as one pack with one human approval.

    Each request row carries the shared pack_id and the rationale; one `decisions` row
    (approve_screen, gate-5-send-recovery-actions) records who approved what left the
    bank. The stage does not move. 409 when nothing is ready.
    """
    case = _load_case(case_id, actor)
    trail = money_trail.build(case, actor)
    if not trail["available"]:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, trail["reason"] or "Money trail not available")
    _must_act(trail, "request")
    rationale = (body.rationale or "").strip()
    if len(rationale) < 5:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "rationale is required (at least 5 characters)")
    if body.channel not in ("email", "portal", "api", "manual"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "channel must be email, portal, api or manual")
    ready = list(trail["pack"]["ready"])
    hops_by_id = {h["hopId"]: h for h in trail["hops"]}
    wanted = [h.strip() for h in (body.hops or ready) if h and h.strip()]
    skipped = []
    chosen = []
    for hid in dict.fromkeys(wanted):
        if hid not in hops_by_id:
            skipped.append({"hopId": hid, "reason": "not in the Funds Trace of this case"})
        elif hid not in ready:
            h = hops_by_id[hid]
            skipped.append({"hopId": hid, "reason": f"not ready: status {h['status']}" + (f", request sent {h['request']['sent_at']}" if h.get("request") else "")})
        else:
            chosen.append(hid)
    if not chosen:
        raise HTTPException(status.HTTP_409_CONFLICT, "Nothing is ready to send: every hop already has a request or a confirmed reply")
    pack_id = str(uuid.uuid4())
    sandbox = _sandbox_mailbox(actor.client_id) or "sandbox@localhost"
    sent = []
    for hid in chosen:
        hop = hops_by_id[hid]
        counterparty = hop.get("counterparty") or {}
        to = counterparty.get("contact_email") or sandbox
        thread_key = f"{case['reference']}/{hid}"
        subject, text = hop["draft"]["subject"], hop["draft"]["body"]
        delivery = outbox.send(actor.client_id, to, subject, text, thread_key) if body.channel == "email" else {"delivered": False, "mode": body.channel, "to": to}
        st, mid, mode, dstat, derr = _delivery_cols(delivery, body.channel)
        row = db.one(
            """insert into counterparty_requests (client_id, case_id, hop_id, counterparty_id, counterparty_name, action, channel, subject, body, status, thread_key,
                                                  sent_by, sent_at, pack_id, pack_rationale, to_address, message_id, delivery_mode, delivery_status, delivery_error, delivered_at)
               values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now(), %s, %s, %s, %s, %s, %s, %s, case when %s = 'delivered' then now() end) returning *""",
            (actor.client_id, case["id"], hid, counterparty.get("id"), counterparty.get("name") or hop.get("institution"), hop.get("recommendedAction"),
             body.channel, delivery.get("subject") or subject, text, st, thread_key, actor.user.id, pack_id, rationale, to, mid, mode, dstat, derr, dstat),
        )
        row["sent_by_name"] = actor.user.display_name
        row["delivery"] = {**delivery, "to": to}
        sent.append(row)
    decision = db.one(
        """insert into decisions (client_id, case_id, screen_key, decision_type, decided, rationale, decided_by, decided_role)
           values (%s, %s, 'gate-5-send-recovery-actions', 'approve_screen', %s, %s, %s, %s) returning id""",
        (case["client_id"], case["id"], db.jsonb({"action": "dispatch_pack", "pack_id": pack_id, "hops": chosen, "channel": body.channel}), rationale, actor.user.id, actor.role),
    )
    return {"pack_id": pack_id, "decision_id": (decision or {}).get("id"), "sent": sent, "skipped": skipped}


class UploadBody(BaseModel):
    sender: str
    received_at: Optional[str] = None
    subject: Optional[str] = None
    text: str
    sender_name: Optional[str] = None
    attachment_name: Optional[str] = None
    attachment_text: Optional[str] = None


@router.post("/hops/{hop_id}/upload")
def upload_reply(case_id: str, hop_id: str, body: UploadBody, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """A reply pasted or uploaded by a person goes through the same inbound path as email."""
    case = _load_case(case_id, actor)
    trail, _ = _trail_and_hop(case, actor, hop_id)
    _must_act(trail, "confirm")
    if not body.text.strip():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "text is required")
    received = None
    if body.received_at:
        try:
            received = datetime.fromisoformat(body.received_at.replace("Z", "+00:00"))
        except ValueError:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "received_at must be an ISO 8601 timestamp")
    row = inbox.ingest(case, hop_id, source="upload", sender=body.sender, sender_name=body.sender_name, received_at=received, subject=body.subject,
                       raw_text=body.text, attachment_name=body.attachment_name, attachment_text=body.attachment_text)
    return row


def _canned_replies(case: dict) -> list[dict]:
    """The desk simulator's script: db/mock/<persona>_counterparty_replies.json, else the bundle's own replies."""
    details = case.get("details") if isinstance(case.get("details"), dict) else {}
    persona = (details.get("source") or {}).get("personaId")
    path = MOCK_DIR / f"{persona}_counterparty_replies.json" if persona else None
    if path and path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except (OSError, ValueError):
            return []
    out = []
    for r in details.get("counterparty_replies") or []:            # bundle rows, no hop: usable on any hop
        out.append({"hopId": None, "sender": r.get("sender_address"), "senderName": r.get("claimed_sender"), "subject": r.get("subject"),
                    "body": r.get("body"), "attachment": None, "received_at": r.get("received_at")})
    return out


@router.post("/hops/{hop_id}/simulate")
def simulate_reply(case_id: str, hop_id: str, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """Demo desk: the next canned reply for the hop, ingested like any other. 404 when none is left."""
    case = _load_case(case_id, actor)
    trail, _ = _trail_and_hop(case, actor, hop_id)
    _must_act(trail, "confirm")
    canned = [c for c in _canned_replies(case) if c.get("hopId") in (hop_id, None)]
    if not canned:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"No canned replies for hop {hop_id}")
    used = {(u["subject"] or "", (u["sender"] or "").lower()) for u in db.query(
        "select subject, sender from counterparty_updates where case_id = %s and hop_id = %s and source = 'simulator'", (case["id"], hop_id))}
    remaining = [c for c in canned if (c.get("subject") or "", (c.get("sender") or "").lower()) not in used]
    if not remaining:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"No canned replies left for hop {hop_id}")
    nxt = remaining[0]
    att = nxt.get("attachment") or {}
    row = inbox.ingest(case, hop_id, source="simulator", sender=nxt.get("sender"), sender_name=nxt.get("senderName"), received_at=datetime.now(timezone.utc),
                       subject=nxt.get("subject"), raw_text=nxt.get("body"), attachment_name=att.get("name") if isinstance(att, dict) else None,
                       attachment_text=att.get("text") if isinstance(att, dict) else None)
    return {"update": row, "remaining": len(remaining) - 1}


class NoteBody(BaseModel):
    note: Optional[str] = None
    amount: Optional[float] = None     # the corrected amount held or returned, when the reply states more than the desk can hold


def _amt(v) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def _over_msg(hop: dict, chk: dict) -> str:
    ccy = hop.get("currency") or ""
    what = "returned" if chk["field"] == "amountReturned" else "held"
    moved = f", because {ccy} {hop['moved_on_amount']:,.2f} had already moved on" if hop.get("moved_on_amount") else ""
    already = f" {ccy} {chk['already']:,.2f} is already secured here." if chk.get("already") else ""
    return (f"This would make {ccy} {chk['secured_after']:,.2f} {what} at {hop.get('institution') or 'this desk'}, but at most {ccy} {chk['cap']:,.2f} "
            f"was still there{moved}.{already} Correct the amount or reject the reply.")


@router.post("/updates/{update_id}/confirm")
def confirm_update(case_id: str, update_id: str, body: NoteBody, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """Confirm the parsed status; this is what changes the hop. A quarantined update needs a note and records who overrode."""
    case = _load_case(case_id, actor)
    trail = money_trail.build(case, actor)
    _must_act(trail, "confirm")
    row = _update_row(update_id, case["id"])
    if row["status"] == "confirmed":
        return row
    note = (body.note or "").strip()
    verification = dict(row.get("verification") or {})
    if row["status"] == "quarantined":
        if not note:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Confirming a quarantined update needs a note saying why it is trusted")
        verification["override_by"] = actor.user.display_name
        verification["override_at"] = datetime.now(timezone.utc).isoformat()
    # the amount cannot be more than is still at this desk (what reached it, less what it passed on)
    parsed = dict(row.get("parsed") or {})
    hop = next((h for h in trail.get("hops") or [] if h["hopId"] == row["hop_id"]), None)
    if hop and parsed.get("status") in ("held", "returned"):
        others = [x for x in hop.get("updates") or [] if x.get("status") == "confirmed" and str(x["id"]) != str(update_id)]
        field = "amountReturned" if parsed.get("status") == "returned" else "amountHeld"
        if body.amount is not None:
            if body.amount <= 0:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The corrected amount must be more than zero")
            fixed = money_trail.check_secured(hop, others, {**parsed, field: body.amount})
            if not fixed["ok"]:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, _over_msg(hop, fixed))
            if abs(_amt(parsed.get(field)) - body.amount) > 0.005:
                parsed["amountAsWritten"] = parsed.get(field)
                parsed[field] = body.amount
                ccy = hop.get("currency") or ""
                note = (note + " · " if note else "") + f"Amount corrected from {ccy} {_amt(parsed['amountAsWritten']):,.2f} to {ccy} {body.amount:,.2f} (at most {ccy} {hop['amount_at_bank']:,.2f} was still at this desk)"
                db.execute("update counterparty_updates set parsed = %s where id = %s", (db.jsonb(parsed), update_id))
        else:
            chk = money_trail.check_secured(hop, others, parsed)
            if not chk["ok"]:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, _over_msg(hop, chk))
    db.execute("update counterparty_updates set status = 'confirmed', confirmed_by = %s, confirmed_at = now(), note = %s, verification = %s where id = %s",
               (actor.user.id, note or None, db.jsonb(verification), update_id))
    db.execute("update case_sources set record = record || %s where case_id = %s and source_table = 'counterparty_replies' and record_id = %s",
               (db.jsonb({"status": "confirmed", "confirmed_by": actor.user.display_name}), case["id"], update_id))
    return _update_row(update_id, case["id"])


@router.post("/updates/{update_id}/reject")
def reject_update(case_id: str, update_id: str, body: NoteBody, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    case = _load_case(case_id, actor)
    trail = money_trail.build(case, actor)
    _must_act(trail, "confirm")
    row = _update_row(update_id, case["id"])
    if row["status"] == "rejected":
        return row
    db.execute("update counterparty_updates set status = 'rejected', confirmed_by = %s, confirmed_at = now(), note = %s where id = %s",
               (actor.user.id, (body.note or "").strip() or None, update_id))
    db.execute("update case_sources set record = record || %s where case_id = %s and source_table = 'counterparty_replies' and record_id = %s",
               (db.jsonb({"status": "rejected", "rejected_by": actor.user.display_name}), case["id"], update_id))
    return _update_row(update_id, case["id"])
