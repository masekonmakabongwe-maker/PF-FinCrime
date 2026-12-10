"""Security fix F8: a limit per network address on failed sign-ins, and a lock that cannot be kept going for ever."""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app.routers import auth
from app.services import db


def _request(headers=None, host="10.0.0.9"):
    raw = [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]
    return Request({"type": "http", "method": "POST", "path": "/", "headers": raw, "client": (host, 1), "query_string": b""})


def _settings(monkeypatch, **over):
    base = dict(on_vercel=False, login_ip_max_failures=20, login_ip_window_minutes=15, login_max_failures=5, login_lock_minutes=15)
    base.update(over)
    monkeypatch.setattr(auth, "get_settings", lambda: SimpleNamespace(**base))


def _failures(n, minutes_ago=1):
    at = datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)
    return [{"at": at, "succeeded": False} for _ in range(n)]


def test_address_under_the_limit_may_try(monkeypatch):
    _settings(monkeypatch)
    monkeypatch.setattr(db, "query", lambda sql, p=None: _failures(19))
    assert auth.ip_wait_minutes("1.2.3.4") == 0


def test_address_at_the_limit_waits_and_the_refusal_is_recorded(monkeypatch):
    _settings(monkeypatch)
    seen, recorded = [], []
    monkeypatch.setattr(db, "query", lambda sql, p=None: seen.append((sql, p)) or _failures(20, minutes_ago=5))
    monkeypatch.setattr(auth, "record_attempt", lambda *a: recorded.append(a))
    assert auth.ip_wait_minutes("1.2.3.4") in (10, 11)               # 15-minute window, oldest failure 5 minutes ago
    with pytest.raises(HTTPException) as e:
        auth.stop_if_ip_waits("1.2.3.4", "x@bank.test")
    assert e.value.status_code == 429 and "your network" in e.value.detail
    assert recorded == [("x@bank.test", "1.2.3.4", False, "ip-limit")]
    sql = " ".join(seen[0][0].split())
    assert "not succeeded" in sql and "reason <> 'ip-limit'" in sql   # its own refusals never extend the wait


def test_lock_ignores_tries_refused_while_locked(monkeypatch):
    _settings(monkeypatch)
    seen = []
    monkeypatch.setattr(db, "query", lambda sql, p=None: seen.append(sql) or [])
    assert auth.locked_minutes("victim@bank.test") == 0
    assert "reason not in ('locked', 'ip-limit')" in " ".join(seen[0].split())


def test_forwarded_address_trusted_only_on_vercel(monkeypatch):
    fake = {"X-Forwarded-For": "6.6.6.6", "X-Real-IP": "6.6.6.6"}
    _settings(monkeypatch, on_vercel=False)
    assert auth.client_ip(_request(fake)) == "10.0.0.9"              # anyone can send the header locally
    _settings(monkeypatch, on_vercel=True)
    assert auth.client_ip(_request({"X-Real-IP": "5.5.5.5"})) == "5.5.5.5"
    assert auth.client_ip(_request({"X-Forwarded-For": "7.7.7.7, 10.1.1.1"})) == "7.7.7.7"


def test_wrong_invitation_link_counts_as_a_failure(monkeypatch):
    _settings(monkeypatch)
    recorded = []
    monkeypatch.setattr(db, "query", lambda sql, p=None: [])
    monkeypatch.setattr(auth.invites, "lookup", lambda token: None)
    monkeypatch.setattr(auth, "record_attempt", lambda *a: recorded.append(a))
    with pytest.raises(HTTPException) as e:
        auth.invite_preview("not-a-real-token", _request())
    assert e.value.status_code == 404 and recorded == [(None, "10.0.0.9", False, "invite")]
