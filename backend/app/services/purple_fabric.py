"""Purple Fabric integration: authenticate, invoke an agent asset, poll for its output."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from pathlib import PurePath
from typing import Any

import httpx

from .evidence import CaseFile

logger = logging.getLogger(__name__)

# Agent asset IDs of the card-fraud agents in the Purple Fabric workspace
# (tenant idxpdemo), as supplied on 27 Nov 2026 (seven of the nine were replaced that day). Each of these nine agents takes
# three text inputs, in this order: case_id, region_code, bank_name.
ASSET_IDS: dict[str, str] = {
    "caseIntake": "1a3cadb6-cfba-4af9-ac56-fd65b0045fee",
    "recognitionCheck": "7eaf6949-56d6-459c-8cef-9fd6f923946b",
    "fraudAssessment": "dfdc6929-6d80-4e35-8fd7-192ec8c0c96b",
    "transactionClassification": "611da703-2f5a-47c5-b22a-45e99675ecc6",     # confirmed 26 Nov 2026 (the first id supplied was the workspace id)
    "fundsTrace": "69a5c952-9e53-4e00-a4ec-29c21c247cf8",
    "shadowCredit": "93943662-b5eb-4b63-9f7c-5be00dd7250f",
    "chargebackPreparation": "6d0346a2-ff3d-4856-9fcb-49d440d11aa6",
    "recallRepatriation": "ecbacfb1-70ce-4515-9679-c96f31ed3a39",
    "obligationCheck": "fda2a4dc-3d90-4497-a4e9-4c135a7db927",
    # Not in the 26 Nov list: still the earlier asset, which takes upstream
    # outputs and case files (POST /api/fraud/run-agent), not the three inputs.
    "documentGenerator": "a9968cbf-563b-41f9-aa30-ee3e39bbdf9f",
}

# The agents the live chain (AGENT_MODE=live) calls with case_id, region_code, bank_name.
LIVE_AGENTS: frozenset[str] = frozenset(ASSET_IDS) - {"documentGenerator"}

# Bank per region, as the agents expect it in bank_name.
BANKS: dict[str, str] = {
    "AFR-SA": "PQR Bank Ltd",
    "APAC-IN": "ABC Bank Ltd",
    "EUR-UK": "XYZ Bank plc",
}

# Region of the bank the user is signed in to, from that bank's country code.
# region_code and bank_name both follow the login, not the case record.
LOGIN_REGIONS: dict[str, str] = {
    "ZA": "AFR-SA",
    "IN": "APAC-IN",
    "GB": "EUR-UK",
    "UK": "EUR-UK",
}


def region_for_login(country_code: str | None) -> str | None:
    """AFR-SA, APAC-IN or EUR-UK for the signed-in user's bank (its country code), else None."""
    return LOGIN_REGIONS.get((country_code or "").strip().upper())


# Input field names, in the order the agents expect them.
INPUT_FIELDS: tuple[str, ...] = ("case_id", "region_code", "bank_name")


def asset_id_for(agent_key: str) -> str | None:
    """Asset id of an agent (camel key). PURPLEFABRIC_ASSET_<SNAKE_KEY> overrides the built-in id."""
    env = "PURPLEFABRIC_ASSET_" + re.sub(r"(?<!^)(?=[A-Z])", "_", agent_key).upper()
    return (os.environ.get(env) or "").strip() or ASSET_IDS.get(agent_key)


def case_inputs(case_id: str | None, region_code: str | None, bank_name: str | None = None) -> dict[str, str]:
    """The three inputs every live agent takes, in order: case_id, region_code, bank_name.

    `case_id` is the case reference the UI shows for the selected case (CASE-PQR-51204).
    `region_code` is the region of the signed-in user's bank (`region_for_login`), and
    bank_name is the signed-in user's own bank when known (two banks can share a region: Knowledge Test
    Bank and ABC Bank are both APAC-IN), else the region's bank as before. For the three demo banks
    both are the same text.
    Raises ValueError when the case has no reference or its region has no bank.
    """
    reference = (case_id or "").strip()
    region = (region_code or "").strip().upper()
    if not reference:
        raise ValueError("The case has no reference to send as case_id")
    if not BANKS.get(region):
        raise ValueError(f"Your login has no digital expert region: '{region or 'none'}' is not one of {', '.join(BANKS)}")
    bank = (bank_name or "").strip() or BANKS[region]
    return {"case_id": reference, "region_code": region, "bank_name": bank}


def parse_output(text: str | None) -> dict[str, Any] | None:
    """The agent's JSON object from its output text, or None when the text is not a JSON object.

    Accepts plain JSON, JSON inside a ``` fence, and JSON with prose around it.
    """
    if not text or not text.strip():
        return None
    candidates = [text.strip()]
    if (m := re.search(r"```(?:json)?\s*(.*?)```", text, re.S)) is not None:
        candidates.insert(0, m.group(1).strip())
    for candidate in candidates:
        try:
            value = json.loads(candidate)
        except ValueError:
            continue
        if isinstance(value, dict):
            return value
    return recover_output(text)


def _object_end(text: str, start: int) -> int:
    """Index of the brace that closes the JSON object opening at `start` (strings and escapes respected), or -1."""
    depth, in_string, escaped = 0, False, False
    for i in range(start, len(text)):
        ch = text[i]
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
        elif ch == '"':
            in_string = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i
    return -1


def recover_output(text: str | None) -> dict[str, Any] | None:
    """The agent's answer when it arrives wrapped in something else, most often an error message.

    An agent that fails while saving its own copy of the answer returns the database error instead, with the
    whole answer inside the failed SQL statement. This finds the largest complete JSON object in the text.
    The result carries `_recovered` (the first line of the wrapper), so the screen can say where it came from.
    """
    if not text or "{" not in text:
        return None
    best: dict[str, Any] | None = None
    in_sql = bool(re.search(r"\[SQL:|insert\s+into|update\s+\w+\s+set", text, re.I))
    best_len, i = 0, text.find("{")
    while i != -1:
        end = _object_end(text, i)
        if end != -1 and end - i > best_len:
            chunk = text[i:end + 1]
            # inside a SQL statement an apostrophe is written twice: undo that first when the text is SQL
            for candidate in ((chunk.replace("''", "'"), chunk) if in_sql else (chunk,)):
                try:
                    value = json.loads(candidate)
                except ValueError:
                    continue
                if isinstance(value, dict) and value:
                    best, best_len = value, end - i
                break
        i = text.find("{", i + 1) if (end == -1 or best_len < end - i) else text.find("{", end + 1)
    if best is None:
        return None
    wrapper = re.split(r"\[SQL:|\{", text.strip(), maxsplit=1)[0].strip()
    if re.search(r"error|failed|exception|traceback", wrapper, re.I):     # a few words of prose around an answer are not an error
        return {**best, "_recovered": wrapper[:300]}
    return best


CASE_FILES_FIELD = "CASE_FILES_TEXT"

_CONTENT_TYPES = {
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".eml": "message/rfc822",
    ".pdf": "application/pdf",
}


def content_type_for_file(file_name: str) -> str:
    return _CONTENT_TYPES.get(PurePath(file_name).suffix.lower(), "application/octet-stream")


def _non_blank_str(value: Any) -> str | None:
    return value if isinstance(value, str) and value.strip() else None


def extract_output(root: Any) -> str:
    """Pulls the agent's own output text out of a Purple Fabric trace payload.

    The real COMPLETED payload nests the output at response.output.output, with
    a simpler copy at response.beautified_output. Those confirmed paths are
    checked first; a generic scan is the last resort for unknown shapes. A whole
    object is never dumped as text (that produced a traces/metrics blob before).
    """
    if not isinstance(root, dict):
        return ""

    response = root.get("response")
    if isinstance(response, dict):
        if (s := _non_blank_str(response.get("beautified_output"))) is not None:
            return s
        output = response.get("output")
        if isinstance(output, dict) and (s := _non_blank_str(output.get("output"))) is not None:
            return s
        if (s := _non_blank_str(output)) is not None:
            return s

    root_output = root.get("output")
    if isinstance(root_output, dict) and (s := _non_blank_str(root_output.get("output"))) is not None:
        return s

    for key in ("output", "result", "response", "data", "payload", "content", "text"):
        if key not in root:
            continue
        element = root[key]
        if (s := _non_blank_str(element)) is not None:
            return s
        if isinstance(element, dict):
            for nested in ("output", "text", "result", "response", "content", "data", "message"):
                if (s := _non_blank_str(element.get(nested))) is not None:
                    return s
    return ""


class PurpleFabricClient:
    def __init__(
        self,
        http: httpx.AsyncClient,
        base_url: str,
        tenant: str = "idxpdemo",
        poll_interval_seconds: float = 3.0,
        poll_max_attempts: int = 90,
    ) -> None:
        self._http = http
        self._base_url = base_url if base_url.endswith("/") else base_url + "/"
        self._tenant = tenant
        self._poll_interval = poll_interval_seconds
        self._poll_max_attempts = poll_max_attempts

    async def get_access_token(self, api_key: str, username: str, password: str) -> str:
        logger.info("Authenticating with Purple Fabric API as user '%s'...", username)
        response = await self._http.get(
            f"{self._base_url}accesstoken/{self._tenant}",
            headers={"apikey": api_key, "username": username, "password": password},
        )
        if not response.is_success:
            logger.error("Authentication failed (%s): %s", response.status_code, response.text)
            raise RuntimeError(f"Authentication failed: {response.text}")
        return response.json()["access_token"] or ""

    async def invoke_agent(
        self,
        agent_key: str,
        upstream_outputs: dict[str, str] | None,
        case_files: list[CaseFile] | None,
        api_key: str,
        username: str,
        password: str,
    ) -> dict[str, Any]:
        """Runs one agent end to end. Never raises: failures come back as
        ``{"success": False, "message": ...}`` so the UI can show them on the card."""
        try:
            asset_id = asset_id_for(agent_key)
            if asset_id is None:
                return {"success": False, "message": f"Unknown digital expert key: {agent_key}"}

            token = await self.get_access_token(api_key, username, password)

            # One multipart part per upstream text field and per case file. All
            # files share the CASE_FILES_TEXT field name, like a browser file
            # input with "multiple" set.
            parts: list[tuple[str, tuple[str | None, Any, str]]] = []
            for key, value in (upstream_outputs or {}).items():
                if value and value.strip():
                    logger.info("Attaching upstream text entity: '%s' (%d chars)", key, len(value))
                    parts.append((key, (None, value.encode("utf-8"), "text/plain; charset=utf-8")))
            for file in case_files or []:
                if not file.content:
                    continue
                parts.append((CASE_FILES_FIELD, (file.file_name, file.content, content_type_for_file(file.file_name))))
                logger.info("Attaching file entity: '%s' (%s, %d bytes)", CASE_FILES_FIELD, file.file_name, len(file.content))

            auth_headers = {"apikey": api_key, "Authorization": f"Bearer {token}"}
            logger.info("Invoking agent '%s' (Asset: %s)...", agent_key, asset_id)
            response = await self._http.post(
                f"{self._base_url}magicplatform/v1/invokeasset/{asset_id}/genai",
                headers=auth_headers,
                files=parts,
            )
            if not response.is_success:
                logger.error("Agent invocation failed (%s): %s", response.status_code, response.text)
                return {"success": False, "message": f"API HTTP {response.status_code}: {response.text}"}

            trace_id = response.json()["trace_id"]
            logger.info("Agent initiated. Trace ID: %s. Polling result...", trace_id)

            output_text = await self._poll_trace_result(asset_id, trace_id, auth_headers)
            return {"success": True, "outputText": output_text}
        except Exception as exc:  # noqa: BLE001 - reported to the caller, by design
            logger.exception("Exception during execution of agent '%s'", agent_key)
            return {"success": False, "message": str(exc)}

    async def invoke_with_inputs(
        self,
        agent_key: str,
        inputs: dict[str, str],
        api_key: str,
        username: str,
        password: str,
    ) -> dict[str, Any]:
        """Runs one live agent on its three text inputs (case_id, region_code, bank_name).

        The inputs go as multipart text fields, in the order of INPUT_FIELDS. Never
        raises: ``{"success": True, "outputText", "traceId", "assetId"}`` or
        ``{"success": False, "message", ...}``.
        """
        asset_id = asset_id_for(agent_key) if agent_key in LIVE_AGENTS else None
        result: dict[str, Any] = {"success": False, "assetId": asset_id, "traceId": None}
        try:
            if asset_id is None:
                return {**result, "message": f"No live Purple Fabric digital expert is configured for: {agent_key}"}
            missing = [f for f in INPUT_FIELDS if not (inputs.get(f) or "").strip()]
            if missing:
                return {**result, "message": f"Missing digital expert input: {', '.join(missing)}"}

            token = await self.get_access_token(api_key, username, password)
            parts = [(f, (None, inputs[f].strip().encode("utf-8"), "text/plain; charset=utf-8")) for f in INPUT_FIELDS]
            auth_headers = {"apikey": api_key, "Authorization": f"Bearer {token}"}
            logger.info("Invoking live agent '%s' (Asset: %s) for case '%s' (%s, %s)...",
                        agent_key, asset_id, inputs["case_id"], inputs["region_code"], inputs["bank_name"])
            response = await self._http.post(
                f"{self._base_url}magicplatform/v1/invokeasset/{asset_id}/genai",
                headers=auth_headers,
                files=parts,
            )
            if not response.is_success:
                logger.error("Agent invocation failed (%s): %s", response.status_code, response.text)
                return {**result, "message": f"API HTTP {response.status_code}: {response.text}"}

            result["traceId"] = trace_id = response.json()["trace_id"]
            logger.info("Agent initiated. Trace ID: %s. Polling result...", trace_id)
            output_text = await self._poll_trace_result(asset_id, trace_id, auth_headers)
            return {**result, "success": True, "outputText": output_text}
        except Exception as exc:  # noqa: BLE001 - reported to the caller, by design
            logger.exception("Exception during execution of live agent '%s'", agent_key)
            return {**result, "message": str(exc)}

    async def _poll_trace_result(self, asset_id: str, trace_id: str, headers: dict[str, str]) -> str:
        url = f"{self._base_url}magicplatform/v1/invokeasset/{asset_id}/{trace_id}"
        for attempt in range(1, self._poll_max_attempts + 1):
            await asyncio.sleep(self._poll_interval)
            response = await self._http.get(url, headers=headers)
            if not response.is_success:
                continue

            body = response.text
            root = json.loads(body)

            status = root.get("status") if isinstance(root, dict) else None
            # Full payloads contain case data, so they are only logged at DEBUG.
            logger.info("Poll [%d/%d]: status=%s", attempt, self._poll_max_attempts, status)
            logger.debug("Poll payload: %s", body)
            if isinstance(status, str):
                status_upper = status.upper()
                if status_upper in ("FAILED", "ERROR"):
                    raise RuntimeError(f"Server reported digital expert failure: {body}")
                if status_upper in ("COMPLETED", "SUCCESS"):
                    logger.info("Agent completed successfully on poll attempt %d.", attempt)
                    # If no nested string field matched, return the raw payload.
                    return extract_output(root) or body

            # 'status' omitted (or still in progress) but an output payload exists.
            if fallback := extract_output(root):
                logger.info("Output received on poll attempt %d.", attempt)
                return fallback

        waited = int(self._poll_max_attempts * self._poll_interval)
        raise TimeoutError(f"Digital expert timed out after {waited}s while polling trace ID '{trace_id}'.")


def run_with_inputs(agent_key: str, inputs: dict[str, str]) -> dict[str, Any]:
    """Blocking call of one live agent, for the stage runner's background thread.

    Reads the credentials and the endpoint from the settings. Same result shape
    as `PurpleFabricClient.invoke_with_inputs`; never raises.
    """
    from ..config import get_settings

    settings = get_settings()
    api_key, username, password = settings.purplefabric_api_key, settings.purplefabric_username, settings.purplefabric_password
    if not (api_key.strip() and username.strip() and password.strip()):
        return {"success": False, "assetId": None, "traceId": None,
                "message": "Purple Fabric credentials are not configured (PURPLEFABRIC_API_KEY, PURPLEFABRIC_USERNAME, PURPLEFABRIC_PASSWORD)"}

    async def _run() -> dict[str, Any]:
        async with httpx.AsyncClient(timeout=settings.http_timeout_seconds) as http:
            client = PurpleFabricClient(
                http,
                base_url=settings.purplefabric_base_url,
                tenant=settings.purplefabric_tenant,
                poll_interval_seconds=settings.poll_interval_seconds,
                poll_max_attempts=settings.poll_max_attempts,
            )
            return await client.invoke_with_inputs(agent_key, inputs, api_key, username, password)

    return asyncio.run(_run())



# ----------------------------------------------------------------------------- step calls (serverless)
# The live chain is driven in short steps (services/live_runner.py) so no request has to
# wait minutes for an agent: one call starts an agent and returns its trace id, another
# looks at that trace once. Both are synchronous and bounded by STEP_TIMEOUT_SECONDS.
STEP_TIMEOUT_SECONDS = 25.0
TOKEN_REUSE_SECONDS = 240         # a bearer token is reused for a few minutes instead of one sign-in per call

_token_cache: dict[str, Any] = {"value": None, "at": 0.0}


def _credentials() -> tuple[str, str, str] | None:
    from ..config import get_settings
    s = get_settings()
    creds = (s.purplefabric_api_key.strip(), s.purplefabric_username.strip(), s.purplefabric_password.strip())
    return creds if all(creds) else None


def _base_url() -> str:
    from ..config import get_settings
    url = get_settings().purplefabric_base_url
    return url if url.endswith("/") else url + "/"


def _token(http: httpx.Client, api_key: str, username: str, password: str, *, fresh: bool = False) -> str:
    import time as _time
    from ..config import get_settings
    if not fresh and _token_cache["value"] and _time.monotonic() - _token_cache["at"] < TOKEN_REUSE_SECONDS:
        return _token_cache["value"]
    response = http.get(f"{_base_url()}accesstoken/{get_settings().purplefabric_tenant}",
                        headers={"apikey": api_key, "username": username, "password": password})
    if not response.is_success:
        raise RuntimeError(f"Authentication failed: {response.text}")
    token = response.json()["access_token"] or ""
    _token_cache.update(value=token, at=_time.monotonic())
    return token


def _authed(http: httpx.Client, method: str, url: str, **kwargs: Any) -> httpx.Response:
    """One Purple Fabric call with a bearer token; a 401 signs in again once."""
    creds = _credentials()
    if not creds:
        raise RuntimeError("Purple Fabric credentials are not configured (PURPLEFABRIC_API_KEY, PURPLEFABRIC_USERNAME, PURPLEFABRIC_PASSWORD)")
    api_key, username, password = creds
    for fresh in (False, True):
        headers = {"apikey": api_key, "Authorization": f"Bearer {_token(http, api_key, username, password, fresh=fresh)}"}
        response = http.request(method, url, headers=headers, **kwargs)
        if response.status_code != 401:
            return response
    return response


def start_agent(agent_key: str, inputs: dict[str, str]) -> dict[str, Any]:
    """Start one live agent on its three inputs; returns at once with the trace id. Never raises.

    ``{"success": True, "traceId", "assetId"}`` or ``{"success": False, "message", ...}``.
    """
    asset_id = asset_id_for(agent_key) if agent_key in LIVE_AGENTS else None
    result: dict[str, Any] = {"success": False, "assetId": asset_id, "traceId": None}
    if asset_id is None:
        return {**result, "message": f"No live Purple Fabric agent is configured for: {agent_key}"}
    missing = [f for f in INPUT_FIELDS if not (inputs.get(f) or "").strip()]
    if missing:
        return {**result, "message": f"Missing agent input: {', '.join(missing)}"}
    try:
        with httpx.Client(timeout=STEP_TIMEOUT_SECONDS) as http:
            parts = [(f, (None, inputs[f].strip().encode("utf-8"), "text/plain; charset=utf-8")) for f in INPUT_FIELDS]
            logger.info("Starting live agent '%s' (Asset: %s) for case '%s' (%s, %s)",
                        agent_key, asset_id, inputs["case_id"], inputs["region_code"], inputs["bank_name"])
            response = _authed(http, "POST", f"{_base_url()}magicplatform/v1/invokeasset/{asset_id}/genai", files=parts)
            if not response.is_success:
                return {**result, "message": f"API HTTP {response.status_code}: {response.text}"}
            return {**result, "success": True, "traceId": response.json()["trace_id"]}
    except Exception as exc:  # noqa: BLE001 - reported to the caller, by design
        logger.exception("Could not start live agent '%s'", agent_key)
        return {**result, "message": str(exc)}


def check_trace(asset_id: str, trace_id: str) -> dict[str, Any]:
    """Look at a started agent once. Never raises.

    ``{"state": "running"}``, ``{"state": "done", "outputText"}`` or ``{"state": "failed", "message"}``.
    A call that fails on the way (network, 5xx) counts as still running, as in the old polling loop.
    """
    try:
        with httpx.Client(timeout=STEP_TIMEOUT_SECONDS) as http:
            response = _authed(http, "GET", f"{_base_url()}magicplatform/v1/invokeasset/{asset_id}/{trace_id}")
    except Exception as exc:  # noqa: BLE001
        logger.warning("Checking trace %s failed: %s", trace_id, exc)
        return {"state": "running"}
    if not response.is_success:
        return {"state": "running"}
    body = response.text
    try:
        root = json.loads(body)
    except ValueError:
        return {"state": "running"}
    status = root.get("status") if isinstance(root, dict) else None
    if isinstance(status, str):
        status_upper = status.upper()
        if status_upper in ("FAILED", "ERROR"):
            return {"state": "failed", "message": f"Server reported agent failure: {body}"}
        if status_upper in ("COMPLETED", "SUCCESS"):
            return {"state": "done", "outputText": extract_output(root) or body}
    if fallback := extract_output(root):
        return {"state": "done", "outputText": fallback}
    return {"state": "running"}
