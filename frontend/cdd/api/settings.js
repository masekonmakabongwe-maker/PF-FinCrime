const DEFAULT_SETTINGS = {
  tier1TimeoutMs:  90_000,
  tier2TimeoutMs:  120_000,
  reportTimeoutMs: 180_000,
  sarTimeoutMs:    180_000,
};

// In-memory — survives within a warm container but resets on cold start.
// Acceptable: settings only control client-side poll timeouts now.
let SETTINGS = { ...DEFAULT_SETTINGS };

export default function handler(req, res) {
  if (req.method === "GET") {
    return res.json(SETTINGS);
  }
  if (req.method === "POST") {
    const allowed = ["tier1TimeoutMs", "tier2TimeoutMs", "reportTimeoutMs", "sarTimeoutMs"];
    for (const key of allowed) {
      const v = req.body?.[key];
      if (v !== undefined) {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 5_000 || n > 1_800_000)
          return res.status(400).json({ error: `${key} must be between 5000 and 1800000 ms` });
        SETTINGS[key] = n;
      }
    }
    return res.json(SETTINGS);
  }
  res.status(405).end();
}
