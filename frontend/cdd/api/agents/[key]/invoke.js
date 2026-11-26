import { pfInvoke, buildInvokePayload } from "../../_lib/pf.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();

  const { key } = req.query;
  const body = req.body || {};

  try {
    const { assetId, payload } = buildInvokePayload(key, body);
    if (!assetId) return res.status(500).json({ error: `No asset ID configured for agent: ${key}` });
    const traceId = await pfInvoke(assetId, payload);
    res.json({ traceId, assetId });
  } catch (err) {
    console.error(`[invoke:${key}]`, err.message);
    res.status(500).json({ error: err.message });
  }
}
