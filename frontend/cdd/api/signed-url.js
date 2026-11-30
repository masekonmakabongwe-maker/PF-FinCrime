const AGENT_ID = "agent_4201kqf798w2fqjax71pe24td8p2";

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end();
  try {
    const r = await fetch(
      `https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id=${AGENT_ID}`,
      { headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY } }
    );
    if (!r.ok) return res.status(r.status).json(await r.json());
    const { signed_url } = await r.json();
    res.json({ signed_url });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
