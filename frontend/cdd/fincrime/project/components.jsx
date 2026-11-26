/* Purple Fabric · FinCrime CDD Workbench — main React app */
const { useState, useEffect, useRef, useMemo, useCallback } = React;

// ─── Agent catalogue (display) ─────────────────────────────
const TIER1 = [
  { key: "kyc_profile",      name: "KYC Profile",      source: "Internal KYC vault" },
  { key: "transactions",     name: "Transactions",     source: "Core banking · 12m" },
  { key: "pep",              name: "PEP",              source: "Dow Jones · ComplyAdvantage" },
  { key: "sanctions",        name: "Sanctions",        source: "OFSI · OFAC · UN · EU" },
  { key: "adverse_media",    name: "Adverse Media",    source: "Factiva · LexisNexis" },
  { key: "companies_house",  name: "Companies House",  source: "UK CH · partner feeds" },
  { key: "external_signals", name: "External Signals", source: "Electoral · Land Reg · ICIJ" },
];
const TIER2 = [
  { key: "vulnerability", name: "Vulnerability",  source: "Profile signals · gating" },
  { key: "risk_scoring",  name: "Risk Scoring",   source: "Firm policy · rating delta" },
  { key: "pre_call",      name: "Pre-Call",       source: "Gaps · scoped questions" },
];
const TIER3 = [
  { key: "post_call",     name: "Post-Call",      source: "Integrate · final call" },
  { key: "report",        name: "Report Writer",  source: "Case file · citations" },
];

// ─── Tweaks defaults ───────────────────────────────────────
const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
  "playbackSpeed": 1.0,
  "dispositionOverride": "as-persona"
}/*EDITMODE-END*/;

// ─── localStorage cache helpers ────────────────────────────
const cacheKey = (id) => `pf-cdd-case-${id}`;
const loadCase = (id) => { try { return JSON.parse(localStorage.getItem(cacheKey(id))) || null; } catch { return null; } };
const saveCase = (id, data) => localStorage.setItem(cacheKey(id), JSON.stringify(data));
const clearCase = (id) => localStorage.removeItem(cacheKey(id));

// ─── Helpers ───────────────────────────────────────────────
const fmt = (ms) => ms < 1000 ? `${ms}ms` : `${(ms/1000).toFixed(1)}s`;
const fmtTime = (s) => {
  const m = Math.floor(s/60).toString().padStart(2,'0');
  const sec = (s%60).toString().padStart(2,'0');
  return `${m}:${sec}`;
};

// ─── Top bar ───────────────────────────────────────────────
function TopBar() {
  return (
    <header className="topbar">
      <img className="logo" src="assets/logo-purple-fabric.png" alt="Purple Fabric" />
      <div className="brand-name">Purple Fabric</div>
      <div className="brand-sub">FinCrime · CDD Workbench</div>
      <div className="spacer"></div>
      <div className="user-chip">
        <div className="user-avatar">RM</div>
        Rhea Malhotra · L1 Analyst
      </div>
    </header>
  );
}

// ─── Queue ─────────────────────────────────────────────────
function Queue({ personas, selectedId, onSelect, caseStates }) {
  return (
    <aside className="queue" data-screen-label="01 Queue">
      <div className="queue-heading">
        <span>My queue</span>
        <span className="count">{personas.length}</span>
      </div>
      {personas.map(p => {
        const state = caseStates[p.id]?.phase || "idle";
        let tag = "idle", tagText = "Awaiting trigger";
        if (state === "done") {
          const disp = caseStates[p.id]?.aggregate?.report?.disposition;
          if (disp === "auto-close") { tag = "done"; tagText = "Auto-closed"; }
          else if (disp === "exit-sar") { tag = "attention"; tagText = "Exit / SAR"; }
          else { tag = "attention"; tagText = "Escalated"; }
        } else if (state !== "idle") {
          tag = "running"; tagText = "In progress";
        }
        return (
          <button
            key={p.id}
            className={`case-row ${p.id === selectedId ? "selected" : ""}`}
            onClick={() => onSelect(p.id)}
          >
            <div className="case-avatar">{p.displayInitials}</div>
            <div>
              <div className="case-name">{p.name}</div>
              <div className="case-meta">
                <span>{p.segment}</span>
                <span className="dot"></span>
                <span>{p.riskRating}</span>
                <span className="dot"></span>
                <span>{p.reviewType}</span>
              </div>
              <div className="case-id">{p.id}</div>
              <span className={`case-status-tag ${tag}`}>{tagText}</span>
            </div>
          </button>
        );
      })}
    </aside>
  );
}

// ─── Agent card ────────────────────────────────────────────
function AgentCard({ def, runState, onOpen }) {
  // runState: 'idle' | 'running' | 'complete' | 'skipped'
  const sev = runState?.output?.severity || "info";
  return (
    <div
      className={`agent-card ${runState?.status || "idle"}`}
      onClick={() => runState?.status === "complete" && onOpen(def.key)}
    >
      <div className="agent-head">
        <div className="agent-name">{def.name}</div>
        <div className={`agent-status ${sev}`}></div>
      </div>
      <div className="agent-title">{def.name === "Companies House" ? "Companies House" : def.name}</div>
      <div className="agent-source">{def.source}</div>
      {runState?.status === "running" && (
        <>
          <div className="skeleton-line"></div>
          <div className="skeleton-line short"></div>
        </>
      )}
      {runState?.status === "complete" && (
        <>
          <div className={`agent-headline ${sev}`}>{runState.output.headline || "Complete"}</div>
          <div className="agent-timing">{fmt(runState.output.elapsedMs || 0)}</div>
        </>
      )}
      {runState?.status === "skipped" && (
        <div className="agent-headline">Not invoked</div>
      )}
    </div>
  );
}

// ─── Voice panel ───────────────────────────────────────────
function VoicePanel({ persona, preCall, transcript, playback, onComplete }) {
  const [shownTurns, setShownTurns] = useState(0);
  const [typing, setTyping] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    if (!transcript) return;
    setShownTurns(0);
    let i = 0;
    let cancelled = false;
    function next() {
      if (cancelled) return;
      if (i >= transcript.length) { onComplete && onComplete(); return; }
      setTyping(true);
      const turn = transcript[i];
      // delay scales by character count, sped up by playback factor
      const delay = Math.max(450, turn.text.length * 22) / playback;
      setTimeout(() => {
        if (cancelled) return;
        setTyping(false);
        setShownTurns(i + 1);
        i++;
        // pause between turns
        setTimeout(next, 320 / playback);
      }, delay);
    }
    next();
    return () => { cancelled = true; };
  }, [transcript, playback]);

  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [shownTurns]);

  const lastTurn = shownTurns > 0 ? transcript[shownTurns - 1] : null;
  const callT = lastTurn ? lastTurn.t : 0;

  // map answered questions to greyed-out state by topic
  const topicsAnswered = useMemo(() => {
    const set = new Set();
    for (let i = 0; i < shownTurns; i++) {
      const turn = transcript[i];
      if (turn.speaker === "customer") {
        if (i >= 5) set.add("q1");
        if (i >= 7) set.add("q2");
        if (i >= 9) set.add("q3");
      }
    }
    return set;
  }, [shownTurns, transcript]);

  return (
    <div className="voice-panel" data-screen-label="03 Voice call">
      <div className="voice-head">
        <div className="voice-avatar active">{persona.displayInitials}</div>
        <div>
          <div className="voice-title">Voice call · {persona.name}</div>
          <div className="voice-sub">Live · WebRTC · 3 scoped questions · 5-minute hard cap</div>
        </div>
        <div className="voice-timer">{fmtTime(callT)}</div>
      </div>

      <div className="voice-questions">
        <div className="qh">Pre-call scope · authorised questions</div>
        <ol>
          {preCall.residualQuestions.map(q => (
            <li key={q.id} className={topicsAnswered.has(q.id) ? "answered" : ""}>
              {q.question}
            </li>
          ))}
        </ol>
      </div>

      <div className="transcript" ref={containerRef}>
        {transcript.slice(0, shownTurns).map((turn, i) => (
          <div key={i} className={`turn ${turn.speaker}`}>
            <div className="turn-avatar">
              {turn.speaker === "agent" ? "AI" : persona.displayInitials}
            </div>
            <div className="turn-body">
              <div className="turn-meta">{turn.speaker === "agent" ? "Voice Agent" : persona.name.split(" ")[0]}</div>
              <div className="turn-text">{turn.text}</div>
            </div>
          </div>
        ))}
        {typing && shownTurns < transcript.length && (
          <div className={`turn ${transcript[shownTurns].speaker}`}>
            <div className="turn-avatar">
              {transcript[shownTurns].speaker === "agent" ? "AI" : persona.displayInitials}
            </div>
            <div className="turn-body">
              <div className="turn-meta">{transcript[shownTurns].speaker === "agent" ? "Voice Agent" : persona.name.split(" ")[0]}</div>
              <div className="turn-text"><span className="typing"></span></div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Voice suppressed banner ───────────────────────────────
function VoiceSuppressed({ rationale }) {
  return (
    <div className="voice-suppressed" data-screen-label="03 Voice suppressed">
      <div className="vs-head">Voice contact suppressed</div>
      <div className="vs-body">{rationale}</div>
    </div>
  );
}

// ─── Case file output ──────────────────────────────────────
function CaseFile({ persona, agg }) {
  const report = agg.report;
  const postCall = agg.post_call;
  const dispClass = report.disposition === "auto-close" ? "auto-close"
                   : report.disposition === "exit-sar" ? "exit-sar"
                   : "escalate";
  const dispLabel = report.disposition === "auto-close" ? "Auto-close"
                   : report.disposition === "exit-sar" ? "Exit / SAR"
                   : "Escalate to L2";

  return (
    <div className="case-file" data-screen-label="04 Case file">
      <div className="cf-head">
        <div>
          <h2>CDD case file</h2>
          <div className="cf-id">{report.caseId} · generated {new Date().toLocaleString()}</div>
        </div>
        <div className={`disposition-badge ${dispClass}`}>{dispLabel}</div>
      </div>

      <div className="cf-grid">
        <div className="cf-field">
          <div className="label">Customer</div>
          <div className="value">{persona.name}</div>
          <div className="value mono" style={{color:"var(--pf-ink-500)", marginTop:4}}>{persona.id}</div>
        </div>
        <div className="cf-field">
          <div className="label">Trigger</div>
          <div className="value">{persona.reviewTypeLabel}</div>
        </div>
        <div className="cf-field">
          <div className="label">Risk rating</div>
          <div className="value">{report.riskRating.prior} → <b>{report.riskRating.proposed}</b></div>
        </div>
        <div className="cf-field">
          <div className="label">Voice evidence</div>
          <div className="value">{postCall.voiceEvidenceUsed ? "Yes · transcript embedded" : "None · " + (postCall.customerContactStatus || "not contacted")}</div>
        </div>
      </div>

      <div className="cf-section">
        <h3>Rationale</h3>
        <p>{postCall.rationale}</p>
      </div>

      {postCall.outstandingItems?.length > 0 && (
        <div className="cf-section">
          <h3>Outstanding for L2</h3>
          <ul>
            {postCall.outstandingItems.map((it, i) => (
              <li key={i}>
                <span>{it}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="cf-section">
        <h3>Evidence index · every claim cited</h3>
        <ul>
          {report.evidenceIndex.map((e, i) => (
            <li key={i}>
              <span>{e.claim}</span>
              <span className="src">{e.sources.join(" · ")}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ─── Agent detail modal (simple overlay) ───────────────────
function AgentDetailModal({ agentKey, agentDef, output, onClose }) {
  if (!output) return null;
  return (
    <div className="json-drawer" style={{width:680}}>
      <div className="jh">
        <h3>{agentDef.name} · agent output</h3>
        <button className="jclose" onClick={onClose}>×</button>
      </div>
      <pre>{JSON.stringify(output, null, 2)}</pre>
      <div className="json-sub">
        <span>Cached locally · external endpoint will replace this stub</span>
      </div>
    </div>
  );
}

Object.assign(window, { TopBar, Queue, AgentCard, VoicePanel, VoiceSuppressed, CaseFile, AgentDetailModal, TIER1, TIER2, TIER3, TWEAK_DEFAULTS, cacheKey, loadCase, saveCase, clearCase, fmt, fmtTime });
