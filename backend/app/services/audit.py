"""Security fix F12: a record of every administrator change (table admin_audit, db/016_admin_audit.sql).

main.py calls `record` for every successful change (not GET) under /api/admin/ and /api/platform/,
so a new admin route is recorded without anyone having to remember it. Each row says who, when, for
which bank, which address and the request's fields; passwords, secrets and tokens are blanked out.
Writing the row never breaks the change itself: a failure is logged instead.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any

from . import db

log = logging.getLogger(__name__)

PREFIXES = ("/api/admin/", "/api/platform/")
SECRET = re.compile(r"pass|secret|token|api_?key|credential", re.I)
MAX_DETAIL = 8000


def redact(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: ("***" if SECRET.search(str(k)) else redact(v)) for k, v in value.items()}
    if isinstance(value, list):
        return [redact(v) for v in value]
    return value


def detail_of(body: bytes) -> Any:
    if not body:
        return None
    try:
        out = redact(json.loads(body))
    except ValueError:
        return {"note": "not JSON"}
    text = json.dumps(out, default=str)
    return out if len(text) <= MAX_DETAIL else {"truncated": text[:MAX_DETAIL]}


def _who(token: str | None, client_header: str | None):
    from ..deps.auth import session_user               # here, so importing this module stays light
    user = session_user(token) if token else None
    if not user:
        return None, None, client_header or None
    client = client_header or (user.memberships[0].client_id if len(user.memberships) == 1 else None)
    return user.id, user.email, client


def record(*, method: str, path: str, query: str, status: int, body: bytes, token: str | None,
           client_header: str | None, ip: str | None) -> None:
    try:
        user_id, email, client_id = _who(token, client_header)
        detail = detail_of(body)
        query = "&".join(p for p in (query or "").split("&") if not SECRET.search(p.split("=")[0]))[:1000]
        db.execute(
            """insert into admin_audit (user_id, email, client_id, method, path, query, status, detail, ip)
               values (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (user_id, email, client_id, method, path[:500], query or None, status,
             json.dumps(detail, default=str) if detail is not None else None, ip),
        )
    except Exception:  # noqa: BLE001 - the change already happened; losing the row is logged loudly
        log.exception("admin audit row could not be written for %s %s", method, path)


def recent(client_id: str | None, limit: int = 200) -> list[dict[str, Any]]:
    """Newest first. client_id None = every bank (platform administrators only)."""
    limit = max(1, min(int(limit or 200), 500))
    if client_id:
        return db.query("""select id, at, email, client_id, method, path, query, status, detail from admin_audit
                            where client_id = %s order by at desc limit %s""", (client_id, limit))
    return db.query("""select a.id, a.at, a.email, a.client_id, c.name as bank, a.method, a.path, a.query, a.status, a.detail
                         from admin_audit a left join clients c on c.id = a.client_id order by a.at desc limit %s""", (limit,))
