// Runs the CDD workbench's server routes on this PC with the same router as on Vercel (api/cdd.mjs).
// FastAPI starts it and passes the /api/* calls made by /cdd-app pages to it, so
// http://localhost:8000/cdd-app/ works like the deployed one. Purple Fabric sign-in comes from
// backend/.env (PURPLEFABRIC_*). Uses express from frontend/cdd/node_modules.
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath, pathToFileURL } from "url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(root, "backend", ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf-8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}
process.chdir(root);                                   // api/cdd.mjs moves on into frontend/cdd

const express = createRequire(path.join(root, "frontend", "cdd", "package.json"))("express");
const { default: handler } = await import(pathToFileURL(path.join(root, "api", "cdd.mjs")).href);
const app = express();
app.use(express.json({ limit: "10mb" }));
app.use("/api", (req, res) => handler(req, res));
const port = Number(process.env.CDD_API_PORT || 3003);
app.listen(port, "127.0.0.1", () => console.log(`CDD API on http://127.0.0.1:${port}/api`));
