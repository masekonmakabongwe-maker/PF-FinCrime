import { getPFToken, cleanEnv } from "../../../../_lib/pf.js";

const PF_BASE            = cleanEnv("PF_API_BASE")?.replace(/\/+$/, "").replace(/\/magicplatform\/v1$/i, "");
const PF_API_KEY         = cleanEnv("PF_API_KEY");
const PF_ASSET_REPORT    = "c271a83d-25e8-4003-95c6-cdd2aecef36d";

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end();

  const { traceId, fileId } = req.query;

  try {
    const token  = await getPFToken();
    const pfUrl  = `${PF_BASE}/magicplatform/v1/invokeasset/${PF_ASSET_REPORT}/${traceId}/${fileId}/download-stream`;
    const pfRes  = await fetch(pfUrl, {
      headers: { Authorization: `Bearer ${token}`, apikey: PF_API_KEY },
    });
    if (!pfRes.ok) return res.status(pfRes.status).json({ error: `PF download failed: ${pfRes.status}` });

    const contentType        = pfRes.headers.get("content-type") || "application/octet-stream";
    const contentDisposition = pfRes.headers.get("content-disposition") || `attachment; filename="${fileId}"`;
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", contentDisposition);

    const reader = pfRes.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    res.end();
  } catch (err) {
    console.error("[report/download]", err.message);
    res.status(500).json({ error: err.message });
  }
}
