"""Postgres access for the platform routes.

One small connection pool to the Supabase session pooler. Every helper returns
plain dicts so routers can hand rows straight to the JSON response.

The backend connects as the database owner (equivalent to the Supabase service
role): row-level security does not apply. Routers must always filter by the
caller's client_id, which deps/auth.py provides.
"""
from __future__ import annotations

import os
import json
import sys
import logging
import threading
import time
from contextlib import contextmanager
from typing import Any, Iterator

import psycopg2
import psycopg2.extras
import psycopg2.pool

from ..config import get_settings

log = logging.getLogger(__name__)
psycopg2.extras.register_uuid()

_pool: psycopg2.pool.ThreadedConnectionPool | None = None
_lock = threading.Lock()


def _get_pool() -> psycopg2.pool.ThreadedConnectionPool:
    global _pool
    if _pool is None:
        with _lock:
            if _pool is None:
                dsn = get_settings().database_url
                if not dsn:
                    raise RuntimeError("DATABASE_URL is not set (backend/.env)")
                # DB_POOL_MAX (default 20): the Supabase session pooler allows pool_size clients in all (15 on the free plan)
                # and the Purple Fabric agents' database tool shares them, so a smaller pool here leaves room for the agents
                size = max(1, int(get_settings().db_pool_max or 20))
                if get_settings().serverless and not os.environ.get("DB_POOL_MAX"):
                    # On Vercel several function instances can be alive at once and each has its own pool:
                    # 20 each would use up the Supabase pooler's client limit. DB_POOL_MAX still overrides.
                    size = 4
                if get_settings().serverless:
                    dsn = _transaction_pooler_dsn(dsn)
                _pool = psycopg2.pool.ThreadedConnectionPool(1, size, dsn=dsn, connect_timeout=15, sslmode="require")
                # psycopg2 closes a returned connection whenever `minconn` are already idle, so with
                # minconn=1 every parallel request opened a fresh connection to the pooler (about 2 s
                # each, one at a time under the pool lock). Raising minconn after construction keeps
                # every connection up to maxconn without opening 20 at startup.
                _pool.minconn = size
    return _pool


def _transaction_pooler_dsn(dsn: str) -> str:
    """On Vercel, use Supabase's transaction pooler (port 6543) instead of the session pooler (5432).

    The session pooler allows 15 clients in all, shared with the Purple Fabric digital experts'
    database tool. Each warm function instance keeps its own connections open, so a few instances
    used up the 15 and the experts failed with EMAXCONNSESSION. The transaction pooler has no such
    limit, and every statement here runs in autocommit mode, which is what it needs.
    DB_SESSION_POOLER=true keeps the address exactly as given.
    """
    if (os.environ.get("DB_SESSION_POOLER") or "").strip().lower() in ("1", "true", "yes"):
        return dsn
    try:
        parts = psycopg2.extensions.parse_dsn(dsn)
    except psycopg2.Error:
        return dsn
    if not parts.get("host", "").endswith(".pooler.supabase.com") or str(parts.get("port") or "5432") != "5432":
        return dsn
    parts["port"] = "6543"
    return psycopg2.extensions.make_dsn(**parts)


@contextmanager
def connection() -> Iterator[psycopg2.extensions.connection]:
    pool = _get_pool()
    conn = _live_connection(pool)
    broken = False
    try:
        yield conn
    except Exception:
        broken = conn.closed != 0 or isinstance(sys.exc_info()[1], (psycopg2.OperationalError, psycopg2.InterfaceError))
        if broken:
            _last_used.pop(id(conn), None)
        raise
    finally:
        pool.putconn(conn, close=broken)


IDLE_CHECK_SECONDS = 45          # a pooled connection unused for longer is pinged before use
POOL_WAIT_SECONDS = 8            # a request waits this long for a free connection before failing


def _getconn_wait(pool: psycopg2.pool.ThreadedConnectionPool) -> psycopg2.extensions.connection:
    """getconn that waits for a connection to come back instead of failing when every one is busy."""
    deadline = time.monotonic() + POOL_WAIT_SECONDS
    while True:
        try:
            return pool.getconn()
        except psycopg2.pool.PoolError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.05)
_last_used: dict[int, float] = {}


def _live_connection(pool: psycopg2.pool.ThreadedConnectionPool) -> psycopg2.extensions.connection:
    """Take a connection from the pool, replacing one the pooler dropped while idle.

    The round trip to the pooler is the cost that matters (about 150 ms from here),
    so a connection used in the last IDLE_CHECK_SECONDS is handed out without a
    ping, and connections run in autocommit mode so a read costs one round trip,
    not three (ping, query, commit).
    """
    for _ in range(3):
        conn = _getconn_wait(pool)
        if conn.closed == 0:
            try:
                if not conn.autocommit:
                    conn.autocommit = True
                if time.monotonic() - _last_used.get(id(conn), 0.0) > IDLE_CHECK_SECONDS:
                    with conn.cursor() as cur:
                        cur.execute("select 1")
                _last_used[id(conn)] = time.monotonic()
                return conn
            except (psycopg2.OperationalError, psycopg2.InterfaceError):
                pass
        _last_used.pop(id(conn), None)
        pool.putconn(conn, close=True)
    conn = _getconn_wait(pool)
    conn.autocommit = True
    _last_used[id(conn)] = time.monotonic()
    return conn


def _clean(row: dict[str, Any]) -> dict[str, Any]:
    return {k: (str(v) if type(v).__name__ == "UUID" else v) for k, v in row.items()}


def query(sql: str, params: tuple | dict | None = None) -> list[dict[str, Any]]:
    """Run a SELECT (or a statement with RETURNING) and return rows as dicts."""
    with connection() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, params)
            if cur.description is None:
                return []
            return [_clean(dict(r)) for r in cur.fetchall()]


def one(sql: str, params: tuple | dict | None = None) -> dict[str, Any] | None:
    rows = query(sql, params)
    return rows[0] if rows else None


def execute(sql: str, params: tuple | dict | None = None) -> int:
    """Run a statement without a result set. Returns the affected row count."""
    with connection() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            return cur.rowcount


def jsonb(value: Any) -> psycopg2.extras.Json:
    """Wrap a Python value so psycopg2 sends it as jsonb."""
    return psycopg2.extras.Json(value, dumps=json.dumps)


def ping() -> bool:
    try:
        return one("select 1 as ok") is not None
    except Exception as exc:  # pragma: no cover - diagnostics only
        log.warning("database ping failed: %s", exc)
        return False
