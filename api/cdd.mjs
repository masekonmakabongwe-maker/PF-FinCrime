// The CDD workbench's server routes. The workbench (frontend/cdd, unchanged) is served at /cdd-app/
// and calls /api/agents/..., /api/settings, /api/signed-url; vercel.json sends those calls here when
// they come from a /cdd-app page (Referer), and every other /api/* call to the product (api/index.py).
// The handlers themselves stay in the CDD code (frontend/cdd/api/*); this file only routes to them,
// so the product and the CDD workbench run as one deployment. Locally the same router runs in
// scripts/cdd-local-api.mjs, behind FastAPI.
//
// Purple Fabric sign-in: the CDD's own PF_* variables when they are set, else the product's
// PURPLEFABRIC_* ones (same tenant, idxpdemo).
import fs from "fs";
import path from "path";

// The CDD reads its input files from <cwd>/jsoninputs_l1, so run it from its own folder.
const cddDir = path.join(process.cwd(), "frontend", "cdd");
if (fs.existsSync(path.join(cddDir, "jsoninputs_l1"))) process.chdir(cddDir);

const ALIASES = {
  PF_API_BASE: "PURPLEFABRIC_BASE_URL",
  PF_API_KEY: "PURPLEFABRIC_API_KEY",
  PF_USERNAME: "PURPLEFABRIC_USERNAME",
  PF_PASSWORD: "PURPLEFABRIC_PASSWORD",
};
for (const [cdd, product] of Object.entries(ALIASES)) {
  if (!process.env[cdd]?.trim() && process.env[product]?.trim()) process.env[cdd] = process.env[product];
}
if (!process.env.PF_API_BASE?.trim()) process.env.PF_API_BASE = "https://api.intellectseecstag.com";

// [pattern, names of the captured path parts, handler module]. Imported lazily so the
// environment above is in place before the CDD's pf.js reads it.
const ROUTES = [
  [/^agents\/report\/download\/([^/]+)\/([^/]+)$/, ["traceId", "fileId"],
    () => import("../frontend/cdd/api/agents/report/download/[traceId]/[fileId].js")],
  [/^agents\/([^/]+)\/invoke$/, ["key"], () => import("../frontend/cdd/api/agents/[key]/invoke.js")],
  [/^agents\/([^/]+)\/poll$/, ["key"], () => import("../frontend/cdd/api/agents/[key]/poll.js")],
  [/^settings\/reset$/, [], () => import("../frontend/cdd/api/settings/reset.js")],
  [/^settings$/, [], () => import("../frontend/cdd/api/settings.js")],
  [/^signed-url$/, [], () => import("../frontend/cdd/api/signed-url.js")],
];

function routeOf(req) {
  const url = new URL(req.url || "/", "http://local");
  const fromQuery = url.searchParams.get("route");
  if (fromQuery) return fromQuery.replace(/^\/+|\/+$/g, "");
  return url.pathname.replace(/^\/+(api\/+)?|\/+$/g, "");
}

export default async function handler(req, res) {
  const route = routeOf(req);
  for (const [pattern, names, load] of ROUTES) {
    const m = route.match(pattern);
    if (!m) continue;
    const params = Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
    const query = { ...(req.query || {}), ...params };
    delete query.route;
    Object.defineProperty(req, "query", { value: query, configurable: true, writable: true });
    const { default: run } = await load();
    return run(req, res);
  }
  res.statusCode = 404;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ error: `No CDD route: ${route}` }));
}
