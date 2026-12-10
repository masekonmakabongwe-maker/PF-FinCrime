"""Cron endpoint for serverless hosting (Vercel Cron calls it every minute).

GET /api/internal/tick
  - live agent chain: every case with an agent queued or running takes its next steps, so a stage
    keeps moving with nobody watching (while someone watches, their screen's polling does it sooner);
  - inbound mail: one IMAP poll when INBOX_MODE includes imap;
  - every SWEEP_EVERY_MINUTES: the sweeps that a long-running process does at startup.

Protected by CRON_SECRET: Vercel sends `Authorization: Bearer <CRON_SECRET>` on cron calls.
Without CRON_SECRET set the endpoint refuses every call.
"""
from __future__ import annotations

import hmac
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Header, HTTPException, Query, status

from ..config import get_settings
from ..services import housekeeping, live_runner, mailbox, pipeline

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/internal", tags=["internal"])


def _authorised(authorization: str | None) -> bool:
    secret = get_settings().cron_secret.strip()
    if not secret or not authorization:
        return False
    return hmac.compare_digest(authorization.strip(), f"Bearer {secret}")


@router.get("/tick", include_in_schema=False)
def tick(authorization: str | None = Header(default=None), sweep: bool = Query(default=False)):
    if not _authorised(authorization):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "cron secret required")
    out: dict = {"mode": pipeline.mode()}
    if pipeline.mode() == "live":
        try:
            out["cases_advanced"] = live_runner.tick_all()
            out["stale_failed"] = pipeline.fail_stale_live()
        except Exception:  # noqa: BLE001
            log.exception("tick: live runner")
            out["live_error"] = True
    if "imap" in mailbox.modes():
        try:
            out["mail"] = mailbox.imap_poll()
        except Exception:  # noqa: BLE001
            log.exception("tick: mailbox poll")
            out["mail_error"] = True
    if sweep or datetime.now(timezone.utc).minute % housekeeping.SWEEP_EVERY_MINUTES == 0:
        out["sweeps"] = housekeeping.startup_sweeps()
    return out
