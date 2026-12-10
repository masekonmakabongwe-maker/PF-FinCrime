"""The live stage runner: rows queued per live agent, results written, the gate reached only when all succeed."""
from app.services import pipeline, purple_fabric

from types import SimpleNamespace


def login(country_code):
    return SimpleNamespace(membership=SimpleNamespace(country_code=country_code))


# the case's own region_code is deliberately different: the inputs follow the login
CASE = pipeline.with_login({"id": "c1", "client_id": "b1", "reference": "CASE-PQR-51204", "region_code": "EUR-UK", "stage": 0,
                            "stage_status": "idle", "status": "open"}, login("ZA"))
INPUTS = {"case_id": "CASE-PQR-51204", "region_code": "AFR-SA", "bank_name": "PQR Bank Ltd"}


class FakeDb:
    """Records every statement; answers the few reads the live runner makes."""

    def __init__(self, latest=None, case=None):
        self.statements, self.latest, self.case, self.n = [], latest or [], case, 0

    def one(self, sql, params=None):
        self.statements.append((" ".join(sql.split()), params))
        if "count(*)" in sql:
            return {"n": 0}
        if "insert into" in sql:
            self.n += 1
            return {"id": f"run{self.n}", "agent_key": params[3]}
        if "select stage, stage_status from cases" in sql:
            return self.case
        return None

    def query(self, sql, params=None):
        self.statements.append((" ".join(sql.split()), params))
        return self.latest if "distinct on (agent_key)" in sql else []

    def execute(self, sql, params=None):
        self.statements.append((" ".join(sql.split()), params))
        return 1

    @staticmethod
    def jsonb(value):
        return value

    def sql(self, needle):
        return [s for s in self.statements if needle in s[0]]


def use(monkeypatch, fake, results):
    calls = []
    monkeypatch.setattr(pipeline, "db", fake)
    monkeypatch.setattr(pipeline, "mode", lambda: "live")
    monkeypatch.setattr(pipeline, "_extract_parties", lambda case_id: None)
    monkeypatch.setattr(pipeline, "_copy_facts", lambda case_id, key, output: calls.append(("facts", key, output)))
    monkeypatch.setattr(pipeline, "_agent_saved_result", lambda case_id, key, run_id: True)   # the agent saved its row (the normal case)

    def run(agent_key, inputs):
        calls.append((agent_key, inputs))
        return results[agent_key]
    monkeypatch.setattr(purple_fabric, "run_with_inputs", run)
    return calls


def test_live_agents_per_stage():
    assert pipeline.live_agent_keys(1) == ["case-intake", "recognition-check"]
    assert pipeline.live_agent_keys(3) == ["transaction-classification", "funds-trace"]
    assert pipeline.live_agent_keys(5) == ["chargeback-preparation", "recall-and-repatriation"]
    assert pipeline.live_agent_keys(6) == ["obligation-check"]       # no live document generator yet


def test_queue_stage_live_inserts_one_row_per_agent_with_the_inputs(monkeypatch):
    fake = FakeDb()
    use(monkeypatch, fake, {})
    rows = pipeline.queue_stage(CASE, 1, "u1")
    assert [(r["agent_key"], r["live"], r["inputs"]) for r in rows] == [("case-intake", True, INPUTS), ("recognition-check", True, INPUTS)]
    inserted = fake.sql("insert into")
    assert len(inserted) == 2 and inserted[0][1][7]["case_id"] == "CASE-PQR-51204" and inserted[0][1][7]["mode"] == "live"
    assert inserted[0][1][7]["asset_id"] == purple_fabric.ASSET_IDS["caseIntake"]
    assert fake.sql("update cases set stage = %s, stage_status = 'running'")


def test_inputs_follow_the_login(monkeypatch):
    use(monkeypatch, FakeDb(), {})
    case = {"reference": "CASE-1", "region_code": "AFR-SA"}
    assert pipeline.live_inputs(pipeline.with_login(dict(case), login("ZA"))) == {"case_id": "CASE-1", "region_code": "AFR-SA", "bank_name": "PQR Bank Ltd"}
    assert pipeline.live_inputs(pipeline.with_login(dict(case), login("in"))) == {"case_id": "CASE-1", "region_code": "APAC-IN", "bank_name": "ABC Bank Ltd"}
    assert pipeline.live_inputs(pipeline.with_login(dict(case), login("GB"))) == {"case_id": "CASE-1", "region_code": "EUR-UK", "bank_name": "XYZ Bank plc"}


def test_queue_stage_live_refuses_a_login_without_a_region(monkeypatch):
    use(monkeypatch, FakeDb(), {})
    try:
        pipeline.queue_stage(pipeline.with_login({**CASE}, login("BR")), 1, "u1")
    except pipeline.PipelineError as exc:
        assert exc.status == 422 and "login" in exc.message
    else:
        raise AssertionError("expected a PipelineError")


def test_finish_live_writes_results_and_reaches_the_gate(monkeypatch):
    fake = FakeDb(latest=[{"agent_key": "case-intake", "status": "succeeded"}, {"agent_key": "recognition-check", "status": "succeeded"}],
                  case={"stage": 1, "stage_status": "running"})
    calls = use(monkeypatch, fake, {
        "caseIntake": {"success": True, "outputText": '```json\n{"customer": "Sipho", "citations": [{"id": 1}]}\n```', "traceId": "T1"},
        "recognitionCheck": {"success": True, "outputText": "plain text, not json", "traceId": "T2"},
    })
    rows = [{"id": "run1", "agent_key": "case-intake", "stage": 1, "live": True, "inputs": INPUTS},
            {"id": "run2", "agent_key": "recognition-check", "stage": 1, "live": True, "inputs": INPUTS}]
    pipeline._finish_live("c1", rows)   # the old blocking path; production uses live_runner (step runner)
    assert [c for c in calls if c[0] != "facts"] == [("caseIntake", INPUTS), ("recognitionCheck", INPUTS)]
    done = fake.sql("set status = 'succeeded'")
    assert done[0][1][0] == {"customer": "Sipho", "citations": [{"id": 1}]} and done[0][1][2] == [{"id": 1}]
    assert done[1][1][0] is None and done[1][1][1] == "plain text, not json"
    assert [s[1][0] for s in fake.sql("set pf_trace_id")] == ["T1", "T2"]
    assert fake.sql("set stage_status = 'awaiting_gate'") and not fake.sql("status = 'failed'")


def test_finish_live_runs_one_agent_at_a_time_and_starts_each_clock_when_it_starts(monkeypatch):
    fake = FakeDb(latest=[{"agent_key": "case-intake", "status": "succeeded"}, {"agent_key": "recognition-check", "status": "succeeded"}],
                  case={"stage": 1, "stage_status": "running"})
    use(monkeypatch, fake, {"caseIntake": {"success": True, "outputText": "{}", "traceId": None}, "recognitionCheck": {"success": True, "outputText": "{}", "traceId": None}})
    rows = [{"id": "run1", "agent_key": "case-intake", "stage": 1, "live": True, "inputs": INPUTS},
            {"id": "run2", "agent_key": "recognition-check", "stage": 1, "live": True, "inputs": INPUTS}]
    pipeline._finish_live("c1", rows)   # the old blocking path; production uses live_runner (step runner)
    order = [("start" if "set status = 'running'" in sql else "done", params[-1]) for sql, params in fake.statements
             if "set status = 'running'" in sql or "set status = 'succeeded'" in sql]
    # Recognition Check is marked running only after Case Intake has succeeded, and started_at is reset at that moment
    assert order == [("start", "run1"), ("done", "run1"), ("start", "run2"), ("done", "run2")]
    assert all("started_at = now()" in s[0] for s in fake.sql("set status = 'running'"))


def test_finish_live_failure_stops_the_case_and_does_not_run_the_agent_that_depends_on_it(monkeypatch):
    fake = FakeDb(latest=[{"agent_key": "case-intake", "status": "failed"}, {"agent_key": "recognition-check", "status": "succeeded"}],
                  case={"stage": 1, "stage_status": "running"})
    calls = use(monkeypatch, fake, {
        "caseIntake": {"success": False, "message": "API HTTP 502: upstream down", "traceId": None},
        "recognitionCheck": {"success": True, "outputText": '{"recognitionResult": "no_match"}', "traceId": "T2"},
    })
    rows = [{"id": "run1", "agent_key": "case-intake", "stage": 1, "live": True, "inputs": INPUTS},
            {"id": "run2", "agent_key": "recognition-check", "stage": 1, "live": True, "inputs": INPUTS}]
    pipeline._finish_live("c1", rows)   # the old blocking path; production uses live_runner (step runner)
    assert [c[0] for c in calls if c[0] != "facts"] == ["caseIntake"]          # Recognition Check never starts
    failed = fake.sql("set status = 'failed'")
    assert failed and failed[0][1] == ("API HTTP 502: upstream down", "run1")
    skipped = fake.sql("set status = 'cancelled'")
    assert skipped and skipped[0][1][1] == "run2" and "depends on Case Intake" in skipped[0][1][0]
    assert not fake.sql("set stage_status = 'awaiting_gate'") and fake.sql("set stage_status = 'stopped'")


def test_finish_live_fails_the_agent_that_did_not_save_its_result_and_stops_the_chain(monkeypatch):
    """The agent answered, but its own result row never reached the runs table (its Store step failed).
    The next agent reads that row, so it must not run; the findings we recovered stay on the row."""
    fake = FakeDb(latest=[{"agent_key": "case-intake", "status": "failed"}, {"agent_key": "recognition-check", "status": "cancelled"}],
                  case={"stage": 1, "stage_status": "running"})
    calls = use(monkeypatch, fake, {
        "caseIntake": {"success": True, "outputText": 'case-intake tool-error SQL_Query-db (CFDM_DB_PF) [{"status": "completed", "caseRef": "CASE-PQR-51204"}]', "traceId": "T1"},
        "recognitionCheck": {"success": True, "outputText": '{"recognitionResult": "no_match"}', "traceId": "T2"},
    })
    monkeypatch.setattr(pipeline, "_agent_saved_result", lambda case_id, key, run_id: False)
    rows = [{"id": "run1", "agent_key": "case-intake", "stage": 1, "live": True, "inputs": INPUTS},
            {"id": "run2", "agent_key": "recognition-check", "stage": 1, "live": True, "inputs": INPUTS}]
    pipeline._finish_live("c1", rows)   # the old blocking path; production uses live_runner (step runner)
    assert [c[0] for c in calls if c[0] != "facts"] == ["caseIntake"]          # Recognition Check never starts
    failed = fake.sql("set status = 'failed'")
    assert failed and failed[0][1][-1] == "run1" and "did not save its result" in failed[0][1][0]
    assert not fake.sql("set status = 'succeeded'")
    skipped = fake.sql("set status = 'cancelled'")
    assert skipped and skipped[0][1][1] == "run2"
    assert not fake.sql("set stage_status = 'awaiting_gate'") and fake.sql("set stage_status = 'stopped'")
