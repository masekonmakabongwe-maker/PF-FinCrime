// TEMPORARY diagnostic — delete once Purple Fabric login works on Vercel.
// Never returns full secret values: only whether set, length, and first 2 chars.
import { cleanEnv } from "./_lib/pf.js";

const NAMES = ["PF_API_BASE", "PF_API_KEY", "PF_USERNAME", "PF_PASSWORD", "ELEVENLABS_API_KEY"];

export default async function handler(req, res) {
  const vars = {};
  for (const n of NAMES) {
    const raw = process.env[n];
    const clean = cleanEnv(n);
    vars[n] = raw == null
      ? { set: false }
      : { set: true, rawLength: raw.length, cleanLength: clean.length, startsWith: clean.slice(0, 2) + "…",
          hadQuotesOrSpaces: raw !== clean };
  }
  vars.PF_API_BASE_full = cleanEnv("PF_API_BASE") || null; // a URL, not a secret

  let authTest;
  try {
    const base = cleanEnv("PF_API_BASE")?.replace(/\/+$/, "").replace(/\/magicplatform\/v1$/i, "");
    const r = await fetch(`${base}/accesstoken/idxpdemo`, {
      headers: { apikey: cleanEnv("PF_API_KEY"), username: cleanEnv("PF_USERNAME"), password: cleanEnv("PF_PASSWORD") },
    });
    let result = null;
    try { result = (await r.json()).result; } catch {}
    authTest = { httpStatus: r.status, result };
  } catch (e) {
    authTest = { error: e.message };
  }

  res.json({ deploymentUrl: process.env.VERCEL_URL || null, vars, authTest });
}
