import json

import httpx

from app.services.evidence import CaseFile
from app.services.purple_fabric import ASSET_IDS, PurpleFabricClient, content_type_for_file, extract_output

BASE = "https://pf.test/"


def make_client(handler, **kwargs) -> PurpleFabricClient:
    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return PurpleFabricClient(http, BASE, poll_interval_seconds=0, **kwargs)


def test_extract_output_prefers_beautified_then_nested():
    assert extract_output({"response": {"beautified_output": "A", "output": {"output": "B"}}}) == "A"
    assert extract_output({"response": {"output": {"output": "B"}}}) == "B"
    assert extract_output({"response": {"output": "C"}}) == "C"
    assert extract_output({"output": {"output": "D"}}) == "D"
    assert extract_output({"result": {"text": "E"}}) == "E"
    # Never dumps a whole object as text.
    assert extract_output({"response": {"traces": [1, 2], "metrics": {"x": 1}}}) == ""


def test_content_types():
    assert content_type_for_file("a.PDF") == "application/pdf"
    assert content_type_for_file("a.docx").endswith("wordprocessingml.document")
    assert content_type_for_file("a.eml") == "message/rfc822"
    assert content_type_for_file("a.txt") == "application/octet-stream"


async def test_invoke_agent_happy_path_sends_multipart_and_polls():
    seen = {"polls": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/accesstoken/idxpdemo":
            assert request.headers["apikey"] == "KEY"
            assert request.headers["username"] == "user"
            assert request.headers["password"] == "pw"
            return httpx.Response(200, json={"access_token": "TOKEN"})
        if path.endswith("/genai"):
            assert ASSET_IDS["recognitionCheck"] in path
            assert request.headers["authorization"] == "Bearer TOKEN"
            assert request.headers["content-type"].startswith("multipart/form-data")
            body = request.content
            assert b'name="CASE_INTAKE_OUTPUT_TEXT"' in body and b"intake text" in body
            assert body.count(b'name="CASE_FILES_TEXT"') == 2
            assert b'filename="auth-log-51204.pdf"' in body and b"application/pdf" in body
            assert b'name="EMPTY_FIELD"' not in body
            return httpx.Response(200, json={"trace_id": "T1"})
        if path.endswith("/T1"):
            seen["polls"] += 1
            if seen["polls"] < 3:
                return httpx.Response(200, json={"status": "IN_PROGRESS"})
            return httpx.Response(200, json={"status": "COMPLETED", "response": {"beautified_output": '{"ok":true}'}})
        return httpx.Response(404)

    client = make_client(handler)
    result = await client.invoke_agent(
        "recognitionCheck",
        {"CASE_INTAKE_OUTPUT_TEXT": "intake text", "EMPTY_FIELD": "  "},
        [CaseFile(b"%PDF", "auth-log-51204.pdf"), CaseFile(b"doc", "viya-case-51204.docx"), CaseFile(b"", "empty.pdf")],
        "KEY", "user", "pw",
    )
    assert result == {"success": True, "outputText": '{"ok":true}'}
    assert seen["polls"] == 3


async def test_unknown_agent_key():
    client = make_client(lambda r: httpx.Response(500))
    result = await client.invoke_agent("nope", {}, [], "k", "u", "p")
    assert result == {"success": False, "message": "Unknown digital expert key: nope"}


async def test_auth_failure_is_reported_not_raised():
    client = make_client(lambda r: httpx.Response(401, text="bad creds"))
    result = await client.invoke_agent("caseIntake", {}, [], "k", "u", "p")
    assert result == {"success": False, "message": "Authentication failed: bad creds"}


async def test_invoke_http_error():
    def handler(request):
        if "accesstoken" in request.url.path:
            return httpx.Response(200, json={"access_token": "T"})
        return httpx.Response(502, text="upstream down")

    result = await make_client(handler).invoke_agent("caseIntake", {}, [CaseFile(b"x", "a.pdf")], "k", "u", "p")
    assert result == {"success": False, "message": "API HTTP 502: upstream down"}


async def test_agent_failure_status_and_timeout():
    def handler_factory(poll_payload):
        def handler(request):
            if "accesstoken" in request.url.path:
                return httpx.Response(200, json={"access_token": "T"})
            if request.url.path.endswith("/genai"):
                return httpx.Response(200, json={"trace_id": "T9"})
            return httpx.Response(200, json=poll_payload)
        return handler

    failed = await make_client(handler_factory({"status": "FAILED"})).invoke_agent(
        "caseIntake", {}, [CaseFile(b"x", "a.pdf")], "k", "u", "p")
    assert failed["success"] is False and "Server reported digital expert failure" in failed["message"]

    timed_out = await make_client(handler_factory({"status": "RUNNING"}), poll_max_attempts=2).invoke_agent(
        "caseIntake", {}, [CaseFile(b"x", "a.pdf")], "k", "u", "p")
    assert timed_out["success"] is False and "timed out" in timed_out["message"] and "T9" in timed_out["message"]


async def test_completed_without_extractable_output_returns_raw_payload():
    payload = {"status": "SUCCESS", "response": {"metrics": {"t": 1}}}

    def handler(request):
        if "accesstoken" in request.url.path:
            return httpx.Response(200, json={"access_token": "T"})
        if request.url.path.endswith("/genai"):
            return httpx.Response(200, json={"trace_id": "T2"})
        return httpx.Response(200, json=payload)

    result = await make_client(handler).invoke_agent("caseIntake", {}, [CaseFile(b"x", "a.pdf")], "k", "u", "p")
    assert result["success"] is True and json.loads(result["outputText"]) == payload


# ----------------------------------------------------------------------------- live agents: case_id, region_code, bank_name
from app.services.purple_fabric import BANKS, LIVE_AGENTS, asset_id_for, case_inputs, parse_output  # noqa: E402


def test_live_agents_are_the_nine_supplied():
    assert len(LIVE_AGENTS) == 9 and "documentGenerator" not in LIVE_AGENTS
    assert ASSET_IDS["caseIntake"] == "1a3cadb6-cfba-4af9-ac56-fd65b0045fee"
    assert ASSET_IDS["obligationCheck"] == "fda2a4dc-3d90-4497-a4e9-4c135a7db927"
    assert len({ASSET_IDS[k] for k in LIVE_AGENTS}) == 9


def test_case_inputs_order_and_bank_per_region():
    assert BANKS == {"AFR-SA": "PQR Bank Ltd", "APAC-IN": "ABC Bank Ltd", "EUR-UK": "XYZ Bank plc"}
    inputs = case_inputs(" CASE-PQR-51204 ", "afr-sa")
    assert list(inputs.items()) == [("case_id", "CASE-PQR-51204"), ("region_code", "AFR-SA"), ("bank_name", "PQR Bank Ltd")]
    assert case_inputs("C1", "APAC-IN")["bank_name"] == "ABC Bank Ltd"
    assert case_inputs("C1", "EUR-UK")["bank_name"] == "XYZ Bank plc"
    for bad in (("", "AFR-SA"), ("C1", None), ("C1", "LATAM-BR")):
        try:
            case_inputs(*bad)
        except ValueError:
            continue
        raise AssertionError(f"case_inputs{bad} should have been refused")


def test_parse_output_accepts_plain_fenced_and_wrapped_json():
    assert parse_output('{"a": 1}') == {"a": 1}
    assert parse_output('Here it is:\n```json\n{"a": 2}\n```\nDone.') == {"a": 2}
    assert parse_output('Result: {"a": {"b": 3}} end') == {"a": {"b": 3}}
    assert parse_output("no json here") is None and parse_output("[1, 2]") is None and parse_output("") is None


def test_asset_id_can_be_overridden_from_the_environment(monkeypatch):
    monkeypatch.setenv("PURPLEFABRIC_ASSET_TRANSACTION_CLASSIFICATION", "new-id")
    assert asset_id_for("transactionClassification") == "new-id"
    assert asset_id_for("caseIntake") == ASSET_IDS["caseIntake"] and asset_id_for("nope") is None


async def test_invoke_with_inputs_sends_three_text_fields_in_order():
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/accesstoken/idxpdemo":
            return httpx.Response(200, json={"access_token": "TOKEN"})
        if path.endswith("/genai"):
            assert ASSET_IDS["fundsTrace"] in path and request.headers["authorization"] == "Bearer TOKEN"
            body = request.content
            positions = [body.index(b'name="%s"' % f) for f in (b"case_id", b"region_code", b"bank_name")]
            assert positions == sorted(positions)
            assert b"CASE-XYZ-70011" in body and b"EUR-UK" in body and b"XYZ Bank plc" in body
            assert b"filename=" not in body and b"CASE_FILES_TEXT" not in body
            return httpx.Response(200, json={"trace_id": "T7"})
        if path.endswith("/T7"):
            return httpx.Response(200, json={"status": "COMPLETED", "response": {"beautified_output": '{"hops":[]}'}})
        return httpx.Response(404)

    result = await make_client(handler).invoke_with_inputs("fundsTrace", case_inputs("CASE-XYZ-70011", "EUR-UK"), "KEY", "user", "pw")
    assert result == {"success": True, "assetId": ASSET_IDS["fundsTrace"], "traceId": "T7", "outputText": '{"hops":[]}'}


async def test_invoke_with_inputs_refuses_unknown_agent_and_missing_input():
    client = make_client(lambda r: httpx.Response(500))
    no_agent = await client.invoke_with_inputs("documentGenerator", case_inputs("C1", "AFR-SA"), "k", "u", "p")
    assert no_agent["success"] is False and "No live Purple Fabric digital expert" in no_agent["message"]
    missing = await client.invoke_with_inputs("caseIntake", {"case_id": "C1", "region_code": "AFR-SA"}, "k", "u", "p")
    assert missing["success"] is False and "bank_name" in missing["message"]


def test_an_answer_inside_a_database_error_is_recovered_whole():
    from app.services.purple_fabric import recover_output
    answer = {"agent": "obligation-check", "caseRef": "CASE-PQR-51204", "summary": {"total": 7, "owed": 1}, "basis": "What is the bank's own written rule? {see RI-SA-8}"}
    wrapped = ('Obligation Check tool-error SQL_Query-db Write query failed: (psycopg2.errors.SyntaxError) syntax error at or near "own"\n'
               "[SQL: insert into agent_runs (agent_key, input, output) select 'obligation-check', jsonb_build_object('case_ref', c.reference), '"
               + json.dumps(answer) + "'::jsonb from cases c]")
    out = parse_output(wrapped)
    assert out.pop("_recovered").startswith("Obligation Check tool-error") and out == answer
    assert "_recovered" not in parse_output('Result: {"a": 1} end')                  # prose around an answer is not an error
    assert recover_output("no answer here") is None and recover_output("{broken") is None
