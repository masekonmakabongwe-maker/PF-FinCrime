"""The Vercel deployment files stay consistent with the app (DEPLOY-VERCEL.md)."""
import importlib
import json
import re
import tomllib
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
PYPROJECT = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
VERCEL = json.loads((ROOT / "vercel.json").read_text(encoding="utf-8"))


def _names(lines):
    return sorted(re.split(r"[<>=\[ ;#]", line.strip(), maxsplit=1)[0].lower() for line in lines if line.strip() and not line.strip().startswith("#"))


def test_vercel_installs_what_the_backend_needs():
    wanted = _names((ROOT / "backend" / "requirements.txt").read_text(encoding="utf-8").splitlines())
    wanted.remove("uvicorn")                                   # Vercel runs the app itself
    assert _names(PYPROJECT["project"]["dependencies"]) == wanted


def test_entrypoint_is_the_app_and_is_the_function_configured():
    module, _, variable = PYPROJECT["tool"]["vercel"]["entrypoint"].partition(":")
    assert (ROOT / (module.replace(".", "/") + ".py")).is_file() and variable == "app"
    function = VERCEL["functions"][module.replace(".", "/") + ".py"]
    assert function["maxDuration"] <= 300                      # the most a Hobby project accepts; a larger value fails the deployment there
    for needed in ("frontend/dist", "frontend/landing", "backend/evidence", "backend/app"):
        assert needed not in function["excludeFiles"]          # the function reads these at run time
    assert (ROOT / PYPROJECT["tool"]["vercel"]["scripts"]["build"].split()[-1]).is_file()


def test_on_vercel_start_up_does_no_repairs_and_keeps_a_small_pool(monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.delenv("DB_POOL_MAX", raising=False)
    from app import main
    from app.config import get_settings
    from app.services import pipeline
    assert get_settings().serverless
    ran = []
    for step in ("repair_wrapped_outputs", "mirror_history_runs", "heal_all"):
        monkeypatch.setattr(pipeline, step, lambda step=step: ran.append(step) or 0)
    monkeypatch.setattr(main, "_extract_missing_parties", lambda: ran.append("parties") or 0)
    with TestClient(main.create_app()) as client:
        assert client.get("/api/health").status_code == 200
    assert ran == []
    monkeypatch.setattr(get_settings(), "startup_repairs", True, raising=False)       # STARTUP_REPAIRS=true forces them
    with TestClient(main.create_app()):
        pass
    assert ran == ["repair_wrapped_outputs", "mirror_history_runs", "heal_all", "parties"]


def test_cron_route_is_closed_without_its_secret(monkeypatch):
    from app.main import create_app
    from app.services import mailbox
    client = TestClient(create_app())
    monkeypatch.delenv("CRON_SECRET", raising=False)
    assert client.get("/api/cron/mail-poll").status_code == 404
    monkeypatch.setenv("CRON_SECRET", "s3cret")
    assert client.get("/api/cron/mail-poll").status_code == 401
    assert client.get("/api/cron/mail-poll", headers={"Authorization": "Bearer wrong"}).status_code == 401
    monkeypatch.setattr(mailbox, "modes", lambda: {"imap"})
    monkeypatch.setattr(mailbox, "imap_poll", lambda: {"fetched": 0})
    assert client.get("/api/cron/mail-poll", headers={"Authorization": "Bearer s3cret"}).json() == {"fetched": 0}


def test_the_app_imports_the_way_vercel_imports_it(monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT))
    assert type(importlib.import_module("backend.app.main").app).__name__ == "FastAPI"
