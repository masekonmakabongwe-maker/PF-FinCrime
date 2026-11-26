import fs from "fs";
import path from "path";

// Clean env values pasted into Vercel: trim whitespace/newlines and strip wrapping quotes
export function cleanEnv(name) {
  const v = process.env[name];
  if (v == null) return v;
  return v.trim().replace(/^(['"])(.*)\1$/, "$2").trim();
}

const PF_BASE    = cleanEnv("PF_API_BASE")?.replace(/\/+$/, "").replace(/\/magicplatform\/v1$/i, "");
const PF_API_KEY = cleanEnv("PF_API_KEY");

export const PF_ASSET_REPORT_WRITER = "c271a83d-25e8-4003-95c6-cdd2aecef36d";
export const PF_ASSET_SAR_WRITER    = "1574fec0-e9fe-4ae3-ba91-2d882a63bb34";

// Tier 1 / Tier 2 agent asset IDs (hardcoded — not read from environment variables)
export const ASSET_IDS = {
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

// Token cache — survives within a warm lambda container
let _tokenCache = null;
let _tokenRefreshing = null;

export async function getPFToken() {
  const now = Date.now();
  if (_tokenCache && _tokenCache.expiresAt > now + 60_000) return _tokenCache.token;
  if (_tokenRefreshing) return _tokenRefreshing;
  _tokenRefreshing = (async () => {
    const r = await fetch(`${PF_BASE}/accesstoken/idxpdemo`, {
      headers: { apikey: PF_API_KEY, username: cleanEnv("PF_USERNAME"), password: cleanEnv("PF_PASSWORD") },
    });
    if (!r.ok) throw new Error(`PF auth failed: ${r.status}`);
    const body = await r.json();
    if (body.result !== "RESULT_SUCCESS") throw new Error(`PF auth: ${body.result}`);
    _tokenCache = { token: body.access_token, expiresAt: now + Number(body.expires_in) * 1000 };
    _tokenRefreshing = null;
    return _tokenCache.token;
  })();
  return _tokenRefreshing;
}

export async function pfInvoke(assetId, payload) {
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

// Single status check — no loop, returns immediately
export async function pfCheck(assetId, traceId) {
  const token = await getPFToken();
  const r = await fetch(`${PF_BASE}/magicplatform/v1/invokeasset/${assetId}/${traceId}`, {
    headers: { Authorization: `Bearer ${token}`, apikey: PF_API_KEY },
  });
  if (!r.ok) throw new Error(`PF check ${assetId}: ${r.status}`);
  return r.json();
}

export function parseAgentJSON(response) {
  const text = response?.output?.autogen_results || response?.output?.beautified_output || "";
  const match = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const str = match ? match[1].trim() : text.trim();
  try { return JSON.parse(str); } catch { return { raw: text }; }
}

export function loadJSON(customerId, filename) {
  return JSON.parse(fs.readFileSync(
    path.join(process.cwd(), "jsoninputs_l1", customerId, filename), "utf-8"
  ));
}

// ─── Normalisers ──────────────────────────────────────────────────────────────

export function normaliseKyc(parsed) {
  const changes = parsed.structured?.changesSinceLastReview || [];
  const material = changes.filter(c => c.material !== false);
  return {
    agent: "KYCProfileAgent", status: "complete", elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "", structured: parsed.structured || {}, citations: parsed.citations || [],
    headline: material.length > 0 ? `${material.length} material change${material.length > 1 ? "s" : ""}` : "No changes",
    severity: material.length > 0 ? "info" : "ok", _raw: parsed,
  };
}

export function normaliseTransactions(parsed) {
  const anomalies = parsed.structured?.anomalies || [];
  return {
    agent: "TransactionAgent", status: "complete", elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "", structured: parsed.structured || {}, citations: parsed.citations || [],
    headline: anomalies.length > 0 ? anomalies.map(a => a.type || a.evidence || "anomaly").join("; ").slice(0, 60) : "No anomalies",
    severity: anomalies.length > 0 ? "warn" : "ok", _raw: parsed,
  };
}

export function normalisePep(parsed) {
  const matches = parsed.structured?.matches || [];
  return {
    agent: "PEPAgent", status: "complete", elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "", structured: parsed.structured || {}, citations: parsed.citations || [],
    headline: matches.length > 0 ? `${matches.length} match — ${matches[0].tier || matches[0].type || "hit"}` : "Clean",
    severity: matches.length > 0 ? "warn" : "ok", _raw: parsed,
  };
}

export function normaliseSanctions(parsed) {
  const matches = parsed.structured?.matches || [];
  const counterparties = parsed.structured?.counterpartiesChecked ?? 0;
  return {
    agent: "SanctionsAgent", status: "complete", elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "", structured: parsed.structured || {}, citations: parsed.citations || [],
    headline: matches.length > 0 ? `${matches.length} match` : `Clean · ${counterparties} counterparties`,
    severity: matches.length > 0 ? "danger" : "ok", _raw: parsed,
  };
}

export function normaliseAdverseMedia(parsed) {
  const hits = parsed.structured?.hits || [];
  const filtered = parsed.structured?.filteredCount ?? 0;
  return {
    agent: "AdverseMediaAgent", status: "complete", elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "", structured: parsed.structured || {}, citations: parsed.citations || [],
    headline: hits.length > 0 ? `${hits.length} hit${hits.length > 1 ? "s" : ""} · ${hits[0].severity || ""}` : `Clean · ${filtered} filtered`,
    severity: hits.length > 0 ? "warn" : "ok", _raw: parsed,
  };
}

export function normaliseCompaniesHouse(parsed) {
  const cross = parsed.structured?.crossJurisdictionalSignals || [];
  const newOnes = cross.filter(d => d.newSinceLastReview);
  return {
    agent: "CompaniesHouseAgent", status: "complete", elapsedMs: parsed.elapsedMs || 0,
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
    severity: newOnes.length > 0 ? "warn" : "ok", _raw: parsed,
  };
}

export function normaliseExternalSignals(parsed) {
  const inconsistencies = parsed.structured?.inconsistenciesDetected || [];
  return {
    agent: "ExternalSignalsAgent", status: "complete", elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "", structured: parsed.structured || {}, citations: parsed.citations || [],
    headline: inconsistencies.length > 0 ? inconsistencies.map(i => i.evidence || i.type).join("; ").slice(0, 60) : "All matched",
    severity: inconsistencies.length > 0 ? "info" : "ok", _raw: parsed,
  };
}

export function normaliseVulnerability(parsed) {
  const isVulnerable = parsed.isVulnerable ?? parsed.structured?.isVulnerable ?? false;
  const indicators = parsed.indicators || parsed.structured?.indicators || [];
  return {
    agent: "VulnerabilityAgent", status: "complete", elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || "",
    structured: { isVulnerable, vulnerabilityScore: parsed.vulnerabilityScore || 0, indicators, recommendedRouting: parsed.recommendedRouting || "automated" },
    citations: parsed.citations || [],
    headline: isVulnerable ? `Vulnerable · ${indicators[0] || "flag triggered"}` : "Not vulnerable",
    severity: isVulnerable ? "warn" : "ok", _raw: parsed,
  };
}

export function normaliseRiskScoring(parsed) {
  const delta = parsed.delta || parsed.structured?.delta || "hold";
  const proposed = parsed.proposedRating || parsed.structured?.proposedRating || "Unknown";
  const triggers = parsed.policyTriggers || parsed.structured?.policyTriggers || [];
  const sevMap = { decrease: "ok", hold: "warn", increase: "warn" };
  return {
    agent: "RiskScoringAgent", status: "complete", elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.summary || parsed.narrative || "",
    structured: { currentRating: parsed.currentRating, proposedRating: proposed, delta, policyTriggers: triggers, narrative: parsed.narrative || "" },
    citations: parsed.citations || [],
    headline: `${delta === "decrease" ? "Reduce" : delta === "increase" ? "Increase" : "Hold"} · ${proposed}`,
    severity: sevMap[delta] || "warn", _raw: parsed,
  };
}

export function normalisePreCall(parsed) {
  const shouldCall = parsed.shouldCall ?? parsed.structured?.shouldCall ?? false;
  const questions = parsed.residualQuestions || parsed.structured?.residualQuestions || [];
  return {
    agent: "PreCallAgent", status: "complete", elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.rationale || parsed.summary || "",
    structured: { shouldCall, rationale: parsed.rationale || "", residualQuestions: questions, gateChecks: parsed.gateChecks || {}, guardrails: parsed.guardrails || {} },
    citations: parsed.citations || [],
    headline: shouldCall ? `Voice authorised · ${questions.length} question${questions.length !== 1 ? "s" : ""}` : "Voice suppressed",
    severity: shouldCall ? "info" : "warn", _raw: parsed,
  };
}

export function normalisePostCall(parsed) {
  const disposition = parsed.disposition || parsed.structured?.disposition || "escalate";
  const dispSev   = { "auto-close": "ok", "exit-sar": "danger", "escalate": "warn" };
  const dispLabel = { "auto-close": "Auto-close", "exit-sar": "Exit / SAR", "escalate": "Escalate to L2" };
  return {
    agent: "PostCallAgent", status: "complete", elapsedMs: parsed.elapsedMs || 0,
    summary: parsed.rationale || parsed.summary || "",
    structured: {
      disposition, finalRiskRating: parsed.finalRiskRating || parsed.structured?.finalRiskRating,
      voiceEvidenceUsed: parsed.voiceEvidenceUsed ?? false,
      customerContactStatus: parsed.customerContactStatus || "not-contacted",
      outstandingItems: parsed.outstandingItems || [], rationale: parsed.rationale || "",
    },
    citations: parsed.citations || [],
    headline: dispLabel[disposition] || disposition,
    severity: dispSev[disposition] || "warn", _raw: parsed,
  };
}

export function normaliseReport(parsed, rawResponse) {
  const rawText = rawResponse?.output?.autogen_results || "";
  let reportDoc = null;
  try {
    const match = rawText.match(/```(?:json)?\s*([\s\S]*?)```/);
    reportDoc = JSON.parse(match ? match[1].trim() : rawText.trim());
  } catch {
    reportDoc = { narrative: { customerOverview: rawText }, evidenceIndex: [], trace: [] };
  }
  const files = rawResponse?.output?.artifacts_generated?.files || [];
  const disposition = reportDoc?.disposition || "";
  const summaryText = reportDoc?.narrative?.recommendation || reportDoc?.narrative?.customerOverview || "";
  return {
    agent: "ReportWriterAgent", status: "complete", elapsedMs: 0,
    summary: summaryText.slice(0, 200) || "Report generated",
    structured: { reportDoc, files },
    citations: [],
    headline: files.length > 0 ? `Report ready · ${files.length} file${files.length > 1 ? "s" : ""}` : `Report ready · ${disposition || "complete"}`,
    severity: "ok", _raw: parsed,
  };
}

export function normaliseSar(parsed, rawResponse) {
  const sarContent = rawResponse?.output?.sar_content || rawResponse?.output?.autogen_results || rawResponse?.output?.beautified_output || "";
  let sarDoc = null;
  try {
    sarDoc = typeof sarContent === "object" ? sarContent : JSON.parse(sarContent);
  } catch {
    try {
      const match = sarContent.match(/```(?:json)?\s*([\s\S]*?)```/);
      sarDoc = JSON.parse(match ? match[1].trim() : sarContent.trim());
    } catch {
      sarDoc = { rawText: sarContent };
    }
  }
  const files = rawResponse?.output?.artifacts_generated?.files || [];
  return {
    agent: "SARWriterAgent", status: "complete", elapsedMs: 0,
    summary: sarDoc?.section2_mainParty?.fullName || sarDoc?.sarReference || sarDoc?.caseId || "SAR generated",
    structured: { sarDoc, files, rawText: sarContent },
    citations: [],
    headline: files.length > 0 ? `SAR ready · ${files.length} file${files.length > 1 ? "s" : ""}` : "SAR generated",
    severity: "danger", _raw: parsed,
  };
}

// ─── Agent config map ─────────────────────────────────────────────────────────

export const AGENT_MAP = {
  kyc_profile:      { assetEnv: "PF_ASSET_KYC_PROFILE",      field: "kyc_json",              normalise: normaliseKyc,            tier: 1 },
  transactions:     { assetEnv: "PF_ASSET_TRANSACTIONS",     field: "transcation_data_json",  normalise: normaliseTransactions,   tier: 1 },
  pep:              { assetEnv: "PF_ASSET_PEP",              field: "pep_json",              normalise: normalisePep,            tier: 1 },
  sanctions:        { assetEnv: "PF_ASSET_SANCTIONS",        field: "sanctions_json",         normalise: normaliseSanctions,      tier: 1 },
  adverse_media:    { assetEnv: "PF_ASSET_ADVERSE_MEDIA",    field: "adverse_media_json",     normalise: normaliseAdverseMedia,   tier: 1 },
  companies_house:  { assetEnv: "PF_ASSET_COMPANIES_HOUSE",  field: "company_house_json",     normalise: normaliseCompaniesHouse, tier: 1 },
  external_signals: { assetEnv: "PF_ASSET_EXTERNAL_SIGNALS", field: "extsignal_json",         normalise: normaliseExternalSignals,tier: 1 },
  vulnerability:    { assetEnv: "PF_ASSET_VULNERABILITY",    normalise: normaliseVulnerability,  tier: 2 },
  risk_scoring:     { assetEnv: "PF_ASSET_RISK_SCORING",     normalise: normaliseRiskScoring,    tier: 2 },
  pre_call:         { assetEnv: "PF_ASSET_PRE_CALL",         normalise: normalisePreCall,        tier: 2 },
  post_call:        { assetEnv: "PF_ASSET_POST_CALL",        normalise: normalisePostCall,       tier: 2 },
  report:           { assetId: PF_ASSET_REPORT_WRITER,       normalise: normaliseReport,         tier: 3 },
  sar:              { assetId: PF_ASSET_SAR_WRITER,          normalise: normaliseSar,            tier: 3 },
};

export function getAssetId(key) {
  const def = AGENT_MAP[key];
  if (!def) throw new Error(`Unknown agent: ${key}`);
  return def.assetId || ASSET_IDS[def.assetEnv];
}

function buildT2Payload(key, body) {
  switch (key) {
    case "vulnerability":
    case "risk_scoring":
      return { orchestrator_aggregate: JSON.stringify(body.tier1Outputs) };
    case "pre_call":
      return {
        risk_scoring_output:    JSON.stringify(body.riskScoringOutput),
        vulnerability_output:   JSON.stringify(body.vulnerabilityOutput),
        orchestrator_aggregate: JSON.stringify(body.tier1Outputs),
      };
    case "post_call":
      return { post_call_input: JSON.stringify(body) };
    default:
      throw new Error(`Unknown T2 payload builder for: ${key}`);
  }
}

// Build invoke payload for any agent key
export function buildInvokePayload(key, body) {
  const def = AGENT_MAP[key];
  if (!def) throw new Error(`Unknown agent: ${key}`);

  if (def.tier === 1) {
    const { customerId } = body;
    if (!customerId) throw new Error("customerId required for Tier 1 agents");
    const rawJson = loadJSON(customerId, `${key}.json`);
    return { assetId: getAssetId(key), payload: { [def.field]: JSON.stringify(rawJson) } };
  }

  if (def.tier === 2) {
    return { assetId: getAssetId(key), payload: buildT2Payload(key, body) };
  }

  // Tier 3: report and SAR
  if (key === "sar") {
    const sarInput = consolidateForSAR(body);
    return { assetId: PF_ASSET_SAR_WRITER, payload: { reportwriter_input: JSON.stringify(sarInput) } };
  }
  if (key === "report") {
    return { assetId: PF_ASSET_REPORT_WRITER, payload: { reportwriter_input: JSON.stringify(body) } };
  }

  throw new Error(`No invoke builder for: ${key}`);
}

// ─── SAR consolidation (builds structured NCA SAR doc from case aggregate) ────

export function consolidateForSAR(raw) {
  const env    = raw.caseEnvelope        || {};
  const tier1  = raw.tier1Outputs        || {};
  const vuln   = raw.vulnerabilityOutput || {};
  const risk   = raw.riskScoringOutput   || {};
  const pre    = raw.preCallOutput       || {};
  const post   = raw.postCallOutput      || {};
  const report = raw.reportWriterOutput  || {};

  const us = (o) => o?.structured || o || {};
  const kyc  = us(tier1.kyc_profile);
  const tx   = us(tier1.transactions);
  const pepS = us(tier1.pep);
  const sanS = us(tier1.sanctions);
  const amS  = us(tier1.adverse_media);
  const chS  = us(tier1.companies_house);
  const extS = us(tier1.external_signals);
  const vulnS = us(vuln);
  const riskS = us(risk);
  const preS  = us(pre);
  const postS = us(post);
  const repS  = us(report);

  const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  const pick = (...vs) => vs.find(v => v !== undefined && v !== null && v !== "");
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

  const caseId     = env.caseId || env.customerId || "UNKNOWN";
  const reviewType = env.reviewType || "periodic";
  const createdAt  = env.createdAt  || new Date().toISOString();

  const tippingOffRisk = preS.guardrails?.tippingOff === true
    || preS.rationale?.toLowerCase().includes("tipping")
    || postS.customerContactStatus === "not-contacted"
    || postS.structured?.customerContactStatus === "not-contacted";
  const voiceWasConducted = pick(postS.voiceEvidenceUsed, postS.structured?.voiceEvidenceUsed) === true;
  const damlRequested = false;

  const section1_background = {
    reportingInstitution: "UK retail bank",
    reporterType:         "Bank employee — MLRO / nominated officer channel (CDD platform escalation)",
    reportSubmittedUnder: "POCA 2002 Part 7, s.330/s.331",
    priorSARReference:    pick(kyc.priorSARReference, "none"),
    relatedDisclosures:   pick(
      postS.relatedDisclosures, postS.structured?.relatedDisclosures, repS.relatedDisclosures,
      `No prior internal or external SARs identified. This SAR arises from a ${reviewType} CDD review (${caseId}).`
    ),
    damlRequested,
    damlRationale: "No specific transaction or act is currently proposed by the bank that requires a defence against money laundering. The purpose of this SAR is to disclose suspicion to the NCA.",
  };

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
    partyType: "Individual",
    fullName: customerName,
    dateOfBirth: pick(kyc.dateOfBirth, kyc.dob, "UNKNOWN"),
    nationality: pick(kyc.nationality, kyc.primaryNationality, "UNKNOWN"),
    residentialAddress,
    nationalInsuranceNumber: pick(kyc.nationalInsuranceNumber, kyc.niNumber, "UNKNOWN"),
    occupation, employer,
    customerId: caseId,
    accountDetails: pick(kyc.accountDetails, kyc.accounts, "UNKNOWN — MLRO to insert sort code and account number"),
    relationshipToInstitution: [
      kyc.tenure || env.customerSnapshot?.tenureYears ? `Customer for approximately ${kyc.tenure || env.customerSnapshot?.tenureYears} year(s).` : null,
      kyc.segment || env.customerSegment ? `Segment: ${kyc.segment || env.customerSegment}.` : null,
      kyc.productHoldings ? `Products held: ${Array.isArray(kyc.productHoldings) ? kyc.productHoldings.join(", ") : kyc.productHoldings}.` : null,
    ].filter(Boolean).join(" ") || "Retail banking customer.",
    declaredIncome, netWorth, sourceOfWealth,
    currentRiskRating: pick(kyc.currentRiskRating, env.customerSnapshot?.currentRiskRating, "UNKNOWN"),
  };

  const section3_associatedParties = [];
  for (const d of arr(chS.undeclaredDirectorships || chS.undeclaredRoles || chS.materialFindings)) {
    section3_associatedParties.push({ role: "Undeclared directorship", detail: typeof d === "string" ? d : `${d.company || d.entityName || "Unknown entity"} — ${d.role || "director"} (${d.jurisdiction || "jurisdiction unknown"})${d.incorporatedDate ? `, incorporated ${d.incorporatedDate}` : ""}` });
  }
  for (const p of arr(kyc.associatedPersons || kyc.linkedPersons)) {
    section3_associatedParties.push({ role: p.role || "Associated person", detail: typeof p === "string" ? p : `${p.name || "Unknown"} — ${p.relationship || p.role || "relationship unknown"}` });
  }
  for (const hit of arr(amS.confirmedArticles || amS.materialHits || amS.hits)) {
    if (hit.publicAuthority || hit.investigation || (hit.headline || "").toLowerCase().includes("hmrc") || (hit.headline || "").toLowerCase().includes("investigation")) {
      section3_associatedParties.push({ role: "Public authority / investigation", detail: `${hit.publicAuthority || "Law enforcement / regulatory authority"} — ${hit.headline || hit.title || "adverse media"} (${hit.source || "unknown source"}, ${hit.date || "date unknown"})` });
    }
  }
  for (const m of arr(pepS.matches || pepS.confirmedMatches)) {
    section3_associatedParties.push({ role: `PEP connection — ${m.classification || m.type || "classified"}`, detail: `${m.name} (${m.relationship || "relationship unknown"}, ${m.jurisdiction || "jurisdiction unknown"})` });
  }
  for (const e of arr(extS.offshoreExposure || extS.materialFindings)) {
    section3_associatedParties.push({ role: "Offshore exposure", detail: typeof e === "string" ? e : `${e.entityName || e.description || JSON.stringify(e)}` });
  }

  const amOffenceType  = amS.offenceType || amS.category || "";
  const postRationale  = (postS.rationale || postS.structured?.rationale || "").toLowerCase();
  const riskTriggersRaw = arr(riskS.policyTriggers || riskS.structured?.policyTriggers || riskS.triggers);
  const riskTriggers   = riskTriggersRaw.map(triggerStr);

  let primaryCode = "XXML";
  if (amOffenceType.toLowerCase().includes("tax") || postRationale.includes("tax") || riskTriggers.some(t => t.toLowerCase().includes("tax"))) primaryCode = "XXTE";
  else if (amOffenceType.toLowerCase().includes("fraud") || postRationale.includes("fraud")) primaryCode = "XXFR";
  else if (amOffenceType.toLowerCase().includes("drug") || postRationale.includes("drug")) primaryCode = "XXDP";
  else if (amOffenceType.toLowerCase().includes("structur") || riskTriggers.some(t => t.toLowerCase().includes("structur"))) primaryCode = "XXMS";
  else if (amOffenceType.toLowerCase().includes("bribery") || amOffenceType.toLowerCase().includes("corrupt")) primaryCode = "XXBC";

  const section4_glossaryCodes = {
    primaryCode,
    additionalCodes: primaryCode !== "XXML" ? ["XXML"] : [],
    ncaAlertCodes: arr(postS.ncaAlertCodes || riskS.ncaAlertCodes),
    note: pick(postS.glossaryCodeNote, `${primaryCode} selected based on ${amS.offenceType || riskTriggers[0] || "case evidence"}. ${primaryCode !== "XXML" ? "XXML applied as general money-laundering overlay." : ""}`),
  };

  const txStats = {
    totalInflows:    pick(tx.totalInflows,     tx.summary?.totalInflows,     tx.inflows,     tx.totalCredits),
    totalOutflows:   pick(tx.totalOutflows,    tx.summary?.totalOutflows,    tx.outflows,    tx.totalDebits),
    avgMonthlyBal:   pick(tx.averageBalance,   tx.summary?.averageMonthlyBalance, tx.avgBalance, tx.averageMonthlyBalance),
    cashDepositPct:  pick(tx.cashDepositPct,   tx.summary?.cashDepositPercentage, tx.cashPercentage, tx.cashDepositsPercent),
    internationalPct:pick(tx.internationalPct, tx.summary?.internationalPercentage, tx.internationalPercentage, tx.crossBorderPct),
    period:          pick(tx.analysisPeriod,   tx.period, tx.summary?.period, "12 months"),
  };

  const amHits = arr(amS.confirmedArticles || amS.materialHits || amS.hits);
  const amNarrative = amHits.map(h => `${h.source || "media"} (${h.date || "date unknown"}): ${h.headline || h.title || "adverse media hit"} — severity ${h.severity || "unknown"}, relevance ${h.relevanceScore || h.confidence || "unknown"}`).join("; ") || pick(amS.summary, amS.narrative, "No adverse media hits.");

  const section5_reasonForSuspicion = {
    glossaryCodePrefix: primaryCode,
    predicateOffence: pick(postS.predicateOffence, postS.structured?.predicateOffence, amS.offenceType, `Suspected ${primaryCode === "XXTE" ? "tax evasion / tax fraud" : primaryCode === "XXFR" ? "fraud" : primaryCode === "XXMS" ? "structuring (smurfing)" : "money laundering"}`),
    criminalPropertyIdentified: pick(postS.criminalPropertyIdentified, postS.structured?.criminalPropertyIdentified, repS.criminalPropertyIdentified, "Funds credited to and held in customer accounts which may represent proceeds of the predicate offence identified above."),
    narrative: pick(postS.suspicionNarrative, postS.structured?.suspicionNarrative, repS.suspicionNarrative, repS.narrative, repS.summary, postS.rationale, postS.structured?.rationale, `Review triggered for customer ${section2_mainParty.fullName} (${caseId}). ${amHits.length ? `Adverse media: ${amNarrative}.` : ""} ${riskTriggers.length ? `Risk triggers: ${riskTriggers.join("; ")}.` : ""}`),
    adverseMediaFindings: amHits.length ? amHits.map(h => ({ headline: h.headline || h.title, source: h.source, date: h.date, severity: h.severity, relevanceScore: h.relevanceScore || h.confidence, offenceType: h.offenceType || h.category })) : undefined,
    transactionContext: Object.values(txStats).some(Boolean) ? txStats : undefined,
    riskScoringFindings: { currentRating: pick(riskS.currentRating, riskS.structured?.currentRating), proposedRating: pick(riskS.proposedRating, riskS.structured?.proposedRating), delta: pick(riskS.delta, riskS.structured?.delta), policyTriggers: riskTriggers, narrative: pick(riskS.narrative, riskS.structured?.narrative) },
    vulnerabilityFindings: vulnS.isVulnerable ? { isVulnerable: true, score: vulnS.vulnerabilityScore, indicators: arr(vulnS.indicators) } : undefined,
    whoWhatWhereWhenWhyHow: {
      who:  pick(postS.who, repS.who, `Customer ${section2_mainParty.fullName} (${caseId}), ${section2_mainParty.occupation || "occupation unknown"}.`),
      what: pick(postS.what, repS.what, `Suspicious activity identified through ${reviewType} CDD review. Suspected ${primaryCode === "XXTE" ? "tax evasion / tax fraud" : primaryCode === "XXFR" ? "fraud" : primaryCode === "XXMS" ? "structuring (smurfing)" : "money laundering"}.`),
      where: pick(postS.where, repS.where, [extS.propertyAddress || extS.ukProperty ? "UK residential property confirmed." : null, extS.offshoreExposure ? "Offshore exposure identified." : null, arr(kyc.relevantJurisdictions || kyc.jurisdictions).length ? `Jurisdictions: ${arr(kyc.relevantJurisdictions || kyc.jurisdictions).join(", ")}.` : null, txStats.internationalPct ? `International transactions: ~${txStats.internationalPct} of activity.` : null].filter(Boolean).join(" ") || "UK domestic."),
      when: pick(postS.when, repS.when, `Review date: ${createdAt.slice(0,10)}. ${txStats.period ? `Transaction analysis covers ${txStats.period}.` : ""} ${amHits[0]?.date ? `Adverse media published ${amHits[0].date}.` : ""}`),
      why:  pick(postS.why, repS.why, `${amHits.length ? `High-severity adverse media match (${amHits[0]?.source || "source unknown"}). ` : ""}${riskTriggers.length ? `Risk policy triggers: ${riskTriggers.slice(0,3).join("; ")}. ` : ""}${postS.rationale || postS.structured?.rationale || ""}`),
      how:  pick(postS.how, repS.how, pick(postS.suspicionMechanism, postS.structured?.suspicionMechanism, `Funds received via ${txStats.cashDepositPct ? `UK domestic payments and cash deposits (~${txStats.cashDepositPct} cash).` : "standard banking channels."} ${tx.onwardTransfers ? "Onward transfers identified." : ""}`)),
    },
  };

  const flaggedTxList = arr(tx.suspiciousTransactions || tx.flaggedTransactions || tx.structuringTransactions || tx.materialTransactions).map(t => ({ date: t.date || t.transactionDate, type: t.type || t.direction || (t.amount > 0 ? "credit" : "debit"), amount: t.amount || t.value, channel: t.channel || t.method || t.paymentType, counterparty: t.counterparty || t.beneficiary || t.sender, note: t.description || t.note || t.reason }));
  const highValueTxList = arr(tx.highValueTransactions || tx.largeTransactions).map(t => ({ date: t.date || t.transactionDate, type: t.type || "debit/credit", amount: t.amount || t.value, channel: t.channel || t.method, counterparty: t.counterparty || t.beneficiary || t.sender, note: t.description || t.note }));
  const allTxList = [...flaggedTxList, ...highValueTxList];

  const section6_suspiciousTransactions = {
    transactionsIncluded: allTxList.length > 0,
    summary: pick(tx.transactionSummary, tx.summary?.narrative, allTxList.length > 0 ? `${allTxList.length} suspicious/material transaction(s) identified. Total inflows: ${txStats.totalInflows || "unknown"}; outflows: ${txStats.totalOutflows || "unknown"} over ${txStats.period || "review period"}.` : `No individually suspicious transactions identified. Total inflows: ${txStats.totalInflows || "unknown"} over ${txStats.period || "review period"}.`),
    transactions: allTxList,
    incomeInflowGap: pick(tx.incomeInflowGap, tx.wealthInconsistency),
    cashDepositPercentage: txStats.cashDepositPct,
    internationalExposure: txStats.internationalPct,
    counterparties: arr(tx.counterparties || tx.highRiskCounterparties).map(cp => ({ name: cp.name, jurisdiction: cp.jurisdiction || cp.country, exposure: cp.exposure || cp.totalValue || cp.amount, riskFlag: cp.riskFlag || cp.flag, relationship: cp.relationship })),
    accountFormatNote: "MLRO to insert account sort code and number in standard format (012345 12345678) before NCA submission.",
  };

  const section7_defence = { damlRequested: false, datfRequested: false, note: "No DAML or DATF is requested. The bank is not seeking consent for a specific transaction. This SAR discloses suspicion that funds in the customer's accounts may represent criminal property." };

  const cddHeldItems = [
    customerName !== "UNKNOWN" ? "Full name confirmed." : null,
    residentialAddress.startsWith("UNKNOWN") ? null : "Residential address verified.",
    occupation !== "UNKNOWN" ? `Occupation: ${occupation}.` : null,
    declaredIncome !== "UNKNOWN" ? `Declared income: ${declaredIncome}.` : null,
    sourceOfWealth !== "UNKNOWN" ? `Source of wealth: ${sourceOfWealth}.` : null,
    netWorth !== "UNKNOWN" ? `Net worth: ${netWorth}.` : null,
    extS.ukProperty || extS.propertyAddress ? "UK residential property confirmed on electoral roll / Land Registry." : null,
    chS.directorshipsCount !== undefined ? `Companies House: ${chS.directorshipsCount} directorship(s) on record.` : null,
    kyc.productHoldings ? `Product holdings: ${Array.isArray(kyc.productHoldings) ? kyc.productHoldings.join(", ") : kyc.productHoldings}.` : null,
  ].filter(Boolean).join(" ");

  const section8_furtherInformation = {
    cddHeld: cddHeldItems || "Full KYC / CDD documentation held in line with standard retail bank procedures. Available upon lawful request.",
    otherReportsMade: pick(postS.otherReportsMade, repS.otherReportsMade, "No other external SARs or law-enforcement reports recorded for this customer at time of drafting."),
    crimeReferenceNumbers: pick(postS.crimeReferenceNumbers, amS.crimeReferenceNumbers, "UNKNOWN — not available in evidence pack."),
    safeguardingSteps: tippingOffRisk ? "Customer has NOT been contacted regarding this review or any adverse findings. Tipping-off prohibition under POCA 2002 s.333A applies. Routine account monitoring remains in place. Further actions to be determined by MLRO." : pick(postS.safeguardingSteps, repS.safeguardingSteps, "Standard safeguarding procedures in place."),
  };

  const section9_reportSummary = {
    summary: pick(repS.executiveSummary, repS.summary, repS.narrative, postS.summaryNarrative, postS.structured?.summaryNarrative, `${section2_mainParty.fullName} (${caseId}), ${section2_mainParty.occupation || "customer"}, ${section2_mainParty.relationshipToInstitution}. Review disposition: ${postS.disposition || postS.structured?.disposition || "escalate"}. ${riskTriggers.length ? `Key risk triggers: ${riskTriggers.slice(0,2).join("; ")}.` : ""}`),
    reporterConfidence: pick(repS.reporterConfidence, postS.confidence, amHits.length ? `Moderate to high. Suspicion grounded in ${amHits.length > 1 ? "multiple adverse media hits" : "high-confidence adverse media"} and corroborating risk factors.` : "Moderate. Based on transaction pattern analysis and risk scoring."),
    tippingOffControls: tippingOffRisk ? "Customer has NOT been contacted regarding this review, any adverse findings, or this SAR. Tipping-off prohibition (POCA 2002 s.333A) is in effect. No actions taken that would alert the customer." : voiceWasConducted ? "Voice call conducted under scoped CDD questions only — customer not informed of SAR, adverse findings, or law-enforcement interest." : "No customer contact made during this review.",
  };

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

  const trace = [
    `Case ${caseId} — ${reviewType} CDD review initiated.`,
    tier1.kyc_profile   ? "KYC profile retrieved." : null,
    tier1.transactions  ? `Transaction analysis: ${txStats.totalInflows || "unknown"} inflows over ${txStats.period || "review period"}.` : null,
    amHits.length       ? `Adverse media: ${amHits.length} confirmed hit(s) — highest severity: ${amHits[0]?.severity || "unknown"}.` : "Adverse media: CLEAR.",
    pepS.overallStatus !== "CLEAR" || arr(pepS.matches).length ? `PEP screening: ${pepS.overallStatus || "HIT"}.` : "PEP screening: CLEAR.",
    sanS.overallStatus !== "CLEAR" || arr(sanS.matches).length ? `Sanctions: ${sanS.overallStatus || "HIT"}.` : "Sanctions: CLEAR.",
    arr(chS.undeclaredDirectorships || chS.materialFindings).length ? "Companies House: undeclared entities identified." : "Companies House: checked.",
    riskTriggers.length ? `Risk scoring: ${riskS.delta || riskS.structured?.delta || "assessed"} — ${riskTriggers.slice(0,2).join("; ")}.` : `Risk scoring: ${riskS.proposedRating || riskS.structured?.proposedRating || "assessed"}.`,
    preS.shouldCall === false ? `Pre-call: voice suppressed — ${preS.rationale || "tipping-off risk"}.` : voiceWasConducted ? "Voice call conducted — customer disclosures recorded." : null,
    postS.disposition || postS.structured?.disposition ? `Post-call disposition: ${postS.disposition || postS.structured?.disposition}.` : null,
    repS.summary ? "Report writer: case file compiled." : null,
    "SAR evidence package prepared for agent.",
  ].filter(Boolean);

  return {
    caseId, reviewType, sarRequired: raw.sarRequired,
    section1_background, section2_mainParty, section3_associatedParties,
    section4_glossaryCodes, section5_reasonForSuspicion, section6_suspiciousTransactions,
    section7_defence, section8_furtherInformation, section9_reportSummary,
    mlroChecklist, trace,
  };
}
