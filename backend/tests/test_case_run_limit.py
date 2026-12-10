"""Case-run limit per person: who may start a case, what the screen is told, and that nothing happens when the limit is reached."""
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.deps import auth
from app.deps.auth import Actor, Membership, User
from app.routers import cases


def _actor(limit, used, role="case_handler"):
    m = Membership(id="m1", client_id="b1", client_slug="demo-uk", client_name="XYZ Bank plc", country_code="GB", currency="GBP",
                   client_suites=["fraud"], role=role, suites=["fraud"], status="active", case_run_limit=limit, case_runs_used=used)
    u = User(id="u1", email="h@demo-uk.test", display_name="H", platform_admin=False, status="active", memberships=[m])
    return Actor(user=u, membership=m, client_id="b1", read_only=False)


@pytest.mark.parametrize("limit,used,ok", [(None, 500, True), (10, 9, True), (10, 10, False), (0, 0, False), (50, 51, False)])
def test_who_may_start_a_case(limit, used, ok):
    assert auth.can(_actor(limit, used), "start_case") is ok


def test_start_is_refused_at_the_limit_before_anything_happens(monkeypatch):
    touched = []
    for name in ("with_login", "live_inputs", "consume_case_run", "queue_stage"):
        monkeypatch.setattr(cases.pipeline, name, lambda *a, **k: touched.append(name))
    monkeypatch.setattr(cases, "_load_case", lambda *a, **k: touched.append("load"))
    with pytest.raises(HTTPException) as e:
        cases.start_case("CASE-X-1", SimpleNamespace(add_task=lambda *a, **k: None), _actor(10, 10))
    assert e.value.status_code == 429 and "limit" in e.value.detail.lower()
    assert touched == []                                   # no case loaded, no run spent, nothing queued


def test_screen_is_told_why_start_is_hidden(monkeypatch):
    monkeypatch.setattr(cases, "case_access", lambda actor, cid: {"view_only": False, "handled_by": None})
    a = cases._allowed(_actor(10, 10), {"id": "c1", "stage_status": "idle"})
    assert a["start"] is False and a["start_blocked_by"] == "case_run_limit" and a["case_runs_left"] == 0 and a["case_run_limit"] == 10
    a = cases._allowed(_actor(None, 3), {"id": "c1", "stage_status": "idle"})
    assert a["start"] is True and a["case_runs_left"] is None
