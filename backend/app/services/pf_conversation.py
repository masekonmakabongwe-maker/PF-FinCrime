"""Purple Fabric conversational agents (the kind you chat with, as opposed to the automated
agents in purple_fabric.py that take input fields and run once).

Three calls, the same ones the Deposit Elasticity project uses:

  create        POST magicplatform/v1/genai/conversation/create      {conversation_name, asset_version_id}
                -> conversation_details.conversation_id
  add message   POST magicplatform/v1/genai/conversation/addmessage  {conversation_id, query}
                -> message_id
  check once    GET  magicplatform/v1/genai/conversation/response/{conversation_id}/{message_id}
                -> message_content[0].status  (COMPLETED | FAILED | ERROR | anything else = still working)
                   message_content[0].response is the reply text

Purple Fabric keeps the conversation, so the agent remembers earlier messages. Nothing here
waits: a message is sent, and the caller checks for the reply as often as it likes (the browser
polls every two seconds). Each check is one self-contained request, so it works across restarts
and across several server processes.

Headers on every call: Authorization (bearer token), apikey and, when configured,
x-platform-workspaceid. A 401 gets one fresh token and one retry.
"""
from __future__ import annotations

import logging
import threading
from datetime import datetime, timezone
from typing import Any

import httpx

from ..config import get_settings

log = logging.getLogger(__name__)

PENDING, COMPLETED, FAILED = "PENDING", "COMPLETED", "FAILED"
_token: str | None = None            # shared by every request in this process; refetched on 401 or restart
_lock = threading.Lock()
_transport: httpx.BaseTransport | None = None   # tests replace this


class ConversationError(RuntimeError):
    pass


def configured() -> bool:
    s = get_settings()
    return bool((s.assistant_asset_id or "").strip() and s.purplefabric_api_key.strip() and s.purplefabric_username.strip() and s.purplefabric_password.strip())


def _client() -> httpx.Client:
    return httpx.Client(timeout=get_settings().http_timeout_seconds, transport=_transport)


def _base() -> str:
    return get_settings().purplefabric_base_url.rstrip("/") + "/"


def _authenticate(http: httpx.Client, fresh: bool = False) -> str:
    global _token
    with _lock:
        if _token and not fresh:
            return _token
        s = get_settings()
        r = http.get(f"{_base()}accesstoken/{s.purplefabric_tenant}", headers={"apikey": s.purplefabric_api_key, "username": s.purplefabric_username, "password": s.purplefabric_password})
        if not r.is_success:
            raise ConversationError(f"sign-in to Purple Fabric failed (HTTP {r.status_code})")
        _token = (r.json() or {}).get("access_token") or ""
        if not _token:
            raise ConversationError("Purple Fabric sign-in returned no access token")
        return _token


def _headers(token: str) -> dict[str, str]:
    s = get_settings()
    h = {"Authorization": f"Bearer {token}", "apikey": s.purplefabric_api_key}
    if (s.purplefabric_workspace_id or "").strip():
        h["x-platform-workspaceid"] = s.purplefabric_workspace_id.strip()
    return h


def _call(method: str, path: str, payload: dict | None = None) -> httpx.Response:
    with _client() as http:
        r = http.request(method, _base() + path, headers=_headers(_authenticate(http)), json=payload)
        if r.status_code == 401:                                   # token expired: one fresh token, one retry
            r = http.request(method, _base() + path, headers=_headers(_authenticate(http, fresh=True)), json=payload)
        return r


def create(asset_id: str | None = None, name: str | None = None) -> str:
    """Start a conversation with the agent; returns its conversation id."""
    asset = (asset_id or get_settings().assistant_asset_id or "").strip()
    r = _call("POST", "magicplatform/v1/genai/conversation/create",
              {"conversation_name": name or f"Vigil_{datetime.now(timezone.utc):%Y%m%d_%H%M%S}", "asset_version_id": asset})
    if not r.is_success:
        raise ConversationError(f"could not start a conversation (HTTP {r.status_code})")
    conv = ((r.json() or {}).get("conversation_details") or {}).get("conversation_id")
    if not conv:
        raise ConversationError("Purple Fabric returned no conversation id")
    return str(conv)


def add_message(conversation_id: str, query: str) -> str:
    """Send one message; returns its message id. The reply is collected with check_once."""
    r = _call("POST", "magicplatform/v1/genai/conversation/addmessage", {"conversation_id": conversation_id, "query": query})
    if not r.is_success:
        raise ConversationError(f"could not send the message (HTTP {r.status_code})")
    message = (r.json() or {}).get("message_id")
    if not message:
        raise ConversationError("Purple Fabric returned no message id")
    return str(message)


def check_once(conversation_id: str, message_id: str) -> dict[str, Any]:
    """One look at a message: {"status": PENDING | COMPLETED | FAILED, "reply": text or None}. Never raises.

    A failed request counts as still pending: the next check simply tries again.
    """
    try:
        r = _call("GET", f"magicplatform/v1/genai/conversation/response/{conversation_id}/{message_id}")
        if not r.is_success:
            return {"status": PENDING, "reply": None}
        content = ((r.json() or {}).get("message_content") or [None])[0] or {}
    except Exception:  # noqa: BLE001 - a dropped check is not a failed answer
        log.exception("conversation status check failed; treated as pending")
        return {"status": PENDING, "reply": None}
    status = str(content.get("status") or "").upper()
    if status == COMPLETED:
        reply = str(content.get("response") or "").strip()
        return {"status": COMPLETED if reply else FAILED, "reply": reply or None}
    if status in ("FAILED", "ERROR"):
        return {"status": FAILED, "reply": None}
    return {"status": PENDING, "reply": None}
