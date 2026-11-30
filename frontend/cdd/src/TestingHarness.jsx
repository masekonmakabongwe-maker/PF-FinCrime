import React, { useState, useEffect, useRef } from "react";
import { PERSONAS } from "./mockData.js";

// ─── Persistence ──────────────────────────────────────────────────────────────
const HISTORY_KEY = "pf-harness-history";
export function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch { return []; }
}
export function saveHistory(h) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(-50))); } catch {}
}

// ─── Days ─────────────────────────────────────────────────────────────────────
const DAYS = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];

// ─── Agent runner ─────────────────────────────────────────────────────────────
export function runCaseAgents(personaId, timeoutMs, onProgress) {
  return new Promise(async (resolve) => {
    const startedAt = Date.now();
    const result = { personaId, status: "running", agents: {}, elapsedMs: 0, error: null, startedAt: new Date().toISOString() };
    let cancelled = false;
    const killTimer = setTimeout(() => { cancelled = true; result.status = "timeout"; result.elapsedMs = Date.now() - startedAt; resolve(result); }, timeoutMs);

    const TIER1_KEYS  = ["kyc_profile","transactions","pep","sanctions","adverse_media","companies_house","external_signals"];
    const TIER2A_KEYS = ["vulnerability","risk_scoring"];
    const TIER2B_KEYS = ["pre_call"];
    // Voice always skipped in harness — post_call runs with empty transcript
    const TIER3_KEYS  = ["post_call","report"];

    // Returns the full result object from the agent, stores status in result.agents
    async function callSSEGet(agentKey) {
      return new Promise((res) => {
        const agentStart = Date.now();
        const es = new EventSource(`/api/agents/${agentKey}/stream?customerId=${personaId}`);
        const t = setTimeout(() => {
          es.close();
          result.agents[agentKey] = { status:"error", elapsedMs:Date.now()-agentStart, error:"timeout" };
          res(null);
        }, timeoutMs);
        es.onmessage = (e) => {
          try {
            const ev = JSON.parse(e.data);
            if (ev.type === "complete") {
              clearTimeout(t); es.close();
              result.agents[agentKey] = { status:"complete", elapsedMs:Date.now()-agentStart, headline:ev.result?.headline };
              res(ev.result); // return full result for downstream use
            } else if (ev.type === "error") {
              clearTimeout(t); es.close();
              result.agents[agentKey] = { status:"error", elapsedMs:Date.now()-agentStart, error:ev.error };
              res(null);
            }
          } catch {}
        };
        es.onerror = () => {
          clearTimeout(t); es.close();
          result.agents[agentKey] = { status:"error", elapsedMs:Date.now()-agentStart, error:"SSE failed" };
          res(null);
        };
      });
    }

    async function callSSEPost(agentKey, payload) {
      return new Promise((res) => {
        const agentStart = Date.now();
        const ctrl = new AbortController();
        const remaining = Math.min(120_000, timeoutMs - (Date.now()-startedAt));
        const t = setTimeout(() => {
          ctrl.abort();
          result.agents[agentKey] = { status:"error", elapsedMs:Date.now()-agentStart, error:"timeout" };
          res(null);
        }, remaining);
        fetch(`/api/agents/${agentKey}/stream`, {
          method:"POST", signal:ctrl.signal,
          headers:{"Content-Type":"application/json"},
          body:JSON.stringify(payload),
        }).then(async (resp) => {
          if (!resp.ok) {
            clearTimeout(t);
            result.agents[agentKey] = { status:"error", elapsedMs:Date.now()-agentStart, error:`HTTP ${resp.status}` };
            res(null); return;
          }
          const reader = resp.body.getReader(); const dec = new TextDecoder(); let buf = "";
          while (true) {
            const {done,value} = await reader.read(); if (done) break;
            buf += dec.decode(value, {stream:true});
            const lines = buf.split("\n"); buf = lines.pop();
            for (const line of lines) {
              if (!line.startsWith("data: ")) continue;
              try {
                const ev = JSON.parse(line.slice(6));
                if (ev.type === "complete") {
                  clearTimeout(t);
                  result.agents[agentKey] = { status:"complete", elapsedMs:Date.now()-agentStart, headline:ev.result?.headline };
                  res(ev.result); return; // return full result
                }
                if (ev.type === "error") {
                  clearTimeout(t);
                  result.agents[agentKey] = { status:"error", elapsedMs:Date.now()-agentStart, error:ev.error };
                  res(null); return;
                }
              } catch {}
            }
          }
          clearTimeout(t);
          result.agents[agentKey] = { status:"error", elapsedMs:Date.now()-agentStart, error:"Stream ended without completion" };
          res(null);
        }).catch((err) => {
          clearTimeout(t);
          result.agents[agentKey] = { status:"error", elapsedMs:Date.now()-agentStart, error:err.message };
          res(null);
        });
      });
    }

    // Strip heavy raw fields to avoid oversized payloads
    function strip(out) {
      if (!out) return {};
      const { rawPfResponse, rawInput, _raw, ...clean } = (out || {});
      return clean;
    }

    try {
      // ── Tier 1 — parallel, capture real outputs ────────────────────────────
      const tier1Results = await Promise.all(TIER1_KEYS.map(async k => {
        if (cancelled) return [k, null];
        result.agents[k] = { status:"running" }; onProgress({...result});
        const out = await callSSEGet(k);
        if (!cancelled) onProgress({...result});
        return [k, out];
      }));
      if (cancelled) return;

      // Build tier1 snapshot with actual agent outputs
      const t1 = {};
      tier1Results.forEach(([k, out]) => {
        if (result.agents[k]?.status === "complete" && out) t1[k] = strip(out);
      });

      // ── Tier 2a — parallel, capture outputs ───────────────────────────────
      const [vulnResult, riskResult] = await Promise.all(TIER2A_KEYS.map(async k => {
        if (cancelled) return null;
        result.agents[k] = { status:"running" }; onProgress({...result});
        const out = await callSSEPost(k, { tier1Outputs: t1 });
        if (!cancelled) onProgress({...result});
        return out;
      }));
      if (cancelled) return;

      // Use real outputs for downstream agents
      const vulnOut = strip(vulnResult);
      const riskOut = strip(riskResult);

      // ── Tier 2b — pre_call with real vuln + risk outputs ──────────────────
      let preCallResult = null;
      for (const k of TIER2B_KEYS) {
        if (cancelled) break;
        result.agents[k] = { status:"running" }; onProgress({...result});
        preCallResult = await callSSEPost(k, {
          tier1Outputs:       t1,
          vulnerabilityOutput: vulnOut,
          riskScoringOutput:   riskOut,
        });
        if (!cancelled) onProgress({...result});
      }
      if (cancelled) return;

      // ── Voice — always skipped in harness ─────────────────────────────────
      result.agents["voice_call"] = { status:"skipped", elapsedMs:0 };
      onProgress({...result});

      // ── Post-call — with real aggregate (no voice transcript) ─────────────
      const fullAggregate = {
        tier1Outputs:        t1,
        vulnerabilityOutput: vulnOut,
        riskScoringOutput:   riskOut,
        preCall:             strip(preCallResult),
        voiceTranscript:     [],
        callWasConducted:    false,
      };

      result.agents["post_call"] = { status:"running" }; onProgress({...result});
      const postCallResult = await callSSEPost("post_call", fullAggregate);
      if (!cancelled) onProgress({...result});
      if (cancelled) return;

      // ── Report writer — full aggregate including post_call output ──────────
      const reportAggregate = {
        ...fullAggregate,
        postCallOutput: strip(postCallResult),
      };
      result.agents["report"] = { status:"running" }; onProgress({...result});
      await callSSEPost("report", reportAggregate);
      if (!cancelled) onProgress({...result});
      if (cancelled) return;

      clearTimeout(killTimer);
      const allAgents = Object.values(result.agents);
      const errs = allAgents.filter(a=>a.status==="error").length;
      const active = allAgents.filter(a=>a.status!=="skipped").length;
      result.status = errs===active ? "crashed" : errs>0 ? "partial" : "complete";
      result.elapsedMs = Date.now()-startedAt;
      resolve(result);
    } catch(err) {
      clearTimeout(killTimer);
      if (!cancelled) { result.status="crashed"; result.error=err.message; result.elapsedMs=Date.now()-startedAt; resolve(result); }
    }
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function fmtMs(ms) {
  if (!ms && ms !== 0) return "—";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms/1000).toFixed(1)}s`;
  return `${Math.floor(ms/60000)}m ${Math.round((ms%60000)/1000)}s`;
}
function StatusDot({ status }) {
  const map = { complete:"#22c55e", partial:"#f59e0b", timeout:"#f97316", crashed:"#ef4444", running:"#8b5cf6", cancelled:"#9ca3af", error:"#ef4444" };
  return <span style={{ display:"inline-block", width:8, height:8, borderRadius:"50%", background:map[status]||"#d1d5db", marginRight:4, ...(status==="running"?{animation:"pulse 1.2s ease-in-out infinite"}:{}) }} />;
}

const ALL_AGENT_KEYS = ["kyc_profile","transactions","pep","sanctions","adverse_media","companies_house","external_signals","vulnerability","risk_scoring","pre_call","voice_call","post_call","report"];
const AGENT_ABBR = { kyc_profile:"KYC", transactions:"Tx", pep:"PEP", sanctions:"San", adverse_media:"Med", companies_house:"CH", external_signals:"Ext", vulnerability:"Vul", risk_scoring:"Rsk", pre_call:"Pre", voice_call:"📞", post_call:"Post", report:"Rep" };

// ─── Main component — receives lifted state as props ──────────────────────────
export default function TestingHarness({
  step=1, setStep, selectedCases:selectedCasesProp, setSelectedCases: setSelectedCasesProp,
  config={}, setConfig, running, setRunning,
  currentCycle, setCurrentCycle, totalCycles, setTotalCycles,
  liveCases={}, setLiveCases, cycleLog=[], setCycleLog,
  scheduleQueue=[], setScheduleQueue, cancelRef, jobIdRef,
}) {
  // Fallback local jobId ref if not passed from parent
  const localJobIdRef = useRef(null);
  const activeJobIdRef = jobIdRef || localJobIdRef;
  // Derive selectedCases — null means "all"
  const allIds = new Set(PERSONAS.map(p => p.id));
  const selectedCases = selectedCasesProp ?? allIds;
  const setSelectedCases = setSelectedCasesProp;

  const { startCases=1, stepCases=2, maxCases=10, maxTimeMin=10, staggerMs=500, numCycles=3 } = config;
  function setConf(patch) { setConfig(c => ({...c,...patch})); }

  const [history, setHistory] = useState(() => loadHistory());
  const [historyTab, setHistoryTab] = useState("live");

  // ── Schedule: new entry form ──────────────────────────────────────────────
  const [schedFormOpen, setSchedFormOpen] = useState(false);
  const [schedLabel,  setSchedLabel]  = useState("");
  const [schedHour,   setSchedHour]   = useState(9);
  const [schedMinute, setSchedMinute] = useState(0);
  const [schedDays,   setSchedDays]   = useState(new Set(["Mon","Tue","Wed","Thu","Fri"]));

  // ── Load sequence ──────────────────────────────────────────────────────────
  function getSequence() {
    const pool = [...selectedCases];
    const seq = []; let n = startCases;
    while (n <= maxCases && seq.length < 20) { seq.push(Math.min(n, pool.length)); if(n>=maxCases) break; n=Math.min(n+stepCases,maxCases); }
    return seq;
  }
  const sequence = getSequence();

  // ── Run one cycle ──────────────────────────────────────────────────────────
  // ── Server-side cycle — POST to server, subscribe to SSE stream ──────────
  // Runs entirely on the server, survives browser backgrounding/tab switching.
  async function runCycleOnServer(cycleNum, caseCount) {
    const pool = [...selectedCases].slice(0, caseCount);
    const cycleStart = Date.now();
    const cycleResult = { cycleNum, caseCount, startedAt: new Date().toISOString(), cases: {}, summary: null };
    setLiveCases({});

    // Start job on server
    const { jobId } = await fetch("/api/harness/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ personaIds: pool, maxTimeMin, staggerMs }),
    }).then(r => r.json());

    activeJobIdRef.current = jobId;

    // Subscribe to SSE stream — reconnects automatically if tab goes background
    await new Promise((resolve) => {
      let evtSource = null;
      let eventIndex = 0;
      let resolved = false;
      const liveCasesLocal = {};

      function connect() {
        if (evtSource) { evtSource.close(); }
        evtSource = new EventSource(`/api/harness/stream/${jobId}?since=${eventIndex}`);

        evtSource.onmessage = (e) => {
          if (resolved) return;
          eventIndex++;
          try {
            const ev = JSON.parse(e.data);

            if (ev.type === "case_start") {
              liveCasesLocal[ev.personaId] = { personaId: ev.personaId, status: "running", agents: {}, startedAt: new Date().toISOString() };
              setLiveCases({ ...liveCasesLocal });
            } else if (ev.type === "agent_start") {
              if (liveCasesLocal[ev.personaId]) {
                liveCasesLocal[ev.personaId].agents[ev.agentKey] = { status: "running" };
                setLiveCases({ ...liveCasesLocal });
              }
            } else if (ev.type === "agent_done" || ev.type === "agent_error" || ev.type === "agent_skip") {
              if (liveCasesLocal[ev.personaId]) {
                liveCasesLocal[ev.personaId].agents[ev.agentKey] = {
                  status: ev.type === "agent_done" ? "complete" : ev.type === "agent_skip" ? "skipped" : "error",
                  headline: ev.headline, error: ev.error,
                };
                setLiveCases({ ...liveCasesLocal });
              }
            } else if (ev.type === "case_done" || ev.type === "case_timeout" || ev.type === "case_error") {
              if (liveCasesLocal[ev.personaId]) {
                liveCasesLocal[ev.personaId].status = ev.status || (ev.type === "case_timeout" ? "timeout" : "error");
                liveCasesLocal[ev.personaId].elapsedMs = ev.elapsedMs;
                setLiveCases({ ...liveCasesLocal });
              }
            } else if (ev.type === "job_complete") {
              cycleResult.summary = { ...ev.summary, elapsedMs: Date.now()-cycleStart };
              cycleResult.completedAt = new Date().toISOString();
              // Build cases from live tracking
              Object.entries(liveCasesLocal).forEach(([pid, c]) => { cycleResult.cases[pid] = c; });
              if (ev.results) ev.results.forEach(r => { cycleResult.cases[r.personaId] = { ...cycleResult.cases[r.personaId], ...r }; });
              evtSource.close(); resolved = true; resolve(cycleResult);
            }
          } catch {}
        };

        evtSource.onerror = () => {
          // Reconnect after 2s — job keeps running on server
          if (!resolved) setTimeout(connect, 2000);
        };
      }

      connect();

      // Also handle cancel
      const cancelCheck = setInterval(() => {
        if (cancelRef.current === true) {
          clearInterval(cancelCheck);
          fetch(`/api/harness/run/${jobId}`, { method: "DELETE" }).catch(() => {});
          evtSource?.close();
          cycleResult.summary = { total: pool.length, complete: 0, partial: 0, timeout: 0, crashed: 0, cancelled: pool.length, elapsedMs: Date.now()-cycleStart };
          cycleResult.completedAt = new Date().toISOString();
          resolved = true; resolve(cycleResult);
        }
      }, 500);
    });

    return cycleResult;
  }

  // ── Start harness ──────────────────────────────────────────────────────────
  async function startHarness(overrideConfig) {
    const cfg = overrideConfig || config;
    cancelRef.current = false;
    setRunning(true);
    setCurrentCycle(0);
    setCycleLog([]);
    setHistoryTab("live");
    setStep(5);

    const seq = getSequence();
    const cycles = cfg.numCycles ?? numCycles;
    setTotalCycles(cycles * seq.length);

    const allCycleResults = [];
    const runId = `run-${Date.now()}`;
    let globalNum = 0;

    for (let c = 0; c < cycles; c++) {
      for (let si = 0; si < seq.length; si++) {
        if (cancelRef.current === true) break;
        globalNum++;
        setCurrentCycle(globalNum);
        const cycleResult = await runCycleOnServer(globalNum, seq[si]);
        allCycleResults.push(cycleResult);
        setCycleLog(prev => [...prev, cycleResult]);

        // Persist to history
        const hist = loadHistory();
        const existing = hist.find(h => h.runId === runId);
        if (existing) { existing.cycles = allCycleResults; }
        else { hist.unshift({ id: Date.now(), runId, label: `Run ${new Date().toLocaleString()}`, config: { ...cfg, selectedCases: [...selectedCases] }, cycles: allCycleResults }); }
        saveHistory(hist);
        setHistory([...hist]);
      }
      if (cancelRef.current === true) break;
    }
    setRunning(false);
  }

  function stopHarness() {
    cancelRef.current = true;
    if (activeJobIdRef.current) {
      fetch(`/api/harness/run/${activeJobIdRef.current}`, { method: "DELETE" }).catch(() => {});
      activeJobIdRef.current = null;
    }
    setRunning(false);
  }

  // ── Schedule management ────────────────────────────────────────────────────
  function addSchedule() {
    if (!schedLabel.trim()) return;
    const id = `sched-${Date.now()}`;
    const entry = {
      id, label: schedLabel, hour: schedHour, minute: schedMinute,
      days: [...schedDays], config: { ...config, selectedCases: [...selectedCases] },
      active: true, lastRun: null, nextRun: computeNextRun(schedHour, schedMinute, [...schedDays]),
    };
    setScheduleQueue(q => [...q, entry]);
    setSchedLabel(""); setSchedFormOpen(false);
  }

  function computeNextRun(hour, minute, days) {
    const dayMap = { Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6,Sun:0 };
    const now = new Date();
    for (let offset = 0; offset <= 7; offset++) {
      const d = new Date(now); d.setDate(d.getDate()+offset);
      const dayName = DAYS[(d.getDay()+6)%7];
      if (!days.includes(dayName)) continue;
      d.setHours(hour, minute, 0, 0);
      if (d > now) return d.toLocaleString();
    }
    return "—";
  }

  function removeSchedule(id) {
    setScheduleQueue(q => q.filter(e => e.id !== id));
  }
  function toggleSchedule(id) {
    setScheduleQueue(q => q.map(e => e.id===id ? {...e, active:!e.active} : e));
  }

  // ── Schedule checker ───────────────────────────────────────────────────────
  useEffect(() => {
    if (scheduleQueue.length === 0 || running) return;
    const t = setInterval(() => {
      const now = new Date();
      const dayName = DAYS[(now.getDay()+6)%7];
      setScheduleQueue(q => q.map(entry => {
        if (!entry.active) return entry;
        if (!entry.days.includes(dayName)) return entry;
        if (now.getHours()===entry.hour && now.getMinutes()===entry.minute && now.getSeconds()<10) {
          const last = entry.lastRun ? new Date(entry.lastRun) : null;
          if (!last || (now-last) > 50000) {
            startHarness(entry.config);
            return {...entry, lastRun: now.toISOString(), nextRun: computeNextRun(entry.hour, entry.minute, entry.days)};
          }
        }
        return entry;
      }));
    }, 10_000);
    return () => clearInterval(t);
  }, [scheduleQueue, running]);

  // ── Step nav ───────────────────────────────────────────────────────────────
  const STEPS = [{n:1,label:"Select cases"},{n:2,label:"Load profile"},{n:3,label:"Timing"},{n:4,label:"Schedule"},{n:5,label:"Run & monitor"}];

  return (
    <div className="ht-root">
      <div className="ht-header">
        <div>
          <div className="ht-title">Load Testing Harness</div>
          <div className="ht-sub">Test platform capacity by running cases in parallel and measuring agent reliability</div>
        </div>
        <div style={{ display:"flex", gap:8, alignItems:"center" }}>
          {running && <button className="btn danger" onClick={stopHarness}>■ Stop</button>}
          {!running && <button className="btn primary" onClick={() => startHarness()}>▶ Run now</button>}
        </div>
      </div>

      <div className="ht-steps">
        {STEPS.map(s => (
          <button key={s.n} className={`ht-step${step===s.n?" active":""}`} onClick={() => setStep(s.n)}>
            <span className="ht-step-num">{s.n}</span>{s.label}
            {s.n===5 && running && <span style={{marginLeft:6,width:7,height:7,borderRadius:"50%",background:"#22c55e",display:"inline-block",animation:"pulse 1.2s ease-in-out infinite"}}/>}
          </button>
        ))}
      </div>

      <div className="ht-body">

        {/* ── Step 1: Case selection ── */}
        {step===1 && (
          <div className="ht-panel">
            <div className="ht-panel-head">
              <div><div className="ht-panel-title">Select cases</div><div className="ht-panel-sub">{selectedCases.size} of {PERSONAS.length} selected.</div></div>
              <div style={{display:"flex",gap:8}}>
                <button className="btn ghost small" onClick={() => setSelectedCases(allIds)}>Select all</button>
                <button className="btn ghost small" onClick={() => setSelectedCases(new Set())}>Clear</button>
              </div>
            </div>
            <div className="ht-case-grid">
              {PERSONAS.map(p => {
                const on = selectedCases.has(p.id);
                return (
                  <div key={p.id} className={`ht-case-card${on?" selected":""}`}
                    onClick={() => { const n=new Set(selectedCases); on?n.delete(p.id):n.add(p.id); setSelectedCases(n); }}>
                    <div className="ht-case-check">{on?"✓":""}</div>
                    <div className={`cases-avatar${on?"":" ht-avatar-off"}`} style={{width:28,height:28,fontSize:10}}>{p.displayInitials}</div>
                    <div>
                      <div className="ht-case-name">{p.name}</div>
                      <div className="ht-case-meta">{p.id} · <span className={`cases-risk-badge risk-${(p.riskRating||"").toLowerCase()}`} style={{fontSize:9,padding:"1px 5px"}}>{p.riskRating}</span></div>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="ht-step-nav"><div/><button className="btn primary" onClick={() => setStep(2)} disabled={selectedCases.size===0}>Next: Load profile →</button></div>
          </div>
        )}

        {/* ── Step 2: Load profile ── */}
        {step===2 && (
          <div className="ht-panel">
            <div className="ht-panel-head"><div className="ht-panel-title">Load profile</div><div className="ht-panel-sub">Define the ramp — how many cases to run and how the count grows.</div></div>
            <div className="ht-form-grid">
              <div className="ht-field"><label className="ht-label">Starting cases (X)</label><div className="ht-field-sub">First batch size</div><input type="number" className="ht-input" min={1} max={selectedCases.size} value={startCases} onChange={e=>setConf({startCases:Math.max(1,+e.target.value)})}/></div>
              <div className="ht-field"><label className="ht-label">Step size (Y)</label><div className="ht-field-sub">Cases added per sub-cycle</div><input type="number" className="ht-input" min={1} max={20} value={stepCases} onChange={e=>setConf({stepCases:Math.max(1,+e.target.value)})}/></div>
              <div className="ht-field"><label className="ht-label">Max cases (Z)</label><div className="ht-field-sub">Stop ramping here</div><input type="number" className="ht-input" min={startCases} max={selectedCases.size} value={maxCases} onChange={e=>setConf({maxCases:Math.min(selectedCases.size,Math.max(startCases,+e.target.value))})}/></div>
            </div>
            <div className="ht-preview">
              <div className="ht-preview-label">Load sequence preview</div>
              <div className="ht-ramp">
                {sequence.map((n,i) => (<div key={i} className="ht-ramp-step"><div className="ht-ramp-bar" style={{height:`${Math.round((n/maxCases)*80)+8}px`}}/><div className="ht-ramp-n">{n}</div></div>))}
              </div>
              <div className="ht-preview-sub">{sequence.length} sub-cycles: {sequence.join(" → ")} cases</div>
            </div>
            <div className="ht-step-nav"><button className="btn ghost" onClick={()=>setStep(1)}>← Back</button><button className="btn primary" onClick={()=>setStep(3)}>Next: Timing →</button></div>
          </div>
        )}

        {/* ── Step 3: Timing ── */}
        {step===3 && (
          <div className="ht-panel">
            <div className="ht-panel-head"><div className="ht-panel-title">Timing</div><div className="ht-panel-sub">How long each cycle can run and how to stagger starts.</div></div>
            <div className="ht-form-grid">
              <div className="ht-field"><label className="ht-label">Max cycle time (min)</label><div className="ht-field-sub">Unfinished cases → timeout</div><input type="number" className="ht-input" min={1} max={60} value={maxTimeMin} onChange={e=>setConf({maxTimeMin:Math.max(1,+e.target.value)})}/></div>
              <div className="ht-field"><label className="ht-label">Stagger delay (ms)</label><div className="ht-field-sub">Delay between each case start</div><input type="number" className="ht-input" min={0} max={10000} step={100} value={staggerMs} onChange={e=>setConf({staggerMs:Math.max(0,+e.target.value)})}/></div>
              <div className="ht-field"><label className="ht-label">Cycles per run</label><div className="ht-field-sub">Repeat the full ramp N times</div><input type="number" className="ht-input" min={1} max={100} value={numCycles} onChange={e=>setConf({numCycles:Math.max(1,+e.target.value)})}/></div>
            </div>
            <div className="ht-step-nav"><button className="btn ghost" onClick={()=>setStep(2)}>← Back</button><button className="btn primary" onClick={()=>setStep(4)}>Next: Schedule →</button></div>
          </div>
        )}

        {/* ── Step 4: Schedule ── */}
        {step===4 && (
          <div className="ht-panel">
            <div className="ht-panel-head">
              <div><div className="ht-panel-title">Schedule</div><div className="ht-panel-sub">Queue multiple scheduled runs — each runs the current config independently.</div></div>
              <button className="btn primary" onClick={()=>setSchedFormOpen(o=>!o)}>+ Add schedule</button>
            </div>

            {/* Add schedule form */}
            {schedFormOpen && (
              <div className="ht-sched-form">
                <div className="ht-sched-form-title">New scheduled run</div>
                <div className="ht-form-grid" style={{gridTemplateColumns:"1fr 1fr 1fr"}}>
                  <div className="ht-field" style={{gridColumn:"1/-1"}}>
                    <label className="ht-label">Label</label>
                    <input className="ht-input" placeholder="e.g. Nightly stress test" value={schedLabel} onChange={e=>setSchedLabel(e.target.value)}/>
                  </div>
                  <div className="ht-field">
                    <label className="ht-label">Hour (0–23)</label>
                    <input type="number" className="ht-input" min={0} max={23} value={schedHour} onChange={e=>setSchedHour(+e.target.value)}/>
                  </div>
                  <div className="ht-field">
                    <label className="ht-label">Minute (0–59)</label>
                    <input type="number" className="ht-input" min={0} max={59} value={schedMinute} onChange={e=>setSchedMinute(+e.target.value)}/>
                  </div>
                </div>
                <div className="ht-field" style={{marginBottom:12}}>
                  <label className="ht-label">Days</label>
                  <div className="ht-days-grid">
                    {DAYS.map(d=><button key={d} className={`ht-day-btn${schedDays.has(d)?" active":""}`}
                      onClick={()=>setSchedDays(prev=>{const n=new Set(prev);n.has(d)?n.delete(d):n.add(d);return n;})}>{d}</button>)}
                  </div>
                </div>
                <div style={{display:"flex",gap:8}}>
                  <button className="btn primary" onClick={addSchedule} disabled={!schedLabel.trim()}>Save schedule</button>
                  <button className="btn ghost" onClick={()=>setSchedFormOpen(false)}>Cancel</button>
                </div>
              </div>
            )}

            {/* Schedule queue */}
            {scheduleQueue.length === 0 && !schedFormOpen && (
              <div className="ht-empty" style={{padding:"32px 0"}}>No schedules yet. Add one above, or click <strong>▶ Run now</strong> to start immediately.</div>
            )}
            {scheduleQueue.map(entry => (
              <div key={entry.id} className={`ht-sched-entry${entry.active?"":" ht-sched-inactive"}`}>
                <div className="ht-sched-entry-left">
                  <div className="ht-sched-name">{entry.label}</div>
                  <div className="ht-sched-meta">
                    {entry.days.join(", ")} · {String(entry.hour).padStart(2,"0")}:{String(entry.minute).padStart(2,"0")}
                    {entry.lastRun && <span> · Last ran {new Date(entry.lastRun).toLocaleString()}</span>}
                  </div>
                  <div className="ht-sched-next">Next run: {entry.nextRun}</div>
                </div>
                <div className="ht-sched-entry-right">
                  <button className={`btn ghost small`} onClick={()=>toggleSchedule(entry.id)}>{entry.active?"Pause":"Resume"}</button>
                  <button className="btn ghost small" onClick={()=>startHarness(entry.config)}>Run now</button>
                  <button className="btn danger small" onClick={()=>removeSchedule(entry.id)}>Remove</button>
                </div>
              </div>
            ))}

            <div className="ht-summary-box" style={{marginTop:20}}>
              <div className="ht-summary-title">Current test config summary</div>
              <div className="ht-summary-grid">
                <div className="ht-sum-item"><span className="ht-sum-key">Cases</span><span className="ht-sum-val">{selectedCases.size}</span></div>
                <div className="ht-sum-item"><span className="ht-sum-key">Ramp</span><span className="ht-sum-val">{sequence.join("→")}</span></div>
                <div className="ht-sum-item"><span className="ht-sum-key">Sub-cycles</span><span className="ht-sum-val">{sequence.length}</span></div>
                <div className="ht-sum-item"><span className="ht-sum-key">Repeats</span><span className="ht-sum-val">{numCycles}</span></div>
                <div className="ht-sum-item"><span className="ht-sum-key">Max time</span><span className="ht-sum-val">{maxTimeMin} min</span></div>
                <div className="ht-sum-item"><span className="ht-sum-key">Stagger</span><span className="ht-sum-val">{staggerMs}ms</span></div>
              </div>
            </div>

            <div className="ht-step-nav"><button className="btn ghost" onClick={()=>setStep(3)}>← Back</button><button className="btn primary" onClick={()=>setStep(5)}>Go to monitor →</button></div>
          </div>
        )}

        {/* ── Step 5: Run & monitor ── */}
        {step===5 && (
          <div className="ht-panel ht-monitor-panel">
            <div className="ht-monitor-tabs">
              <button className={`ht-mon-tab${historyTab==="live"?" active":""}`} onClick={()=>setHistoryTab("live")}>
                Live monitor {running&&<span className="ht-live-dot"/>}
              </button>
              <button className={`ht-mon-tab${historyTab==="history"?" active":""}`} onClick={()=>setHistoryTab("history")}>
                History <span className="ht-count-badge">{history.length}</span>
              </button>
            </div>

            {historyTab==="live" && (
              <div className="ht-live">
                <div className="ht-live-controls">
                  {!running
                    ? <button className="btn primary" onClick={()=>startHarness()}>▶ Start test</button>
                    : <button className="btn danger"  onClick={stopHarness}>■ Stop</button>
                  }
                  {running && (
                    <div className="ht-progress-info">
                      Cycle {currentCycle} of {totalCycles}
                      <div className="ht-cycle-bar-track"><div className="ht-cycle-bar-fill" style={{width:`${totalCycles?Math.round((currentCycle/totalCycles)*100):0}%`}}/></div>
                    </div>
                  )}
                </div>

                {/* Live case grid */}
                {Object.keys(liveCases).length>0 && (
                  <div className="ht-live-section">
                    <div className="ht-section-title">Current sub-cycle — {Object.keys(liveCases).length} cases</div>
                    <div className="ht-live-case-grid">
                      {Object.entries(liveCases).map(([personaId,c]) => {
                        const persona = PERSONAS.find(p=>p.id===personaId);
                        const agents = c.agents||{};
                        const done = Object.values(agents).filter(a=>a.status!=="running").length;
                        const pct = Math.round((done/ALL_AGENT_KEYS.length)*100);
                        return (
                          <div key={personaId} className={`ht-live-case ht-case-${c.status}`}>
                            <div className="ht-live-case-head">
                              <div className="cases-avatar" style={{width:24,height:24,fontSize:9,flexShrink:0}}>{persona?.displayInitials}</div>
                              <div className="ht-live-case-name">{persona?.name}</div>
                              <StatusDot status={c.status}/><span className="ht-live-status">{c.status}</span>
                            </div>
                            <div className="ht-live-prog-bar-track"><div className="ht-live-prog-bar-fill" style={{width:`${pct}%`}}/></div>
                            <div className="ht-live-agents">
                              {ALL_AGENT_KEYS.map(k=>{
                                const a=agents[k]||{};
                                const color=a.status==="complete"?"#22c55e":a.status==="error"?"#ef4444":a.status==="running"?"#8b5cf6":"#e5e7eb";
                                return <span key={k} title={`${AGENT_ABBR[k]}: ${a.status||"idle"}`}
                                  style={{display:"inline-block",width:20,height:20,borderRadius:3,background:color,fontSize:8,textAlign:"center",lineHeight:"20px",color:"white",fontWeight:700,marginRight:2}}>
                                  {AGENT_ABBR[k]?.[0]}
                                </span>;
                              })}
                            </div>
                            <div className="ht-live-elapsed">{fmtMs(c.elapsedMs||(Date.now()-new Date(c.startedAt).getTime()))}</div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Completed cycles */}
                {cycleLog.length>0 && (
                  <div className="ht-live-section">
                    <div className="ht-section-title">Completed cycles this session</div>
                    {[...cycleLog].reverse().map(cycle=>(
                      <CycleSummaryCard key={cycle.cycleNum} cycle={cycle} fmtMs={fmtMs} StatusDot={StatusDot}/>
                    ))}
                  </div>
                )}

                {!running && cycleLog.length===0 && (
                  <div className="ht-empty">Configure your test in steps 1–4 and click <strong>Start test</strong> or use <strong>▶ Run now</strong> in the header.</div>
                )}
              </div>
            )}

            {historyTab==="history" && (
              <div className="ht-history">
                {history.length===0 ? <div className="ht-empty">No runs yet.</div> : (
                  <>
                    <div style={{display:"flex",justifyContent:"flex-end",marginBottom:12}}>
                      <button className="btn ghost small" onClick={()=>{if(window.confirm("Clear all history?")){saveHistory([]);setHistory([]);}}}>Clear history</button>
                    </div>
                    {history.map(run=>(
                      <div key={run.id} className="ht-history-run">
                        <div className="ht-history-run-head">
                          <div className="ht-history-run-label">{run.label}</div>
                          <div className="ht-history-run-meta">{run.config?.selectedCases?.length} cases · ramp {run.config?.startCases}→{run.config?.maxCases} · {run.cycles?.length} cycles</div>
                        </div>
                        {run.cycles?.map(cycle=><CycleSummaryCard key={cycle.cycleNum} cycle={cycle} fmtMs={fmtMs} StatusDot={StatusDot} collapsed/>)}
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Cycle summary card ───────────────────────────────────────────────────────
function CycleSummaryCard({ cycle, fmtMs, StatusDot, collapsed: initCollapsed=false }) {
  const [open, setOpen] = useState(!initCollapsed);
  const s = cycle.summary||{};
  return (
    <div className="ht-cycle-card">
      <div className="ht-cycle-card-head" onClick={()=>setOpen(o=>!o)}>
        <span className="ht-cycle-num">Cycle {cycle.cycleNum}</span>
        <span className="ht-cycle-count">{s.total} cases</span>
        <div className="ht-cycle-pills">
          {s.complete>0&&<span className="ht-pill complete">{s.complete} complete</span>}
          {s.partial>0&&<span className="ht-pill partial">{s.partial} partial</span>}
          {s.timeout>0&&<span className="ht-pill timeout">{s.timeout} timeout</span>}
          {s.crashed>0&&<span className="ht-pill crashed">{s.crashed} crashed</span>}
        </div>
        <span className="ht-cycle-time">{fmtMs(s.elapsedMs)}</span>
        <span className="ht-cycle-chevron">{open?"▲":"▼"}</span>
      </div>
      {open && (
        <div className="ht-cycle-body">
          <div className="ht-cycle-stats">
            {[{label:"Complete",value:s.complete,color:"#22c55e"},{label:"Partial",value:s.partial,color:"#f59e0b"},{label:"Timeout",value:s.timeout,color:"#f97316"},{label:"Crashed",value:s.crashed,color:"#ef4444"},{label:"Time",value:fmtMs(s.elapsedMs),color:"#6b7280"}].map(({label,value,color})=>(
              <div key={label} className="ht-cycle-stat"><div className="ht-stat-val" style={{color}}>{value??0}</div><div className="ht-stat-key">{label}</div></div>
            ))}
          </div>
          <table className="ht-case-table">
            <thead><tr><th>Case</th><th>Status</th><th>Time</th>{ALL_AGENT_KEYS.map(k=><th key={k} title={k}>{AGENT_ABBR[k]}</th>)}</tr></thead>
            <tbody>
              {Object.entries(cycle.cases||{}).map(([id,c])=>{
                const persona=PERSONAS.find(p=>p.id===id);
                return (
                  <tr key={id} className={`ht-ct-row ht-ct-${c.status}`}>
                    <td className="ht-ct-name">
                      <span className="cases-avatar" style={{width:20,height:20,fontSize:8,marginRight:6,display:"inline-grid"}}>{persona?.displayInitials}</span>
                      {persona?.name}
                    </td>
                    <td><StatusDot status={c.status}/>{c.status}</td>
                    <td className="ht-ct-time">{fmtMs(c.elapsedMs)}</td>
                    {ALL_AGENT_KEYS.map(k=>{
                      const a=c.agents?.[k]||{};
                      const color=a.status==="complete"?"#22c55e":a.status==="error"?"#ef4444":a.status==="running"?"#8b5cf6":"#d1d5db";
                      return <td key={k} title={a.error||a.headline||a.status||"—"} style={{textAlign:"center"}}>
                        <span style={{display:"inline-block",width:12,height:12,borderRadius:2,background:color}}/>
                      </td>;
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
