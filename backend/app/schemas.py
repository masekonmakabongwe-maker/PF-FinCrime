from pydantic import BaseModel, ConfigDict, Field


class AgentRunRequest(BaseModel):
    """Body of POST /api/fraud/run-agent (camelCase on the wire, as before)."""

    model_config = ConfigDict(populate_by_name=True)

    case_id: str = Field(default="", alias="caseId")
    agent_key: str = Field(default="", alias="agentKey")
    upstream_outputs: dict[str, str] | None = Field(default=None, alias="upstreamOutputs")
