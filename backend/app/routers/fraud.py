from __future__ import annotations

import logging
import re

import httpx

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse

from ..config import Settings, get_settings
from ..deps.auth import Actor, current_membership, require, guard_case
from ..services import db
from ..schemas import AgentRunRequest
from ..services.evidence import case_number_from_id, get_case_files
from ..services.purple_fabric import LIVE_AGENTS, PurpleFabricClient, case_inputs, region_for_login

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/fraud", tags=["fraud"])


async def get_purple_fabric(request: Request):
    """The app's shared client when the startup hook made one; otherwise one for this request
    (serverless hosts may not run the startup hook)."""
    shared = getattr(request.app.state, "purple_fabric", None)
    if shared is not None:
        yield shared
        return
    s = get_settings()
    async with httpx.AsyncClient(timeout=s.http_timeout_seconds) as http:
        yield PurpleFabricClient(http, base_url=s.purplefabric_base_url, tenant=s.purplefabric_tenant,
                                 poll_interval_seconds=s.poll_interval_seconds, poll_max_attempts=s.poll_max_attempts)


MAX_UPSTREAM_CHARS = 60_000      # per earlier agent's output passed on


def server_upstream(case_id, agent_key: str) -> dict[str, str]:
    """Security fix F9: the earlier agents' outputs an agent is given come from what those agents
    really returned for this case (the latest successful run of each, from the runs table), never
    from the request body, which anyone signed in could fill with invented facts. Each is capped."""
    from ..services.pipeline import RUNS
    rows = db.query(
        f"""select distinct on (agent_key) agent_key, output_text from {RUNS}
             where case_id = %s and status = 'succeeded' and agent_key <> %s and output_text is not null
             order by agent_key, started_at desc""",
        (case_id, agent_key),
    )
    # the runs table names agents case-intake; the agents' own inputs use caseIntake
    return {re.sub(r"-(\w)", lambda m: m.group(1).upper(), r["agent_key"]): r["output_text"][:MAX_UPSTREAM_CHARS] for r in rows}


def _error(status_code: int, message: str) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"success": False, "message": message})


@router.post("/run-agent")
async def run_agent(
    body: AgentRunRequest,
    settings: Settings = Depends(get_settings),
    purple_fabric: PurpleFabricClient = Depends(get_purple_fabric),
    actor: Actor = Depends(current_membership("fraud", min_role="case_handler")),
):
    if not body.agent_key.strip():
        return _error(400, "Invalid request payload. AgentKey is required.")
    # The case must belong to the caller's bank. The suite still sends its own
    # persona id (FNB-51204); the database reference ends with the same number.
    require(actor, "open_suite", suite="fraud")
    case_num = case_number_from_id(body.case_id)
    owned = db.one(
        "select id, reference, region_code from cases where client_id = %s and suite = 'fraud' and (reference = %s or reference like %s)",
        (actor.client_id, body.case_id, f"%-{case_num}"),
    )
    if not owned:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Case not found in your client")
    guard_case(actor, owned["id"])

    logger.info("Received request to run agent '%s' for case '%s'", body.agent_key, body.case_id)

    try:
        api_key = settings.purplefabric_api_key
        username = settings.purplefabric_username
        password = settings.purplefabric_password
        if not (api_key.strip() and username.strip() and password.strip()):
            logger.error(
                "Purple Fabric credentials are not configured. Set PURPLEFABRIC_API_KEY, "
                "PURPLEFABRIC_USERNAME and PURPLEFABRIC_PASSWORD as environment variables "
                "(or in backend/.env for local development). Never commit real values."
            )
            return _error(500, "PurpleFabric API credentials are not configured on this server. See README for setup.")

        if body.agent_key in LIVE_AGENTS:
            # The nine live agents read the case themselves: they take case_id (the
            # case reference) plus region_code and bank_name of the signed-in user's
            # bank, and no files.
            try:
                region = region_for_login(actor.membership.country_code if actor.membership else None)
                inputs = case_inputs(owned.get("reference"), region, actor.membership.client_name if actor.membership else None)
            except ValueError as exc:
                return _error(422, str(exc))
            result = await purple_fabric.invoke_with_inputs(body.agent_key, inputs, api_key, username, password)
            return {**result, "inputs": inputs, "filesUsed": []}

        case_files = get_case_files(body.agent_key, case_num, body.case_id or case_num, settings.evidence_dir)

        result = await purple_fabric.invoke_agent(
            body.agent_key,
            server_upstream(owned["id"], body.agent_key),      # F9: never what the browser sent
            case_files,
            api_key,
            username,
            password,
        )
        # The real filenames actually sent, whatever shape the result took
        # (success / timeout / error), so the UI shows what an agent really used.
        return {**result, "filesUsed": [f.file_name for f in case_files]}
    except Exception as exc:  # noqa: BLE001
        logger.exception("Error executing agent '%s' for case '%s'", body.agent_key, body.case_id)
        return _error(500, "The agent call failed on the server. The details are in the server log.")   # F11: no internals
