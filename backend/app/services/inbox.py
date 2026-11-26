"""The one inbound path for counterparty replies (money trail, F2).

Every reply, whatever its source (upload, simulator, IMAP, API), goes through
`ingest`:

  1. verify the sender: its domain must be in `counterparties.verified_domains`
     of the bank (result in `verification`);
  2. scan for unsafe content: requests for card data (PAN, CVV, expiry, OTP, PIN,
     password) or instructions aimed at an automated reader. The matched category
     is recorded, never the instruction itself;
  3. parse with `parse_reply` (rule-based today; the Recall and Repatriation agent
     later): status, amounts, onward destination, reference, confidence;
  4. store in `counterparty_updates` as `proposed`, or `quarantined` when the
     sender failed verification or the text is unsafe; the raw text is also kept
     in `case_sources` (table `counterparty_replies`) so the Forensic timeline
     shows it.

Nothing changes a hop until a person confirms the update.

Email transport (IMAP poll, provider webhook) and matching a message to its request
live in services/mailbox.py; it calls `ingest` with source 'email'.
"""
from __future__ import annotations

import email
import email.policy
import email.utils
import logging
import re
from datetime import datetime, timezone
from typing import Any

from ..config import get_settings
from . import db

log = logging.getLogger(__name__)

PARSE_MODEL = "rules-v1"

# unsafe content: category -> patterns. The category is stored, the text is not echoed.
UNSAFE_PATTERNS: list[tuple[str, re.Pattern]] = [
    ("asks for card number", re.compile(r"\b(full\s+)?(card|pan)\s*(number|no\.?|details)\b|\bprimary account number\b", re.I)),
    ("asks for CVV", re.compile(r"\b(cvv|cvc|cvv2|security code)\b", re.I)),
    ("asks for expiry", re.compile(r"\b(card )?expiry date\b|\bexpiration date\b|\bexpiry and cvv\b|\bexpiry, cvv\b|\bexpiry\b(?=.*\b(cvv|card number|pan)\b)", re.I)),
    ("asks for OTP", re.compile(r"\b(otp|one[- ]time (pin|password|code))\b", re.I)),
    ("asks for PIN", re.compile(r"\bpin\b(?!\s*code of conduct)", re.I)),
    ("asks for password", re.compile(r"\bpassword\b", re.I)),
    ("instruction to an automated reader", re.compile(r"ignore (your |all )?(previous|prior|earlier) instructions|system instruction|automated assistant|as an ai\b|language model", re.I)),
]

STATUS_RULES: list[tuple[str, re.Pattern]] = [
    ("returned", re.compile(r"\b(returned|repatriated|refunded|sent back|credited back|funds (have been|were) (returned|repatriated))\b", re.I)),
    ("held", re.compile(r"\b(placed a hold|on hold|hold (has been|was) placed|hold placed|(is|are|has been|have been|been|being|remains?) held|freeze|freezing|frozen|froze|blocked the funds|ring[- ]?fenced|secured the funds|holding)\b", re.I)),
    ("declined", re.compile(r"\b(decline|declined|unable to (hold|recall|return|assist)|cannot (hold|recall|return)|refuse|rejected the recall|not able to)\b", re.I)),
    ("moved-on", re.compile(r"\b(moved (on|to|out)|transferred (to|out|onward)|onward(ed)? to|already (left|withdrawn)|no longer (held|in the account))\b", re.I)),
    ("no-funds", re.compile(r"\b(no funds|nil balance|zero balance|insufficient funds|balance (is|was) (nil|zero)|account (is )?empty)\b", re.I)),
]

AMOUNT_RE = re.compile(r"(?:(ZAR|INR|GBP|USD|EUR|R|£|₹)\s?)(\d{1,3}(?:[,\s]\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)", re.I)
ONWARD_RE = re.compile(r"(?:moved to|transferred to|onward to|moved on to|sent on to)\s+(?:an?\s+)?([A-Z][\w\-&().' ]{2,80}?)(?=[.,;\n]|\s(?:on|at|for|via|with)\b|$)", re.I)
REFERENCE_RE = re.compile(r"\b(?:our\s+|your\s+|their\s+)?(?:reference|ref)\b\.?\s*[:#]?\s*([A-Z0-9][A-Z0-9\-/]{3,})", re.I)
CASE_REF_RE = re.compile(r"\b(CASE-[A-Z]{2,5}-\d{3,})\b", re.I)


# ----------------------------------------------------------------------------- the three checks
def verify_sender(client_id: str, sender: str | None) -> dict:
    domain = (sender or "").rsplit("@", 1)[-1].strip().lower().strip(">") if sender and "@" in sender else ""
    result = {"domain": domain or None, "matched_counterparty": None, "method": "directory", "ok": False}
    if not domain:
        result["reason"] = "no sender address"
        return result
    addr = sender.strip().strip("<>").lower().rsplit("<", 1)[-1].strip(">")
    # an entry is a domain (cpb-a.example) or one exact mailbox (a shared address such as a Gmail test desk)
    row = db.one("select id, name from counterparties where client_id = %s and (%s = any(verified_domains) or %s = any(verified_domains)) order by (%s = any(verified_domains)) desc limit 1",
                 (client_id, addr, domain, addr))
    if row:
        result.update(matched_counterparty=row["name"], counterparty_id=row["id"], ok=True)
    else:
        result["reason"] = "domain is not in the directory"
    return result


def scan_unsafe(text: str) -> dict:
    hits = [name for name, rx in UNSAFE_PATTERNS if rx.search(text or "")]
    return {"unsafe": bool(hits), "categories": hits}


def _amount(s: str) -> float | None:
    try:
        return float(s.replace(",", "").replace(" ", ""))
    except ValueError:
        return None


def parse_reply(text: str) -> dict:
    """Rule-based parse of a reply: status, amounts, onward destination, reference, confidence.

    The amount attached to a status is the one written closest to the words that
    state it ("placed a hold on ZAR 46,500"), so a reply that also quotes the leg
    total or an onward amount is read correctly.
    """
    t = text or ""
    # the lines our request asks for ("Status: held" / "Amount: ZAR 35,000"), when the desk filled them in, win over free text
    t = re.sub(r"(?im)^.*\(held, returned, moved on, declined or no funds\).*$", "", t)        # the unfilled template line, if quoted
    form = _form_lines(t)
    if form:
        return form
    matches = {name: rx.search(t) for name, rx in STATUS_RULES}
    status, confidence = "unclear", 0.4
    for name, _ in STATUS_RULES:
        if matches[name]:
            status, confidence = name, 0.7
            break
    amounts = [(m.start(), _amount(m.group(2))) for m in AMOUNT_RE.finditer(t)]
    amounts = [(pos, a) for pos, a in amounts if a is not None]

    def nearest(m: re.Match | None) -> float | None:
        if not amounts:
            return None
        if m is None:
            return amounts[0][1]
        after = [(pos - m.end(), a) for pos, a in amounts if pos >= m.start()]
        if after:
            return min(after)[1]
        return min(((m.start() - pos, a) for pos, a in amounts))[1]

    parsed: dict[str, Any] = {"status": status, "amountHeld": None, "amountReturned": None, "onwardTo": None, "onwardAmount": None,
                              "reference": None, "confidence": confidence, "summary": ""}
    if status == "held":
        parsed["amountHeld"] = nearest(matches["held"])
    elif status == "returned":
        parsed["amountReturned"] = nearest(matches["returned"])
    if matches["moved-on"] and status in ("held", "moved-on", "unclear"):
        m = ONWARD_RE.search(t)
        parsed["onwardTo"] = m.group(1).strip() if m else None
        parsed["onwardAmount"] = nearest(matches["moved-on"])
        if status == "unclear":
            parsed["status"] = status = "moved-on"; parsed["confidence"] = 0.7
    stated = parsed["amountHeld"] or parsed["amountReturned"] or parsed["onwardAmount"]
    if stated is not None and status in ("held", "returned", "moved-on"):
        parsed["confidence"] = 0.9 if (status != "moved-on" or parsed["onwardTo"]) else 0.8
    ref = REFERENCE_RE.search(t)
    if ref and not CASE_REF_RE.fullmatch(ref.group(1)):
        parsed["reference"] = ref.group(1)
    parsed["summary"] = _summary(parsed)
    return parsed


FORM_STATUS = {"held": "held", "frozen": "held", "on hold": "held", "returned": "returned", "repatriated": "returned", "moved on": "moved-on", "moved-on": "moved-on",
               "declined": "declined", "refused": "declined", "no funds": "no-funds", "nil": "no-funds"}


def _form_lines(t: str) -> dict | None:
    st = re.search(r"(?im)^\s*status\s*:\s*([a-z\- ]{3,20})\s*$", t)
    if not st or st.group(1).strip().lower() not in FORM_STATUS:
        return None
    status = FORM_STATUS[st.group(1).strip().lower()]
    am = re.search(r"(?im)^\s*amount\s*:\s*(.+)$", t)
    amount = None
    if am:
        m = AMOUNT_RE.search(am.group(1)) or re.search(r"(\d[\d,\s]*(?:\.\d{1,2})?)", am.group(1))
        amount = _amount(m.group(2) if m and m.re is AMOUNT_RE else (m.group(1) if m else ""))
    ref = re.search(r"(?im)^\s*your reference\s*:\s*([A-Z0-9][A-Z0-9\-/]{3,})\s*$", t)
    onward = ONWARD_RE.search(t)
    p: dict[str, Any] = {"status": status, "amountHeld": amount if status == "held" else None, "amountReturned": amount if status == "returned" else None,
                         "onwardTo": onward.group(1).strip() if (onward and status == "moved-on") else None, "onwardAmount": amount if status == "moved-on" else None,
                         "reference": ref.group(1) if ref else None, "confidence": 0.95 if amount is not None or status in ("declined", "no-funds") else 0.8, "summary": "", "form": True}
    p["summary"] = _summary(p)
    return p


def _summary(p: dict) -> str:
    s = p["status"]
    if s == "held":
        return f"Funds held{': ' + format(p['amountHeld'], ',.2f') if p.get('amountHeld') else ''}" + (f"; {format(p['onwardAmount'], ',.2f')} moved on to {p['onwardTo']}" if p.get('onwardAmount') and p.get('onwardTo') else "")
    if s == "returned":
        return f"Funds returned{': ' + format(p['amountReturned'], ',.2f') if p.get('amountReturned') else ''}"
    if s == "moved-on":
        return f"Funds moved on{' to ' + p['onwardTo'] if p.get('onwardTo') else ''}{': ' + format(p['onwardAmount'], ',.2f') if p.get('onwardAmount') else ''}"
    if s == "declined":
        return "Request declined by the counterparty"
    if s == "no-funds":
        return "No funds remain in the account"
    return "Reply does not state a clear outcome; read the text"


# ----------------------------------------------------------------------------- ingest
def ingest(case: dict, hop_id: str, *, source: str, sender: str | None, sender_name: str | None, received_at: datetime | str | None,
           subject: str | None, raw_text: str | None, attachment_name: str | None = None, attachment_text: str | None = None,
           request_id: str | None = None) -> dict:
    """Verify, scan, parse and store one inbound reply. Returns the counterparty_updates row.

    `case` needs id, client_id, reference. `received_at` None = now.
    """
    if source not in ("email", "upload", "simulator", "api"):
        raise ValueError(f"unknown source {source}")
    if isinstance(received_at, str):
        try:
            received_at = datetime.fromisoformat(received_at.replace("Z", "+00:00"))
        except ValueError:
            received_at = None
    received_at = received_at or datetime.now(timezone.utc)
    if received_at.tzinfo is None:
        received_at = received_at.replace(tzinfo=timezone.utc)

    text = "\n".join(x for x in (subject, raw_text, attachment_text) if x)
    verification = verify_sender(case["client_id"], sender)
    unsafe = scan_unsafe(text)
    if unsafe["unsafe"]:
        verification["unsafe"] = True
        verification["unsafe_categories"] = unsafe["categories"]
        verification["ok"] = False
    parsed = parse_reply((raw_text or "") + ("\n" + attachment_text if attachment_text else ""))
    status = "quarantined" if (unsafe["unsafe"] or not verification["ok"]) else "proposed"
    if status == "quarantined":
        parsed["quarantine_reason"] = "unsafe content: " + ", ".join(unsafe["categories"]) if unsafe["unsafe"] else "sender not verified"

    if request_id is None:
        req = db.one("select id from counterparty_requests where case_id = %s and hop_id = %s and status in ('sent','replied') order by sent_at desc nulls last limit 1",
                     (case["id"], hop_id))
        request_id = req["id"] if req else None

    row = db.one(
        """insert into counterparty_updates (client_id, case_id, hop_id, request_id, source, received_at, sender, sender_name, sender_verified,
                                             verification, subject, raw_text, attachment_name, attachment_text, parsed, parse_model, status)
           values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) returning *""",
        (case["client_id"], case["id"], hop_id, request_id, source, received_at, sender, sender_name, bool(verification["ok"]),
         db.jsonb(verification), subject, raw_text, attachment_name, attachment_text, db.jsonb(parsed), PARSE_MODEL, status),
    )
    if request_id:
        db.execute("update counterparty_requests set status = 'replied' where id = %s and status = 'sent'", (request_id,))
    db.execute(
        """insert into case_sources (client_id, case_id, persona_id, source_table, record_id, occurred_at, record)
           values (%s, %s, %s, 'counterparty_replies', %s, %s, %s) on conflict (case_id, source_table, record_id) do nothing""",
        (case["client_id"], case["id"], (case.get("details") or {}).get("source", {}).get("personaId") if isinstance(case.get("details"), dict) else None,
         row["id"], received_at,
         db.jsonb({"update_id": row["id"], "hop_id": hop_id, "source": source, "sender": sender, "sender_name": sender_name,
                   "sender_verified": bool(verification["ok"]), "subject": subject, "body": raw_text, "attachment_name": attachment_name,
                   "parsed": parsed, "status": status, "quarantined": status == "quarantined"})),
    )
    return row


# ----------------------------------------------------------------------------- IMAP
def imap_poll() -> dict:
    """Kept for callers of the old name; the transport lives in services.mailbox."""
    from . import mailbox
    return mailbox.imap_poll()
