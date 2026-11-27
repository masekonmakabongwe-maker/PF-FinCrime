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


@router.post("/ask")
def ask(body: Ask, actor: Actor = Depends(current_actor)):
    return assistant.ask(actor, body.message, body.case_id)
