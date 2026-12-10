"""Obligations and documents (F3) routes.

GET  /api/cases/{id}/obligations         clocks, instruments and drafts of one case (services/obligations.case_view)
GET  /api/documents/{doc_id}             one draft with body, versions, comments, audit trail, checks
PUT  /api/documents/{doc_id}             save a new version of the body
POST /api/documents/{doc_id}/comments    add a review comment
POST /api/documents/{doc_id}/review      submit | approve | return | reject | send
GET  /api/obligations                    every deadline and approval of the bank in one place

{id} is the case uuid or its reference. Status codes: 404 unknown case or document;
403 when the actor may not act (the message names the role needed); 409 when the
document is not in a state the action applies to; 422 when a note is missing or
the tipping-off check fails (the matched phrases are returned).
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from ..deps.auth import Actor, current_membership, require, guard_case
from ..services import db, obligations
from .cases import _case_where

log = logging.getLogger(__name__)
router = APIRouter(tags=["obligations"])

TRANSITIONS = {"submit": (("draft", "returned"), "in_review", "submitted"), "approve": (("in_review",), "approved", "approved"),
               "return": (("in_review",), "returned", "returned"), "reject": (("in_review",), "rejected", "rejected"), "send": (("approved",), "sent", "sent"),
               # a blocked document waits for a human decision (e.g. lodge the SAPS complaint): decide = go ahead (back to draft), withdraw = do not proceed
               "decide": (("blocked",), "draft", "submitted"), "withdraw": (("blocked", "draft", "returned"), "rejected", "rejected")}


# ----------------------------------------------------------------------------- helpers
def _load_case(case_id: str, actor: Actor) -> dict:
    where, param = _case_where(case_id)
    row = db.one(
        f"""select k.id, k.client_id, k.reference, k.suite, k.stage, k.stage_status, k.region_code, k.reported_at, k.created_at,
                   k.details->'customers'->>'name' as customer_name
              from cases k where {where} and k.client_id = %s""",
        (param, actor.client_id),
    )
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Case not found in your client")
    require(actor, "open_suite", suite=row["suite"])
    guard_case(actor, row["id"])
    return row


def _load_document(doc_id: str, actor: Actor) -> dict:
    row = db.one(
        """select d.*, k.reference as case_reference, k.region_code, k.suite, k.stage, k.stage_status, k.details->'customers'->>'name' as customer_name,
                  s.display_name as submitted_by_name, a.display_name as approved_by_name
             from documents d join cases k on k.id = d.case_id
             left join profiles s on s.user_id = d.submitted_by left join profiles a on a.user_id = d.approved_by
            where d.id = %s and d.client_id = %s""",
        (doc_id, actor.client_id),
    )
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found in your client")
    guard_case(actor, row["case_id"])
    require(actor, "open_suite", suite=row["suite"])
    return row


def _event(doc: dict, actor: Actor, action: str, note: str | None = None, detail: dict | None = None) -> None:
    db.execute(
        """insert into document_events (document_id, case_id, client_id, action, by_user, by_name, role, note, detail) values (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        (doc["id"], doc["case_id"], doc["client_id"], action, actor.user.id, actor.user.display_name, actor.role, note or None, db.jsonb(detail or {})),
    )


def _iso(v):
    return v.isoformat() if isinstance(v, datetime) else v


def _document_payload(doc: dict, actor: Actor) -> dict:
    now = datetime.now(timezone.utc)
    out = obligations._document_row(doc, actor, now, doc.get("region_code"), with_body=True)
    out["checks"] = {**(doc.get("checks") or {}), "tipping_off": obligations.tipping_off_check(doc.get("body"), doc.get("audience"))}
    out["allowed"] = obligations.allowed(actor, {**doc, "checks": out["checks"]})
    out["versions"] = [{k: _iso(v) for k, v in r.items()} for r in db.query(
        """select v.id, v.version, v.note, v.created_at, v.edited_by, p.display_name as edited_by_name, length(v.body) as length, v.body
             from document_versions v left join profiles p on p.user_id = v.edited_by where v.document_id = %s order by v.version desc limit 20""", (doc["id"],))]
    out["comments"] = [{k: _iso(v) for k, v in r.items()} for r in db.query(
        "select id, author, author_name, body, resolved, created_at from document_comments where document_id = %s order by created_at", (doc["id"],))]
    out["events"] = [{k: _iso(v) for k, v in r.items()} for r in db.query(
        "select id, action, by_user, by_name, role, note, detail, at from document_events where document_id = %s order by at", (doc["id"],))]
    return out


# ----------------------------------------------------------------------------- routes
@router.get("/api/cases/{case_id}/obligations")
def get_case_obligations(case_id: str, actor: Actor = Depends(current_membership())):
    case = _load_case(case_id, actor)
    have = db.one("select 1 from documents where case_id = %s union select 1 from case_obligations where case_id = %s limit 1", (case["id"], case["id"]))
    if not have:
        try:
            obligations.sync_from_outputs(case)
        except Exception:  # noqa: BLE001
            log.exception("sync of obligations failed for case %s", case["reference"])
    return obligations.case_view(case, actor)


@router.get("/api/obligations")
def get_centre(actor: Actor = Depends(current_membership())):
    return obligations.centre_view(actor)


@router.get("/api/documents/{doc_id}")
def get_document(doc_id: str, actor: Actor = Depends(current_membership())):
    return _document_payload(_load_document(doc_id, actor), actor)


class BodyEdit(BaseModel):
    body: str
    note: Optional[str] = None


@router.put("/api/documents/{doc_id}")
def put_document(doc_id: str, body: BodyEdit, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """Save the body as a new version. The tipping-off check runs and is stored; it never blocks saving, only approval."""
    doc = _load_document(doc_id, actor)
    if doc["status"] not in ("draft", "returned", "in_review"):
        raise HTTPException(status.HTTP_409_CONFLICT, f"A {doc['status']} document cannot be edited")
    if not obligations.allowed(actor, doc)["edit"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Editing needs an active membership of the bank")
    text = body.body if body.body is not None else ""
    if not text.strip():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "body is required")
    check = obligations.tipping_off_check(text, doc.get("audience"))
    version = int(doc.get("version") or 1) + 1
    checks = {**(doc.get("checks") or {}), "tipping_off": check}
    db.execute("insert into document_versions (document_id, version, body, edited_by, note) values (%s, %s, %s, %s, %s)", (doc["id"], version, text, actor.user.id, (body.note or "").strip() or None))
    db.execute("update documents set body = %s, version = %s, checks = %s, updated_at = now() where id = %s", (text, version, db.jsonb(checks), doc["id"]))
    _event(doc, actor, "edited", (body.note or "").strip() or None, {"version": version, "tipping_off_ok": check["ok"], "matches": len(check["matches"])})
    return _document_payload(_load_document(doc_id, actor), actor)


class CommentBody(BaseModel):
    body: str


@router.post("/api/documents/{doc_id}/comments", status_code=status.HTTP_201_CREATED)
def post_comment(doc_id: str, body: CommentBody, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    doc = _load_document(doc_id, actor)
    text = (body.body or "").strip()
    if not text:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "body is required")
    if not obligations.allowed(actor, doc)["comment"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Commenting needs an active membership of the bank")
    row = db.one("insert into document_comments (document_id, author, author_name, body) values (%s, %s, %s, %s) returning *", (doc["id"], actor.user.id, actor.user.display_name, text))
    _event(doc, actor, "commented", text[:200], {"comment_id": row["id"]})
    return {k: _iso(v) for k, v in row.items()}


class ReviewBody(BaseModel):
    action: str
    note: Optional[str] = None


@router.post("/api/documents/{doc_id}/review")
def review_document(doc_id: str, body: ReviewBody, actor: Actor = Depends(current_membership(min_role="case_handler"))):
    """submit draft->in_review (any member); approve/return/reject in_review (signer role); send approved (signer role)."""
    doc = _load_document(doc_id, actor)
    action = (body.action or "").strip().lower()
    if action not in TRANSITIONS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "action must be submit, approve, return, reject, send, decide or withdraw")
    froms, to, event = TRANSITIONS[action]
    note = (body.note or "").strip()
    if doc["status"] not in froms:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Cannot {action} a {doc['status']} document (needs {' or '.join(froms)})")
    perms = obligations.allowed(actor, doc)
    if not perms["comment"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Review actions need an active membership of the bank")
    if action != "submit" and not perms["is_signer"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, f"{action} needs the signer role: {perms['required_role'].replace('_', ' ')} or above (document signer role {doc.get('signer_role') or 'unspecified'})")
    if action in ("return", "reject", "decide", "withdraw") and len(note) < 3:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"A note is required to {action} a document")
    if action == "approve":
        check = obligations.tipping_off_check(doc.get("body"), doc.get("audience"))
        db.execute("update documents set checks = checks || %s where id = %s", (db.jsonb({"tipping_off": check}), doc["id"]))
        if perms["check_blocks_approval"] or (doc.get("audience") == "customer" and not check["ok"]):
            _event(doc, actor, "check_failed", note or None, {"check": "tipping_off", "matches": check["matches"]})
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, {"message": "Tipping-off check failed: the letter mentions a report to the authorities",
                                                                       "matches": check["matches"]})
    if action == "submit":
        db.execute("update documents set status = %s, submitted_by = %s, updated_at = now() where id = %s", (to, actor.user.id, doc["id"]))
    elif action == "approve":
        db.execute("update documents set status = %s, approved_by = %s, approved_at = now(), updated_at = now() where id = %s", (to, actor.user.id, doc["id"]))
    elif action == "send":
        via = "customer-message" if doc.get("audience") == "customer" else "sandbox"
        db.execute("update documents set status = 'sent', sent_at = now(), sent_via = %s, updated_at = now() where id = %s", (via, doc["id"]))
        db.execute("update case_obligations set status = 'done', updated_at = now() where case_id = %s and (document_id = %s or code = %s) and status in ('open','verify')",
                   (doc["case_id"], doc["id"], doc.get("instrument_code") or ""))
    elif action == "decide":
        db.execute("update documents set status = 'draft', block_reasons = '[]'::jsonb, updated_at = now() where id = %s", (doc["id"],))
        db.execute("update case_obligations set status = 'open', updated_at = now() where case_id = %s and (document_id = %s or code = %s) and status = 'verify'",
                   (doc["case_id"], doc["id"], doc.get("instrument_code") or ""))
    elif action == "withdraw":
        db.execute("update documents set status = 'rejected', updated_at = now() where id = %s", (doc["id"],))
        db.execute("update case_obligations set status = 'not_owed', reason = coalesce(reason, '') || ' Decision: not pursued (' || %s || ').', updated_at = now() where case_id = %s and (document_id = %s or code = %s) and status = 'verify'",
                   (note, doc["case_id"], doc["id"], doc.get("instrument_code") or ""))
    else:
        db.execute("update documents set status = %s, updated_at = now() where id = %s", (to, doc["id"]))
    detail = {"from": doc["status"], "to": to, "decision": action if action in ("decide", "withdraw") else None}
    if action == "send":
        detail["via"] = "customer-message" if doc.get("audience") == "customer" else "sandbox"
    _event(doc, actor, event, note or None, detail)
    return _document_payload(_load_document(doc_id, actor), actor)
