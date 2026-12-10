"""The customer thread of a case (services/customer_messages.py).

GET  /api/cases/{id}/messages                  the thread; drafts for reached milestones are created on read
POST /api/cases/{id}/messages                  {body} a new message written by a person (draft)
PUT  /api/cases/{id}/messages/{mid}            {body, subject?} edit a draft
POST /api/cases/{id}/messages/{mid}/send       send by email (tipping-off check first)
POST /api/cases/{id}/messages/read             mark the customer's replies read
GET  /api/messages/summary                     drafts, sent, failed, unread replies across the bank
GET  /api/cases/{id}/communications            every email on the case: requests to and replies from each counterparty desk, and the customer thread
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from ..deps.auth import Actor, current_membership, guard_case
from ..services import customer_messages as cm
from ..services import db
from .cases import _case_where

router = APIRouter(tags=["messages"])


def _case(case_id: str, actor: Actor) -> dict:
    where, param = _case_where(case_id)
    row = db.one(f"select id, client_id, reference, currency, details, disputed_total, recommended_refund, decided_refund from cases k where {where} and k.client_id = %s",
                 (param, actor.client_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Case not found")
    guard_case(actor, row["id"])
    return row


def _writer(actor: Actor) -> None:
    if actor.read_only or actor.membership is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Read-only access")


@router.get("/api/cases/{case_id}/messages")
def get_thread(case_id: str, actor: Actor = Depends(current_membership("fraud"))):
    return cm.thread(_case(case_id, actor))


class BodyIn(BaseModel):
    body: str
    subject: Optional[str] = None


@router.post("/api/cases/{case_id}/messages")
def new_message(case_id: str, b: BodyIn, actor: Actor = Depends(current_membership("fraud"))):
    _writer(actor)
    if not b.body.strip():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Write the message first")
    return cm.compose(_case(case_id, actor), b.body, actor)


@router.put("/api/cases/{case_id}/messages/{msg_id}")
def edit_message(case_id: str, msg_id: str, b: BodyIn, actor: Actor = Depends(current_membership("fraud"))):
    _writer(actor)
    try:
        return cm.edit(_case(case_id, actor), msg_id, b.body, b.subject, actor)
    except LookupError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(e))


@router.post("/api/cases/{case_id}/messages/{msg_id}/send")
def send_message(case_id: str, msg_id: str, actor: Actor = Depends(current_membership("fraud"))):
    _writer(actor)
    try:
        return cm.send(_case(case_id, actor), msg_id, actor)
    except LookupError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(e))
    except PermissionError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(e))
    except ValueError as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e))


@router.post("/api/cases/{case_id}/messages/read")
def mark_read(case_id: str, actor: Actor = Depends(current_membership("fraud"))):
    return {"marked": cm.mark_read(_case(case_id, actor))}


@router.get("/api/messages/summary")
def summary(actor: Actor = Depends(current_membership("fraud"))):
    return cm.summary(actor.client_id)


def _iso(v):
    return v.isoformat() if v else None


@router.get("/api/cases/{case_id}/communications")
def communications(case_id: str, actor: Actor = Depends(current_membership("fraud"))):
    """All correspondence of a case, grouped into threads: one per counterparty desk, plus the customer."""
    k = _case(case_id, actor)
    reqs = db.query("""select r.*, p.display_name as sent_by_name from counterparty_requests r left join profiles p on p.user_id = r.sent_by
                        where r.case_id = %s order by coalesce(r.sent_at, r.created_at)""", (k["id"],))
    reps = db.query("""select u.*, p.display_name as confirmed_by_name, r.counterparty_name as req_counterparty from counterparty_updates u
                        left join profiles p on p.user_id = u.confirmed_by left join counterparty_requests r on r.id = u.request_id
                        where u.case_id = %s order by u.received_at""", (k["id"],))
    threads: dict[str, dict] = {}

    def thread(name: str, kind: str) -> dict:
        return threads.setdefault(name, {"name": name, "kind": kind, "items": [], "hops": set()})

    hop_desk = {}
    for r in reqs:
        name = r.get("counterparty_name") or f"Hop {r['hop_id']}"
        hop_desk[r["hop_id"]] = name
        t = thread(name, "counterparty"); t["hops"].add(r["hop_id"])
        t["items"].append({"id": str(r["id"]), "dir": "out", "at": _iso(r.get("sent_at") or r.get("created_at")), "hop_id": r["hop_id"], "subject": r.get("subject"),
                           "body": r.get("body"), "to": r.get("to_address"), "from": r.get("sent_by_name"), "action": r.get("action"), "channel": r.get("channel"),
                           "status": r.get("status"), "delivery": {"mode": r.get("delivery_mode"), "status": r.get("delivery_status"), "error": r.get("delivery_error")},
                           "pack": bool(r.get("pack_id"))})
    for u in reps:
        name = u.get("req_counterparty") or hop_desk.get(u["hop_id"]) or (u.get("sender_name") or u.get("sender") or f"Hop {u['hop_id']}")
        t = thread(name, "counterparty"); t["hops"].add(u["hop_id"])
        parsed = u.get("parsed") or {}
        t["items"].append({"id": str(u["id"]), "dir": "in", "at": _iso(u.get("received_at")), "hop_id": u["hop_id"], "subject": u.get("subject"), "body": u.get("raw_text"),
                           "from": u.get("sender_name") or u.get("sender"), "from_address": u.get("sender"), "source": u.get("source"), "status": u.get("status"),
                           "verified": bool(u.get("sender_verified")), "outcome": parsed.get("status"), "summary": parsed.get("summary"),
                           "confirmed_by": u.get("confirmed_by_name"), "confirmed_at": _iso(u.get("confirmed_at")), "note": u.get("note")})
    cust = db.query("""select m.*, p.display_name as sent_by_name from customer_messages m left join profiles p on p.user_id = m.sent_by
                        where m.case_id = %s and (m.direction = 'in' or m.status <> 'draft') order by coalesce(m.sent_at, m.received_at, m.created_at)""", (k["id"],))
    if cust:
        name = ((k.get("details") or {}).get("customers") or {}).get("name") or "Customer"
        t = thread(name, "customer")
        for m in cust:
            t["items"].append({"id": str(m["id"]), "dir": m["direction"], "at": _iso(m.get("sent_at") or m.get("received_at") or m.get("created_at")), "subject": m.get("subject"),
                               "body": m.get("body"), "to": m.get("to_address"), "from": m.get("from_name") or m.get("from_address") if m["direction"] == "in" else m.get("sent_by_name"),
                               "status": m["status"], "delivery": {"mode": m.get("delivery_mode"), "error": m.get("delivery_error")}})
    out = []
    for t in threads.values():
        t["items"].sort(key=lambda x: x["at"] or "")
        t["hops"] = sorted(t["hops"])
        t["last_at"] = t["items"][-1]["at"] if t["items"] else None
        t["sent"] = sum(1 for x in t["items"] if x["dir"] == "out")
        t["received"] = sum(1 for x in t["items"] if x["dir"] == "in")
        t["waiting"] = sum(1 for x in t["items"] if x["dir"] == "in" and x.get("status") in ("proposed", "quarantined"))
        out.append(t)
    out.sort(key=lambda t: (t["kind"] == "customer", -(len(t["items"]))))
    return {"threads": out, "total": sum(len(t["items"]) for t in out)}
