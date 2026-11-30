from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse

from ..config import Settings, get_settings
from ..deps.auth import Actor, current_membership, require
from ..services import db
from ..schemas import AgentRunRequest
from ..services.evidence import case_number_from_id, get_case_files
from ..services.purple_fabric import LIVE_AGENTS, PurpleFabricClient, case_inputs, region_for_login

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/fraud", tags=["fraud"])


def get_purple_fabric(request: Request) -> PurpleFabricClient:
    return request.app.state.purple_fabric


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
        "select reference, region_code from cases where client_id = %s and suite = 'fraud' and (reference = %s or reference like %s)",
        (actor.client_id, body.case_id, f"%-{case_num}"),
    )
    if not owned:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Case not found in your client")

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
                inputs = case_inputs(owned.get("reference"), region)
            except ValueError as exc:
                return _error(422, str(exc))
            result = await purple_fabric.invoke_with_inputs(body.agent_key, inputs, api_key, username, password)
            return {**result, "inputs": inputs, "filesUsed": []}

        case_files = get_case_files(body.agent_key, case_num, body.case_id or case_num, settings.evidence_dir)

        result = await purple_fabric.invoke_agent(
            body.agent_key,
            body.upstream_outputs or {},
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
        return _error(500, str(exc))
