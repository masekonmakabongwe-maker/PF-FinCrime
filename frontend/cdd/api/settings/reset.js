const DEFAULT_SETTINGS = {
  tier1TimeoutMs:  90_000,
  tier2TimeoutMs:  120_000,
  reportTimeoutMs: 180_000,
  sarTimeoutMs:    180_000,
};

export default function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  res.json({ ...DEFAULT_SETTINGS });
}
