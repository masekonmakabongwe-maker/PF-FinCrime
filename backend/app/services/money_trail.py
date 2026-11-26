"""Money trail (F2): where the disputed money went and what has been secured.

`build(case_row, actor)` joins four sources into one view per hop:
  funds-trace output            hops[] and nodes[] (the trail itself)
  transaction-classification    chargeback filing deadlines per transaction
  recall-and-repatriation       requests[] with the recommended action per hop
  counterparty_requests/updates what a person sent and what came back

A hop's status is the latest confirmed update, else `requested` when a request
was sent, else `identified`. Amounts held or returned come from confirmed updates
only; the trace's own view is kept apart as `heldAtTrace`.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from . import db, recovery, trace_shape
from .stages import RUNS
from . import stages

ACTION_LABEL = {"recall": "Recall request", "hold": "Hold request", "block": "Hold request", "chargeback": "Chargeback notification", "letter": "Preservation request"}
ACTION_ASK = {
    "recall": "freeze what is still in the account at once, return it to the sending account, and confirm the amount frozen and, later, the amount returned",
    "hold": "place an immediate hold on the funds still in the account and confirm the amount held",
    "block": "block the account and place an immediate hold on the funds still in it, and confirm the amount held",
    "chargeback": "note the chargeback we are filing under the scheme rules and preserve the authorisation records",
    "letter": "preserve all records of the transaction and the account, and tell us what the account still holds",
}


def _num(v: Any) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def _dt(v: Any) -> datetime | None:
    if v is None:
        return None
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _iso(v: Any) -> str | None:
    d = _dt(v)
    return d.astimezone(timezone.utc).isoformat() if d else None


def _fmt(amount: float, ccy: str) -> str:
    return f"{ccy} {amount:,.2f}".strip()


def _window(closes_at: Any, now: datetime) -> dict:
    d = _dt(closes_at)
    if not d:
        return {"closesAt": None, "hoursLeft": None, "closing": False, "closed": False}
    hours = round((d - now).total_seconds() / 3600, 1)
    return {"closesAt": _iso(d), "hoursLeft": hours, "closing": 0 < hours <= 48, "closed": hours <= 0}


# ----------------------------------------------------------------------------- directory
def directory(client_id: str) -> list[dict]:
    return db.query("select id, name, type, rail, contact_email, verified_domains, portal_url, region_code, typical_reply_hours from counterparties where client_id = %s order by type, name", (client_id,))


def match_counterparty(hop: dict, dir_rows: list[dict]) -> dict | None:
    inst = (hop.get("institution") or hop.get("toNode") or "").strip().lower()
    if inst:
        for c in dir_rows:
            n = c["name"].lower()
            if n in inst or inst in n:
                return c
    if hop.get("toType") == "casp":
        return next((c for c in dir_rows if c["type"] == "casp"), None)
    if hop.get("toType") == "merchant" and (hop.get("recommendedAction") == "chargeback"):
        return next((c for c in dir_rows if c["type"] == "scheme"), None)
    return None


def _slim(c: dict | None) -> dict | None:
    if not c:
        return None
    return {k: c.get(k) for k in ("id", "name", "type", "contact_email", "rail", "portal_url", "typical_reply_hours")}


REPLY_FORMAT = [
    "To help us update the case at once, please answer on these lines:",
    "Status: (held, returned, moved on, declined or no funds)",
    "Amount: ",
    "Your reference: ",
]


# ----------------------------------------------------------------------------- drafts
def draft_for(hop: dict, case: dict, bank_name: str, counterparty: dict | None) -> dict:
    action = hop.get("recommendedAction") or "letter"
    ccy = hop.get("currency") or case.get("currency") or ""
    amount = _fmt(_num(hop.get("amount")), ccy)
    subject = f"{ACTION_LABEL.get(action, 'Request')} · {case['reference']} · {amount}"
    refs = ", ".join(hop.get("authRefs") or []) or "(see case reference)"
    to_name = (counterparty or {}).get("name") or hop.get("institution") or "Sir or Madam"
    body = "\n".join([
        f"To: {to_name}",
        f"From: {bank_name}, card fraud desk",
        "",
        f"Case reference: {case['reference']}",
        f"Hop: {hop.get('hopId')} ({hop.get('fromNode')} to {hop.get('toNode')})",
        f"Transaction references: {refs}",
        f"Amount: {amount}",
        f"Date and time: {_iso(hop.get('at')) or 'see references'}",
        f"Receiving account: {hop.get('accountRef') or 'not known'}",
        "",
        f"{bank_name} has identified the above payment(s) as the proceeds of card fraud reported by our customer. "
        f"We ask you to {ACTION_ASK.get(action, ACTION_ASK['letter'])}."
        + (f" {bank_name} indemnifies you against any claim arising from the return of these funds." if action == "recall" else ""),
        "",
        "Please reply to this message quoting the case reference and the hop, with the amount and the time of any action taken.",
        "",
        *REPLY_FORMAT,
        "",
        "No card data (card number, expiry, CVV, OTP or PIN) will ever be requested or sent by email by this desk; "
        "any message asking for it is not from us.",
        "",
        f"{bank_name}",
    ])
    return {"subject": subject, "body": body}


def next_step(status: str, action: str, held: float, returned: float, amount: float) -> dict:
    """What a person does next on this hop, in plain words (the recall process: request, hold, indemnity, return)."""
    if status == "identified":
        return {"key": "send", "text": "Send the request to the receiving desk."}
    if status == "requested":
        return {"key": "wait", "text": "Waiting for the desk's reply. It appears here on its own when they answer by email."}
    if status == "held" and action == "recall":
        return {"key": "wait-return", "text": "The desk has frozen the money and returns it once its own checks are done (it may ask its account holder first). "
                                              "Nothing to send: the indemnity went with the request. Wait for the reply that says it is returned, or send a reminder if it is late."}
    if status == "held":
        return {"key": "frozen", "text": "The money is frozen at this provider. It releases it only on a court or police order, or with its account holder's consent. "
                                         "Record the order reference on the case when you have it."}
    if status == "returned":
        rest = max(0.0, amount - returned)
        return {"key": "done" if rest < 0.01 else "chase", "text": "Returned in full. Nothing left to do on this hop." if rest < 0.01 else "Part returned; ask the desk about the remaining amount."}
    if status in ("moved-on", "no-funds"):
        return {"key": "onward", "text": "The money is no longer at this desk. Follow it to the next hop, or record the loss."}
    if status == "declined":
        return {"key": "escalate", "text": "The desk declined. Escalate through the interbank dispute route or record the loss."}
    return {"key": "read", "text": "The last reply did not state a clear outcome. Read it and ask the desk to confirm."}


def reminder_draft(hop: dict, case: dict, bank_name: str, counterparty: dict | None, held: float) -> dict:
    ccy = hop.get("currency") or case.get("currency") or ""
    to_name = (counterparty or {}).get("name") or hop.get("institution") or "Sir or Madam"
    amount = _fmt(held, ccy)
    body = "\n".join([
        f"To: {to_name}",
        f"From: {bank_name}, card fraud desk",
        "",
        f"Case reference: {case['reference']}",
        f"Hop: {hop.get('hopId')}",
        f"Receiving account: {hop.get('accountRef') or 'as per your reply'}",
        f"Amount you confirmed frozen: {amount}",
        "",
        f"Thank you for freezing the funds. Our recall request, with {bank_name}'s indemnity, asked for their return to our settlement account. "
        f"Please confirm when {amount} will be returned, or tell us what is holding it up.",
        "",
        "Please reply to this message quoting the case reference.",
        "",
        *REPLY_FORMAT,
        "",
        f"{bank_name}",
    ])
    return {"subject": f"Return of frozen funds · {case['reference']} · {amount}", "body": body}


# ----------------------------------------------------------------------------- the view
def _outputs(case_id: str) -> dict[str, dict]:
    rows = db.query(
        f"""select distinct on (agent_key) agent_key, output from {RUNS}
            where case_id = %s and status = 'succeeded' and output is not null
              and agent_key in ('funds-trace','transaction-classification','recall-and-repatriation','shadow-credit','recognition-check')
            order by agent_key, started_at desc""",
        (case_id,),
    )
    return {r["agent_key"]: r["output"] for r in rows if isinstance(r["output"], dict)}


def _update_view(u: dict) -> dict:
    return {
        "id": u["id"], "source": u["source"], "received_at": _iso(u["received_at"]), "sender": u["sender"], "sender_name": u["sender_name"],
        "sender_verified": bool(u["sender_verified"]), "verification": u.get("verification") or {}, "subject": u["subject"], "raw_text": u["raw_text"],
        "attachment_name": u.get("attachment_name"), "parsed": u.get("parsed") or {}, "status": u["status"],
        "confirmed_by_name": u.get("confirmed_by_name"), "confirmed_at": _iso(u.get("confirmed_at")), "note": u.get("note"), "hop_id": u["hop_id"],
    }


def _request_view(r: dict | None) -> dict | None:
    if not r:
        return None
    return {"id": r["id"], "channel": r["channel"], "subject": r["subject"], "body": r["body"], "status": r["status"], "sent_at": _iso(r.get("sent_at")),
            "sent_by_name": r.get("sent_by_name"), "counterparty_name": r.get("counterparty_name"), "counterparty_id": r.get("counterparty_id"),
            "action": r.get("action"), "thread_key": r.get("thread_key"), "to": r.get("to_address"),
            "delivery": {"mode": r.get("delivery_mode"), "status": r.get("delivery_status"), "error": r.get("delivery_error"),
                         "delivered_at": _iso(r.get("delivered_at")), "attempts": r.get("attempts") or 1}}


def build(case: dict, actor: Any) -> dict:
    """The money-trail JSON for one case (contract section 4). `case` needs id, client_id, reference, stage, stage_status, currency, disputed_total."""
    now = datetime.now(timezone.utc)
    ccy = (case.get("currency") or "").strip()
    stage = int(case.get("stage") or 0)
    m = getattr(actor, "membership", None)
    may_act = bool(m) and not getattr(actor, "read_only", False) and stage >= 3
    base = {
        "case": {"id": case["id"], "reference": case["reference"], "stage": stage, "stage_status": case.get("stage_status"), "currency": ccy},
        "available": False, "reason": None, "nodes": [], "hops": [],
        "totals": {"currency": ccy, "disputed": _num(case.get("disputed_total")), "secured": 0.0, "recoverable": 0.0, "unlikely": 0.0, "held": 0.0, "returned": 0.0},
        "alerts": [], "directory": directory(case["client_id"]), "allowed": {"request": may_act, "confirm": may_act},
    }
    outputs = _outputs(case["id"])
    # the live agent answers per payment (items, counterparties); the trail reads nodes and hops
    trace = trace_shape.normalise(outputs.get("funds-trace"), outputs.get("transaction-classification"), outputs.get("recall-and-repatriation"))
    if not trace or not isinstance(trace.get("hops"), list):
        base["reason"] = "Funds Trace has not run"
        return base
    base["available"] = True

    bank = db.one("select name from clients where id = %s", (case["client_id"],))
    bank_name = (bank or {}).get("name") or "The bank"
    dir_rows = base["directory"]

    # chargeback windows per transaction ref (transaction-classification)
    deadlines: dict[str, Any] = {}
    for it in (outputs.get("transaction-classification") or {}).get("items") or []:
        dl = (it.get("recoverability") or {}).get("filingDeadline")
        if it.get("transactionRef") and dl:
            deadlines[it["transactionRef"]] = dl
    # recommended actions per hop (recall-and-repatriation), when the stage has run
    recall_by_hop: dict[str, dict] = {}
    for rq in (outputs.get("recall-and-repatriation") or {}).get("requests") or []:
        if rq.get("hopId"):
            recall_by_hop[rq["hopId"]] = rq

    requests = db.query(
        """select r.*, p.display_name as sent_by_name from counterparty_requests r left join profiles p on p.user_id = r.sent_by
            where r.case_id = %s order by r.sent_at desc nulls last, r.created_at desc""", (case["id"],))
    updates = db.query(
        """select u.*, p.display_name as confirmed_by_name from counterparty_updates u left join profiles p on p.user_id = u.confirmed_by
            where u.case_id = %s order by u.received_at, u.created_at""", (case["id"],))
    req_by_hop: dict[str, dict] = {}
    failed_by_hop: dict[str, dict] = {}
    for r in requests:                                      # latest sent request per hop; a failure newer than it is shown too
        if r["status"] in ("sent", "replied", "closed") and r["hop_id"] not in req_by_hop:
            req_by_hop[r["hop_id"]] = r
        elif r["status"] == "failed" and r["hop_id"] not in req_by_hop and r["hop_id"] not in failed_by_hop:
            failed_by_hop[r["hop_id"]] = r
    upd_by_hop: dict[str, list[dict]] = {}
    for u in updates:
        upd_by_hop.setdefault(u["hop_id"], []).append(u)

    base["nodes"] = [{"id": n.get("id"), "label": n.get("label"), "type": n.get("type"), "institution": n.get("institution"), "accountRef": n.get("accountRef")}
                     for n in (trace.get("nodes") or [])]
    t = base["totals"]
    hops_out: list[dict] = []
    for h in trace["hops"]:
        hop_id = h.get("hopId")
        action = (recall_by_hop.get(hop_id) or {}).get("action") or h.get("recommendedAction") or "letter"
        closes = (recall_by_hop.get(hop_id) or {}).get("windowClosesAt") or h.get("windowClosesAt")
        if not closes and action == "chargeback":
            closes = next((deadlines[a] for a in (h.get("authRefs") or []) if a in deadlines), None)
        window = _window(closes, now)
        hop_updates = upd_by_hop.get(hop_id, [])
        confirmed = [u for u in hop_updates if u["status"] == "confirmed"]
        confirmed.sort(key=lambda u: (_dt(u.get("confirmed_at")) or now, _dt(u.get("received_at")) or now))
        req = req_by_hop.get(hop_id)
        amount = _num(h.get("amount"))
        returned = sum(_num((u.get("parsed") or {}).get("amountReturned")) for u in confirmed)
        held_total = sum(_num((u.get("parsed") or {}).get("amountHeld")) for u in confirmed)
        assumed = None
        if confirmed and (confirmed[-1].get("parsed") or {}).get("status") == "returned" and returned <= 0:
            # a desk that says "returned" without an amount is returning what it froze (or the whole hop when nothing was frozen)
            returned = held_total if held_total > 0 else amount
            assumed = f"The reply does not state an amount: taken as the {'frozen ' if held_total > 0 else ''}{_fmt(returned, h.get('currency') or ccy)}."
        held = max(0.0, held_total - returned)
        if confirmed:
            status, source = (confirmed[-1].get("parsed") or {}).get("status") or "unclear", "update"
        elif req:
            status, source = "requested", "request"
        else:
            status, source = "identified", "trace"
        onward = next(((u.get("parsed") or {}).get("onwardTo") for u in reversed(confirmed) if (u.get("parsed") or {}).get("onwardTo")), None)
        counterparty = None
        if req and req.get("counterparty_id"):
            counterparty = next((c for c in dir_rows if c["id"] == req["counterparty_id"]), None)
        counterparty = counterparty or match_counterparty({**h, "recommendedAction": action}, dir_rows)
        hop = {
            "hopId": hop_id, "fromNode": h.get("fromNode"), "toNode": h.get("toNode"), "toType": h.get("toType"), "amount": amount,
            "currency": h.get("currency") or ccy, "at": _iso(h.get("at")) or h.get("at"), "authRefs": h.get("authRefs") or [],
            "institution": h.get("institution"), "accountRef": h.get("accountRef"), "knownSoFar": h.get("knownSoFar"),
            "recommendedAction": action, "windowClosesAt": window["closesAt"], "window": window, "status": status, "statusSource": source,
            "amountHeld": held, "amountReturned": returned, "amountAssumed": assumed, "heldAtTrace": h.get("heldAtTrace"), "onwardTo": onward,
            "request": _request_view(req), "failed_request": _request_view(failed_by_hop.get(hop_id)), "updates": [_update_view(u) for u in hop_updates], "counterparty": _slim(counterparty),
            "sourceTable": h.get("sourceTable"), "recordId": h.get("recordId"),
        }
        hop["draft"] = draft_for({**h, "recommendedAction": action}, case, bank_name, counterparty)
        hop["next_step"] = next_step(status, action, held, returned, amount)
        if status == "held" and held > 0 and action == "recall":
            hop["draft"] = reminder_draft({**h, "recommendedAction": action}, case, bank_name, counterparty, held)
        hops_out.append(hop)

    # totals: secured, recoverable, unlikely
    held_by_node: dict[str, float] = {}
    for hop in hops_out:
        for key in (hop.get("toNode"), hop.get("institution")):
            if key:
                held_by_node[key.lower()] = held_by_node.get(key.lower(), 0.0) + hop["amountHeld"] + hop["amountReturned"]
    # money that moved on to a child hop is counted on the child, not twice
    onward_by_node: dict[str, float] = {}
    for hop in hops_out:
        if hop.get("fromNode"):
            onward_by_node[hop["fromNode"]] = onward_by_node.get(hop["fromNode"], 0.0) + float(hop["amount"] or 0)
    for hop in hops_out:
        secured = hop["amountHeld"] + hop["amountReturned"]
        t["held"] += hop["amountHeld"]; t["returned"] += hop["amountReturned"]
        rest = max(0.0, hop["amount"] - secured - onward_by_node.get(hop.get("toNode"), 0.0))
        if hop["status"] in ("identified", "requested"):
            if hop["window"]["closed"]:
                t["unlikely"] += rest
            else:
                t["recoverable"] += rest
        elif hop["status"] == "moved-on":
            onward_held = held_by_node.get((hop.get("onwardTo") or "").lower(), 0.0)
            if onward_held <= 0:
                t["unlikely"] += rest
        elif hop["status"] in ("declined", "no-funds"):
            t["unlikely"] += rest
        elif hop["status"] == "unclear" and hop["window"]["closed"]:
            t["unlikely"] += rest
    t["secured"] = t["held"] + t["returned"]
    for k in ("disputed", "secured", "recoverable", "unlikely", "held", "returned"):
        t[k] = round(t[k], 2)

    # recovery likelihood per hop (services/recovery: demo rules until learned curves exist)
    first_run = db.one(f"select min(started_at) as at from {RUNS} where case_id = %s", (case["id"],))
    first_run_at = (first_run or {}).get("at")
    rebased_from = trace.get("windowsRebasedFrom")
    for hop in hops_out:
        secured = hop["amountHeld"] + hop["amountReturned"]
        # the most this desk can hold or return: what reached it, less what it passed on to a later hop
        hop["moved_on_amount"] = round(onward_by_node.get(hop.get("toNode"), 0.0), 2) if hop.get("toNode") else 0.0
        hop["amount_at_bank"] = round(max(0.0, hop["amount"] - hop["moved_on_amount"]), 2)
        hop["amount_open"] = round(max(0.0, hop["amount"] - secured - onward_by_node.get(hop.get("toNode"), 0.0)), 2)
        hop["onwardHeld"] = hop["status"] == "moved-on" and held_by_node.get((hop.get("onwardTo") or "").lower(), 0.0) > 0
        hop["hours_since_left"] = recovery.hours_since_left(hop, now, rebased_from, first_run_at)
        hop["likelihood_now"] = recovery.likelihood(hop, hop["hours_since_left"], now)
        hop["expected_now"] = round(hop["likelihood_now"] * hop["amount_open"], 2)
        hop["curve"] = recovery.curve(hop, now)
        hop["exposure"] = recovery.exposure(case, hop, outputs)
    base["race"] = recovery.race(hops_out, now, stages.zone_for(case.get("region_code")))
    base["actions"] = recovery.next_actions(hops_out, now)
    exp = {"bank": 0.0, "customer": 0.0, "undecided": 0.0, "currency": ccy, "rule": None}
    for hop in hops_out:
        e = hop["exposure"]
        exp["bank"] += e["share_bank"]; exp["customer"] += e["share_customer"]; exp["undecided"] += e["share_undecided"]
        exp["rule"] = exp["rule"] or e["rule"]
    for k in ("bank", "customer", "undecided"):
        exp[k] = round(exp[k], 2)
    base["exposure"] = exp
    # the pack is what the next-actions list asks for: hops not yet requested whose window is still open.
    # A hop whose window closed can still be requested on its own from its drawer.
    ready = [hop for hop in hops_out if hop["status"] == "identified" and not hop.get("request") and not (hop.get("window") or {}).get("closed")]
    base["pack"] = {
        "ready": [hop["hopId"] for hop in ready],
        "drafts": [{"hopId": hop["hopId"], "counterparty_id": (hop.get("counterparty") or {}).get("id"),
                    "counterparty_name": (hop.get("counterparty") or {}).get("name") or hop.get("institution"), "channel": "email",
                    "subject": hop["draft"]["subject"], "body": hop["draft"]["body"]} for hop in ready],
    }

    # alerts
    for hop in hops_out:
        w, secured = hop["window"], hop["amountHeld"] + hop["amountReturned"]
        hid = hop["hopId"]
        if hop["status"] in ("held", "returned"):
            pass
        elif w["closed"] and secured <= 0:
            base["alerts"].append({"hopId": hid, "level": "danger", "text": f"Window closed on hop {hid} with nothing secured"})
        elif w["hoursLeft"] is not None and 0 < w["hoursLeft"] <= 12:
            base["alerts"].append({"hopId": hid, "level": "danger", "text": f"Window on hop {hid} closes in {w['hoursLeft']:g} h"})
        elif w["closing"]:
            base["alerts"].append({"hopId": hid, "level": "warn", "text": f"Window on hop {hid} closes in {w['hoursLeft']:g} h"})
        if any(u["status"] == "quarantined" for u in hop["updates"]):
            base["alerts"].append({"hopId": hid, "level": "danger", "text": f"Unverified reply on hop {hid} quarantined: review before acting"})
    base["hops"] = hops_out
    return base


def check_secured(hop: dict, updates: list[dict], candidate: dict) -> dict:
    """Would confirming `candidate` (a parsed reply) secure more than this desk can hold?

    `updates` are the hop's other confirmed replies. Returns {ok, field, stated, cap, secured_after}.
    Held and returned are the same money (a return releases a hold), so the hop's secured
    amount is the larger of total held and total returned, never their sum.
    """
    cap = float(hop.get("amount_at_bank") if hop.get("amount_at_bank") is not None else hop.get("amount") or 0)
    held = sum(_num((u.get("parsed") or {}).get("amountHeld")) for u in updates)
    returned = sum(_num((u.get("parsed") or {}).get("amountReturned")) for u in updates)
    field = "amountReturned" if candidate.get("status") == "returned" else "amountHeld"
    stated = _num(candidate.get(field))
    if field == "amountHeld":
        held += stated
    else:
        returned += stated
    after = max(held, returned)
    return {"ok": after <= cap + 0.01, "field": field, "stated": stated, "cap": round(cap, 2), "secured_after": round(after, 2),
            "already": round(max(held - (stated if field == "amountHeld" else 0), returned - (stated if field == "amountReturned" else 0)), 2)}
