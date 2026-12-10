"""Intelligence layer (F4) routes. Everything is scoped to the caller's bank.

GET  /api/intel/parties?type=&min_cases=        ranked parties (cases, victims, value, velocity, score, alert)
GET  /api/intel/clusters/{type}/{key}           one cluster: linked cases with evidence, shared parties, removed links, tag/assignee, briefing
GET  /api/intel/syndicates                      the page in one call: syndicates (parties that keep appearing together) with cases, evidence, briefing
GET  /api/intel/alerts                          parties over the bank's thresholds
GET  /api/intel/patterns                        emerging patterns (modus, last 14 days vs before, suggested rule)
GET  /api/intel/assignees                       fraud members a cluster can be assigned to
POST /api/intel/links/remove                    {party_type, party_key, case_reference, reason}   senior and above
POST /api/intel/links/restore                   {party_type, party_key, case_reference}           senior and above
POST /api/intel/clusters/{type}/{key}           {tag?, assigned_to?, status?, note?}               tag/note any member; assign/status senior and above
POST /api/intel/clusters/{type}/{key}/refer     Intelligence note document on the newest linked case, routed to the senior (F3)
POST /api/intel/chat                            {question, party_type?, party_key?, case_reference?} the Intelligence Copilot (mock: rules)
POST /api/intel/extract                         re-extract every case of the bank (client admin, platform admin)
GET  /api/cases/{id}/links                      the "linked to N cases" flag for a case
"""
from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from ..deps.auth import Actor, current_membership, require, guard_case
from ..services import db, intel
from .cases import _case_where

log = logging.getLogger(__name__)
router = APIRouter(tags=["intel"])
TYPES = ("account", "merchant", "device", "ip", "phone", "wallet")


def _case(ref: str, actor: Actor) -> dict:
    where, param = _case_where(ref)
    row = db.one(f"select id, client_id, reference, status, stage, disputed_total, currency, details from cases k where {where} and k.client_id = %s", (param, actor.client_id))
    if not row:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Case not found")
    guard_case(actor, row["id"])
    return row


def _type(t: str) -> str:
    if t not in TYPES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"party type must be one of {', '.join(TYPES)}")
    return t


def _writer(actor: Actor) -> None:
    """Security fix F16: a platform administrator browsing a bank is read-only here too."""
    if actor.read_only or actor.membership is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Read-only access: you cannot change this bank's data")


def _senior(actor: Actor) -> None:
    if not (actor.membership and actor.membership.rank >= 2):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Senior case handler or above")


@router.get("/api/intel/parties")
def parties(type: Optional[str] = None, min_cases: int = 2, actor: Actor = Depends(current_membership("fraud"))):
    require(actor, "open_suite", suite="fraud")
    return intel.ranked_parties(actor.client_id, min_cases=max(1, min_cases), party_type=_type(type) if type else None)


@router.get("/api/intel/syndicates")
def get_syndicates(actor: Actor = Depends(current_membership("fraud"))):
    """Everything the Intelligence page shows, in one call: syndicate cards with their detail, signals, patterns."""
    return intel.syndicates(actor.client_id)


@router.get("/api/intel/alerts")
def alerts(actor: Actor = Depends(current_membership("fraud"))):
    return {"alerts": intel.alerts(actor.client_id)}


@router.get("/api/intel/patterns")
def patterns(actor: Actor = Depends(current_membership("fraud"))):
    return {"patterns": intel.patterns(actor.client_id)}


@router.get("/api/intel/assignees")
def assignees(actor: Actor = Depends(current_membership("fraud"))):
    return {"users": db.query("""select p.user_id as id, p.display_name as name, m.role from memberships m join profiles p on p.user_id = m.user_id
                                  where m.client_id = %s and m.status = 'active' and 'fraud' = any(m.suites) order by m.role desc, p.display_name""", (actor.client_id,))}


@router.get("/api/intel/clusters/{ptype}/{key}")
def get_cluster(ptype: str, key: str, actor: Actor = Depends(current_membership("fraud"))):
    c = intel.cluster(actor.client_id, _type(ptype), key)
    if not c:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such party in this bank")
    return c


class LinkBody(BaseModel):
    party_type: str
    party_key: str
    case_reference: str
    reason: Optional[str] = None


@router.post("/api/intel/links/remove")
def remove_link(body: LinkBody, actor: Actor = Depends(current_membership("fraud"))):
    _writer(actor)
    _senior(actor)
    if not (body.reason or "").strip():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "A reason is required to remove a link")
    k = _case(body.case_reference, actor)
    intel.remove_link(actor.client_id, _type(body.party_type), body.party_key, k["id"], body.reason.strip(), actor.user.id)
    return intel.cluster(actor.client_id, body.party_type, body.party_key) or {"party": None, "cases": []}


@router.post("/api/intel/links/restore")
def restore_link(body: LinkBody, actor: Actor = Depends(current_membership("fraud"))):
    _writer(actor)
    _senior(actor)
    k = _case(body.case_reference, actor)
    intel.restore_link(actor.client_id, _type(body.party_type), body.party_key, k["id"], actor.user.id)
    return intel.cluster(actor.client_id, body.party_type, body.party_key)


class ClusterBody(BaseModel):
    tag: Optional[str] = None
    assigned_to: Optional[str] = None
    status: Optional[str] = None
    note: Optional[str] = None


@router.post("/api/intel/clusters/{ptype}/{key}")
def update_cluster(ptype: str, key: str, body: ClusterBody, actor: Actor = Depends(current_membership("fraud"))):
    _writer(actor)
    fields = {k: v for k, v in body.model_dump().items() if v is not None}
    if not fields:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Nothing to change")
    if "assigned_to" in fields or "status" in fields:
        _senior(actor)
    if "status" in fields and fields["status"] not in ("open", "watching", "referred", "closed"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "status must be open, watching, referred or closed")
    if fields.get("assigned_to") == "":
        fields["assigned_to"] = None
    intel.update_cluster(actor.client_id, _type(ptype), key, actor.user.id, **fields)
    return intel.cluster(actor.client_id, ptype, key)


@router.post("/api/intel/clusters/{ptype}/{key}/refer")
def refer(ptype: str, key: str, actor: Actor = Depends(current_membership("fraud"))):
    _writer(actor)
    try:
        return intel.refer(actor.client_id, _type(ptype), key, actor.user.id, actor.role or "case_handler")
    except ValueError as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e))


class ChatBody(BaseModel):
    question: str
    party_type: Optional[str] = None
    party_key: Optional[str] = None
    case_reference: Optional[str] = None


@router.post("/api/intel/chat")
def chat(body: ChatBody, actor: Actor = Depends(current_membership("fraud"))):
    case = _case(body.case_reference, actor) if body.case_reference else None
    out = intel.answer(actor.client_id, body.question, party_type=_type(body.party_type) if body.party_type else None, party_key=body.party_key, case=case)
    intel.record(actor.client_id, "chat", ptype=body.party_type, key=intel.norm(body.party_key) if body.party_key else None, case_id=case["id"] if case else None,
                 by_user=actor.user.id, detail={"question": body.question[:500], "answer": out["answer"][:2000], "mode": out["mode"]})
    return out


@router.post("/api/intel/extract")
def extract(actor: Actor = Depends(current_membership("fraud"))):
    if not (actor.user.platform_admin or (actor.membership and actor.membership.role == "client_admin")):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Client administrator or platform administrator")
    return {"parties": intel.extract_all(actor.client_id)}


@router.get("/api/cases/{case_id}/links")
def links(case_id: str, actor: Actor = Depends(current_membership("fraud"))):
    k = _case(case_id, actor)
    intel.ensure_extracted(k)
    return intel.case_links(k)
