import { pfCheck, parseAgentJSON, getAssetId, AGENT_MAP } from "../../_lib/pf.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end();

  const { key, traceId } = req.query;
  if (!traceId) return res.status(400).json({ error: "traceId required" });

  try {
    const assetId = getAssetId(key);
    const body    = await pfCheck(assetId, traceId);
    const steps   = body.automation_traces?.notification_steps || [];

    if (body.status === "FAILED") {
      return res.json({ status: "FAILED", steps, error: "PF agent failed" });
    }

    if (body.status === "COMPLETED") {
      const def    = AGENT_MAP[key];
      const parsed = parseAgentJSON(body.response);
      const result = def?.normalise ? def.normalise(parsed, body.response) : parsed;
      return res.json({ status: "COMPLETED", steps, result });
    }

    res.json({ status: "RUNNING", steps });
  } catch (err) {
    console.error(`[poll:${key}]`, err.message);
    res.status(500).json({ error: err.message });
  }
}
