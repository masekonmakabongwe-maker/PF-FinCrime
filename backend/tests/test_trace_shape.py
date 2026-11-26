"""The live Funds Trace answer (items, counterparties) becomes the nodes and hops the money trail reads."""
import json
from pathlib import Path
from types import SimpleNamespace

from app.services import money_trail, trace_shape

FIX = Path(__file__).parent / "fixtures"


def live(persona: str, agent: str) -> dict:
    return json.loads((FIX / f"live_{persona}_{agent}.json").read_text(encoding="utf-8"))


def converted(persona: str) -> dict:
    return trace_shape.normalise(live(persona, "funds-trace"), live(persona, "transaction-classification"), live(persona, "recall-and-repatriation"))


def test_an_output_that_already_has_hops_is_left_alone():
    mock = {"hops": [{"hopId": "H-1"}], "nodes": []}
    assert trace_shape.normalise(mock) is mock
    assert trace_shape.normalise(None) is None and trace_shape.normalise({"applicability": "not-applicable", "items": []}) == {"applicability": "not-applicable", "items": []}


def test_card_payment_and_transfer_become_two_hops():          # SA004: one card payment (chargeback) and one EFT (recall)
    t = converted("SA004")
    hops = {h["hopId"]: h for h in t["hops"]}
    assert len(hops) == 2
    card = next(h for h in hops.values() if h["authRefs"] == ["AUTH-53042-01"])
    eft = next(h for h in hops.values() if h["authRefs"] == ["EFT-53042-02"])
    assert (card["amount"], card["currency"], card["toType"], card["recommendedAction"]) == (48750.0, "ZAR", "merchant", "chargeback")
    assert (eft["amount"], eft["toType"], eft["recommendedAction"], eft["heldAtTrace"]) == (95000.0, "bank", "recall", 95000.0)
    assert eft["institution"] == "Counterparty Bank A" and eft["accountRef"] == "CPB-A-****6203"
    assert card["at"] and eft["at"] and {n["id"] for n in t["nodes"]} >= {"N-CUST", card["toNode"], eft["toNode"]}


def test_payments_to_the_same_account_are_one_hop_and_onward_money_is_its_own_hop():   # IN002
    t = converted("IN002")
    by_ref = {tuple(h["authRefs"]): h for h in t["hops"]}
    leg_a = by_ref[("AUTH-61890-01", "AUTH-61890-02")]
    leg_b = by_ref[("AUTH-61890-03",)]
    onward = by_ref[()]
    assert leg_a["amount"] == 100500.0 and leg_a["heldAtTrace"] == 46500.0 and leg_a["recommendedAction"] == "recall"
    assert leg_b["amount"] == 35000.0 and leg_b["heldAtTrace"] == 35000.0
    assert onward["fromNode"] == leg_a["toNode"] and onward["amount"] == 54000.0 and onward["toType"] == "unknown"
    assert trace_shape.normalise(live("IN002", "funds-trace"))["hops"][0]["hopId"] == t["hops"][0]["hopId"]      # ids do not depend on the other agents


class FakeDb:
    def __init__(self, outputs):
        self.outputs = outputs

    def query(self, sql, params=None):
        if "distinct on (agent_key)" in sql:
            return [{"agent_key": k, "output": v} for k, v in self.outputs.items()]
        return []

    def one(self, sql, params=None):
        return {"name": "ABC Bank Ltd"} if "from clients" in sql else None


def test_the_money_trail_is_available_for_a_live_funds_trace(monkeypatch):
    outputs = {a: live("IN002", a) for a in ("funds-trace", "transaction-classification", "recall-and-repatriation")}
    monkeypatch.setattr(money_trail, "db", FakeDb(outputs))
    case = {"id": "c1", "client_id": "b1", "reference": "CASE-ABC-61890", "stage": 3, "stage_status": "awaiting_gate", "currency": "INR", "disputed_total": 135500, "region_code": "APAC-IN"}
    actor = SimpleNamespace(membership=SimpleNamespace(role="case_handler"), read_only=False)
    trail = money_trail.build(case, actor)
    assert trail["available"] is True and trail["reason"] is None
    assert len(trail["hops"]) == 3 and len(trail["nodes"]) >= 4
    assert trail["totals"]["disputed"] == 135500.0 and trail["totals"]["recoverable"] == 135500.0
    leg_a = next(h for h in trail["hops"] if h["authRefs"] == ["AUTH-61890-01", "AUTH-61890-02"])
    assert leg_a["amount_at_bank"] == 46500.0 and leg_a["moved_on_amount"] == 54000.0 and leg_a["status"] == "identified"
