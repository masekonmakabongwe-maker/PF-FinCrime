"""The in-product assistant (Vigil): one question in, one grounded answer out."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from ..deps.auth import Actor, current_actor
from ..services import assistant

router = APIRouter(prefix="/api/assistant", tags=["assistant"])


class Ask(BaseModel):
    message: str = Field(default="", max_length=2000)
    case_id: Optional[str] = Field(default=None, max_length=80)   # the case on screen, if any
    conversation_id: Optional[str] = Field(default=None, max_length=120)   # from an earlier answer, to carry the conversation on


@router.post("/ask")
def ask(body: Ask, actor: Actor = Depends(current_actor)):
    return assistant.ask(actor, body.message, body.case_id, body.conversation_id)


@router.get("/reply")
def reply(conversation_id: str, message_id: str, actor: Actor = Depends(current_actor)):
    """Polled by the browser while the conversational agent works."""
    return assistant.reply(actor, conversation_id[:120], message_id[:120])
