// Agent caller layer.
// Today each function returns a Promise that resolves with a canned mock payload
// after a realistic delay. Tomorrow, swap the body for `fetch(externalUrl)`.
// The UI orchestrates these calls — there is no orchestrator agent.

(function () {
  const D = window.PERSONA3_OUTPUTS;

  // Tiny helper — resolve after `ms` with `value`.
  const wait = (ms, value) => new Promise(r => setTimeout(() => r(value), ms));

  // Per-agent stubs. Each takes a Case envelope (and optionally other inputs).
  // Real impl will be: return fetch(BASE + '/agents/kyc', { body: JSON.stringify({case}) }).then(r=>r.json())
  window.AgentAPI = {
    // Trigger is manual now — UI builds the case envelope directly.
    buildCaseEnvelope(persona) {
      const env = JSON.parse(JSON.stringify(D.trigger));
      env.customerId = persona.id;
      env.customerSegment = persona.segment.toLowerCase();
      env.customerSnapshot.name = persona.name;
      env.createdAt = new Date().toISOString();
      env.originRef = "manual-trigger · analyst initiated";
      return env;
    },

    // --- Tier 1 (called in parallel by the UI) ---
    kyc_profile:      c => wait(1320, D.kyc_profile),
    transactions:     c => wait(3120, D.transactions),
    pep:              c => wait(1080, D.pep),
    sanctions:        c => wait(1810, D.sanctions),
    adverse_media:    c => wait(2010, D.adverse_media),
    companies_house:  c => wait(1140, D.companies_house),
    external_signals: c => wait(1880, D.external_signals),

    // --- Tier 2 (sequential — each consumes aggregate so far) ---
    vulnerability: (c, t1) => wait(720, D.vulnerability),
    risk_scoring:  (c, t1) => wait(1450, D.risk_scoring),
    pre_call:      (c, t1, vuln, risk) => wait(980, D.pre_call),

    // --- Voice (only if pre_call.shouldCall && all guardrails clear) ---
    voice_transcript: () => D.voice_transcript,

    // --- Post-call + report ---
    post_call:     (...args) => wait(1240, D.post_call),
    report_writer: (...args) => wait(1620, D.report),
  };

  // Tweakable dispositions for the stub personas.
  // The UI reads dispositionOverride from tweaks; we shape the agent outputs accordingly.
  window.shapeForDisposition = function (disposition) {
    // Returns a partial map of agent outputs that override the Persona 3 base.
    const base = {};
    switch (disposition) {
      case "auto-close":
        return {
          kyc_profile: { ...D.kyc_profile, summary: "No material changes since last review.", structured: { ...D.kyc_profile.structured, changesSinceLastReview: [] }, headline: "No changes", severity: "ok" },
          transactions: { ...D.transactions, summary: "Stable behavioural profile. YoY inflows -2%.", structured: { ...D.transactions.structured, anomalies: [], yoyDeltaPct: { inflows: -2, outflows: 1 }, internationalTransferRatio: 0.04 }, headline: "Stable · no anomalies", severity: "ok" },
          companies_house: { ...D.companies_house, summary: "No new directorships.", structured: { directorships: [], newAppointmentsSinceLastReview: 0 }, headline: "Clean", severity: "ok" },
          risk_scoring: { ...D.risk_scoring, proposedRating: "Low", delta: "decrease", policyTriggers: [], narrative: "No triggers fired. Customer profile stable. Recommend rating reduction to Low.", summary: "Proposed: reduce to Low.", headline: "Reduce · to Low", severity: "ok" },
          pre_call: { ...D.pre_call, shouldCall: false, rationale: "No residual gaps. Auto-close path.", residualQuestions: [], gateChecks: { ...D.pre_call.gateChecks, riskActionWarranted: false }, headline: "No call needed", severity: "ok" },
          post_call: { ...D.post_call, disposition: "auto-close", voiceEvidenceUsed: false, customerContactStatus: "not-contacted", outstandingItems: [], rationale: "All Tier 1 evidence clean, no policy triggers fired. Auto-close. Next periodic review scheduled.", headline: "Auto-close", severity: "ok" },
          report: { ...D.report, disposition: "auto-close", riskRating: { prior: "Medium", proposed: "Low" } },
        };
      case "escalate-no-voice":
        return {
          adverse_media: { ...D.adverse_media, summary: "1 adverse media hit at 0.78 relevance — minor regulatory infraction at prior employer.", structured: { hits: [{ headline: "FCA fines firm £200K over governance lapse", source: "FT.com", relevance: 0.78, severity: "medium" }], filteredCount: 0, sourcesQueried: ["Dow Jones Factiva", "LexisNexis", "open web"] }, headline: "1 hit · 0.78 relevance", severity: "warn" },
          risk_scoring: { ...D.risk_scoring, proposedRating: "Medium-High", delta: "increase", narrative: "Adverse media hit warrants escalation. No voice path — case requires documentary review by L2.", headline: "Increase · Medium-High", severity: "warn" },
          pre_call: { ...D.pre_call, shouldCall: false, rationale: "Adverse media issue cannot be resolved by phone — requires documentary review. Route directly to L2.", residualQuestions: [], headline: "Skip voice · route L2", severity: "info" },
          post_call: { ...D.post_call, disposition: "escalate", voiceEvidenceUsed: false, customerContactStatus: "not-contacted", rationale: "Adverse media finding routed to L2 for documentary review.", headline: "Escalate to L2", severity: "warn" },
          report: { ...D.report, disposition: "escalate", riskRating: { prior: "Medium", proposed: "Medium-High pending L2" } },
        };
      case "vulnerable-route-to-human":
        return {
          vulnerability: { ...D.vulnerability, isVulnerable: true, vulnerabilityScore: 0.82, indicators: ["age > 75", "sole account holder", "POA registered 6m ago", "transaction velocity drop -64%"], recommendedRouting: "specialist-human", summary: "Multiple vulnerability indicators triggered. Route to Vulnerable Customer team.", headline: "Vulnerable · route human", severity: "warn" },
          pre_call: { ...D.pre_call, shouldCall: false, rationale: "Vulnerability gate failed. Voice contact suppressed. Route to specialist Vulnerable Customer team.", residualQuestions: [], gateChecks: { ...D.pre_call.gateChecks, notVulnerable: false }, headline: "Voice suppressed · vulnerable", severity: "warn" },
          post_call: { ...D.post_call, disposition: "escalate", voiceEvidenceUsed: false, customerContactStatus: "route-to-vulnerable-team", outstandingItems: ["Vulnerable Customer specialist to lead next contact", "Document call handling preferences", "Update vulnerability flag on profile"], rationale: "Vulnerability detected. Case handed to specialist team, not automated.", headline: "Route · Vulnerable team", severity: "warn" },
          report: { ...D.report, disposition: "escalate", riskRating: { prior: "Medium", proposed: "Medium (held — vulnerable customer pathway)" } },
        };
      case "tipping-off-suppress-voice":
        return {
          // Trigger sets tipping-off flag for this disposition.
          pep: D.pep, sanctions: D.sanctions, adverse_media: D.adverse_media,
          risk_scoring: { ...D.risk_scoring, proposedRating: "High", delta: "increase", narrative: "Case originated from TM alert. Tipping-off risk in play. Recommend escalate to MLRO.", headline: "Increase · High", severity: "warn" },
          pre_call: { ...D.pre_call, shouldCall: false, rationale: "Tipping-off gate failed — case originated from TM alert. Voice contact suppressed under POCA 2002. Route to MLRO.", residualQuestions: [], gateChecks: { ...D.pre_call.gateChecks, notTippingOff: false }, headline: "Voice suppressed · tipping-off", severity: "warn" },
          post_call: { ...D.post_call, disposition: "exit-sar", voiceEvidenceUsed: false, customerContactStatus: "suppressed-tipping-off", outstandingItems: ["MLRO to assess for SAR submission", "Internal-only review — no customer contact", "Preserve audit chain integrity"], rationale: "Tipping-off risk. No customer contact. Routed to MLRO for SAR consideration.", headline: "Exit / SAR · MLRO", severity: "danger" },
          report: { ...D.report, disposition: "exit-sar", riskRating: { prior: "High", proposed: "High (MLRO review)" } },
        };
      default:
        return {}; // 'escalate-with-voice' — Persona 3 base
    }
  };
})();
