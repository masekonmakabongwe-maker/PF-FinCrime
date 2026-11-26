"""The customer thread of a case, by email.

Outgoing messages are drafted by the system when the case reaches a milestone, from the
case's own facts; a person reads, edits and sends each one. Nothing reaches the customer
without that click, and every send passes the tipping-off check (no mention of a report
to the authorities). Incoming messages are the customer's email replies, routed here by
services.mailbox.

Milestones and the draft they create (one each, never twice):

  acknowledgement      Case Intake has run              we have your report, what is secured, what happens next
  investigating        gate 1 approved, not recognised  the payments are being investigated as fraud
  recognised           gate 1 approved, recognised      what we found (own mandate, or own device and delivery)
  provisional-credit   gate 4 approved with a refund    the amount credited while recovery continues

Address: the customer's email on file. The persona data holds masked addresses, so a real
send needs either a real address on the case or SMTP_SANDBOX_TO (every email to one
mailbox). Without SMTP_HOST a sent message is recorded, not emailed, and says so.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

from ..config import get_settings
from . import db, obligations, outbox, pipeline

log = logging.getLogger(__name__)
THREAD = "CUSTOMER"
TAG = "[Communication]"


def _money(v: Any, ccy: str) -> str:
    try:
        return f"{ccy} {float(v):,.2f}"
    except (TypeError, ValueError):
        return f"{ccy} {v}"


def _facts(case: dict) -> dict:
    d = case.get("details") or {}
    cust, c = d.get("customers") or {}, d.get("cases") or {}
    ccy = (case.get("currency") or "").strip() or "ZAR"
    items = [i for i in c.get("reported_items") or [] if i.get("disputed", True)]
    total = sum(float(i.get("amount") or 0) for i in items) or float(case.get("disputed_total") or 0)
    name = cust.get("name") or "Customer"
    email = next((p.get("masked") or p.get("address") for p in cust.get("contact_preferences") or [] if (p.get("channel") or "").lower() == "email"), None)
    actions = {x.get("action") for x in c.get("containment_at_intake") or []}
    bank = (db.one("select name from clients where id = %s", (case["client_id"],)) or {}).get("name") or "Your bank"
    card = (c.get("card_token") or "")[-4:]
    return {"first": name.split()[0], "name": name, "email": email, "ccy": ccy, "total": total, "n": len(items), "ref": case["reference"],
            "blocked": "card-block" in actions, "replaced": "replacement-card-order" in actions, "bank": bank, "card": card}


def _sign(f: dict) -> str:
    return f"\n\nKind regards\nCard fraud team, {f['bank']}\nYour reference: {f['ref']}\n\nWe will never ask for your card number, PIN, password or a one-time PIN by email or phone."


def _draft(trigger: str, case: dict, f: dict, outs: dict) -> tuple[str, str] | None:
    items = "transaction" if f["n"] == 1 else f"{f['n']} transactions"
    if trigger == "acknowledgement":
        secured = []
        if f["blocked"]:
            secured.append(f"blocked your card ending {f['card']}" if f["card"] else "blocked your card")
        if f["replaced"]:
            secured.append("ordered a replacement")
        body = (f"Dear {f['first']},\n\nThank you for reporting {items} totalling {_money(f['total'], f['ccy'])} that you do not recognise. "
                + (f"We have {' and '.join(secured)}. " if secured else "")
                + "We are now reviewing each transaction and will write to you as soon as we have an outcome. "
                  "If you remember anything else about these payments, reply to this email." + _sign(f))
        return f"We have received your report · {f['ref']}", body
    if trigger == "investigating":
        body = (f"Dear {f['first']},\n\nWe have checked the {items} you reported against your account history and they do not match your normal spending. "
                f"We are treating them as fraud and are working to recover the money. You do not need to do anything now; we will update you when that is done." + _sign(f))
        return f"Update on your report · {f['ref']}", body
    if trigger == "recognised":
        rc = outs.get("recognition-check") or {}
        why = rc.get("earlyExitReason")
        if why == "recognised-recurring-mandate":
            it = (rc.get("items") or [{}])[0]
            body = (f"Dear {f['first']},\n\nWe have looked into the payment of {_money(it.get('amount') or f['total'], f['ccy'])} that you did not recognise. "
                    f"It is a recurring payment to {it.get('merchant') or 'a merchant'}, which appears on your statement as {it.get('descriptor') or 'a shortened name'}, under a debit order you set up earlier. "
                    f"As you confirmed on the call, it is your own payment, so we have closed the fraud report. "
                    f"If you would like the debit order cancelled, reply to this email and we will arrange it." + _sign(f))
        else:
            body = (f"Dear {f['first']},\n\nWe have reviewed the {items} totalling {_money(f['total'], f['ccy'])} that you reported. "
                    f"Our records show that each payment was approved in the banking app on your registered phone, and that the goods were delivered to your registered address and signed for. "
                    f"On this evidence we cannot treat these payments as fraud at this stage. If you have information we have not seen, such as a police case number or a record of the call you described, "
                    f"reply to this email within 10 days and we will review it." + _sign(f))
        return f"The outcome of your report · {f['ref']}", body
    if trigger == "provisional-credit":
        amount = case.get("decided_refund") or case.get("recommended_refund")
        if not amount:
            return None
        body = (f"Dear {f['first']},\n\nWe have credited {_money(amount, f['ccy'])} to your account while we finish recovering the money. "
                f"This is a provisional credit: it stays in your account unless our investigation finds that the payments were made by you or with your permission, in which case we will contact you first. "
                f"You do not need to do anything." + _sign(f))
        return f"We have credited your account · {f['ref']}", body
    return None


def ensure_drafts(case: dict) -> int:
    """Create the draft for every milestone the case has reached and does not have yet. Returns how many were created."""
    outs = pipeline.latest_outputs(case["id"], ["case-intake", "recognition-check"])
    gates = {r["screen_key"] for r in db.query("select screen_key from decisions where case_id = %s and decision_type in ('approve_screen', 'override_screen')", (case["id"],))}
    reached = []
    if outs.get("case-intake"):
        reached.append("acknowledgement")
    if "gate-1-confirm-intake" in gates:
        recognised = bool((outs.get("recognition-check") or {}).get("earlyExit"))
        reached.append("recognised" if recognised else "investigating")
    if "gate-4-customer-position" in gates and (case.get("decided_refund") or 0):
        reached.append("provisional-credit")
    if not reached:
        return 0
    have = {r["trigger"] for r in db.query("select trigger from customer_messages where case_id = %s and direction = 'out'", (case["id"],))}
    f = _facts(case)
    n = 0
    for t in reached:
        if t in have:
            continue
        d = _draft(t, case, f, outs)
        if not d:
            continue
        subject, body = d
        n += db.execute("""insert into customer_messages (client_id, case_id, direction, trigger, status, subject, body, to_address)
                           values (%s, %s, 'out', %s, 'draft', %s, %s, %s) on conflict do nothing""",
                        (case["client_id"], case["id"], t, subject, body, f["email"]))
    return n


def _view(m: dict) -> dict:
    return {"id": str(m["id"]), "direction": m["direction"], "trigger": m.get("trigger"), "status": m["status"], "subject": m.get("subject"), "body": m["body"],
            "to": m.get("to_address"), "from": m.get("from_address"), "from_name": m.get("from_name"), "delivery_mode": m.get("delivery_mode"),
            "delivery_error": m.get("delivery_error"), "checks": m.get("checks") or {}, "sent_by_name": m.get("sent_by_name"),
            "sent_at": m["sent_at"].isoformat() if m.get("sent_at") else None, "received_at": m["received_at"].isoformat() if m.get("received_at") else None,
            "created_at": m["created_at"].isoformat() if m.get("created_at") else None, "read": bool(m.get("read_at")) if m["direction"] == "in" else None}


def thread(case: dict) -> dict:
    ensure_drafts(case)
    rows = db.query("""select m.*, p.display_name as sent_by_name from customer_messages m left join profiles p on p.user_id = m.sent_by
                        where m.case_id = %s order by coalesce(m.sent_at, m.received_at, m.created_at)""", (case["id"],))
    f = _facts(case)
    s = get_settings()
    out = outbox.configured()
    usable = f["email"] and "*" not in (f["email"] or "")
    if not s.smtp_host:
        route = "Email is not set up: a sent message is recorded on the case, not emailed."
    elif s.smtp_sandbox_to:
        route = f"Safety net on: every message goes to {s.smtp_sandbox_to}, not to the customer."
    elif usable:
        route = f"Sent to the customer at {f['email']}."
    else:
        route = "No usable email address on file for this customer: add one before sending."
    return {"messages": [_view(m) for m in rows], "customer": {"name": f["name"], "email": f["email"]}, "route": route,
            "outbound": out["mode"], "drafts": sum(1 for m in rows if m["status"] == "draft"), "unread": sum(1 for m in rows if m["direction"] == "in" and not m.get("read_at"))}


def _destination(f: dict) -> tuple[str | None, str | None]:
    """(address to send to, problem). With the sandbox on, the sandbox address is used whatever is on file."""
    s = get_settings()
    if s.customer_test_to:
        return s.customer_test_to, None                          # testing: every customer email goes to one real tester
    if s.smtp_host and s.smtp_sandbox_to:
        return (f["email"] or s.smtp_sandbox_to), None          # outbox redirects to the sandbox
    if not s.smtp_host:
        return (f["email"] or "customer@unknown"), None          # recorded only
    if not f["email"] or "*" in f["email"]:
        return None, "No usable email address on file for this customer"
    return f["email"], None


def send(case: dict, msg_id: str, actor: Any) -> dict:
    m = db.one("select * from customer_messages where id = %s and case_id = %s and direction = 'out'", (msg_id, case["id"]))
    if not m:
        raise LookupError("Message not found")
    if m["status"] not in ("draft", "failed"):
        raise ValueError("This message was already sent")
    if not (m["body"] or "").strip():
        raise ValueError("The message is empty")
    check = obligations.tipping_off_check(m["body"], "customer")
    if not check["ok"]:
        db.execute("update customer_messages set checks = %s where id = %s", (db.jsonb({"tipping_off": check}), m["id"]))
        raise PermissionError("Tipping-off check failed: " + "; ".join(x["phrase"] for x in check["matches"][:3]))
    f = _facts(case)
    to, problem = _destination(f)
    if problem:
        raise ValueError(problem)
    subject = m["subject"] or f"Your report · {f['ref']}"
    subject = subject if subject.startswith(TAG) else f"{TAG} {f['bank']} · {subject}"
    res = outbox.send(case["client_id"], to, subject, m["body"], f"{case['reference']}/{THREAD}")
    status = "sent" if res.get("delivered") or res.get("mode") == "recorded" else "failed"
    row = db.one("""update customer_messages set status = %s, subject = %s, to_address = %s, message_id = %s, delivery_mode = %s, delivery_error = %s,
                    checks = %s, sent_by = %s, sent_at = case when %s = 'sent' then now() else sent_at end, updated_at = now() where id = %s returning *""",
                 (status, res.get("subject") or subject, to, res.get("message_id"), res.get("mode"), res.get("error"), db.jsonb({"tipping_off": check}),
                  actor.user.id, status, m["id"]))
    return _view({**row, "sent_by_name": actor.user.display_name})


def compose(case: dict, body: str, actor: Any) -> dict:
    f = _facts(case)
    row = db.one("""insert into customer_messages (client_id, case_id, direction, trigger, status, subject, body, to_address, created_by)
                    values (%s, %s, 'out', 'manual', 'draft', %s, %s, %s, %s) returning *""",
                 (case["client_id"], case["id"], f"Your report · {f['ref']}", body.strip(), f["email"], actor.user.id))
    return _view(row)


def edit(case: dict, msg_id: str, body: str, subject: str | None, actor: Any) -> dict:
    row = db.one("""update customer_messages set body = %s, subject = coalesce(%s, subject), edited_by = %s, updated_at = now()
                    where id = %s and case_id = %s and direction = 'out' and status in ('draft', 'failed') returning *""",
                 (body, subject, actor.user.id, msg_id, case["id"]))
    if not row:
        raise LookupError("No draft with that id on this case")
    return _view(row)


def mark_read(case: dict) -> int:
    return db.execute("update customer_messages set read_at = now() where case_id = %s and direction = 'in' and read_at is null", (case["id"],))


def summary(client_id: str) -> dict:
    r = db.one("""select count(*) filter (where direction = 'out' and status = 'draft') as drafts, count(*) filter (where direction = 'out' and status = 'sent') as sent,
                         count(*) filter (where direction = 'out' and status = 'failed') as failed, count(*) filter (where direction = 'in' and read_at is null) as unread
                    from customer_messages where client_id = %s""", (client_id,)) or {}
    return {k: int(r.get(k) or 0) for k in ("drafts", "sent", "failed", "unread")}


# ----------------------------------------------------------------------------- inbound (called by services.mailbox)
def match(ids: list[str], subject: str, body: str) -> dict | None:
    """The outgoing customer message an email answers: by In-Reply-To / References, or the [CASE-…/CUSTOMER] tag."""
    if ids:
        r = db.one("""select m.id, m.case_id, k.client_id, k.reference from customer_messages m join cases k on k.id = m.case_id
                      where m.direction = 'out' and m.message_id = any(%s) order by m.sent_at desc nulls last limit 1""", (ids,))
        if r:
            return {**r, "how": "In-Reply-To matched a message sent to the customer"}
    import re
    t = re.search(r"\[(CASE-[A-Z]{2,5}-\d{3,})/CUSTOMER\]", f"{subject} {body[:4000]}", re.I)
    if t:
        r = db.one("""select m.id, m.case_id, k.client_id, k.reference from customer_messages m join cases k on k.id = m.case_id
                      where k.reference = %s and m.direction = 'out' and m.status = 'sent' order by m.sent_at desc limit 1""", (t.group(1).upper(),))
        if r:
            return {**r, "how": "subject tag matched the customer thread"}
    return None


def receive(hit: dict, m: dict, body: str) -> dict:
    return db.one("""insert into customer_messages (client_id, case_id, direction, trigger, status, subject, body, from_address, from_name, message_id, in_reply_to, received_at)
                     values (%s, %s, 'in', 'reply', 'received', %s, %s, %s, %s, %s, %s, coalesce(%s, now())) returning *""",
                  (hit["client_id"], hit["case_id"], m.get("subject"), body or "(empty)", m.get("sender"), m.get("sender_name"), m.get("message_id"), m.get("in_reply_to"), m.get("date")))
