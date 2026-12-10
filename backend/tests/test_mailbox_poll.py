"""The IMAP reader picks replies by Message-ID, not by the mailbox's unread flag."""
from __future__ import annotations

import imaplib

from app.services import mailbox

REPLY_TO = "desk+pffincrime@example.com"


def _mail(msg_id: str | None, to: str, subject: str) -> bytes:
    head = f"Message-ID: {msg_id}\r\n" if msg_id else ""
    return (f"{head}From: Bank Desk <desk@bank.test>\r\nTo: {to}\r\nSubject: {subject}\r\n"
            f"Date: Wed, 02 Dec 2026 10:00:00 +0000\r\n\r\nWe have frozen the funds.\r\n").encode()


# uid -> (flags, raw message)
BOX = {
    b"11": (b"\\Seen", _mail("<opened@bank.test>", REPLY_TO, "Re: Hold request CASE-XYZ-70531")),        # opened in Gmail: still read
    b"12": (b"\\Seen", _mail("<known@bank.test>", REPLY_TO, "Re: Recall CASE-XYZ-70531")),               # already stored
    b"13": (b"", _mail("<other@bank.test>", "someone@example.com", "Lunch")),                            # not to the reply address
    b"14": (b"\\Seen", _mail(None, REPLY_TO, "Re: no id, opened")),                                      # cannot be recognised later
    b"15": (b"", _mail(None, REPLY_TO, "Re: no id, unread")),
}


class FakeImap:
    stored: list = []

    def __init__(self, *a, **k): pass
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def login(self, *a): return "OK", [b""]
    def select(self, *a): return "OK", [b"5"]

    def uid(self, cmd, *args):
        if cmd == "SEARCH":
            assert "SINCE" in args and "UNSEEN" not in args
            return "OK", [b" ".join(BOX)]
        if cmd == "FETCH":
            uids, what = args
            uids = uids.split(b",") if isinstance(uids, bytes) else [uids]
            out = []
            for u in uids:
                flags, raw = BOX[u]
                if "HEADER.FIELDS" in what:
                    head = raw.split(b"\r\n\r\n")[0] + b"\r\n\r\n"
                    out += [(b"1 (UID " + u + b" FLAGS (" + flags + b") BODY[HEADER.FIELDS (...)] {1}", head), b")"]
                else:
                    out += [(b"1 (UID " + u + b" BODY[] {1}", raw), b")"]
            return "OK", out
        if cmd == "STORE":
            FakeImap.stored.append(args[0])
            return "OK", [b""]
        raise AssertionError(cmd)


def test_imap_poll_reads_opened_replies_once(monkeypatch):
    from app.config import get_settings
    s = get_settings()
    monkeypatch.setattr(s, "inbox_imap_host", "imap.test")
    monkeypatch.setattr(s, "mail_reply_to", REPLY_TO)
    monkeypatch.setattr(mailbox, "modes", lambda: {"imap"})
    monkeypatch.setattr(imaplib, "IMAP4_SSL", FakeImap)
    monkeypatch.setattr(mailbox.db, "query", lambda sql, params=None: [{"message_id": "<known@bank.test>"}])
    received = []
    monkeypatch.setattr(mailbox, "receive", lambda m, source: received.append(m["subject"]) or {"status": "ingested"})
    FakeImap.stored = []

    got = mailbox.imap_poll()

    assert received == ["Re: Hold request CASE-XYZ-70531", "Re: no id, unread"]
    assert got["received"] == 2 and got["ingested"] == 2 and got["skipped_not_ours"] == 1
    assert FakeImap.stored == [b"11", b"15"]
