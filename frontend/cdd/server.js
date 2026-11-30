import "dotenv/config";
import express from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const app = express();
const PORT = process.env.PORT || 3002;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// In production serve the built React frontend
if (process.env.NODE_ENV === "production") {
  app.use(express.static(path.join(__dirname, "dist")));
}

app.use(cors({
  origin: process.env.NODE_ENV === "production" ? false : "http://localhost:5173",
}));
app.use(express.json({ limit: "10mb" }));

// ─── Adjustable agent timeouts (regular cases) ────────────────────────────────
// Configurable at runtime via GET/POST /api/settings — used by all real-case
// agent invocations. The Load Testing Harness does NOT use these — it has its
// own much larger per-agent cap so individual PF slowness doesn't kill a test run.
const DEFAULT_SETTINGS = {
  tier1TimeoutMs: 90_000,    // KYC, Transactions, PEP, Sanctions, Adverse Media, Companies House, External Signals
  tier2TimeoutMs: 120_000,   // Vulnerability, Risk Scoring, Pre-Call, Post-Call
  reportTimeoutMs: 180_000,  // Report Writer
  sarTimeoutMs: 180_000,     // SAR Writer
};
let SETTINGS = { ...DEFAULT_SETTINGS };

app.get("/api/settings", (req, res) => {
  res.json(SETTINGS);
});

app.post("/api/settings", (req, res) => {
  const allowed = ["tier1TimeoutMs", "tier2TimeoutMs", "reportTimeoutMs", "sarTimeoutMs"];
  for (const key of allowed) {
    const v = req.body[key];
    if (v !== undefined) {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 5_000 || n > 1_800_000) {
        return res.status(400).json({ error: `${key} must be between 5000 and 1800000 ms` });
      }
      SETTINGS[key] = n;
    }
  }
  console.log("[settings] updated:", SETTINGS);
  res.json(SETTINGS);
});

app.post("/api/settings/reset", (req, res) => {
  SETTINGS = { ...DEFAULT_SETTINGS };
  res.json(SETTINGS);
});

// ─── ElevenLabs ───────────────────────────────────────────────────────────────
const AGENT_ID = "agent_4201kqf798w2fqjax71pe24td8p2";

app.get("/api/signed-url", async (req, res) => {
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
});

// ─── Purple Fabric auth (token cached for session) ────────────────────────────
const PF_BASE    = process.env.PF_API_BASE;
const PF_API_KEY = process.env.PF_API_KEY;

// Tier 1 / Tier 2 agent asset IDs (hardcoded — not read from environment variables)
const ASSET_IDS = {
  PF_ASSET_KYC_PROFILE:      "a8fbf626-1458-421f-a6c1-20e9b514e120",
  PF_ASSET_TRANSACTIONS:     "7d5ed0f6-e8bf-4ca5-99d4-973cba7ba0f0",
  PF_ASSET_PEP:              "8de0f339-2661-4114-94a8-b9ed72e5c76a",
  PF_ASSET_SANCTIONS:        "f55f7af0-9467-40c4-ac68-6f9a8c6f1e4d",
  PF_ASSET_ADVERSE_MEDIA:    "9da22ad6-d92e-4548-b6e9-1510051e71fe",
  PF_ASSET_COMPANIES_HOUSE:  "692a62d5-612c-4ab1-bb1e-e769a4be69a0",
  PF_ASSET_EXTERNAL_SIGNALS: "625d2f3f-bd85-4bc9-81a2-476911f0ff7a",
  PF_ASSET_RISK_SCORING:     "8f7a3a6b-52df-4b49-9007-21efb4ff899a",
  PF_ASSET_VULNERABILITY:    "008c54f9-689a-4220-97d7-9f9b8475c1cb",
  PF_ASSET_PRE_CALL:         "3f87a06e-1661-45d4-a4a2-51268189fa99",
  PF_ASSET_POST_CALL:        "dc84e7a6-b8f4-4bfd-8c7c-201011fe489b",
};

let _tokenCache = null;
let _tokenRefreshing = null; // in-flight refresh promise — prevents stampede

async function getPFToken() {
  const now = Date.now();
  if (_tokenCache && _tokenCache.expiresAt > now + 60_000) return _tokenCache.token;
  // Only one concurrent refresh — all callers await the same promise
  if (_tokenRefreshing) return _tokenRefreshing;
  _tokenRefreshing = (async () => {
    try {
      const r = await fetch(`${PF_BASE}/accesstoken/idxpdemo`, {
        headers: {
          apikey:   PF_API_KEY,
          username: process.env.PF_USERNAME,
          password: process.env.PF_PASSWORD,
        },
      });
      if (!r.ok) throw new Error(`PF auth failed: ${r.status}`);
      const body = await r.json();
      if (body.result !== "RESULT_SUCCESS") throw new Error(`PF auth: ${body.result}`);
      _tokenCache = { token: body.access_token, expiresAt: Date.now() + Number(body.expires_in) * 1000 };
      console.log("[PF] Token refreshed");
      return _tokenCache.token;
    } finally {
      _tokenRefreshing = null;
    }
  })();
  return _tokenRefreshing;
}

async function pfInvoke(assetId, payload) {
  const token = await getPFToken();
  const r = await fetch(`${PF_BASE}/magicplatform/v1/invokeasset/${assetId}/genai`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, apikey: PF_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!r.ok) throw new Error(`PF invoke ${assetId}: ${r.status} ${await r.text()}`);
  const { trace_id } = await r.json();
  return trace_id;
}

async function pfPoll(assetId, traceId, maxWaitMs = 90_000, onProgress = null) {
  const deadline = Date.now() + maxWaitMs;
  let lastStepCount = 0;

  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    // Per-request timeout so a single stalled fetch doesn't block forever
    const controller = new AbortController();
    const fetchTimeout = setTimeout(() => controller.abort(), Math.min(30_000, remaining));

    let body;
    try {
      const token = await getPFToken(); // fresh token each poll in case it expired mid-run
      const r = await fetch(`${PF_BASE}/magicplatform/v1/invokeasset/${assetId}/${traceId}`, {
        headers: { Authorization: `Bearer ${token}`, apikey: PF_API_KEY },
        signal: controller.signal,
      });
      if (!r.ok) {
        if (r.status === 401) { _tokenCache = null; } // force refresh on next poll
        throw new Error(`PF poll ${assetId}: ${r.status}`);
      }
      body = await r.json();
    } catch (err) {
      if (err.name === "AbortError") throw new Error(`PF poll ${assetId} timed out (fetch)`);
      throw err;
    } finally {
      clearTimeout(fetchTimeout);
    }

    // Stream any new automation_traces steps to the client
    if (onProgress && body.automation_traces?.notification_steps) {
      const steps = body.automation_traces.notification_steps;
      if (steps.length > lastStepCount) {
        for (let i = lastStepCount; i < steps.length; i++) {
          const step = steps[i];
          onProgress({
            type: "step",
            tool_name: step.tool_name,
            status: step.status,
            start_time: step.start_time,
            end_time: step.end_time,
          });
        }
        lastStepCount = steps.length;
      }
    }

    if (body.status === "COMPLETED") return body.response;
    if (body.status === "FAILED") throw new Error(`PF agent failed: ${JSON.stringify(body).slice(0, 200)}`);

    // Backoff: 1.5s but never past deadline
    await new Promise(r => setTimeout(r, Math.min(1500, deadline - Date.now())));
  }
  throw new Error(`PF agent timed out after ${maxWaitMs}ms`);
}

function parseAgentJSON(response) {
  const text = response?.output?.autogen_results || response?.output?.beautified_output || "";
  const match = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const str = match ? match[1].trim() : text.trim();
  try { return JSON.parse(str); } catch { return { raw: text }; }
}

function loadJSON(customerId, filename) {
  return JSON.parse(fs.readFileSync(
    path.join(__dirname, "jsoninputs_l1", customerId, filename), "utf-8"
  ));
}

// ─── Generic agent runner ─────────────────────────────────────────────────────
async function runAgent({ agentKey, assetId, payloadField, customerId, normalise, onProgress = null, timeoutMs = null }) {
  console.log(`[${agentKey}] Invoking for ${customerId}…`);
  const rawJson = loadJSON(customerId, `${agentKey}.json`);
  const pfPayload = { [payloadField]: JSON.stringify(rawJson) };
  const startedAt = new Date().toISOString();
  const traceId = await pfInvoke(assetId, pfPayload);
  console.log(`[${agentKey}] trace_id=${traceId}`);
  if (onProgress) onProgress({ type: "invoked", trace_id: traceId });
  const response = await pfPoll(assetId, traceId, timeoutMs ?? SETTINGS.tier1TimeoutMs, onProgress);
  const completedAt = new Date().toISOString();
  const parsed = parseAgentJSON(response);
  console.log(`[${agentKey}] Done — headline: ${parsed.headline || parsed.summary?.slice?.(0, 60)}`);
  const result = normalise(parsed, response);
  result.startedAt = startedAt;
  result.completedAt = completedAt;
  result.elapsedMs = new Date(completedAt) - new Date(startedAt);
  result.rawInput = rawJson;
  result.rawPfResponse = response;
  return result;
}

// ─── Agent normalisers ────────────────────────────────────────────────────────

function normaliseKyc(parsed) {
  const changes = parsed.structured?.changesSinceLastReview || [];
  const material = changes.filter(c => c.material !== false);
  return {
    agent: "KYCProfileAgent", status: "complete",
    elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "",
    structured: parsed.structured || {},
    citations: parsed.citations || [],
    headline: material.length > 0 ? `${material.length} material change${material.length > 1 ? "s" : ""}` : "No changes",
    severity: material.length > 0 ? "info" : "ok",
    _raw: parsed,
  };
}

function normaliseTransactions(parsed) {
  const anomalies = parsed.structured?.anomalies || [];
  return {
    agent: "TransactionAgent", status: "complete",
    elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "",
    structured: parsed.structured || {},
    citations: parsed.citations || [],
    headline: anomalies.length > 0
      ? anomalies.map(a => a.type || a.evidence || "anomaly").join("; ").slice(0, 60)
      : "No anomalies",
    severity: anomalies.length > 0 ? "warn" : "ok",
    _raw: parsed,
  };
}

function normalisePep(parsed) {
  const matches = parsed.structured?.matches || [];
  return {
    agent: "PEPAgent", status: "complete",
    elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "",
    structured: parsed.structured || {},
    citations: parsed.citations || [],
    headline: matches.length > 0 ? `${matches.length} match — ${matches[0].tier || matches[0].type || "hit"}` : "Clean",
    severity: matches.length > 0 ? "warn" : "ok",
    _raw: parsed,
  };
}

function normaliseSanctions(parsed) {
  const matches = parsed.structured?.matches || [];
  const counterparties = parsed.structured?.counterpartiesChecked ?? 0;
  return {
    agent: "SanctionsAgent", status: "complete",
    elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "",
    structured: parsed.structured || {},
    citations: parsed.citations || [],
    headline: matches.length > 0 ? `${matches.length} match` : `Clean · ${counterparties} counterparties`,
    severity: matches.length > 0 ? "danger" : "ok",
    _raw: parsed,
  };
}

function normaliseAdverseMedia(parsed) {
  const hits = parsed.structured?.hits || [];
  const filtered = parsed.structured?.filteredCount ?? 0;
  return {
    agent: "AdverseMediaAgent", status: "complete",
    elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "",
    structured: parsed.structured || {},
    citations: parsed.citations || [],
    headline: hits.length > 0 ? `${hits.length} hit${hits.length > 1 ? "s" : ""} · ${hits[0].severity || ""}` : `Clean · ${filtered} filtered`,
    severity: hits.length > 0 ? "warn" : "ok",
    _raw: parsed,
  };
}

function normaliseCompaniesHouse(parsed) {
  const cross = parsed.structured?.crossJurisdictionalSignals || [];
  const newOnes = cross.filter(d => d.newSinceLastReview);
  return {
    agent: "CompaniesHouseAgent", status: "complete",
    elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "",
    structured: {
      directorships: parsed.structured?.directorships || [],
      pscDeclarations: parsed.structured?.pscDeclarations || [],
      newAppointmentsSinceLastReview: newOnes.length,
      distressedCompanies: parsed.structured?.distressedCompanies || [],
      crossJurisdictionalNotes: cross,
    },
    citations: parsed.citations || [],
    headline: newOnes.length > 0 ? `${newOnes.length} undeclared directorship${newOnes.length > 1 ? "s" : ""}` : "Clean",
    severity: newOnes.length > 0 ? "warn" : "ok",
    _raw: parsed,
  };
}

function normaliseExternalSignals(parsed) {
  const inconsistencies = parsed.structured?.inconsistenciesDetected || [];
  return {
    agent: "ExternalSignalsAgent", status: "complete",
    elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "",
    structured: parsed.structured || {},
    citations: parsed.citations || [],
    headline: inconsistencies.length > 0
      ? inconsistencies.map(i => i.evidence || i.type).join("; ").slice(0, 60)
      : "All matched",
    severity: inconsistencies.length > 0 ? "info" : "ok",
    _raw: parsed,
  };
}

// ─── Tier 1 agent routes ──────────────────────────────────────────────────────

const AGENTS = [
  { key: "kyc_profile",      assetEnv: "PF_ASSET_KYC_PROFILE",       field: "kyc_json",               normalise: normaliseKyc },
  { key: "transactions",     assetEnv: "PF_ASSET_TRANSACTIONS",      field: "transcation_data_json",   normalise: normaliseTransactions },
  { key: "pep",              assetEnv: "PF_ASSET_PEP",               field: "pep_json",               normalise: normalisePep },
  { key: "sanctions",        assetEnv: "PF_ASSET_SANCTIONS",         field: "sanctions_json",          normalise: normaliseSanctions },
  { key: "adverse_media",    assetEnv: "PF_ASSET_ADVERSE_MEDIA",     field: "adverse_media_json",      normalise: normaliseAdverseMedia },
  { key: "companies_house",  assetEnv: "PF_ASSET_COMPANIES_HOUSE",   field: "company_house_json",      normalise: normaliseCompaniesHouse },
  { key: "external_signals", assetEnv: "PF_ASSET_EXTERNAL_SIGNALS",  field: "extsignal_json",          normalise: normaliseExternalSignals },
];

for (const agent of AGENTS) {
  // SSE streaming endpoint — sends live progress events then final result
  app.get(`/api/agents/${agent.key}/stream`, async (req, res) => {
    const { customerId } = req.query;
    if (!customerId) { res.status(400).end(); return; }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();

    let clientGone = false;
    res.on("close", () => { clientGone = true; });

    // Safe send — silently drops writes after client disconnects
    const send = (data) => {
      if (clientGone || res.writableEnded) return;
      try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch { clientGone = true; }
    };

    try {
      send({ type: "start", agent: agent.key });
      const result = await runAgent({
        agentKey:     agent.key,
        assetId:      ASSET_IDS[agent.assetEnv],
        payloadField: agent.field,
        customerId,
        normalise:    agent.normalise,
        onProgress:   send,
      });
      send({ type: "complete", result });
    } catch (err) {
      console.error(`[${agent.key}] ERROR:`, err.message);
      send({ type: "error", error: err.message });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // Keep plain POST for backwards compat
  app.post(`/api/agents/${agent.key}`, async (req, res) => {
    try {
      const { customerId } = req.body;
      if (!customerId) return res.status(400).json({ error: "customerId required" });
      const result = await runAgent({
        agentKey:    agent.key,
        assetId:     ASSET_IDS[agent.assetEnv],
        payloadField: agent.field,
        customerId,
        normalise:   agent.normalise,
      });
      res.json(result);
    } catch (err) {
      console.error(`[${agent.key}] ERROR:`, err.message);
      res.status(500).json({ error: err.message });
    }
  });
}

// ─── Tier 2 agent normalisers ─────────────────────────────────────────────────

function normaliseVulnerability(parsed) {
  const isVulnerable = parsed.isVulnerable ?? parsed.structured?.isVulnerable ?? false;
  const indicators = parsed.indicators || parsed.structured?.indicators || [];
  return {
    agent: "VulnerabilityAgent", status: "complete",
    elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "",
    structured: { isVulnerable, vulnerabilityScore: parsed.vulnerabilityScore || 0, indicators, recommendedRouting: parsed.recommendedRouting || "automated" },
    citations: parsed.citations || [],
    headline: isVulnerable ? `Vulnerable · ${indicators[0] || "flag triggered"}` : "Not vulnerable",
    severity: isVulnerable ? "warn" : "ok",
    _raw: parsed,
  };
}

function normaliseRiskScoring(parsed) {
  const delta = parsed.delta || parsed.structured?.delta || "hold";
  const proposed = parsed.proposedRating || parsed.structured?.proposedRating || "Unknown";
  const triggers = parsed.policyTriggers || parsed.structured?.policyTriggers || [];
  const sevMap = { decrease: "ok", hold: "warn", increase: "warn" };
  return {
    agent: "RiskScoringAgent", status: "complete",
    elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || parsed.narrative || "",
    structured: { currentRating: parsed.currentRating, proposedRating: proposed, delta, policyTriggers: triggers, narrative: parsed.narrative || "" },
    citations: parsed.citations || [],
    headline: `${delta === "decrease" ? "Reduce" : delta === "increase" ? "Increase" : "Hold"} · ${proposed}`,
    severity: sevMap[delta] || "warn",
    _raw: parsed,
  };
}

function normalisePreCall(parsed) {
  const shouldCall = parsed.shouldCall ?? parsed.structured?.shouldCall ?? false;
  const questions = parsed.residualQuestions || parsed.structured?.residualQuestions || [];
  return {
    agent: "PreCallAgent", status: "complete",
    elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.rationale || parsed.summary || "",
    structured: { shouldCall, rationale: parsed.rationale || "", residualQuestions: questions, gateChecks: parsed.gateChecks || {}, guardrails: parsed.guardrails || {} },
    citations: parsed.citations || [],
    headline: shouldCall ? `Voice authorised · ${questions.length} question${questions.length !== 1 ? "s" : ""}` : "Voice suppressed",
    severity: shouldCall ? "info" : "warn",
    _raw: parsed,
  };
}

function normalisePostCall(parsed) {
  const disposition = parsed.disposition || parsed.structured?.disposition || "escalate";
  const dispSev = { "auto-close": "ok", "exit-sar": "danger", "escalate": "warn" };
  const dispLabel = { "auto-close": "Auto-close", "exit-sar": "Exit / SAR", "escalate": "Escalate to L2" };
  return {
    agent: "PostCallAgent", status: "complete",
    elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.rationale || parsed.summary || "",
    structured: {
      disposition,
      finalRiskRating: parsed.finalRiskRating || parsed.structured?.finalRiskRating,
      voiceEvidenceUsed: parsed.voiceEvidenceUsed ?? false,
      customerContactStatus: parsed.customerContactStatus || "not-contacted",
      outstandingItems: parsed.outstandingItems || [],
      rationale: parsed.rationale || "",
    },
    citations: parsed.citations || [],
    headline: dispLabel[disposition] || disposition,
    severity: dispSev[disposition] || "warn",
    _raw: parsed,
  };
}

// ─── Tier 2 SSE routes — take constructed aggregate as body ──────────────────

function makeTier2SSERoute(agentKey, assetId, buildPayload, normalise) {
  app.post(`/api/agents/${agentKey}/stream`, async (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();

    let clientGone = false;
    // Use res.on('close') not req.on('close') — req close fires when the POST body
    // finishes sending (half-close), which is normal and doesn't mean client stopped reading
    res.on("close", () => {
      clientGone = true;
    });

    const send = (data) => {
      if (clientGone || res.writableEnded) return;
      try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch { clientGone = true; }
    };

    try {
      send({ type: "start", agent: agentKey });
      const rawInput = req.body;
      const payload = buildPayload(rawInput);
      console.log(`[${agentKey}] invoking for ${assetId}`);
      const startedAt = new Date().toISOString();

      // Send SSE keepalive comments every 5s while waiting for PF invoke
      // — prevents browser from closing idle SSE connection during network call
      const keepalive = setInterval(() => { send({ type: "ping" }); }, 5000);
      let traceId;
      try {
        traceId = await pfInvoke(assetId, payload);
      } finally {
        clearInterval(keepalive);
      }
      send({ type: "invoked", trace_id: traceId });
      const response = await pfPoll(assetId, traceId, SETTINGS.tier2TimeoutMs, send);
      const completedAt = new Date().toISOString();
      const parsed = parseAgentJSON(response);
      const result = normalise(parsed, response);
      result.startedAt = startedAt;
      result.completedAt = completedAt;
      result.elapsedMs = new Date(completedAt) - new Date(startedAt);
      result.rawInput = rawInput;
      result.rawPfResponse = response;
      send({ type: "complete", result });
    } catch (err) {
      console.error(`[${agentKey}] ERROR:`, err.message, err.stack?.split('\n')[1]);
      send({ type: "error", error: err.message });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });
}

// Vulnerability: input = orchestrator_aggregate (all tier1 outputs)
makeTier2SSERoute("vulnerability", ASSET_IDS.PF_ASSET_VULNERABILITY,
  (body) => ({ orchestrator_aggregate: JSON.stringify(body.tier1Outputs) }),
  normaliseVulnerability
);

// Risk Scoring: input = orchestrator_aggregate (all tier1 outputs)
makeTier2SSERoute("risk_scoring", ASSET_IDS.PF_ASSET_RISK_SCORING,
  (body) => ({ orchestrator_aggregate: JSON.stringify(body.tier1Outputs) }),
  normaliseRiskScoring
);

// Pre-Call: input = risk_scoring_output + vulnerability_output + orchestrator_aggregate
makeTier2SSERoute("pre_call", ASSET_IDS.PF_ASSET_PRE_CALL,
  (body) => ({
    risk_scoring_output: JSON.stringify(body.riskScoringOutput),
    vulnerability_output: JSON.stringify(body.vulnerabilityOutput),
    orchestrator_aggregate: JSON.stringify(body.tier1Outputs),
  }),
  normalisePreCall
);

// Post-Call: input = full aggregate including voice transcript
makeTier2SSERoute("post_call", ASSET_IDS.PF_ASSET_POST_CALL,
  (body) => ({ post_call_input: JSON.stringify(body) }),
  normalisePostCall
);

// ─── Report Writer ────────────────────────────────────────────────────────────

const PF_ASSET_REPORT_WRITER = "c271a83d-25e8-4003-95c6-cdd2aecef36d";

function normaliseReport(parsed, rawResponse) {
  const narrative = parsed.raw || rawResponse?.output?.autogen_results || "";
  const files = rawResponse?.output?.artifacts_generated?.files || [];
  return {
    agent: "ReportWriterAgent", status: "complete",
    elapsedMs: 0,
    summary: narrative.slice(0, 200) || "Report generated",
    structured: { narrative, files },
    citations: [],
    headline: files.length > 0 ? `Report ready · ${files.length} file${files.length > 1 ? "s" : ""}` : "Report generated",
    severity: "ok",
    _raw: parsed,
  };
}

app.post("/api/agents/report/stream", async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);

  try {
    send({ type: "start", agent: "report" });
    const rawInput = req.body;
    const startedAt = new Date().toISOString();
    const token = await getPFToken();

    const invokeRes = await fetch(`${PF_BASE}/magicplatform/v1/invokeasset/${PF_ASSET_REPORT_WRITER}/genai`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, apikey: PF_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ reportwriter_input: JSON.stringify(rawInput) }),
    });
    if (!invokeRes.ok) throw new Error(`Report writer invoke: ${invokeRes.status} ${await invokeRes.text()}`);
    const { trace_id: traceId } = await invokeRes.json();
    send({ type: "invoked", trace_id: traceId });

    const response = await pfPoll(PF_ASSET_REPORT_WRITER, traceId, SETTINGS.reportTimeoutMs, send);
    const completedAt = new Date().toISOString();

    // autogen_results is the JSON string output — parse it into the rich report object
    const rawText = response?.output?.autogen_results || "";
    let reportDoc = null;
    try {
      const match = rawText.match(/```(?:json)?\s*([\s\S]*?)```/);
      reportDoc = JSON.parse(match ? match[1].trim() : rawText.trim());
    } catch {
      reportDoc = { narrative: { customerOverview: rawText }, evidenceIndex: [], trace: [] };
    }

    const files = response?.output?.artifacts_generated?.files || [];
    const disposition = reportDoc.disposition || "";
    const summaryText = reportDoc.narrative?.recommendation || reportDoc.narrative?.customerOverview || "";

    const result = {
      agent: "ReportWriterAgent", status: "complete",
      summary: summaryText.slice(0, 200) || "Report generated",
      structured: { reportDoc, files, traceId },
      citations: [],
      headline: files.length > 0 ? `Report ready · ${files.length} file${files.length > 1 ? "s" : ""}` : `Report ready · ${disposition || "complete"}`,
      severity: "ok",
      startedAt,
      completedAt,
      elapsedMs: new Date(completedAt) - new Date(startedAt),
      rawInput,
      rawPfResponse: response,
    };
    send({ type: "complete", result });
  } catch (err) {
    console.error("[report] ERROR:", err.message);
    send({ type: "error", error: err.message });
  } finally {
    res.end();
  }
});

// Proxy file download from PF — GET /api/agents/report/download/:traceId/:fileId
app.get("/api/agents/report/download/:traceId/:fileId", async (req, res) => {
  try {
    const { traceId, fileId } = req.params;
    const token = await getPFToken();
    const pfUrl = `${PF_BASE}/magicplatform/v1/invokeasset/${PF_ASSET_REPORT_WRITER}/${traceId}/${fileId}/download-stream`;
    const pfRes = await fetch(pfUrl, {
      headers: { Authorization: `Bearer ${token}`, apikey: PF_API_KEY },
    });
    if (!pfRes.ok) {
      return res.status(pfRes.status).json({ error: `PF download failed: ${pfRes.status}` });
    }
    const contentType = pfRes.headers.get("content-type") || "application/octet-stream";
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
    console.error("[report/download] ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── SAR Evidence Consolidation ───────────────────────────────────────────────
// Extracts exactly what the SAR agent needs to populate all 9 NCA sections.
// Mapped against the SAR output schema and the sample SAR PDF.
// Removes: elapsedMs, startedAt, completedAt, citations, status, agent, headline,
//          screening telemetry, sub-threshold matches, policy orchestration, raw transcripts.

function consolidateForSAR(raw) {
  // ── Source extraction helpers ────────────────────────────────────────────────
  const env    = raw.caseEnvelope        || {};
  const tier1  = raw.tier1Outputs        || {};
  const vuln   = raw.vulnerabilityOutput || {};
  const risk   = raw.riskScoringOutput   || {};
  const pre    = raw.preCallOutput       || {};
  const post   = raw.postCallOutput      || {};
  const report = raw.reportWriterOutput  || {};
  const voice  = raw.callResult?.voiceTranscript || [];

  // Unwrap .structured if present (agents store facts there)
  const us = (o) => o?.structured || o || {};

  const kyc    = us(tier1.kyc_profile);
  const tx     = us(tier1.transactions);
  const pepS   = us(tier1.pep);
  const sanS   = us(tier1.sanctions);
  const amS    = us(tier1.adverse_media);
  const chS    = us(tier1.companies_house);
  const extS   = us(tier1.external_signals);
  const vulnS  = us(vuln);
  const riskS  = us(risk);
  const preS   = us(pre);
  const postS  = us(post);
  const repS   = us(report);

  const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  const pick = (...vs) => vs.find(v => v !== undefined && v !== null && v !== "");

  // Serialize {rule, evidence} trigger objects to readable strings
  const triggerStr = (t) => {
    if (typeof t === "string") return t;
    if (t && typeof t === "object") {
      if (t.rule && t.evidence) return `${t.rule}: ${t.evidence}`;
      if (t.rule && t.description) return `${t.rule}: ${t.description}`;
      if (t.type && t.evidence) return `${t.type}: ${t.evidence}`;
      if (t.name && t.detail) return `${t.name}: ${t.detail}`;
      return JSON.stringify(t);
    }
    return String(t);
  };

  // ── Case identity ────────────────────────────────────────────────────────────
  const caseId     = env.caseId || env.customerId || "UNKNOWN";
  const reviewType = env.reviewType || "periodic";
  const createdAt  = env.createdAt  || new Date().toISOString();

  // ── Section 1 — Background & Reporting Details ───────────────────────────────
  // DAML: pre-call blocks voice = tipping-off risk → no DAML needed
  const tippingOffRisk  = preS.guardrails?.tippingOff === true
    || preS.rationale?.toLowerCase().includes("tipping")
    || postS.customerContactStatus === "not-contacted"
    || postS.structured?.customerContactStatus === "not-contacted";
  const voiceWasConducted = pick(postS.voiceEvidenceUsed, postS.structured?.voiceEvidenceUsed) === true;
  const damlRequested   = false; // bank is not proposing a specific transaction requiring consent

  const section1_background = {
    reportingInstitution: "UK retail bank",
    reporterType:         "Bank employee — MLRO / nominated officer channel (CDD platform escalation)",
    reportSubmittedUnder: "POCA 2002 Part 7, s.330/s.331",
    priorSARReference:    pick(kyc.priorSARReference, "none"),
    relatedDisclosures:   pick(
      postS.relatedDisclosures, postS.structured?.relatedDisclosures,
      repS.relatedDisclosures,
      `No prior internal or external SARs identified. This SAR arises from a ${reviewType} CDD review (${caseId}).`
    ),
    damlRequested,
    damlRationale: damlRequested
      ? pick(postS.damlRationale, "DAML requested — see disposition rationale.")
      : "No specific transaction or act is currently proposed by the bank that requires a defence against money laundering. The purpose of this SAR is to disclose suspicion to the NCA.",
  };

  // ── Section 2 — Main Party (Subject) ─────────────────────────────────────────
  // Extract KYC fields using correct agent output field names
  const customerName       = pick(kyc.customerName, kyc.fullName, kyc.name, env.customerSnapshot?.name) || "UNKNOWN";
  const residentialAddress = pick(kyc.currentAddress, kyc.residentialAddress, kyc.address) || "UNKNOWN — MLRO to confirm from KYC records";
  const occupation         = pick(kyc.declaredOccupation, kyc.occupation, kyc.currentOccupation) || "UNKNOWN";
  const employer           = pick(kyc.declaredEmployer, kyc.employer, kyc.currentEmployer, kyc.employerName) || "UNKNOWN";
  const declaredIncome     = pick(
    kyc.declaredIncomeAmount ? `£${Number(kyc.declaredIncomeAmount).toLocaleString()}` : undefined,
    kyc.declaredIncomeBand, kyc.declaredIncome, kyc.income
  ) || "UNKNOWN";
  const netWorth = pick(
    kyc.declaredNetWorth ? `£${Number(kyc.declaredNetWorth).toLocaleString()}` : undefined,
    kyc.netWorth
  ) || "UNKNOWN";
  const sourceOfWealth = pick(kyc.declaredSoW, kyc.declaredSourceOfWealth, kyc.sourceOfWealth) || "UNKNOWN";

  const section2_mainParty = {
    partyType:              "Individual",
    fullName:               customerName,
    dateOfBirth:            pick(kyc.dateOfBirth, kyc.dob, "UNKNOWN"),
    nationality:            pick(kyc.nationality, kyc.primaryNationality, "UNKNOWN"),
    residentialAddress,
    nationalInsuranceNumber: pick(kyc.nationalInsuranceNumber, kyc.niNumber, "UNKNOWN"),
    occupation,
    employer,
    customerId:             caseId,
    accountDetails:         pick(kyc.accountDetails, kyc.accounts, "UNKNOWN — MLRO to insert sort code and account number"),
    relationshipToInstitution: [
      kyc.tenure || env.customerSnapshot?.tenureYears ? `Customer for approximately ${kyc.tenure || env.customerSnapshot?.tenureYears} year(s).` : null,
      kyc.segment || env.customerSegment ? `Segment: ${kyc.segment || env.customerSegment}.` : null,
      kyc.productHoldings ? `Products held: ${Array.isArray(kyc.productHoldings) ? kyc.productHoldings.join(", ") : kyc.productHoldings}.` : null,
    ].filter(Boolean).join(" ") || "Retail banking customer.",
    declaredIncome,
    netWorth,
    sourceOfWealth,
    currentRiskRating: pick(kyc.currentRiskRating, env.customerSnapshot?.currentRiskRating, "UNKNOWN"),
  };

  // ── Section 3 — Associated Parties ───────────────────────────────────────────
  const section3_associatedParties = [];

  // Undeclared directorships
  for (const d of arr(chS.undeclaredDirectorships || chS.undeclaredRoles || chS.materialFindings)) {
    section3_associatedParties.push({
      role: "Undeclared directorship",
      detail: typeof d === "string" ? d : `${d.company || d.entityName || "Unknown entity"} — ${d.role || "director"} (${d.jurisdiction || "jurisdiction unknown"})${d.incorporatedDate ? `, incorporated ${d.incorporatedDate}` : ""}`,
    });
  }

  // Associated persons from KYC
  for (const p of arr(kyc.associatedPersons || kyc.linkedPersons)) {
    section3_associatedParties.push({
      role: p.role || "Associated person",
      detail: typeof p === "string" ? p : `${p.name || "Unknown"} — ${p.relationship || p.role || "relationship unknown"}`,
    });
  }

  // Adverse media — public authorities / investigations named
  for (const hit of arr(amS.confirmedArticles || amS.materialHits || amS.hits)) {
    if (hit.publicAuthority || hit.investigation || (hit.headline || "").toLowerCase().includes("hmrc") || (hit.headline || "").toLowerCase().includes("investigation")) {
      section3_associatedParties.push({
        role: "Public authority / investigation",
        detail: `${hit.publicAuthority || "Law enforcement / regulatory authority"} — ${hit.headline || hit.title || "adverse media"} (${hit.source || "unknown source"}, ${hit.date || "date unknown"})`,
      });
    }
  }

  // PEP connections
  for (const m of arr(pepS.matches || pepS.confirmedMatches)) {
    section3_associatedParties.push({
      role: `PEP connection — ${m.classification || m.type || "classified"}`,
      detail: `${m.name} (${m.relationship || "relationship unknown"}, ${m.jurisdiction || "jurisdiction unknown"})`,
    });
  }

  // Offshore / external signals
  for (const e of arr(extS.offshoreExposure || extS.materialFindings)) {
    section3_associatedParties.push({
      role: "Offshore exposure",
      detail: typeof e === "string" ? e : `${e.entityName || e.description || JSON.stringify(e)}`,
    });
  }

  // ── Section 4 — Glossary / Activity Codes ────────────────────────────────────
  // Derive primary code from adverse media type, post-call rationale, risk triggers
  const amOffenceType = amS.offenceType || amS.category || "";
  const postRationale = (postS.rationale || postS.structured?.rationale || "").toLowerCase();
  const riskTriggersRaw = arr(riskS.policyTriggers || riskS.structured?.policyTriggers || riskS.triggers);
  const riskTriggers = riskTriggersRaw.map(triggerStr); // always strings

  let primaryCode = "XXML"; // default: money laundering
  if (amOffenceType.toLowerCase().includes("tax") || postRationale.includes("tax") || riskTriggers.some(t => t.toLowerCase().includes("tax"))) primaryCode = "XXTE";
  else if (amOffenceType.toLowerCase().includes("fraud") || postRationale.includes("fraud")) primaryCode = "XXFR";
  else if (amOffenceType.toLowerCase().includes("drug") || postRationale.includes("drug")) primaryCode = "XXDP";
  else if (amOffenceType.toLowerCase().includes("structur") || riskTriggers.some(t => t.toLowerCase().includes("structur"))) primaryCode = "XXMS";
  else if (amOffenceType.toLowerCase().includes("bribery") || amOffenceType.toLowerCase().includes("corrupt")) primaryCode = "XXBC";

  const additionalCodes = primaryCode !== "XXML" ? ["XXML"] : [];

  const section4_glossaryCodes = {
    primaryCode,
    additionalCodes,
    ncaAlertCodes: arr(postS.ncaAlertCodes || riskS.ncaAlertCodes),
    note: pick(
      postS.glossaryCodeNote,
      `${primaryCode} selected based on ${amS.offenceType || riskTriggers[0] || "case evidence"}. ${primaryCode !== "XXML" ? "XXML applied as general money-laundering overlay." : ""}`
    ),
  };

  // ── Section 5 — Reason for Suspicion ─────────────────────────────────────────
  // Full transaction stats for narrative
  const txStats = {
    totalInflows:    pick(tx.totalInflows,     tx.summary?.totalInflows,     tx.inflows,     tx.totalCredits),
    totalOutflows:   pick(tx.totalOutflows,    tx.summary?.totalOutflows,    tx.outflows,    tx.totalDebits),
    avgMonthlyBal:   pick(tx.averageBalance,   tx.summary?.averageMonthlyBalance, tx.avgBalance, tx.averageMonthlyBalance),
    cashDepositPct:  pick(tx.cashDepositPct,   tx.summary?.cashDepositPercentage, tx.cashPercentage, tx.cashDepositsPercent),
    internationalPct:pick(tx.internationalPct, tx.summary?.internationalPercentage, tx.internationalPercentage, tx.crossBorderPct),
    period:          pick(tx.analysisPeriod,   tx.period, tx.summary?.period, "12 months"),
  };

  // All adverse media hits for narrative
  const amHits = arr(amS.confirmedArticles || amS.materialHits || amS.hits);
  const amNarrative = amHits.map(h =>
    `${h.source || "media"} (${h.date || "date unknown"}): ${h.headline || h.title || "adverse media hit"} — severity ${h.severity || "unknown"}, relevance ${h.relevanceScore || h.confidence || "unknown"}`
  ).join("; ") || pick(amS.summary, amS.narrative, "No adverse media hits.");

  const section5_reasonForSuspicion = {
    glossaryCodePrefix: primaryCode,
    predicateOffence:   pick(postS.predicateOffence, postS.structured?.predicateOffence, amS.offenceType, `Suspected ${primaryCode === "XXTE" ? "tax evasion / tax fraud" : primaryCode === "XXFR" ? "fraud" : primaryCode === "XXMS" ? "structuring (smurfing)" : "money laundering"}`),
    criminalPropertyIdentified: pick(
      postS.criminalPropertyIdentified, postS.structured?.criminalPropertyIdentified,
      repS.criminalPropertyIdentified,
      `Funds credited to and held in customer accounts which may represent proceeds of the predicate offence identified above.`
    ),
    narrative: pick(
      postS.suspicionNarrative, postS.structured?.suspicionNarrative,
      repS.suspicionNarrative, repS.narrative, repS.summary,
      postS.rationale, postS.structured?.rationale,
      `Review triggered for customer ${section2_mainParty.fullName} (${caseId}). ${amHits.length ? `Adverse media: ${amNarrative}.` : ""} ${riskTriggers.length ? `Risk triggers: ${riskTriggers.join("; ")}.` : ""}`
    ),
    adverseMediaFindings: amHits.length ? amHits.map(h => ({
      headline:       h.headline || h.title,
      source:         h.source,
      date:           h.date,
      severity:       h.severity,
      relevanceScore: h.relevanceScore || h.confidence,
      offenceType:    h.offenceType || h.category,
    })) : undefined,
    transactionContext: Object.values(txStats).some(Boolean) ? txStats : undefined,
    riskScoringFindings: {
      currentRating:  pick(riskS.currentRating,  riskS.structured?.currentRating),
      proposedRating: pick(riskS.proposedRating, riskS.structured?.proposedRating),
      delta:          pick(riskS.delta,           riskS.structured?.delta),
      policyTriggers: riskTriggers,
      narrative:      pick(riskS.narrative,       riskS.structured?.narrative),
    },
    vulnerabilityFindings: vulnS.isVulnerable ? {
      isVulnerable: true,
      score:        vulnS.vulnerabilityScore,
      indicators:   arr(vulnS.indicators),
    } : undefined,
    whoWhatWhereWhenWhyHow: {
      who:   pick(postS.who,  repS.who,  `Customer ${section2_mainParty.fullName} (${caseId}), ${section2_mainParty.occupation || "occupation unknown"}.`),
      what:  pick(postS.what, repS.what, `Suspicious activity identified through ${reviewType} CDD review. Suspected ${primaryCode === "XXTE" ? "tax evasion / tax fraud" : primaryCode === "XXFR" ? "fraud" : primaryCode === "XXMS" ? "structuring (smurfing)" : "money laundering"}.`),
      where: pick(postS.where, repS.where,
        [
          extS.propertyAddress || extS.ukProperty ? `UK residential property confirmed.` : null,
          extS.offshoreExposure ? `Offshore exposure identified.` : null,
          arr(kyc.relevantJurisdictions || kyc.jurisdictions).length ? `Jurisdictions: ${arr(kyc.relevantJurisdictions || kyc.jurisdictions).join(", ")}.` : null,
          txStats.internationalPct ? `International transactions: ~${txStats.internationalPct} of activity.` : null,
        ].filter(Boolean).join(" ") || "UK domestic."
      ),
      when:  pick(postS.when, repS.when,
        `Review date: ${createdAt.slice(0,10)}. ${txStats.period ? `Transaction analysis covers ${txStats.period}.` : ""} ${amHits[0]?.date ? `Adverse media published ${amHits[0].date}.` : ""}`
      ),
      why:   pick(postS.why, repS.why,
        `${amHits.length ? `High-severity adverse media match (${amHits[0]?.source || "source unknown"}). ` : ""}${riskTriggers.length ? `Risk policy triggers: ${riskTriggers.slice(0,3).join("; ")}. ` : ""}${postS.rationale || postS.structured?.rationale || ""}`
      ),
      how:   pick(postS.how, repS.how, pick(postS.suspicionMechanism, postS.structured?.suspicionMechanism,
        `Funds received via ${txStats.cashDepositPct ? `UK domestic payments and cash deposits (~${txStats.cashDepositPct} cash).` : "standard banking channels."} ${tx.onwardTransfers ? `Onward transfers identified.` : ""}`
      )),
    },
  };

  // ── Section 6 — Suspicious Transactions ──────────────────────────────────────
  const flaggedTxList = arr(
    tx.suspiciousTransactions || tx.flaggedTransactions ||
    tx.structuringTransactions || tx.materialTransactions
  ).map(t => ({
    date:         t.date        || t.transactionDate,
    type:         t.type        || t.direction || (t.amount > 0 ? "credit" : "debit"),
    amount:       t.amount      || t.value,
    channel:      t.channel     || t.method    || t.paymentType,
    counterparty: t.counterparty|| t.beneficiary || t.sender,
    note:         t.description || t.note      || t.reason,
  }));

  const highValueTxList = arr(tx.highValueTransactions || tx.largeTransactions).map(t => ({
    date:         t.date        || t.transactionDate,
    type:         t.type        || "debit/credit",
    amount:       t.amount      || t.value,
    channel:      t.channel     || t.method,
    counterparty: t.counterparty|| t.beneficiary || t.sender,
    note:         t.description || t.note,
  }));

  const allTxList = [...flaggedTxList, ...highValueTxList];

  const section6_suspiciousTransactions = {
    transactionsIncluded: allTxList.length > 0,
    summary: pick(
      tx.transactionSummary, tx.summary?.narrative,
      allTxList.length > 0
        ? `${allTxList.length} suspicious/material transaction(s) identified. Total inflows: ${txStats.totalInflows || "unknown"}; outflows: ${txStats.totalOutflows || "unknown"} over ${txStats.period || "review period"}.`
        : `No individually suspicious transactions identified. Suspicion based on external information (see Section 5). Total inflows: ${txStats.totalInflows || "unknown"} over ${txStats.period || "review period"}.`
    ),
    transactions: allTxList,
    incomeInflowGap:      pick(tx.incomeInflowGap, tx.wealthInconsistency),
    cashDepositPercentage: txStats.cashDepositPct,
    internationalExposure: txStats.internationalPct,
    counterparties: arr(tx.counterparties || tx.highRiskCounterparties).map(cp => ({
      name:         cp.name,
      jurisdiction: cp.jurisdiction || cp.country,
      exposure:     cp.exposure     || cp.totalValue || cp.amount,
      riskFlag:     cp.riskFlag     || cp.flag,
      relationship: cp.relationship,
    })),
    accountFormatNote: "MLRO to insert account sort code and number in standard format (012345 12345678) before NCA submission.",
  };

  // ── Section 7 — Defence (DAML / DATF) ────────────────────────────────────────
  const section7_defence = {
    damlRequested: damlRequested,
    datfRequested: false,
    note: "No DAML or DATF is requested. The bank is not seeking consent for a specific transaction. This SAR discloses suspicion that funds in the customer's accounts may represent criminal property.",
  };

  // ── Section 8 — Further Information ──────────────────────────────────────────
  const cddHeldItems = [
    customerName !== "UNKNOWN"          ? `Full name confirmed.`                                             : null,
    residentialAddress.startsWith("UNKNOWN") ? null : `Residential address verified.`,
    occupation !== "UNKNOWN"            ? `Occupation: ${occupation}.`                                      : null,
    declaredIncome !== "UNKNOWN"        ? `Declared income: ${declaredIncome}.`                             : null,
    sourceOfWealth !== "UNKNOWN"        ? `Source of wealth: ${sourceOfWealth}.`                            : null,
    netWorth !== "UNKNOWN"              ? `Net worth: ${netWorth}.`                                         : null,
    extS.ukProperty || extS.propertyAddress ? `UK residential property confirmed on electoral roll / Land Registry.` : null,
    chS.directorshipsCount !== undefined    ? `Companies House: ${chS.directorshipsCount} directorship(s) on record.` : null,
    kyc.productHoldings        ? `Product holdings: ${Array.isArray(kyc.productHoldings) ? kyc.productHoldings.join(", ") : kyc.productHoldings}.` : null,
  ].filter(Boolean).join(" ");

  const section8_furtherInformation = {
    cddHeld: cddHeldItems || "Full KYC / CDD documentation held in line with standard retail bank procedures. Available upon lawful request.",
    otherReportsMade: pick(postS.otherReportsMade, repS.otherReportsMade, "No other external SARs or law-enforcement reports recorded for this customer at time of drafting."),
    crimeReferenceNumbers: pick(postS.crimeReferenceNumbers, amS.crimeReferenceNumbers, "UNKNOWN — not available in evidence pack."),
    safeguardingSteps: tippingOffRisk
      ? "Customer has NOT been contacted regarding this review or any adverse findings. Tipping-off prohibition under POCA 2002 s.333A applies. Routine account monitoring remains in place. Further actions to be determined by MLRO."
      : pick(postS.safeguardingSteps, repS.safeguardingSteps, "Standard safeguarding procedures in place."),
  };

  // ── Section 9 — Report Summary ────────────────────────────────────────────────
  const section9_reportSummary = {
    summary: pick(
      repS.executiveSummary, repS.summary, repS.narrative,
      postS.summaryNarrative, postS.structured?.summaryNarrative,
      `${section2_mainParty.fullName} (${caseId}), ${section2_mainParty.occupation || "customer"}, ${section2_mainParty.relationshipToInstitution}. Review disposition: ${postS.disposition || postS.structured?.disposition || "escalate"}. ${riskTriggers.length ? `Key risk triggers: ${riskTriggers.slice(0,2).join("; ")}.` : ""}`
    ),
    reporterConfidence: pick(
      repS.reporterConfidence, postS.confidence,
      amHits.length ? `Moderate to high. Suspicion grounded in ${amHits.length > 1 ? "multiple adverse media hits" : "high-confidence adverse media"} and corroborating risk factors.` : "Moderate. Based on transaction pattern analysis and risk scoring."
    ),
    tippingOffControls: tippingOffRisk
      ? "Customer has NOT been contacted regarding this review, any adverse findings, or this SAR. Tipping-off prohibition (POCA 2002 s.333A) is in effect. No actions taken that would alert the customer."
      : voiceWasConducted
        ? "Voice call conducted under scoped CDD questions only — customer not informed of SAR, adverse findings, or law-enforcement interest."
        : "No customer contact made during this review.",
  };

  // ── MLRO Checklist ────────────────────────────────────────────────────────────
  const mlroChecklist = [
    "Confirm customer's full legal name, date of birth, nationality and residential address from core KYC system and insert into final SAR.",
    "Insert all relevant account numbers and sort codes (and other products held) in final SAR submission.",
    "Review underlying adverse media article(s) and retain copies in internal SAR file.",
    "Confirm whether prior SARs or law-enforcement enquiries exist for this customer and update priorSARReference field.",
    "Decide whether additional enhanced monitoring or internal controls are required pending law-enforcement feedback.",
    "Consider whether future proposed transactions may require a DAML SAR if suspicion remains or increases.",
    "Ensure this disclosure is logged in the bank's SAR register with submission date and reference.",
    "Verify no staff have contacted the customer about this review and remind relevant teams of tipping-off obligations.",
    "If NCA or law enforcement request further information, coordinate provision of account statements, KYC documentation, and internal analyses.",
    ...arr(postS.outstandingItems || postS.structured?.outstandingItems).map(i => `Outstanding: ${i}`),
  ];

  // ── Agent Processing Trace ────────────────────────────────────────────────────
  const trace = [
    `Case ${caseId} — ${reviewType} CDD review initiated.`,
    tier1.kyc_profile   ? `KYC profile retrieved.`                                                               : null,
    tier1.transactions  ? `Transaction analysis: ${txStats.totalInflows || "unknown"} inflows over ${txStats.period || "review period"}.` : null,
    amHits.length       ? `Adverse media: ${amHits.length} confirmed hit(s) — highest severity: ${amHits[0]?.severity || "unknown"}.`    : `Adverse media: CLEAR.`,
    pepS.overallStatus !== "CLEAR" || arr(pepS.matches).length ? `PEP screening: ${pepS.overallStatus || "HIT"}.` : `PEP screening: CLEAR.`,
    sanS.overallStatus !== "CLEAR" || arr(sanS.matches).length ? `Sanctions: ${sanS.overallStatus || "HIT"}.`     : `Sanctions: CLEAR.`,
    arr(chS.undeclaredDirectorships || chS.materialFindings).length ? `Companies House: undeclared entities identified.` : `Companies House: checked.`,
    riskTriggers.length ? `Risk scoring: ${riskS.delta || riskS.structured?.delta || "assessed"} — ${riskTriggers.slice(0,2).join("; ")}.` : `Risk scoring: ${riskS.proposedRating || riskS.structured?.proposedRating || "assessed"}.`,
    preS.shouldCall === false ? `Pre-call: voice suppressed — ${preS.rationale || "tipping-off risk"}.` : voiceWasConducted ? `Voice call conducted — customer disclosures recorded.` : null,
    postS.disposition || postS.structured?.disposition ? `Post-call disposition: ${postS.disposition || postS.structured?.disposition}.` : null,
    repS.summary ? `Report writer: case file compiled.` : null,
    `SAR evidence package prepared for agent.`,
  ].filter(Boolean);

  // ── Final package ─────────────────────────────────────────────────────────────
  return {
    caseId,
    reviewType,
    sarRequired: raw.sarRequired,
    section1_background,
    section2_mainParty,
    section3_associatedParties,
    section4_glossaryCodes,
    section5_reasonForSuspicion,
    section6_suspiciousTransactions,
    section7_defence,
    section8_furtherInformation,
    section9_reportSummary,
    mlroChecklist,
    trace,
  };
}

// ─── SAR Writer ───────────────────────────────────────────────────────────────

const PF_ASSET_SAR_WRITER = "1574fec0-e9fe-4ae3-ba91-2d882a63bb34";

app.post("/api/agents/sar/stream", async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);

  try {
    send({ type: "start", agent: "sar" });
    const rawInput = consolidateForSAR(req.body);
    const startedAt = new Date().toISOString();
    const token = await getPFToken();

    const invokeRes = await fetch(`${PF_BASE}/magicplatform/v1/invokeasset/${PF_ASSET_SAR_WRITER}/genai`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, apikey: PF_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ reportwriter_input: JSON.stringify(rawInput) }),
    });
    if (!invokeRes.ok) throw new Error(`SAR writer invoke: ${invokeRes.status} ${await invokeRes.text()}`);
    const { trace_id: traceId } = await invokeRes.json();
    send({ type: "invoked", trace_id: traceId });

    const response = await pfPoll(PF_ASSET_SAR_WRITER, traceId, SETTINGS.sarTimeoutMs, send);
    const completedAt = new Date().toISOString();

    // New SAR agent (v3) returns structured JSON in output.sar_content
    const sarContent = response?.output?.sar_content || response?.output?.autogen_results || response?.output?.beautified_output || "";
    let sarDoc = null;
    try {
      // sar_content may be a JSON string or already an object
      sarDoc = typeof sarContent === "object" ? sarContent : JSON.parse(sarContent);
    } catch {
      // Fallback: try to extract fenced JSON block
      try {
        const match = sarContent.match(/```(?:json)?\s*([\s\S]*?)```/);
        sarDoc = JSON.parse(match ? match[1].trim() : sarContent.trim());
      } catch {
        sarDoc = { rawText: sarContent };
      }
    }
    const rawText = sarContent;

    const files = response?.output?.artifacts_generated?.files || [];

    const result = {
      agent: "SARWriterAgent", status: "complete",
      summary: sarDoc?.section2_mainParty?.fullName || sarDoc?.sarReference || sarDoc?.caseId || "SAR generated",
      structured: { sarDoc, files, traceId, rawText },
      citations: [],
      headline: files.length > 0 ? `SAR ready · ${files.length} file${files.length > 1 ? "s" : ""}` : "SAR generated",
      severity: "danger",
      startedAt,
      completedAt,
      elapsedMs: new Date(completedAt) - new Date(startedAt),
      rawInput,
      rawPfResponse: response,
    };
    send({ type: "complete", result });
  } catch (err) {
    console.error("[sar] ERROR:", err.message);
    send({ type: "error", error: err.message });
  } finally {
    res.end();
  }
});

// ─── Server-side Load Test Harness ───────────────────────────────────────────
// Runs entirely on the server — survives browser backgrounding/tab switching.
// Browser starts a job (POST /api/harness/run), gets a jobId back,
// then subscribes to progress (GET /api/harness/stream/:jobId).
// If the browser disconnects the job keeps running; reconnect to resume.

const harnessJobs = new Map(); // jobId → { status, log, subscribers, cancel }

// Run one case through the full pipeline (server-side, no browser dependency)
async function runHarnessCase(personaId, timeoutMs, onProgress, isCancelled) {
  const startedAt = Date.now();
  const result = { personaId, status: "running", agents: {}, elapsedMs: 0, error: null };

  const T1 = ["kyc_profile","transactions","pep","sanctions","adverse_media","companies_house","external_signals"];
  const T2A = ["vulnerability","risk_scoring"];
  const T2B = ["pre_call"];

  // Run a tier-1 GET agent directly via the existing runAgent infrastructure
  // No individual agent timeout in the harness — only the overall case timeoutMs
  // (set via the harness "Max cycle time" config) bounds how long an agent can run.
  async function runT1(agentKey) {
    if (isCancelled()) return null;
    result.agents[agentKey] = { status: "running" };
    onProgress({ type: "agent_start", personaId, agentKey });
    const agentDef = AGENTS.find(a => a.key === agentKey);
    if (!agentDef) { result.agents[agentKey] = { status: "error", error: "Unknown agent" }; return null; }
    const agentStart = Date.now();
    try {
      const remaining = Math.max(5_000, timeoutMs - (Date.now() - startedAt));
      const out = await runAgent({
        agentKey, assetId: ASSET_IDS[agentDef.assetEnv],
        payloadField: agentDef.field, customerId: personaId,
        normalise: agentDef.normalise,
        timeoutMs: remaining, // use remaining case budget, not the 90s SETTINGS default
      });
      result.agents[agentKey] = { status: "complete", elapsedMs: Date.now()-agentStart, headline: out.headline };
      onProgress({ type: "agent_done", personaId, agentKey, headline: out.headline });
      return out;
    } catch (err) {
      result.agents[agentKey] = { status: "error", elapsedMs: Date.now()-agentStart, error: err.message };
      onProgress({ type: "agent_error", personaId, agentKey, error: err.message });
      return null;
    }
  }

  // Run a tier-2 POST agent via pfInvoke+pfPoll directly
  async function runT2(agentKey, buildFn, normalise, payload) {
    if (isCancelled()) return null;
    result.agents[agentKey] = { status: "running" };
    onProgress({ type: "agent_start", personaId, agentKey });
    const agentStart = Date.now();
    const assetMap = {
      vulnerability: "PF_ASSET_VULNERABILITY", risk_scoring: "PF_ASSET_RISK_SCORING",
      pre_call: "PF_ASSET_PRE_CALL", post_call: "PF_ASSET_POST_CALL", report: null,
    };
    const assetId = assetMap[agentKey] ? ASSET_IDS[assetMap[agentKey]] : PF_ASSET_REPORT_WRITER;
    try {
      const pfPayload = buildFn(payload);
      const traceId = await pfInvoke(assetId, pfPayload);
      // No fixed per-agent cap in the harness — use whatever time remains in the case budget
      const remaining = Math.max(5_000, timeoutMs - (Date.now() - startedAt));
      const response = await pfPoll(assetId, traceId, remaining);
      const parsed = parseAgentJSON(response);
      const out = normalise(parsed, response);
      out.startedAt = new Date(agentStart).toISOString();
      out.completedAt = new Date().toISOString();
      out.elapsedMs = Date.now()-agentStart;
      result.agents[agentKey] = { status: "complete", elapsedMs: Date.now()-agentStart, headline: out.headline };
      onProgress({ type: "agent_done", personaId, agentKey, headline: out.headline });
      return out;
    } catch (err) {
      result.agents[agentKey] = { status: "error", elapsedMs: Date.now()-agentStart, error: err.message };
      onProgress({ type: "agent_error", personaId, agentKey, error: err.message });
      return null;
    }
  }

  const killTimer = setTimeout(() => {
    result.status = "timeout";
    result.elapsedMs = Date.now()-startedAt;
    onProgress({ type: "case_timeout", personaId });
  }, timeoutMs);

  try {
    // T1 parallel
    const t1Outs = await Promise.all(T1.map(k => runT1(k)));
    if (isCancelled()) { clearTimeout(killTimer); return { ...result, status:"cancelled" }; }

    const t1 = {};
    T1.forEach((k, i) => { if (t1Outs[i]) { const {rawPfResponse,rawInput,_raw,...c}=t1Outs[i]; t1[k]=c; } });

    // T2a parallel
    const [vulnOut, riskOut] = await Promise.all([
      runT2("vulnerability", b=>({orchestrator_aggregate:JSON.stringify(b.tier1Outputs)}), normaliseVulnerability, {tier1Outputs:t1}),
      runT2("risk_scoring",  b=>({orchestrator_aggregate:JSON.stringify(b.tier1Outputs)}), normaliseRiskScoring,  {tier1Outputs:t1}),
    ]);
    if (isCancelled()) { clearTimeout(killTimer); return { ...result, status:"cancelled" }; }

    const strip = o => { if(!o)return{}; const{rawPfResponse,rawInput,_raw,...c}=o; return c; };
    const vulnS = strip(vulnOut), riskS = strip(riskOut);

    // T2b pre_call
    const preCallOut = await runT2("pre_call",
      b=>({risk_scoring_output:JSON.stringify(b.riskScoringOutput),vulnerability_output:JSON.stringify(b.vulnerabilityOutput),orchestrator_aggregate:JSON.stringify(b.tier1Outputs)}),
      normalisePreCall, {tier1Outputs:t1, riskScoringOutput:riskS, vulnerabilityOutput:vulnS}
    );
    if (isCancelled()) { clearTimeout(killTimer); return { ...result, status:"cancelled" }; }

    // Voice always skipped in harness
    result.agents["voice_call"] = { status: "skipped", elapsedMs: 0 };
    onProgress({ type: "agent_skip", personaId, agentKey: "voice_call" });

    const fullAgg = { tier1Outputs:t1, vulnerabilityOutput:vulnS, riskScoringOutput:riskS, preCall:strip(preCallOut), voiceTranscript:[], callWasConducted:false };

    // Post-call
    const postCallOut = await runT2("post_call", b=>({post_call_input:JSON.stringify(b)}), normalisePostCall, fullAgg);
    if (isCancelled()) { clearTimeout(killTimer); return { ...result, status:"cancelled" }; }

    // Report
    await runT2("report", b=>({reportwriter_input:JSON.stringify(b)}), (parsed,raw)=>{
      const narrative = parsed.raw || raw?.output?.autogen_results || "";
      let reportDoc = null;
      try { const m=narrative.match(/```(?:json)?\s*([\s\S]*?)```/); reportDoc=JSON.parse(m?m[1].trim():narrative.trim()); } catch { reportDoc={narrative:{customerOverview:narrative}}; }
      const disposition = reportDoc?.disposition || postCallOut?.structured?.disposition || "";
      const dispLabel = {auto:"auto-close","auto-close":"auto-close",escalate:"escalate","exit-sar":"exit-sar"}[disposition] || disposition;
      return { agent:"ReportWriterAgent", status:"complete", headline:`Report ready · ${dispLabel||"complete"}`, severity:"ok", summary:(reportDoc?.narrative?.customerOverview||"").slice(0,200), structured:{reportDoc}, elapsedMs:0 };
    }, {...fullAgg, postCallOutput:strip(postCallOut)});

    clearTimeout(killTimer);
    const errs = Object.values(result.agents).filter(a=>a.status==="error").length;
    const active = Object.values(result.agents).filter(a=>a.status!=="skipped").length;
    result.status = errs===active?"crashed":errs>0?"partial":"complete";
    result.elapsedMs = Date.now()-startedAt;
    onProgress({ type: "case_done", personaId, status: result.status, elapsedMs: result.elapsedMs });
    return result;
  } catch(err) {
    clearTimeout(killTimer);
    result.status = "crashed"; result.error = err.message; result.elapsedMs = Date.now()-startedAt;
    onProgress({ type: "case_error", personaId, error: err.message });
    return result;
  }
}

// POST /api/harness/run — start a job, returns jobId immediately
app.post("/api/harness/run", (req, res) => {
  const { personaIds, maxTimeMin = 10, staggerMs = 500 } = req.body;
  if (!personaIds?.length) return res.status(400).json({ error: "personaIds required" });

  const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
  const log = [];   // all events for reconnecting subscribers
  const subscribers = new Set();
  let cancelled = false;

  function broadcast(event) {
    log.push(event);
    const line = `data: ${JSON.stringify(event)}\n\n`;
    subscribers.forEach(sub => { try { sub.write(line); } catch {} });
  }

  harnessJobs.set(jobId, { status: "running", log, subscribers, cancel: () => { cancelled = true; } });
  broadcast({ type: "job_start", jobId, personaIds, maxTimeMin, staggerMs });

  // Run asynchronously — completely independent of the HTTP response
  (async () => {
    const timeoutMs = maxTimeMin * 60 * 1000;
    const results = [];

    await Promise.all(personaIds.map(async (personaId, i) => {
      await new Promise(r => setTimeout(r, i * staggerMs));
      if (cancelled) { broadcast({ type: "case_cancelled", personaId }); return; }
      broadcast({ type: "case_start", personaId });
      const result = await runHarnessCase(personaId, timeoutMs, broadcast, () => cancelled);
      results.push(result);
    }));

    const summary = {
      total: results.length,
      complete: results.filter(r=>r.status==="complete").length,
      partial:  results.filter(r=>r.status==="partial").length,
      timeout:  results.filter(r=>r.status==="timeout").length,
      crashed:  results.filter(r=>r.status==="crashed").length,
      cancelled:results.filter(r=>r.status==="cancelled").length,
    };
    broadcast({ type: "job_complete", jobId, summary, results });
    harnessJobs.get(jobId).status = "complete";
    console.log(`[harness] job ${jobId} complete — ${JSON.stringify(summary)}`);
  })().catch(err => {
    broadcast({ type: "job_error", jobId, error: err.message });
    harnessJobs.get(jobId).status = "error";
  });

  res.json({ jobId });
});

// GET /api/harness/stream/:jobId — SSE stream, replays missed events on reconnect
app.get("/api/harness/stream/:jobId", (req, res) => {
  const job = harnessJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: "Job not found" });

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  // Replay all events since job started (catches up browser after reconnect)
  const since = parseInt(req.query.since || "0");
  job.log.slice(since).forEach(ev => res.write(`data: ${JSON.stringify(ev)}\n\n`));

  job.subscribers.add(res);
  res.on("close", () => job.subscribers.delete(res));

  // If job already complete, end immediately after replay
  if (job.status !== "running") res.end();
});

// DELETE /api/harness/run/:jobId — cancel a running job
app.delete("/api/harness/run/:jobId", (req, res) => {
  const job = harnessJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: "Not found" });
  job.cancel();
  res.json({ ok: true });
});

// GET /api/harness/jobs — list active jobs
app.get("/api/harness/jobs", (req, res) => {
  const jobs = [...harnessJobs.entries()].map(([id, j]) => ({
    jobId: id, status: j.status, eventCount: j.log.length,
    lastEvent: j.log[j.log.length-1]?.type,
  }));
  res.json(jobs);
});

// Catch-all: serve React app for any non-API route (production only)
if (process.env.NODE_ENV === "production") {
  app.get("*path", (req, res) => {
    res.sendFile(path.join(__dirname, "dist", "index.html"));
  });
}

app.listen(PORT, () => console.log(`Server on http://localhost:${PORT}`));
