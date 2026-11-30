/* Main app — orchestrator (no orchestrator agent; UI runs the show) */
const { useState, useEffect, useRef, useMemo } = React;

function useTweaksLocal(defaults) {
  const [t, setT] = useState(defaults);
  const setTweak = (a, b) => {
    setT(prev => {
      const next = typeof a === "string" ? { ...prev, [a]: b } : { ...prev, ...a };
      window.parent.postMessage({ type: "__edit_mode_set_keys", edits: next }, "*");
      return next;
    });
  };
  return [t, setTweak];
}

function App() {
  const [tweaks, setTweak] = useTweaksLocal(TWEAK_DEFAULTS);
  const [tweaksOpen, setTweaksOpen] = useState(false);
  const [selectedId, setSelectedId] = useState(window.PERSONAS[0].id);
  const [caseStates, setCaseStates] = useState({});  // { [personaId]: { phase, agents, aggregate } }
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [agentDetail, setAgentDetail] = useState(null);
  const cancelRef = useRef({});

  // Tweaks toolbar protocol
  useEffect(() => {
    const onMsg = (e) => {
      if (e.data?.type === "__activate_edit_mode") setTweaksOpen(true);
      if (e.data?.type === "__deactivate_edit_mode") setTweaksOpen(false);
    };
    window.addEventListener("message", onMsg);
    window.parent.postMessage({ type: "__edit_mode_available" }, "*");
    return () => window.removeEventListener("message", onMsg);
  }, []);

  // Restore cached cases on mount
  useEffect(() => {
    const restored = {};
    for (const p of window.PERSONAS) {
      const cached = loadCase(p.id);
      if (cached) restored[p.id] = cached;
    }
    setCaseStates(restored);
  }, []);

  const persona = window.PERSONAS.find(p => p.id === selectedId);
  const cs = caseStates[selectedId] || { phase: "idle", agents: {}, aggregate: null };

  const setCS = (personaId, updater) => {
    setCaseStates(prev => {
      const cur = prev[personaId] || { phase: "idle", agents: {}, aggregate: { agents: {} } };
      const next = typeof updater === "function" ? updater(cur) : updater;
      saveCase(personaId, next);
      return { ...prev, [personaId]: next };
    });
  };

  // Resolve which output map to use for a persona based on tweak/expected disposition
  function resolveDispositionMap(persona) {
    const tweak = tweaks.dispositionOverride;
    const target = (tweak === "as-persona") ? persona.expectedDisposition : tweak;
    return window.shapeForDisposition(target);
  }
  function pickOutput(persona, agentKey, override) {
    return override[agentKey] || window.PERSONA3_OUTPUTS[agentKey];
  }

  async function startReview(personaId) {
    const persona = window.PERSONAS.find(p => p.id === personaId);
    const override = resolveDispositionMap(persona);
    const target = (tweaks.dispositionOverride === "as-persona") ? persona.expectedDisposition : tweaks.dispositionOverride;
    const speed = Math.max(0.25, Number(tweaks.playbackSpeed) || 1);
    const ms = (x) => x / speed;

    cancelRef.current[personaId] = false;
    const cancelled = () => cancelRef.current[personaId];

    // Phase 0 — build envelope
    const envelope = window.AgentAPI.buildCaseEnvelope(persona);
    setCS(personaId, {
      phase: "tier1",
      target,
      agents: Object.fromEntries([...TIER1, ...TIER2, ...TIER3].map(a => [a.key, { status: "idle" }])),
      aggregate: { envelope, agents: {} },
    });

    // Phase 1 — Tier 1 in parallel
    const tier1 = TIER1.map(def => {
      // start status -> running
      setTimeout(() => {
        if (cancelled()) return;
        setCS(personaId, cur => ({ ...cur, agents: { ...cur.agents, [def.key]: { status: "running" } } }));
      }, 60);

      const out = pickOutput(persona, def.key, override);
      const elapsed = ms(out.elapsedMs || 1000);
      return new Promise(resolve => setTimeout(() => {
        if (cancelled()) return resolve();
        setCS(personaId, cur => ({
          ...cur,
          agents: { ...cur.agents, [def.key]: { status: "complete", output: out } },
          aggregate: { ...cur.aggregate, agents: { ...cur.aggregate.agents, [def.key]: out } },
        }));
        resolve();
      }, elapsed));
    });
    await Promise.all(tier1);
    if (cancelled()) return;

    // Phase 2 — Tier 2 sequential: vulnerability → risk_scoring → pre_call
    for (const def of TIER2) {
      setCS(personaId, cur => ({ ...cur, phase: "tier2", agents: { ...cur.agents, [def.key]: { status: "running" } } }));
      const out = pickOutput(persona, def.key, override);
      await new Promise(r => setTimeout(r, ms(out.elapsedMs || 1000)));
      if (cancelled()) return;
      setCS(personaId, cur => ({
        ...cur,
        agents: { ...cur.agents, [def.key]: { status: "complete", output: out } },
        aggregate: { ...cur.aggregate, agents: { ...cur.aggregate.agents, [def.key]: out } },
      }));
    }

    // Phase 3 — voice gate
    const preCall = pickOutput(persona, "pre_call", override);
    if (preCall.shouldCall) {
      const transcript = window.AgentAPI.voice_transcript();
      setCS(personaId, cur => ({
        ...cur,
        phase: "voice",
        voiceTranscript: transcript,
        voicePreCall: preCall,
      }));
      // Wait until voice panel finishes
      await new Promise(resolve => {
        const checker = setInterval(() => {
          const c = loadCase(personaId);
          if (c?.voiceComplete || cancelled()) { clearInterval(checker); resolve(); }
        }, 200);
      });
      if (cancelled()) return;
      setCS(personaId, cur => ({
        ...cur,
        aggregate: { ...cur.aggregate, voice_transcript: transcript },
      }));
    } else {
      setCS(personaId, cur => ({ ...cur, phase: "voice-skip", voicePreCall: preCall }));
      await new Promise(r => setTimeout(r, ms(800)));
    }

    // Phase 4 — post-call + report sequential
    for (const def of TIER3) {
      setCS(personaId, cur => ({ ...cur, phase: "tier3", agents: { ...cur.agents, [def.key]: { status: "running" } } }));
      const out = pickOutput(persona, def.key === "report" ? "report" : def.key, override);
      await new Promise(r => setTimeout(r, ms(out.elapsedMs || 1200)));
      if (cancelled()) return;
      setCS(personaId, cur => ({
        ...cur,
        agents: { ...cur.agents, [def.key]: { status: "complete", output: out } },
        aggregate: { ...cur.aggregate, agents: { ...cur.aggregate.agents, [def.key]: out } },
      }));
    }

    setCS(personaId, cur => ({ ...cur, phase: "done" }));
  }

  function resetCase(personaId) {
    cancelRef.current[personaId] = true;
    clearCase(personaId);
    setCaseStates(prev => {
      const next = { ...prev };
      delete next[personaId];
      return next;
    });
  }

  function onVoiceComplete(personaId) {
    setCS(personaId, cur => ({ ...cur, voiceComplete: true }));
  }

  // Build aggregate snapshot
  const aggregate = useMemo(() => {
    if (!cs.aggregate) return null;
    const snapshot = {
      caseId: cs.aggregate.envelope?.caseId,
      customerId: persona?.id,
      trigger: cs.aggregate.envelope,
      tier1: {},
      tier2: {},
      voice: cs.aggregate.voice_transcript ? { transcript: cs.aggregate.voice_transcript } : null,
      report: cs.aggregate.agents?.report || null,
      post_call: cs.aggregate.agents?.post_call || null,
    };
    for (const a of TIER1) if (cs.aggregate.agents?.[a.key]) snapshot.tier1[a.key] = cs.aggregate.agents[a.key];
    for (const a of TIER2) if (cs.aggregate.agents?.[a.key]) snapshot.tier2[a.key] = cs.aggregate.agents[a.key];
    return snapshot;
  }, [cs.aggregate, persona]);

  // Status strip text
  let stripLabel = "Idle";
  let stripDetail = "Press Start review to orchestrate all agents.";
  let stripSpinner = false;
  if (cs.phase === "tier1") { stripLabel = "Tier 1 · running in parallel"; stripDetail = "7 data agents fanning out across internal and external sources"; stripSpinner = true; }
  else if (cs.phase === "tier2") { stripLabel = "Tier 2 · reasoning"; stripDetail = "Vulnerability → Risk Scoring → Pre-Call"; stripSpinner = true; }
  else if (cs.phase === "voice") { stripLabel = "Voice contact in progress"; stripDetail = "Live customer conversation, scoped to authorised questions"; stripSpinner = true; }
  else if (cs.phase === "voice-skip") { stripLabel = "Voice contact skipped"; stripDetail = cs.voicePreCall?.rationale || "Routed without voice"; }
  else if (cs.phase === "tier3") { stripLabel = "Finalising"; stripDetail = "Post-call integration → Report writer"; stripSpinner = true; }
  else if (cs.phase === "done") { stripLabel = "Complete"; stripDetail = "Aggregate JSON cached locally · ready for L2 handoff"; }

  return (
    <div className="app">
      <TopBar />
      <div className="main">
        <Queue
          personas={window.PERSONAS}
          selectedId={selectedId}
          onSelect={setSelectedId}
          caseStates={caseStates}
        />
        <main className="workbench" data-screen-label="02 Workbench">
          <div className="case-header">
            <div>
              <h1>{persona.name}</h1>
              <div className="case-desc">{persona.summary}</div>
              <div className="pill-row">
                <span className="pill">{persona.reviewTypeLabel}</span>
                <span className="pill outline">Risk · {persona.riskRating}</span>
                <span className="pill outline">Tenure · {persona.tenure}</span>
                <span className="pill outline">Customer · {persona.id}</span>
              </div>
            </div>
            <div className="cta-group">
              {cs.phase === "idle" && (
                <button className="btn primary" onClick={() => startReview(persona.id)}>
                  Start review <span className="arrow">↗</span>
                </button>
              )}
              {cs.phase !== "idle" && (
                <button className="btn ghost" onClick={() => resetCase(persona.id)}>
                  Reset case
                </button>
              )}
            </div>
          </div>

          {cs.phase !== "idle" && (
            <div className="run-status-strip">
              {stripSpinner && <div className="rs-spinner"></div>}
              <div className="rs-label">{stripLabel}</div>
              <div className="rs-detail">· {stripDetail}</div>
            </div>
          )}

          {cs.phase === "idle" && (
            <div className="empty">
              <div>
                <div className="empty-mark">▶</div>
                <div>Manual trigger. Press Start review to fan out the agents for {persona.name.split(" ")[0]}.</div>
              </div>
            </div>
          )}

          {cs.phase !== "idle" && (
            <>
              <section className="section">
                <div className="section-head">
                  <div>
                    <div className="section-eyebrow">Tier 1 · Data collection</div>
                    <div className="section-title">Internal + external evidence (parallel)</div>
                  </div>
                  <div className="section-aside">7 agents · UI fan-out</div>
                </div>
                <div className="agent-grid">
                  {TIER1.map(def => (
                    <AgentCard key={def.key} def={def} runState={cs.agents[def.key]} onOpen={(k) => setAgentDetail(k)} />
                  ))}
                </div>
              </section>

              <section className="section">
                <div className="section-head">
                  <div>
                    <div className="section-eyebrow">Tier 2 · Reasoning</div>
                    <div className="section-title">Gating, scoring, scope setting</div>
                  </div>
                  <div className="section-aside">Sequential · each consumes prior</div>
                </div>
                <div className="agent-grid">
                  {TIER2.map(def => (
                    <AgentCard key={def.key} def={def} runState={cs.agents[def.key]} onOpen={(k) => setAgentDetail(k)} />
                  ))}
                </div>
              </section>

              {cs.phase === "voice" && cs.voiceTranscript && (
                <VoicePanel
                  persona={persona}
                  preCall={cs.voicePreCall}
                  transcript={cs.voiceTranscript}
                  playback={Math.max(0.25, Number(tweaks.playbackSpeed) || 1)}
                  onComplete={() => onVoiceComplete(persona.id)}
                />
              )}
              {(cs.phase === "voice-skip" || (["tier3","done"].includes(cs.phase) && !cs.aggregate?.voice_transcript)) && cs.voicePreCall && !cs.voicePreCall.shouldCall && (
                <VoiceSuppressed rationale={cs.voicePreCall.rationale} />
              )}

              {(cs.phase === "tier3" || cs.phase === "done") && (
                <section className="section">
                  <div className="section-head">
                    <div>
                      <div className="section-eyebrow">Tier 3 · Synthesis</div>
                      <div className="section-title">Post-call integration + case file</div>
                    </div>
                    <div className="section-aside">Sequential</div>
                  </div>
                  <div className="agent-grid">
                    {TIER3.map(def => (
                      <AgentCard key={def.key} def={def} runState={cs.agents[def.key]} onOpen={(k) => setAgentDetail(k)} />
                    ))}
                  </div>
                </section>
              )}

              {cs.phase === "done" && aggregate?.report && (
                <CaseFile persona={persona} agg={aggregate} />
              )}
            </>
          )}
        </main>
      </div>

      {drawerOpen && (
        <div className="json-drawer">
          <div className="jh">
            <h3>Aggregate JSON · cached in localStorage</h3>
            <button className="jclose" onClick={() => setDrawerOpen(false)}>×</button>
          </div>
          <pre>{aggregate ? JSON.stringify(aggregate, null, 2) : "// No run yet for this case."}</pre>
          <div className="json-sub">
            <span>Key: <kbd>{cacheKey(persona.id)}</kbd></span>
          </div>
        </div>
      )}

      {agentDetail && cs.agents[agentDetail]?.output && (
        <AgentDetailModal
          agentKey={agentDetail}
          agentDef={[...TIER1, ...TIER2, ...TIER3].find(a => a.key === agentDetail)}
          output={cs.agents[agentDetail].output}
          onClose={() => setAgentDetail(null)}
        />
      )}

      <button className="json-fab" onClick={() => setDrawerOpen(true)}>
        {`{ }`} Aggregate JSON
      </button>

      {tweaksOpen && (
        <TweaksPanel onClose={() => { setTweaksOpen(false); window.parent.postMessage({ type: "__edit_mode_dismissed" }, "*"); }}>
          <TweakSection label="Run behaviour">
            <TweakSlider label="Playback speed" value={tweaks.playbackSpeed} onChange={v => setTweak("playbackSpeed", v)} min={0.5} max={4} step={0.25} unit="×" />
          </TweakSection>
          <TweakSection label="Disposition override">
            <TweakSelect
              label="Override"
              value={tweaks.dispositionOverride}
              onChange={v => setTweak("dispositionOverride", v)}
              options={[
                { value: "as-persona", label: "Use each persona's expected path" },
                { value: "auto-close", label: "Auto-close (Persona 1)" },
                { value: "escalate-no-voice", label: "Escalate, no voice (Persona 2)" },
                { value: "escalate-with-voice", label: "Escalate with voice (Persona 3)" },
                { value: "vulnerable-route-to-human", label: "Vulnerable, route to human (Persona 4)" },
                { value: "tipping-off-suppress-voice", label: "Tipping-off, suppress voice (Persona 5)" },
              ]}
            />
          </TweakSection>
        </TweaksPanel>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
