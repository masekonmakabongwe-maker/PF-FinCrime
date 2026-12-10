from pydantic import BaseModel, ConfigDict, Field


class AgentRunRequest(BaseModel):
    """Body of POST /api/fraud/run-agent (camelCase on the wire, as before)."""

    model_config = ConfigDict(populate_by_name=True)

    # Security fix F9: still accepted so old callers do not break, but ignored; the server rebuilds
    # these from the runs table (routers/fraud.py server_upstream). Size-capped all the same.
    upstream_outputs: dict[str, str] | None = Field(default=None, alias="upstreamOutputs", max_length=30)
    case_id: str = Field(default="", alias="caseId", max_length=100)
    agent_key: str = Field(default="", alias="agentKey", max_length=100)
