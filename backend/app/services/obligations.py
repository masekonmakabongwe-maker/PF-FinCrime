"""Obligations and documents (F3): which documents a case needs, the drafts, the review.

sync_from_outputs   copies the Obligation Check and Document Generator outputs of a
                    case into case_obligations and documents (idempotent: a row a
                    person has touched keeps its status, body and version).
tipping_off_check   finds wording that would reveal a report to the authorities in
                    a letter that leaves the bank (customer, counterparty).
case_view           the obligations screen of one case: clocks, instruments, drafts.
centre_view         every deadline and approval of the bank in one place.
allowed             what the actor may do to one document, from their role and
                    the document's signer role.
"""
from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any

from . import calendar, db
from .stages import zone_for

log = logging.getLogger(__name__)

# ----------------------------------------------------------------------------- mappings
AUDIENCE_BY_TEMPLATE = {"DT-11": "customer", "DT-02": "authority", "DT-05": "authority", "DT-09": "internal",
                        "DT-07": "counterparty", "DT-14": "counterparty", "DT-15": "counterparty"}
OBLIGATION_STATUS_BY_OWED = {"yes": "open", "no": "not_owed", "verify": "verify"}
OBLIGATION_STATUS_BY_LIST = {"owed": "open", "not-owed": "not_owed", "not-in-force": "not_in_force", "verify-first": "verify", "done": "done"}
# Obligation Check `obligations[].status` -> owed. internal-policy-only: no statutory duty, the bank's own policy only.
LIST_STATUS_OWED = {"owed": "yes", "not-owed": "no", "verify-first": "verify", "voluntary": "verify", "not-in-force": "no", "internal-policy-only": "no"}

# Instrument name (as the agent writes it) -> the code the screens know. Order matters: the specific before the general.
INSTRUMENT_CODES: list[tuple[str, str]] = [
    (r"fic act.*s\s*29\s*\(\s*[34]\s*\)|non-disclosure", "FIC-S29-NONDISCLOSURE"),
    (r"fic act.*s(ection)?\s*29|suspicious (and unusual )?transaction report", "FIC-S29"),
    (r"cybercrimes act.*s(ection)?\s*54", "CYBER-S54"),
    (r"joint standard 2", "JS2-2024"),
    (r"\bnfo\b|ombud", "NFO"),
    (r"popia.*s(ection)?\s*71", "POPIA-S71"),
    (r"\bsaps\b|criminal complaint", "SAPS-VOL"),
    (r"\bi4c\b|\b1930\b", "I4C-1930"),
    (r"\brbi\b", "RBI-REPORT"),
]


def instrument_code(instrument: Any) -> str | None:
    """A stable code for an obligation the agent names without one: a known instrument gets the code the screens
    use (FIC-S29, CYBER-S54, ...); any other gets its name in upper case with dashes ("CUSTOMER-LIABILITY")."""
    name = str(instrument or "").strip()
    if not name:
        return None
    low = name.lower()
    for pattern, code in INSTRUMENT_CODES:
        if re.search(pattern, low):
            return code
    slug = re.sub(r"[^A-Z0-9]+", "-", name.upper()).strip("-")
    return slug[:48] or None


def _obligation_name(ob: dict) -> str | None:
    """Instrument and provision as one name: "FIC Act s29 · Suspicious and unusual transaction report"."""
    instrument, provision = (ob.get("instrument") or "").strip(), (ob.get("provision") or "").strip()
    if instrument and provision and instrument.lower() not in provision.lower():
        return f"{instrument} · {provision}"
    return provision or instrument or None
DOCUMENT_STATUS = {"ready-for-human-review": "draft", "blocked": "blocked", "approved-confirmed": "approved"}

# the platform role a signer role needs (deps.auth ROLE_RANK: case_handler 1, senior 2, client_admin 3)
SIGNER_RANK = {
    "fraud-investigator": 1, "case-handler": 1,
    "fraud-manager": 2, "aml-compliance-officer": 2, "statutory-signatory": 2, "senior-case-handler": 2, "chief-information-security-officer": 2,
    "accountable-person": 3, "client-admin": 3,
}
RANK_ROLE = {1: "case_handler", 2: "senior_case_handler", 3: "client_admin"}

# phrases that reveal a report to the authorities; the acronyms only as whole upper-case words
TIPPING_OFF_PHRASES = [
    "suspicious transaction report", "suspicious activity report", "Financial Intelligence Centre", "FIC", "section 29", "SAPS", "police",
    "criminal complaint", "law enforcement", "reported to the authorities", "National Crime Agency", "I4C", "cyber crime portal", "cybercrime portal",
]
TIPPING_OFF_ACRONYMS = ["STR", "SAR", "NCA", "FIU"]
_PHRASE_RE = [(p, re.compile(r"(?<![A-Za-z])" + re.escape(p).replace(r"\ ", r"\s+") + r"(?![A-Za-z])", re.I)) for p in TIPPING_OFF_PHRASES]
_ACRONYM_RE = [(p, re.compile(r"(?<![A-Za-z])" + p + r"(?![A-Za-z])")) for p in TIPPING_OFF_ACRONYMS]
CHECKED_AUDIENCES = ("customer", "counterparty")


# ----------------------------------------------------------------------------- small helpers
def _now() -> datetime:
    return datetime.now(timezone.utc)


def _ts(value: Any) -> datetime | None:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        v = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _iso(value: Any) -> str | None:
    v = _ts(value)
    return v.astimezone(timezone.utc).isoformat() if v else None


def _required_rank(signer_role: str | None) -> int:
    return SIGNER_RANK.get(re.sub(r"[\s_]+", "-", (signer_role or "").strip().lower()), 1)   # "statutory signatory" = "statutory-signatory"


def _actor_rank(actor: Any) -> int:
    m = getattr(actor, "membership", None)
    return m.rank if (m and m.status == "active") else 0


def _is_member(actor: Any) -> bool:
    m = getattr(actor, "membership", None)
    return bool(m and m.status == "active" and not getattr(actor, "read_only", False))


# ----------------------------------------------------------------------------- the tipping-off check
def tipping_off_check(body: str | None, audience: str | None) -> dict:
    """Wording that reveals a report to the authorities. Only letters that leave the bank are checked."""
    applies = (audience or "") in CHECKED_AUDIENCES
    text = body or ""
    matches: list[dict] = []
    if applies and text:
        for phrase, rx in _PHRASE_RE + _ACRONYM_RE:
            for m in rx.finditer(text):
                a, b = max(0, m.start() - 40), min(len(text), m.end() + 40)
                snippet = text[a:b].replace("\n", " ").strip()
                matches.append({"phrase": phrase, "snippet": ("..." if a > 0 else "") + snippet + ("..." if b < len(text) else "")})
    return {"ok": not matches, "applies": applies, "audience": audience, "matches": matches, "checked_at": _now().isoformat()}


# ----------------------------------------------------------------------------- sync from the agent outputs
def _outputs(case_id: str) -> dict[str, dict]:
    from . import pipeline                                      # local import: pipeline calls back into this module
    return pipeline.latest_outputs(case_id, ["obligation-check", "document-generator"])


def sync_from_outputs(case: dict, outputs: dict[str, dict] | None = None) -> dict:
    """Upsert case_obligations and documents from the latest succeeded outputs. Returns counts.

    Idempotent: a row that exists keeps its status, body and version; only the
    source copy and a missing deadline, reason or signer are refreshed. A
    `created` event is written once per document.
    """
    outputs = outputs if outputs is not None else _outputs(case["id"])
    oc = outputs.get("obligation-check") or {}
    dg = outputs.get("document-generator") or {}
    counts = {"obligations": 0, "documents": 0, "created": 0}
    if not oc and not dg:
        return counts

    instruments: dict[str, dict] = {}
    for inst in oc.get("instruments") or []:
        if isinstance(inst, dict) and inst.get("code"):
            instruments[inst["code"]] = dict(inst)
    for ob in oc.get("obligations") or []:
        if not isinstance(ob, dict):
            continue
        # the live agent sends no code: the instrument name identifies the row ("FIC Act s29", "Customer liability")
        code = ob.get("code") or instrument_code(ob.get("instrument"))
        if not code:
            continue
        deadline = ob.get("deadlineAt") or ob.get("deadline")
        name = _obligation_name(ob)
        inst = instruments.setdefault(code, {"code": code, "name": name, "owed": None, "deadlineAt": deadline,
                                             "reason": ob.get("reason"), "signerRole": ob.get("humanRole"), "tippingOffRisk": bool(ob.get("communicationRestriction"))})
        inst["_listStatus"] = ob.get("status")
        if not inst.get("name"):
            inst["name"] = name
        if not inst.get("deadlineAt") and deadline:
            inst["deadlineAt"] = deadline
        if not inst.get("signerRole") and ob.get("humanRole"):
            inst["signerRole"] = ob["humanRole"]
        if not inst.get("reason") and ob.get("reason"):
            inst["reason"] = ob["reason"]
        if ob.get("communicationRestriction") is True:
            inst["tippingOffRisk"] = True
        for key in ("instrument", "provision", "source", "triggerFacts", "nonTriggeringFacts", "awarenessAt", "calendarType", "status"):
            if ob.get(key) is not None:                         # kept on the row's source copy for the drawer
                inst.setdefault("agent" if key == "status" else key, ob[key])
    restriction = oc.get("communicationRestriction") or {}
    restriction_on = bool(restriction.get("tippingOff")) or restriction.get("state") in ("active", "verify-first")

    for code, inst in instruments.items():
        owed = inst.get("owed") if inst.get("owed") in ("yes", "no", "verify") else LIST_STATUS_OWED.get(inst.get("_listStatus") or "", None)
        status = OBLIGATION_STATUS_BY_OWED.get(owed or "", "verify")
        if inst.get("_listStatus") == "not-in-force":
            status = "not_in_force"
        db.execute(
            """insert into case_obligations (client_id, case_id, code, name, owed, status, deadline_at, reason, signer_role, tipping_off_risk, source)
               values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
               on conflict (case_id, code) do update set
                 source = excluded.source, name = coalesce(case_obligations.name, excluded.name), owed = coalesce(case_obligations.owed, excluded.owed),
                 deadline_at = coalesce(case_obligations.deadline_at, excluded.deadline_at), reason = coalesce(case_obligations.reason, excluded.reason),
                 signer_role = coalesce(case_obligations.signer_role, excluded.signer_role), updated_at = now()""",
            (case["client_id"], case["id"], code, inst.get("name"), owed, status, _ts(inst.get("deadlineAt")), inst.get("reason"), inst.get("signerRole"),
             bool(inst.get("tippingOffRisk")), db.jsonb({k: v for k, v in inst.items() if not k.startswith("_")})),
        )
        counts["obligations"] += 1

    for doc in dg.get("documents") or []:
        if not isinstance(doc, dict) or not doc.get("documentRef"):
            continue
        template = doc.get("template") if isinstance(doc.get("template"), dict) else {}
        template_id = template.get("id")
        inst = instruments.get(doc.get("instrumentCode") or "", {})
        audience = AUDIENCE_BY_TEMPLATE.get(template_id or "", "internal")
        status = DOCUMENT_STATUS.get(doc.get("status") or "", "draft")
        deadline = _ts(doc.get("deadlineAt")) or _ts(inst.get("deadlineAt"))
        signer = inst.get("signerRole")
        tipping = bool(inst.get("tippingOffRisk")) or (audience == "customer" and restriction_on)
        owed = inst.get("owed")
        reason = doc.get("basis") or inst.get("reason")
        block_reasons = doc.get("blockReasons") or []
        body = doc.get("bodyMarkdown") or ""
        row = db.one(
            """insert into documents (client_id, case_id, document_ref, instrument_code, template_id, template_name, title, audience, status, owed, reason,
                                      deadline_at, signer_role, tipping_off_risk, body, facts, missing_fields, bindings, block_reasons, checks, assigned_role)
               values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
               on conflict (case_id, document_ref) do update set
                 deadline_at = coalesce(documents.deadline_at, excluded.deadline_at), reason = coalesce(documents.reason, excluded.reason),
                 signer_role = coalesce(documents.signer_role, excluded.signer_role), owed = coalesce(documents.owed, excluded.owed),
                 tipping_off_risk = documents.tipping_off_risk or excluded.tipping_off_risk, updated_at = now()
               returning id, (xmax = 0) as inserted""",
            (case["client_id"], case["id"], doc["documentRef"], doc.get("instrumentCode"), template_id, template.get("name"), doc.get("title"), audience, status,
             owed, reason, deadline, signer, tipping, body, db.jsonb(doc.get("facts") or []), db.jsonb(doc.get("missingFields") or []),
             db.jsonb(doc.get("bindings") or []), db.jsonb(block_reasons), db.jsonb({"tipping_off": tipping_off_check(body, audience)}), RANK_ROLE[_required_rank(signer)]),
        )
        counts["documents"] += 1
        if row and row.get("inserted"):
            counts["created"] += 1
            db.execute("insert into document_versions (document_id, version, body, note) values (%s, 1, %s, 'generated from the case facts') on conflict do nothing",
                       (row["id"], body))
            db.execute(
                """insert into document_events (document_id, case_id, client_id, action, role, note, detail) values (%s, %s, %s, 'created', 'document-generator', %s, %s)""",
                (row["id"], case["id"], case["client_id"], f"{template_id} {doc.get('title') or ''} drafted as {doc.get('status')}".strip(),
                 db.jsonb({"template": template, "generator_status": doc.get("status"), "block_reasons": block_reasons, "missing_fields": doc.get("missingFields") or []})),
            )
        if doc.get("instrumentCode") and row:
            db.execute("update case_obligations set document_id = %s, updated_at = now() where case_id = %s and code = %s and document_id is null",
                       (row["id"], case["id"], doc["instrumentCode"]))
    return counts


# ----------------------------------------------------------------------------- permissions
def allowed(actor: Any, document: dict) -> dict:
    """What this actor may do to this document. The gate rules of the F3 brief in one place."""
    member = _is_member(actor)
    rank = _actor_rank(actor)
    need = _required_rank(document.get("signer_role"))
    required_role = RANK_ROLE[need]
    status = document.get("status")
    check = (document.get("checks") or {}).get("tipping_off") if isinstance(document.get("checks"), dict) else None
    if check is None:
        check = tipping_off_check(document.get("body"), document.get("audience"))
    needs_check = document.get("audience") == "customer" or (document.get("audience") == "counterparty" and bool(document.get("tipping_off_risk")))
    check_blocks = needs_check and not check.get("ok", True)
    signer = member and rank >= need
    editable = member and status in ("draft", "returned", "in_review")
    return {
        "edit": editable,
        "comment": member,
        "submit": member and status in ("draft", "returned"),
        "approve": signer and status == "in_review" and not check_blocks,
        "return": signer and status == "in_review",
        "reject": signer and status == "in_review",
        "send": signer and status == "approved",
        "required_role": required_role,
        "is_signer": signer,
        "check_blocks_approval": check_blocks,
    }


def _case_allowed(actor: Any) -> dict:
    member = _is_member(actor)
    rank = _actor_rank(actor)
    return {"edit": member, "comment": member, "approve": member and rank >= 2, "send": member and rank >= 2}


# ----------------------------------------------------------------------------- the provisional clocks
def _provisional_clocks(case: dict, now: datetime) -> list[dict]:
    """Statutory clocks from the reported time, before the Obligation Check has run."""
    region = case.get("region_code")
    country = calendar.country_for(region)
    reported = _ts(case.get("reported_at")) or _ts(case.get("created_at")) or now

    def clock(code: str, name: str, basis: str, deadline: datetime | None, **extra: Any) -> dict:
        lab = calendar.deadline_label(deadline, now, region) if deadline else None
        return {"code": code, "name": name, "basis": basis, "deadline_at": _iso(deadline), "label": lab["label"] if lab else extra.pop("label", "no fixed deadline"),
                "countdown": lab, "status": "pending_assessment", **extra}

    if country == "ZA":
        return [
            clock("CYBER-S54", "Cybercrimes Act s54 report", "Cybercrimes Act 19 of 2020 s54: 72 hours from awareness (section not yet in force)",
                  reported + timedelta(hours=72), in_force=False, note="Section 54 has not been brought into force; shown for awareness only"),
            clock("FIC-S29", "FIC Act s29 suspicious transaction report", "FIC Act s29: 15 business days from the determination that a report is owed",
                  None, label="starts at stage 6", note="The determination is made by the Obligation Check at stage 6; the 15 business days run from then"),
            clock("JS2-2024", "Joint Standard 2 material cyber incident notification", "Joint Standard 2 of 2024: 24 hours from classification as material",
                  reported + timedelta(hours=24), conditional="if material"),
            clock("IDR", "Customer outcome letter (internal dispute resolution)", "Internal complaint handling: written outcome within 20 business days",
                  calendar.add_business_days(reported, 20, region)),
            clock("NFO", "NFO pre-complaint pack", "National Financial Ombud Scheme Rules: 45 days before a complaint may be escalated",
                  reported + timedelta(days=45)),
        ]
    if country == "UK":
        return [
            clock("SAR-NCA", "SAR to the National Crime Agency", "POCA 2002 s330/s331: as soon as practicable after knowledge or suspicion",
                  None, label="as soon as practicable"),
            clock("APP-CRM", "APP reimbursement outcome", "APP fraud reimbursement rules / CRM Code: outcome within 15 business days",
                  calendar.add_business_days(reported, 15, region)),
            clock("COMPLAINT-15BD", "Customer complaint: payment services response", "FCA DISP 1.6: 15 business days for payment-service complaints",
                  calendar.add_business_days(reported, 15, region)),
            clock("COMPLAINT-8W", "Customer complaint: final response", "FCA DISP 1.6: final response within 8 weeks",
                  reported + timedelta(weeks=8)),
        ]
    if country == "IN":
        return [
            clock("I4C-1930", "Cybercrime portal / 1930 report", "I4C citizen financial cyber fraud reporting: within 24 hours of the fraud",
                  reported + timedelta(hours=24)),
            clock("RBI-REPORT", "RBI fraud reporting", "RBI master directions on fraud: report within 3 working days",
                  calendar.add_business_days(reported, 3, region)),
            clock("CUSTOMER-RES", "Customer resolution", "RBI customer protection circular: resolve within 90 days",
                  reported + timedelta(days=90)),
        ]
    return [clock("IDR", "Customer outcome", "Internal dispute resolution: 20 business days", calendar.add_business_days(reported, 20, region))]


# ----------------------------------------------------------------------------- views
def _obligation_row(o: dict, now: datetime, region: str | None) -> dict:
    lab = calendar.deadline_label(o.get("deadline_at"), now, region) if o.get("deadline_at") and o.get("status") in ("open", "verify") else None
    return {**{k: (_iso(v) if isinstance(v, datetime) else v) for k, v in o.items()}, "countdown": lab,
            "label": lab["label"] if lab else {"not_owed": "not owed", "not_in_force": "not in force", "done": "done", "verify": "verify first", "open": "no fixed deadline"}.get(o.get("status"), "")}


def _document_row(d: dict, actor: Any, now: datetime, region: str | None, *, with_body: bool = False) -> dict:
    out = {k: (_iso(v) if isinstance(v, datetime) else v) for k, v in d.items() if k != "body" or with_body}
    out["has_body"] = bool(d.get("body"))
    out["missing_count"] = len(d.get("missing_fields") or [])
    out["fact_count"] = len(d.get("facts") or [])
    lab = calendar.deadline_label(d.get("deadline_at"), now, region) if d.get("deadline_at") and d.get("status") not in ("sent", "rejected") else None
    out["countdown"] = lab
    out["label"] = lab["label"] if lab else ("sent" if d.get("status") == "sent" else "no fixed deadline")
    out["allowed"] = allowed(actor, d)
    return out


def case_view(case: dict, actor: Any, now: datetime | None = None) -> dict:
    now = now or _now()
    region = case.get("region_code")
    obligations = db.query("select * from case_obligations where case_id = %s order by (status = 'open') desc, deadline_at nulls last, code", (case["id"],))
    documents = db.query("select * from documents where case_id = %s order by deadline_at nulls last, document_ref", (case["id"],))
    outputs = _outputs(case["id"])
    oc = outputs.get("obligation-check") or {}
    provisional = not oc and not obligations
    if provisional:
        clocks = _provisional_clocks(case, now)
    else:
        clocks = []
        for o in obligations:
            r = _obligation_row(o, now, region)
            clocks.append({"code": o["code"], "name": o.get("name"), "basis": o.get("reason"), "deadline_at": _iso(o.get("deadline_at")), "label": r["label"],
                           "countdown": r["countdown"], "status": o.get("status"), "signer_role": o.get("signer_role"), "document_id": o.get("document_id")})
        clocks.sort(key=lambda c: (0 if c["status"] == "open" and c["deadline_at"] else 1 if c["status"] == "open" else 2 if c["status"] == "verify" else 3, c["deadline_at"] or "9"))
    restriction = oc.get("communicationRestriction") or {}
    if not restriction:                                          # no output in the runs table: read it off the owed instruments
        risky = next((o for o in obligations if o.get("tipping_off_risk") and o.get("status") in ("open", "verify")), None)
        if risky:
            restriction = {"tippingOff": True, "reason": risky.get("reason"), "basis": risky.get("name")}
    return {
        "case": {"id": case["id"], "reference": case.get("reference"), "stage": case.get("stage"), "stage_status": case.get("stage_status"),
                 "region_code": region, "tz": zone_for(region), "reported_at": _iso(case.get("reported_at")), "customer_name": case.get("customer_name")},
        "provisional": provisional,
        "clocks": clocks,
        "obligations": [_obligation_row(o, now, region) for o in obligations],
        "documents": [_document_row(d, actor, now, region) for d in documents],
        "restriction": {"tipping_off": bool(restriction.get("tippingOff")), "reason": restriction.get("reason"), "basis": restriction.get("basis")},
        "voluntary_criminal_complaint": oc.get("voluntaryCriminalComplaint"),
        "allowed": _case_allowed(actor),
        "now": now.isoformat(),
    }


def centre_view(actor: Any, now: datetime | None = None) -> dict:
    """Every document and open obligation of the bank, grouped by urgency and review state, with the audit trail."""
    now = now or _now()
    client_id = actor.client_id
    from ..deps.auth import own_cases_sql
    mine_sql, mine_args = own_cases_sql(actor)          # a case handler sees only their own cases' documents (F14)
    docs = db.query(
        """select d.id, d.case_id, d.document_ref, d.instrument_code, d.template_id, d.title, d.audience, d.status, d.deadline_at, d.signer_role, d.tipping_off_risk,
                  d.missing_fields, d.block_reasons, d.checks, d.version, d.assigned_role, d.approved_at, d.sent_at, d.sent_via, d.updated_at,
                  k.reference as case_reference, k.region_code, k.details->'customers'->>'name' as customer_name, k.stage, k.stage_status
             from documents d join cases k on k.id = d.case_id where d.client_id = %s""" + mine_sql + """ order by d.deadline_at nulls last, k.reference, d.document_ref""",
        (client_id, *mine_args),
    )
    obligations = db.query(
        """select o.*, k.reference as case_reference, k.region_code, k.details->'customers'->>'name' as customer_name
             from case_obligations o join cases k on k.id = o.case_id where o.client_id = %s and o.status in ('open','verify')""" + mine_sql + """ order by o.deadline_at nulls last, k.reference""",
        (client_id, *mine_args),
    )
    groups: dict[str, list] = {k: [] for k in ("overdue", "due_today", "due_week", "awaiting_review", "awaiting_signature", "approved_not_sent", "sent", "not_owed", "blocked")}
    week = now + timedelta(days=7)
    for d in docs:
        region = d.get("region_code")
        row = {k: (_iso(v) if isinstance(v, datetime) else v) for k, v in d.items()}
        row["kind"] = "document"
        lab = calendar.deadline_label(d.get("deadline_at"), now, region) if d.get("deadline_at") else None
        row["countdown"] = lab
        row["label"] = lab["label"] if lab else ("sent" if d["status"] == "sent" else "no fixed deadline")
        row["required_role"] = RANK_ROLE[_required_rank(d.get("signer_role"))]
        live = d["status"] not in ("sent", "rejected")
        due = _ts(d.get("deadline_at"))
        if live and due:
            if lab and lab["label"] == "due today":
                groups["due_today"].append(row)
            elif due < now:
                groups["overdue"].append(row)
            elif due <= week:
                groups["due_week"].append(row)
        if d["status"] in ("draft", "in_review", "returned"):
            groups["awaiting_review"].append(row)
        if d["status"] == "in_review":
            groups["awaiting_signature"].append(row)
        if d["status"] == "approved":
            groups["approved_not_sent"].append(row)
        if d["status"] == "sent":
            groups["sent"].append(row)
        if d["status"] == "blocked":
            groups["blocked"].append(row)
    for o in obligations:
        region = o.get("region_code")
        row = _obligation_row(o, now, region)
        row["kind"] = "obligation"
        due = _ts(o.get("deadline_at"))
        if due:
            if row["countdown"] and row["countdown"]["label"] == "due today":
                groups["due_today"].append(row)
            elif due < now:
                groups["overdue"].append(row)
            elif due <= week:
                groups["due_week"].append(row)
    not_owed = db.query(
        """select o.id, o.case_id, o.code, o.name, o.status, o.reason, k.reference as case_reference, k.details->'customers'->>'name' as customer_name
             from case_obligations o join cases k on k.id = o.case_id where o.client_id = %s and o.status in ('not_owed','not_in_force')""" + mine_sql + """ order by k.reference, o.code""",
        (client_id, *mine_args),
    )
    groups["not_owed"] = [{**r, "kind": "obligation"} for r in not_owed]
    events = db.query(
        """select e.id, e.document_id, e.case_id, e.action, e.by_name, e.role, e.note, e.detail, e.at, d.document_ref, d.title, k.reference as case_reference
             from document_events e join documents d on d.id = e.document_id join cases k on k.id = e.case_id
            where e.client_id = %s""" + mine_sql + """ order by e.at desc limit 100""",
        (client_id, *mine_args),
    )
    kpi = {k: len(v) for k, v in groups.items()}
    kpi.update(documents=len(docs), open_obligations=len([o for o in obligations if o["status"] == "open"]), verify_obligations=len([o for o in obligations if o["status"] == "verify"]))
    return {"now": now.isoformat(), "kpi": kpi, "kpis": kpi, "groups": groups,
            "events": [{k: (_iso(v) if isinstance(v, datetime) else v) for k, v in e.items()} for e in events], "allowed": _case_allowed(actor)}
