"""A rerun forgets the earlier attempts of the agent and of the agents after it in the same stage, never the ones before."""
from app.services import pipeline


def test_forget_runs_removes_agent_and_the_ones_after_it(monkeypatch):
    calls = []

    def fake_execute(sql, params=None):
        calls.append((sql, params))
        return 2

    monkeypatch.setattr(pipeline.db, "execute", fake_execute)
    n = pipeline.forget_runs("case-1", 3, "transaction-classification")
    assert n == 2
    sql, params = calls[0]
    assert "delete from" in sql and params[0] == "case-1"
    assert params[1] == ["transaction-classification", "funds-trace"]        # itself and the agent after it; nothing before
    assert "stage" not in sql                                                  # the agents' own rows carry another stage number
    assert "not in ('queued', 'running')" in sql


def test_forget_runs_second_agent_keeps_the_first(monkeypatch):
    calls = []
    monkeypatch.setattr(pipeline.db, "execute", lambda sql, params=None: calls.append(params) or 1)
    pipeline.forget_runs("case-1", 1, "recognition-check")
    assert calls[0][1] == ["recognition-check"]                                 # case-intake stays: recognition check reads it


def test_forget_runs_unknown_agent_touches_nothing(monkeypatch):
    monkeypatch.setattr(pipeline.db, "execute", lambda *a, **k: (_ for _ in ()).throw(AssertionError("must not run SQL")))
    assert pipeline.forget_runs("case-1", 2, "funds-trace") == 0               # funds-trace is not a stage-2 agent
