"""Inbound email for the money trail: from the mailbox to the right case and hop.

Two transports, one path:

  IMAP     a background task (INBOX_MODE contains imap) polls INBOX_IMAP_* every
           INBOX_POLL_SECONDS for recent mail (by Message-ID, read or not);
           on Vercel the money trail screen triggers it (poll_if_due).
  webhook  the provider (Resend, Postmark, Mailgun, SendGrid, SES via SNS, or anything
           that can POST) sends each received email to POST /api/inbound/email with the
           header X-Inbound-Token. `normalize_webhook` accepts their JSON shapes and
           raw MIME.

Every message is stored once in inbound_messages (unique Message-ID), then matched:

  1. In-Reply-To / References quote the Message-ID of a request we sent   (how mail clients reply)
  2. the subject carries our tag [CASE-PQR-51890/H-A]                      (survives forwarding)
  3. the subject or body names a case reference that has exactly one open request,
     or names the hop as well                                              (a desk that wrote a new mail)

A match goes through inbox.ingest (sender verification, unsafe-content scan, parse,
counterparty_updates as proposed or quarantined); nothing changes a hop until a person
confirms it. No match: the message waits as 'unmatched' on Admin console > Email for a
person to assign it to a case and hop, or to ignore it.
"""
from __future__ import annotations

import asyncio
import base64
import email
import email.policy
import email.utils
import logging
import re
import threading
from datetime import datetime, timedelta, timezone
from typing import Any

from ..config import get_settings
from . import db, inbox

log = logging.getLogger(__name__)

TAG_RE = re.compile(r"\[(CASE-[A-Z]{2,5}-\d{3,})/([A-Z0-9][A-Z0-9\-]{0,40})\]", re.I)
CASE_RE = re.compile(r"\b(CASE-[A-Z]{2,5}-\d{3,})\b", re.I)
HOP_RE = re.compile(r"\b(H-[A-Z0-9][A-Z0-9\-]{0,30})\b")
MSGID_RE = re.compile(r"<[^<>\s]+>")

TEST_SENT: dict[str, str] = {}        # Message-ID of an admin test email -> client id (a reply to it proves inbound works)
STATE: dict[str, Any] = {"last_poll_at": None, "last_poll_result": None, "last_error": None, "running": False}
_lock = threading.Lock()


def modes() -> set[str]:
    return {m.strip().lower() for m in (get_settings().inbox_mode or "off").split(",") if m.strip() and m.strip().lower() != "off"}


def configured() -> dict:
    s = get_settings()
    m = modes()
    return {"modes": sorted(m) or ["off"], "imap": {"host": s.inbox_imap_host or None, "user": s.inbox_imap_user or None, "folder": s.inbox_imap_folder,
                                                   "poll_seconds": s.inbox_poll_seconds} if "imap" in m else None,
            "webhook": {"path": "/api/inbound/email", "secret_set": bool(s.inbound_webhook_secret)} if "webhook" in m else None,
            "last_poll_at": STATE["last_poll_at"], "last_poll_result": STATE["last_poll_result"], "last_error": STATE["last_error"]}


# ----------------------------------------------------------------------------- normalising
def _text(v: Any) -> str:
    return v if isinstance(v, str) else ""


def _strip_html(html: str) -> str:
    t = re.sub(r"(?is)<(script|style).*?</\1>", " ", html or "")
    t = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</tr>", "\n", t)
    t = re.sub(r"<[^>]+>", " ", t)
    t = re.sub(r"&nbsp;", " ", t)
    t = re.sub(r"&amp;", "&", t)
    t = re.sub(r"[ \t]+", " ", t)
    return re.sub(r"\n\s*\n+", "\n\n", t).strip()


def _quoted_cut(text: str) -> str:
    """Keep the new part of a reply: drop the quoted original below 'On ... wrote:' / '-----Original Message-----' / '>' lines."""
    lines = (text or "").splitlines()
    out = []
    for i, ln in enumerate(lines):
        nxt = lines[i + 1].strip().lower() if i + 1 < len(lines) else ""
        gmail_split = re.match(r"^\s*On .{5,200}", ln) and (ln.rstrip().endswith("wrote:") or nxt == "wrote:")   # Gmail wraps "On … wrote:" over two lines
        if out and (gmail_split or re.match(r"^\s*(-{2,}\s*Original Message\s*-{2,}|From:\s.+|_{5,})\s*$", ln, re.I)):
            break
        if ln.lstrip().startswith(">"):
            continue
        out.append(ln)
    kept = "\n".join(out).strip()
    return kept or (text or "").strip()


def from_mime(raw: bytes | str) -> dict:
    msg = email.message_from_bytes(raw if isinstance(raw, bytes) else raw.encode("utf-8", "replace"), policy=email.policy.default)
    body_part = msg.get_body(preferencelist=("plain", "html"))
    body = ""
    if body_part is not None:
        body = body_part.get_content()
        if body_part.get_content_type() == "text/html":
            body = _strip_html(body)
    att_name = att_text = None
    for part in msg.iter_attachments():
        att_name = part.get_filename()
        if part.get_content_type().startswith("text/"):
            try:
                att_text = part.get_content()
            except Exception:  # noqa: BLE001
                att_text = None
        break
    name, addr = email.utils.parseaddr(str(msg.get("From") or ""))
    date = None
    try:
        date = email.utils.parsedate_to_datetime(msg.get("Date")) if msg.get("Date") else None
    except (TypeError, ValueError):
        date = None
    return {"message_id": str(msg.get("Message-ID") or "").strip() or None, "in_reply_to": str(msg.get("In-Reply-To") or "").strip() or None,
            "references": str(msg.get("References") or "").strip() or None, "sender": addr or None, "sender_name": name or None,
            "recipient": str(msg.get("To") or "") or None, "subject": str(msg.get("Subject") or ""), "body": body, "date": date,
            "attachment_name": att_name, "attachment_text": att_text, "thread_key": str(msg.get("X-Thread-Key") or "") or None}


def normalize_webhook(payload: Any, raw: bytes | None = None, content_type: str = "") -> dict:
    """Postmark, Resend, Mailgun, SendGrid parse, SES/SNS raw content, or a generic {from, subject, text, headers} body."""
    if raw is not None and ("message/rfc822" in content_type or (not payload and raw.lstrip()[:5].lower() in (b"recei", b"from:", b"retur", b"mime-", b"messa", b"deliv"))):
        return from_mime(raw)
    p = payload or {}
    if isinstance(p, dict) and isinstance(p.get("data"), dict):             # Resend / Svix-style envelope
        p = {**p["data"], **{k: v for k, v in p.items() if k != "data"}}
    if isinstance(p, dict) and isinstance(p.get("Message"), str):          # SES through SNS
        try:
            import json
            inner = json.loads(p["Message"])
            if inner.get("content"):
                return from_mime(base64.b64decode(inner["content"]) if inner.get("encoding") == "BASE64" else inner["content"])
        except Exception:  # noqa: BLE001
            pass
    for key in ("raw", "email", "mime", "body-mime", "RawEmail"):            # raw MIME inside JSON
        if isinstance(p.get(key), str) and "\n" in p[key] and ":" in p[key][:200]:
            return from_mime(p[key])

    def first(*keys):
        for k in keys:
            v = p.get(k)
            if v:
                return v
        return None

    headers: dict[str, str] = {}
    h = p.get("headers") or p.get("Headers") or p.get("message-headers")
    if isinstance(h, dict):
        headers = {str(k).lower(): str(v) for k, v in h.items()}
    elif isinstance(h, list):
        for item in h:
            if isinstance(item, dict):
                headers[str(item.get("Name") or item.get("name") or "").lower()] = str(item.get("Value") or item.get("value") or "")
            elif isinstance(item, (list, tuple)) and len(item) == 2:
                headers[str(item[0]).lower()] = str(item[1])
    elif isinstance(h, str):
        for ln in h.splitlines():
            if ":" in ln:
                k, v = ln.split(":", 1)
                headers[k.strip().lower()] = v.strip()
    frm = first("from", "From", "sender", "FromFull")
    if isinstance(frm, dict):
        frm = f"{frm.get('Name') or frm.get('name') or ''} <{frm.get('Email') or frm.get('email') or frm.get('address')}>"
    if isinstance(frm, list) and frm:
        frm = frm[0] if isinstance(frm[0], str) else f"<{frm[0].get('email') or frm[0].get('address')}>"
    name, addr = email.utils.parseaddr(str(frm or headers.get("from") or ""))
    text = _text(first("text", "TextBody", "body-plain", "plain", "stripped-text"))
    if not text:
        text = _strip_html(_text(first("html", "HtmlBody", "body-html")))
    att_name = att_text = None
    atts = p.get("attachments") or p.get("Attachments") or []
    if isinstance(atts, list) and atts and isinstance(atts[0], dict):
        a = atts[0]
        att_name = a.get("filename") or a.get("Name") or a.get("name")
        ctype = str(a.get("content_type") or a.get("ContentType") or a.get("contentType") or "")
        content = a.get("content") or a.get("Content")
        if content and ctype.startswith("text/"):
            try:
                att_text = base64.b64decode(content).decode("utf-8", "replace")
            except Exception:  # noqa: BLE001
                att_text = str(content)
    date = None
    d = first("date", "Date") or headers.get("date")
    if d:
        try:
            date = email.utils.parsedate_to_datetime(str(d))
        except (TypeError, ValueError):
            try:
                date = datetime.fromisoformat(str(d).replace("Z", "+00:00"))
            except ValueError:
                date = None
    to = first("to", "To", "recipient", "OriginalRecipient")
    if isinstance(to, list):
        to = ", ".join(x if isinstance(x, str) else str(x.get("email") or x.get("Email") or "") for x in to)
    return {"message_id": str(first("message_id", "MessageID", "Message-Id", "messageId") or headers.get("message-id") or "").strip() or None,
            "in_reply_to": str(first("in_reply_to", "In-Reply-To") or headers.get("in-reply-to") or "").strip() or None,
            "references": str(first("references", "References") or headers.get("references") or "").strip() or None,
            "sender": addr or None, "sender_name": name or first("FromName") or None, "recipient": str(to or "") or None,
            "subject": str(first("subject", "Subject") or headers.get("subject") or ""), "body": text, "date": date,
            "attachment_name": att_name, "attachment_text": att_text, "thread_key": headers.get("x-thread-key")}


# ----------------------------------------------------------------------------- matching
def match(m: dict) -> tuple[dict | None, str]:
    """Find the request a message answers. Returns (request row with case columns, how it matched or why not)."""
    ids = MSGID_RE.findall(" ".join(x for x in (m.get("in_reply_to"), m.get("references")) if x))
    if ids:
        r = db.one("""select r.id, r.hop_id, r.case_id, k.client_id, k.reference, k.details from counterparty_requests r join cases k on k.id = r.case_id
                      where r.message_id = any(%s) order by r.sent_at desc nulls last limit 1""", (ids,))
        if r:
            return r, "In-Reply-To matched the request we sent"
    subject, body = m.get("subject") or "", m.get("body") or ""
    for txt in (subject, m.get("thread_key") or "", body[:4000]):
        t = TAG_RE.search(txt)
        if t:
            key = f"{t.group(1).upper()}/{t.group(2).upper()}"
            r = db.one("""select r.id, r.hop_id, r.case_id, k.client_id, k.reference, k.details from counterparty_requests r join cases k on k.id = r.case_id
                          where upper(r.thread_key) = %s order by r.sent_at desc nulls last limit 1""", (key,))
            if r:
                return r, "subject tag matched case and hop"
    c = CASE_RE.search(subject) or CASE_RE.search(body[:4000])
    if not c:
        return None, "no case reference, no request id in the message"
    ref = c.group(1).upper()
    reqs = db.query("""select r.id, r.hop_id, r.case_id, k.client_id, k.reference, k.details from counterparty_requests r join cases k on k.id = r.case_id
                       where k.reference = %s and r.status in ('sent', 'replied') order by r.sent_at desc nulls last""", (ref,))
    if not reqs:
        return None, f"{ref} has no request sent"
    hops = {h.upper() for h in HOP_RE.findall(subject + " " + body[:4000])}
    if hops:
        hit = [r for r in reqs if r["hop_id"].upper() in hops]
        if len(hit) == 1:
            return hit[0], f"case {ref} and hop {hit[0]['hop_id']} named in the message"
    if len({r["hop_id"] for r in reqs}) == 1:
        return reqs[0], f"case {ref} has one open request"
    return None, f"{ref} has {len({r['hop_id'] for r in reqs})} open requests and the message does not say which hop"


def receive(m: dict, source: str) -> dict:
    """Store one message (once), match it, ingest it when matched. Returns the inbound_messages row."""
    if m.get("message_id"):
        dup = db.one("select * from inbound_messages where message_id = %s", (m["message_id"],))
        if dup:
            return {**dup, "duplicate": True}
    body = _quoted_cut(m.get("body") or "")
    # a reply from the customer belongs to the case's customer thread, not to a counterparty hop
    from . import customer_messages
    ids = MSGID_RE.findall(" ".join(x for x in (m.get("in_reply_to"), m.get("references")) if x))
    cust = customer_messages.match(ids, m.get("subject") or "", m.get("body") or "")
    if cust:
        cm = customer_messages.receive(cust, m, body)
        row = db.one("""insert into inbound_messages (client_id, received_at, source, message_id, in_reply_to, references_ids, sender, sender_name, recipient, subject, body,
                                                      status, reason, case_id, customer_message_id)
                        values (%s, coalesce(%s, now()), %s, %s, %s, %s, %s, %s, %s, %s, %s, 'ingested', %s, %s, %s)
                        on conflict (message_id) where message_id is not null do nothing returning *""",
                     (cust["client_id"], m.get("date"), source, m.get("message_id"), m.get("in_reply_to"), m.get("references"), m.get("sender"), m.get("sender_name"),
                      m.get("recipient"), m.get("subject"), body, "Customer reply: " + cust["how"], cust["case_id"], cm["id"]))
        return row or {"duplicate": True}
    req, why = match(m)
    row = db.one("""insert into inbound_messages (client_id, received_at, source, message_id, in_reply_to, references_ids, sender, sender_name, recipient, subject, body,
                                                  attachment_name, attachment_text, status, reason, case_id, request_id)
                    values (%s, coalesce(%s, now()), %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    on conflict (message_id) where message_id is not null do nothing returning *""",
                 ((req or {}).get("client_id"), m.get("date"), source, m.get("message_id"), m.get("in_reply_to"), m.get("references"), m.get("sender"), m.get("sender_name"),
                  m.get("recipient"), m.get("subject"), body, m.get("attachment_name"), m.get("attachment_text"), "ingested" if req else "unmatched", why,
                  (req or {}).get("case_id"), (req or {}).get("id")))
    if row is None:                                                     # raced with another transport
        return {**(db.one("select * from inbound_messages where message_id = %s", (m["message_id"],)) or {}), "duplicate": True}
    if req:
        row = attach(row, req, why)
    else:
        ids = MSGID_RE.findall(" ".join(x for x in (m.get("in_reply_to"), m.get("references")) if x))
        client = next((TEST_SENT[i] for i in ids if i in TEST_SENT), None)
        if client:
            row = db.one("update inbound_messages set status = 'ignored', client_id = %s, reason = 'Reply to the email test: receiving works' where id = %s returning *", (client, row["id"]))
    return row


def attach(row: dict, req: dict, why: str, by_user: str | None = None) -> dict:
    """Run a stored message through the reply pipeline for the request it answers."""
    case = {"id": req["case_id"], "client_id": req["client_id"], "reference": req["reference"], "details": req.get("details")}
    upd = inbox.ingest(case, req["hop_id"], source="email", sender=row.get("sender"), sender_name=row.get("sender_name"), received_at=row.get("received_at"),
                       subject=row.get("subject"), raw_text=row.get("body"), attachment_name=row.get("attachment_name"), attachment_text=row.get("attachment_text"),
                       request_id=req["id"])
    return db.one("""update inbound_messages set status = 'ingested', reason = %s, client_id = %s, case_id = %s, request_id = %s, update_id = %s,
                     handled_by = %s, handled_at = case when %s::uuid is null then null else now() end where id = %s returning *""",
                  (why, req["client_id"], req["case_id"], req["id"], upd["id"], by_user, by_user, row["id"]))


# ----------------------------------------------------------------------------- IMAP
LOOKBACK_DAYS = 14          # replies this recent are read, whether or not someone already opened them in the mailbox
MAX_NEW_PER_POLL = 50
_HDR_FIELDS = "MESSAGE-ID TO CC DELIVERED-TO X-ORIGINAL-TO"
_UID_RE = re.compile(rb"UID (\d+)")


def _headers_by_uid(imap, uids: list[bytes]) -> dict[bytes, tuple[str | None, str, bool]]:
    """uid -> (Message-ID, recipients, already read), from one header fetch for the whole set."""
    out: dict[bytes, tuple[str | None, str, bool]] = {}
    for i in range(0, len(uids), 100):
        ok, parts = imap.uid("FETCH", b",".join(uids[i:i + 100]), f"(UID FLAGS BODY.PEEK[HEADER.FIELDS ({_HDR_FIELDS})])")
        if ok != "OK":
            continue
        for part in parts or []:
            if not isinstance(part, tuple):
                continue
            m = _UID_RE.search(part[0])
            if not m:
                continue
            hdr = email.message_from_bytes(part[1], policy=email.policy.default)
            rcpts = " ".join(str(hdr.get(h) or "") for h in ("To", "Cc", "Delivered-To", "X-Original-To")).lower()
            out[m.group(1)] = (str(hdr.get("Message-ID") or "").strip() or None, rcpts, b"\Seen" in part[0])
    return out


def imap_poll() -> dict:
    """Read the last LOOKBACK_DAYS of mail to the reply address; every message not stored yet is stored,
    matched or not, then marked read.

    Messages are recognised by their Message-ID (inbound_messages keeps each once), not by the mailbox's
    unread flag: a reply someone has already opened in Gmail is still read. A message without a
    Message-ID cannot be recognised later, so it is only read while it is still unread.
    """
    s = get_settings()
    if "imap" not in modes():
        return {"mode": "off", "received": 0}
    if not s.inbox_imap_host:
        STATE["last_error"] = "INBOX_IMAP_HOST is not set"
        return {"mode": "imap", "received": 0, "error": STATE["last_error"]}
    if not _lock.acquire(blocking=False):
        return {"mode": "imap", "received": 0, "busy": True}
    import imaplib
    got = {"mode": "imap", "received": 0, "ingested": 0, "unmatched": 0, "duplicates": 0}
    try:
        with imaplib.IMAP4_SSL(s.inbox_imap_host, int(s.inbox_imap_port), timeout=20) as imap:
            imap.login(s.inbox_imap_user, s.inbox_imap_password)
            imap.select(s.inbox_imap_folder)
            # Only mail addressed to the reply address (MAIL_REPLY_TO) is ours: in a shared mailbox
            # everything else is someone's own mail and is left untouched.
            only_to = (s.mail_reply_to or "").strip()
            only_to = email.utils.parseaddr(only_to)[1].lower() if only_to else ""
            since = (datetime.now(timezone.utc) - timedelta(days=LOOKBACK_DAYS)).strftime("%d-%b-%Y")
            crit = ["SINCE", since] + (["TO", f'"{only_to}"'] if only_to else [])
            ok, data = imap.uid("SEARCH", None, *crit)
            uids = data[0].split() if ok == "OK" and data and data[0] else []
            heads = _headers_by_uid(imap, uids)
            ids = [h[0] for h in heads.values() if h[0]]
            known = {r["message_id"] for r in db.query("select message_id from inbound_messages where message_id = any(%s)", (ids,))} if ids else set()
            new = 0
            for uid in uids:
                msg_id, rcpts, seen = heads.get(uid, (None, "", True))
                if only_to and only_to not in rcpts:
                    got["skipped_not_ours"] = got.get("skipped_not_ours", 0) + 1
                    continue                                      # not ours: never stored, never marked read
                if (msg_id and msg_id in known) or (not msg_id and seen):
                    continue
                if new >= MAX_NEW_PER_POLL:
                    break
                ok, parts = imap.uid("FETCH", uid, "(BODY.PEEK[])")
                if ok != "OK" or not parts or not isinstance(parts[0], tuple):
                    continue
                new += 1
                row = receive(from_mime(parts[0][1]), "imap")
                got["received"] += 1
                key = "duplicates" if row.get("duplicate") else row.get("status", "unmatched")
                got[key] = got.get(key, 0) + 1
                imap.uid("STORE", uid, "+FLAGS", "(\Seen)")
        STATE["last_error"] = None
    except Exception as exc:  # noqa: BLE001
        STATE["last_error"] = f"{type(exc).__name__}: {str(exc)[:200]}"
        log.warning("IMAP poll failed: %s", STATE["last_error"])
        got["error"] = STATE["last_error"]
    finally:
        _lock.release()
        STATE["last_poll_at"] = datetime.now(timezone.utc).isoformat()
        STATE["last_poll_result"] = got
    return got


_poll_table_ready = False


def poll_if_due() -> dict | None:
    """Read the mailbox when no server process has read it in the last INBOX_POLL_SECONDS.

    On Vercel nothing runs between requests, so the screens that wait for a reply (the money trail)
    call this; one row in mailbox_polls makes it at most one read per interval across every process.
    Never raises; None when it was not due (or inbound mail is not read over IMAP).
    """
    if "imap" not in modes():
        return None
    global _poll_table_ready
    try:
        if not _poll_table_ready:
            db.execute("create table if not exists mailbox_polls (id int primary key, until timestamptz not null)")
            _poll_table_ready = True
        every = max(15, int(get_settings().inbox_poll_seconds or 60))
        claimed = db.one(
            f"""insert into mailbox_polls (id, until) values (1, now() + interval '{every} seconds')
                on conflict (id) do update set until = excluded.until where mailbox_polls.until < now() returning id""")
        if not claimed:
            return None
        return imap_poll()
    except Exception:  # noqa: BLE001
        log.exception("mailbox poll")
        return None


async def poll_forever() -> None:
    """Background loop started by the app when INBOX_MODE includes imap."""
    STATE["running"] = True
    while True:
        try:
            await asyncio.to_thread(poll_if_due)       # shares the interval with Vercel (mailbox_polls)
        except Exception:  # noqa: BLE001
            log.exception("IMAP poll loop")
        await asyncio.sleep(max(15, int(get_settings().inbox_poll_seconds or 60)))
