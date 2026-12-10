"""F14: a case handler opens their own cases; a case they worked on but someone else handles now is read-only;
any other case of the bank is refused, naming who handles it. Seniors see everything."""
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.deps import auth


def _actor(role="case_handler", uid="me"):
    return SimpleNamespace(membership=SimpleNamespace(role=role), user=SimpleNamespace(id=uid))


def _case(monkeypatch, assigned_to, worked_on, method="GET", path="/api/cases/X"):
    monkeypatch.setattr(auth.db, "one", lambda sql, p=None: {"assigned_to": assigned_to, "display_name": "Naledi Dube", "worked_on": worked_on})
    auth.REQUEST_LINE.set((method, path))


def test_own_and_unassigned_cases_are_fully_open(monkeypatch):
    _case(monkeypatch, "me", False, "POST")
    assert auth.case_access(_actor(), "c1") == {"view_only": False, "handled_by": None}
    _case(monkeypatch, None, False, "POST")
    assert auth.case_access(_actor(), "c1")["view_only"] is False


def test_worked_on_case_is_readable_not_changeable(monkeypatch):
    _case(monkeypatch, "senior", True, "GET")
    assert auth.case_access(_actor(), "c1") == {"view_only": True, "handled_by": "Naledi Dube"}
    _case(monkeypatch, "senior", True, "POST", "/api/cases/X/messages/read")          # only marks as seen
    assert auth.case_access(_actor(), "c1")["view_only"] is True
    _case(monkeypatch, "senior", True, "POST", "/api/cases/X/gate")
    with pytest.raises(HTTPException) as e:
        auth.case_access(_actor(), "c1")
    assert e.value.status_code == 403 and "you can read it" in e.value.detail


def test_someone_elses_case_is_refused_with_their_name(monkeypatch):
    _case(monkeypatch, "senior", False, "GET")
    with pytest.raises(HTTPException) as e:
        auth.case_access(_actor(), "c1")
    assert e.value.status_code == 403 and "handled by Naledi Dube" in e.value.detail


def test_seniors_and_admins_see_every_case(monkeypatch):
    _case(monkeypatch, "someone", False, "POST")
    for role in ("senior_case_handler", "client_admin"):
        assert auth.case_access(_actor(role), "c1") == {"view_only": False, "handled_by": None}
    assert auth.own_cases_sql(_actor("senior_case_handler")) == ("", ())


def test_handler_lists_include_worked_on_cases():
    sql, args = auth.own_cases_sql(_actor())
    assert "assigned_to is null" in sql and "decisions" in sql and "agent_runs" in sql and args == ("me", "me", "me")
