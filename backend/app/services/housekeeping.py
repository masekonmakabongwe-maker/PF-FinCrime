"""Sweeps that used to run only when the backend started.

In one long-running process (local, Docker) they run once at startup, as before. On Vercel there
is no stable startup (every cold start would repeat them and delay the first request), so the cron
tick (routers/internal.py) runs them instead, every SWEEP_EVERY_MINUTES.
"""
from __future__ import annotations

import logging

from . import db, pipeline

log = logging.getLogger(__name__)

SWEEP_EVERY_MINUTES = 10


def startup_sweeps() -> dict[str, int]:
    """Repair wrapped answers, mirror history runs, heal cases, extract parties. Never raises."""
    done: dict[str, int] = {}
    try:
        done["repaired"] = pipeline.repair_wrapped_outputs()
        if done["repaired"]:
            log.warning("sweep: %d agent answer(s) read out of an error message", done["repaired"])
    except Exception:  # noqa: BLE001
        log.exception("sweep: wrapped agent answers could not be repaired")
    try:
        done["mirrored"] = pipeline.mirror_history_runs()
        if done["mirrored"]:
            log.warning("sweep: %d agent run(s) of the history cases made visible in live mode", done["mirrored"])
    except Exception:  # noqa: BLE001
        log.exception("sweep: history runs could not be copied")
    try:
        done["healed"] = pipeline.heal_all()
        if done["healed"]:
            log.warning("sweep: %d case(s) healed", done["healed"])
    except Exception:  # noqa: BLE001
        log.exception("sweep: heal failed")
    try:
        from . import intel as intel_service
        n = 0
        for c in db.query("select id, client_id, reference, currency from cases k where not exists (select 1 from case_parties p where p.case_id = k.id) and exists (select 1 from case_sources s where s.case_id = k.id)"):
            intel_service.extract_case(c)
            n += 1
        done["parties"] = n
    except Exception:  # noqa: BLE001
        log.exception("sweep: party extraction failed")
    return done
