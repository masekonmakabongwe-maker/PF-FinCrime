"""The six-stage card-fraud chain as data (pipeline contract, section 1).

One row per stage: the screen the gate belongs to, the agents that run in it, and
who may decide the gate. `deps.auth.can` enforces the role rule; the text here is
for the UI and for messages.
"""
from __future__ import annotations

STAGES: list[dict] = [
    {"stage": 1, "screen_key": "gate-1-confirm-intake", "agent_keys": ["case-intake", "recognition-check"],
     "title": "Case Summary", "gate_role": "case_handler", "gate_rule": "case handler"},
    {"stage": 2, "screen_key": "gate-2-confirm-fraud-assessment", "agent_keys": ["fraud-assessment"],
     "title": "Fraud Assessment", "gate_role": "case_handler", "gate_rule": "case handler"},
    {"stage": 3, "screen_key": "gate-3-confirm-recovery-routes", "agent_keys": ["transaction-classification", "funds-trace"],
     "title": "Recovery Assessment", "gate_role": "case_handler", "gate_rule": "case handler"},
    {"stage": 4, "screen_key": "gate-4-customer-position", "agent_keys": ["shadow-credit"],
     "title": "Customer Position", "gate_role": "case_handler",
     "gate_rule": "handler up to handler_limit, senior up to senior_limit, client admin any amount"},
    {"stage": 5, "screen_key": "gate-5-send-recovery-actions", "agent_keys": ["chargeback-preparation", "recall-and-repatriation"],
     "title": "Recovery Actions", "gate_role": "case_handler", "gate_rule": "case handler"},
    {"stage": 6, "screen_key": "gate-6-confirm-obligations-and-documents", "agent_keys": ["obligation-check", "document-generator"],
     "title": "Obligations and Closure", "gate_role": "senior_case_handler", "gate_rule": "senior case handler or client admin"},
]

LAST_STAGE = STAGES[-1]["stage"]

# the two keys whose camel form is not a plain case change
_CAMEL_SPECIAL = {"recall-and-repatriation": "recallRepatriation"}
_KEBAB_SPECIAL = {v: k for k, v in _CAMEL_SPECIAL.items()}


def stage_row(stage: int) -> dict | None:
    return next((s for s in STAGES if s["stage"] == stage), None)


def screen_key(stage: int) -> str | None:
    s = stage_row(stage)
    return s["screen_key"] if s else None


def stage_of(key: str) -> int | None:
    """Stage number of a screen key or of an agent key."""
    for s in STAGES:
        if s["screen_key"] == key or key in s["agent_keys"]:
            return s["stage"]
    return None


def agent_keys(stage: int) -> list[str]:
    s = stage_row(stage)
    return list(s["agent_keys"]) if s else []


def agent_title(agent_key: str) -> str:
    """case-intake -> Case Intake, recall-and-repatriation -> Recall and Repatriation."""
    return " ".join(w if w == "and" else w.capitalize() for w in agent_key.split("-"))


def camel(agent_key: str) -> str:
    """case-intake -> caseIntake, recall-and-repatriation -> recallRepatriation."""
    if agent_key in _CAMEL_SPECIAL:
        return _CAMEL_SPECIAL[agent_key]
    parts = agent_key.replace("_", "-").split("-")
    return parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


def kebab(camel_key: str) -> str:
    """caseIntake -> case-intake, recallRepatriation -> recall-and-repatriation."""
    if camel_key in _KEBAB_SPECIAL:
        return _KEBAB_SPECIAL[camel_key]
    out = []
    for ch in camel_key:
        if ch.isupper():
            out.append("-" + ch.lower())
        else:
            out.append(ch)
    return "".join(out)


# ----------------------------------------------------------------------------- which runs table
def runs_table() -> str:
    """Where agent attempts are written and read.

    AGENT_MODE=mock  demo_case_runs: the mock runner's own table (same columns as agent_runs).
                     agent_runs stays untouched for the live agents and their owner's tests.
    AGENT_MODE=live  agent_runs.
    """
    from ..config import get_settings
    return "demo_case_runs" if (get_settings().agent_mode or "mock").lower() == "mock" else "agent_runs"


RUNS = runs_table()


ZONES = {"AFR-SA": "Africa/Johannesburg", "APAC-IN": "Asia/Kolkata", "EUR-UK": "Europe/London"}


def zone_for(region_code: str | None) -> str:
    """The bank's time zone for a region code; screens show case times in it, not the viewer's."""
    return ZONES.get((region_code or "").upper(), "UTC")
