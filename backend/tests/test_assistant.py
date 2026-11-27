"""Vigil answers from the bank's rows only: cases, agent outputs, decisions. No database here; the three loaders are replaced."""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.deps.auth import current_actor
from app.main import create_app
from app.services import assistant

from .test_api import fake_actor

FIX = Path(__file__).parent / "fixtures"


def _fixture(name):
    path = FIX / name
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


CASES = [
    {"id": "id-1", "reference": "CASE-PQR-51204", "status": "open", "stage": 3, "stage_status": "awaiting_gate", "disputed_total": 143750, "currency": "ZAR", "urgency": "high",
     "classification": None, "recommended_refund": None, "decided_refund": None, "assigned_to": "u1", "opened_at": "2026-11-20T08:00:00", "closed_at": None, "vulnerability_flag": True,
     "customer_name": "Thandiwe Mokoena", "assigned_to_name": "Lerato", "history": False},
    {"id": "id-2", "reference": "CASE-PQR-51377", "status": "open", "stage": 0, "stage_status": "idle", "disputed_total": 8200, "currency": "ZAR", "urgency": "medium",
     "classification": None, "recommended_refund": None, "decided_refund": None, "assigned_to": None, "opened_at": "2026-11-21T08:00:00", "closed_at": None, "vulnerability_flag": False,
     "customer_name": "Sipho Dlamini", "assigned_to_name": None, "history": False},
    {"id": "id-3", "reference": "CASE-PQR-50001", "status": "open", "stage": 4, "stage_status": "escalated", "disputed_total": 52000, "currency": "ZAR", "urgency": "critical",
     "classification": None, "recommended_refund": None, "decided_refund": None, "assigned_to": "u9", "opened_at": "2026-11-19T08:00:00", "closed_at": None, "vulnerability_flag": False,
     "customer_name": "Ayesha Khan", "assigned_to_name": "Other", "history": False},
]
OUTPUTS = {
    "case-intake": {"agent_key": "case-intake", "status": "succeeded", "output": {"reportedEvent": {"reportedCount": 3, "reportedTotal": {"amount": 143750, "currency": "ZAR"}}, "urgency": {"level": "high"}, "vulnerability": {"flagged": True}}},
    "transaction-classification": {"agent_key": "transaction-classification", "status": "succeeded", "output": {
        "summary": {"disputedItemCount": 3, "recoverableItemCount": 2, "recoverableTotal": {"amount": 90000, "currency": "ZAR"}},
        "items": [{"merchant": "Shop A", "recoverability": {"filingDeadline": "2027-01-14"}}, {"merchant": "Shop B", "recoverability": {"filingDeadline": "2026-12-30"}}]}},
    "funds-trace": {"agent_key": "funds-trace", "status": "failed", "output": None},
}
DECISIONS = [{"screen_key": "gate-1-confirm-intake", "decision_type": "approve_screen", "rationale": "Matches the customer's report", "decided_at": "2026-11-20T09:15:00", "decided_role": "case_handler", "by_name": "Lerato"}]


@pytest.fixture(autouse=True)
def rows(monkeypatch):
    monkeypatch.setattr(assistant, "_cases", lambda client_id: CASES)
    monkeypatch.setattr(assistant, "_outputs", lambda case_id: OUTPUTS if case_id == "id-1" else {})
    monkeypatch.setattr(assistant, "_decisions", lambda case_id: DECISIONS if case_id == "id-1" else [])


def ask(text, case=None):
    return assistant.ask(fake_actor(), text, case)


def test_greeting_says_what_it_can_do():
    out = ask("hello")
    assert "Vigil" in out["answer"] and out["suggestions"] and out["mode"] == "built-in"


def test_case_by_reference_and_by_customer_name():
    by_ref = ask("Where is CASE-PQR-51204?")
    assert "Thandiwe Mokoena" in by_ref["answer"] and "stage 3 of 6" in by_ref["answer"] and "R143,750.00" in by_ref["answer"]
    assert by_ref["sources"][0]["to"] == "/fraud/case?id=CASE-PQR-51204"
    assert "CASE-PQR-51204" in ask("what is happening with thandiwe")["answer"]


def test_the_case_on_screen_is_used_when_none_is_named():
    out = ask("what did the agents find on this case?", "CASE-PQR-51204")
    assert "Case Intake" in out["answer"] and "2 of 3 payment(s) can be recovered" in out["answer"] and "Funds Trace" in out["answer"] and "did not finish" in out["answer"]


def test_one_agent_deadlines_and_decisions():
    assert "30 Dec 2026" in ask("what did transaction classification say on CASE-PQR-51204")["answer"]
    due = ask("what is due on CASE-PQR-51204?")["answer"]
    assert due.index("30 Dec 2026") < due.index("14 Jan 2027")
    who = ask("who approved CASE-PQR-51204?")["answer"]
    assert "Approved" in who and "Lerato" in who and "Matches the customer's report" in who


def test_queue_questions():
    waiting = ask("which cases are waiting for me?")["answer"]
    assert "CASE-PQR-51204" in waiting and "CASE-PQR-50001" not in waiting          # mine first
    assert "CASE-PQR-50001" in ask("show escalated cases")["answer"]
    assert "CASE-PQR-51377" in ask("which cases have not started")["answer"]
    overview = ask("how many cases do I have?")["answer"]
    assert "3 card fraud case(s)" in overview and "R203,950.00" in overview


def test_how_to_answers_do_not_need_a_case():
    assert "Approve" in ask("how do I approve a gate?")["answer"]
    assert "Rerun case" in ask("how do I rerun a case")["answer"]
    assert "follows where each payment went" in ask("what does funds trace do?")["answer"]
    assert "Bank policies" in ask("where can I change the policies")["answer"]


def test_nothing_is_invented_when_there_is_no_match():
    out = ask("what is the weather in Durban")
    assert "could not match" in out["answer"] and out["suggestions"]
    assert "has not run" in ask("what did shadow credit recommend on CASE-PQR-51204")["answer"]
    assert "No decision has been recorded" in ask("who decided CASE-PQR-51377?")["answer"]


def test_route_needs_sign_in_and_answers(monkeypatch):
    app = create_app()
    client = TestClient(app)
    assert client.post("/api/assistant/ask", json={"message": "hi"}).status_code in (401, 403)
    app.dependency_overrides[current_actor] = fake_actor
    body = client.post("/api/assistant/ask", json={"message": "show escalated cases"}).json()
    assert "Ayesha Khan" in body["answer"] and body["name"] == "Vigil"


def test_a_configured_agent_words_the_answer_and_failure_falls_back(monkeypatch):
    from app.config import get_settings
    from app.services import purple_fabric
    monkeypatch.setattr(get_settings(), "assistant_asset_id", "asset-x", raising=False)
    monkeypatch.setattr(purple_fabric, "run_fields", lambda asset, fields: {"success": True, "outputText": "Worded by the agent: " + fields["context"][:10]})
    assert ask("show escalated cases")["mode"] == "agent"
    monkeypatch.setattr(purple_fabric, "run_fields", lambda asset, fields: {"success": False, "message": "down"})
    out = ask("show escalated cases")
    assert out["mode"] == "built-in" and "Ayesha Khan" in out["answer"]
