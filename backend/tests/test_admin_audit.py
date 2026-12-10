"""Security fix F12: every successful admin change is recorded, secrets blanked, and the change itself unaffected."""
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import main
from app.services import audit


@main.app.post("/api/admin/_audit_probe")
async def _probe(body: dict):
    if body.get("fail"):
        raise HTTPException(403, "no")
    return {"echo": body}


def _client(monkeypatch):
    rows = []
    monkeypatch.setattr(audit, "record", lambda **kw: rows.append(kw))
    return TestClient(main.app), rows


def test_change_is_recorded_and_route_still_gets_the_body(monkeypatch):
    c, rows = _client(monkeypatch)
    r = c.post("/api/admin/_audit_probe?file_name=a.docx", json={"role": "client_admin", "password": "Secret-123"},
               headers={"x-client-id": "bank-1"}, cookies={"pf_session": "tok"})
    assert r.status_code == 200 and r.json() == {"echo": {"role": "client_admin", "password": "Secret-123"}}
    assert len(rows) == 1
    row = rows[0]
    assert (row["method"], row["path"], row["status"], row["client_header"], row["token"]) == ("POST", "/api/admin/_audit_probe", 200, "bank-1", "tok")
    assert audit.detail_of(row["body"]) == {"role": "client_admin", "password": "***"}
    assert row["query"] == "file_name=a.docx"


def test_refused_changes_and_reads_are_not_recorded(monkeypatch):
    c, rows = _client(monkeypatch)
    assert c.post("/api/admin/_audit_probe", json={"fail": True}).status_code == 403
    c.get("/api/health")
    c.post("/api/auth/logout")
    assert rows == []


def test_redact_reaches_nested_secrets():
    out = audit.redact({"values": {"new_password": "x", "api_key": "y", "name": "z"}, "list": [{"token": "t"}]})
    assert out == {"values": {"new_password": "***", "api_key": "***", "name": "z"}, "list": [{"token": "***"}]}


def test_long_detail_is_cut():
    assert "truncated" in audit.detail_of(('{"a": "' + "x" * 20000 + '"}').encode())
