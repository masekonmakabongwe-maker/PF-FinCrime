import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import TestingHarness from "./TestingHarness.jsx";
import { ConversationProvider, useConversation } from "@elevenlabs/react";
import { jsPDF } from "jspdf";
import { Document, Packer, Paragraph, TextRun, HeadingLevel, BorderStyle } from "docx";
import "./App.css";
import {
  PERSONAS, TIER1, TIER2, TIER2A, TIER2B, TIER3, TIER_CALL, TIER_REPORT, TIER_SAR,
  MOCK_VOICE_TRANSCRIPT,
  buildCaseEnvelope,
  callRealAgentStream, callTier2AgentStream,
  loadCase, saveCase, clearCase,
  fmt, fmtTime,
} from "./mockData.js";

// ─── Error boundary — prevents blank screen on unhandled render errors ────────
class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error("[ErrorBoundary]", error, info); }
  render() {
    if (this.state.error) return (
      <div style={{ padding: 40, fontFamily: "system-ui", color: "#333" }}>
        <h2 style={{ color: "#B53D2A" }}>Something went wrong</h2>
        <p style={{ color: "#666", marginBottom: 16 }}>{this.state.error.message}</p>
        <button onClick={() => this.setState({ error: null })} style={{ padding: "8px 16px", cursor: "pointer" }}>
          Try again
        </button>
      </div>
    );
    return this.props.children;
  }
}

export default function App() {
  return (
    <ErrorBoundary>
      <ConversationProvider>
        <Workbench />
      </ConversationProvider>
    </ErrorBoundary>
  );
}

// ─── Top bar ──────────────────────────────────────────────────────────────────
function TopBar() {
  return (
    <header className="topbar">
      <img src="/logo-purple-fabric.png" alt="Purple Fabric" className="topbar-logo-img" />
      <div className="brand-sub">FinCrime · CDD Workbench</div>
      <div className="spacer" />
      <div className="user-chip">
        <div className="user-avatar">RM</div>
        Rhea Malhotra · L1 Analyst
      </div>
    </header>
  );
}

// ─── Queue (left sidebar) ─────────────────────────────────────────────────────
function Queue({ selectedId, onSelect, caseStates }) {
  return (
    <aside className="queue">
      {/* Home tab */}
      <button
        className={`queue-home-tab${selectedId === "home" ? " selected" : ""}`}
        onClick={() => onSelect("home")}
      >
        <div className="queue-home-icon">
          <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 7.5L9 2l6 5.5V16a.5.5 0 0 1-.5.5h-4V12h-3v4.5h-4A.5.5 0 0 1 3 16V7.5z"/>
          </svg>
        </div>
        <span>Overview</span>
      </button>

      <div className="queue-heading">
        <span>My queue</span>
        <span className="count">{PERSONAS.length}</span>
      </div>
      {PERSONAS.map((p) => {
        const state = caseStates[p.id]?.phase || "idle";
        let tag = "idle", tagText = "Awaiting trigger";
        if (state === "done") {
          const pcRaw = caseStates[p.id]?.aggregate?.agents?.post_call;
          const disp = pcRaw?.structured?.disposition || pcRaw?.disposition;
          if (disp === "auto-close") { tag = "done"; tagText = "Auto-closed"; }
          else if (disp === "exit-sar") { tag = "attention"; tagText = "Exit / SAR"; }
          else { tag = "attention"; tagText = "Escalated"; }
        } else if (state !== "idle") {
          tag = "running"; tagText = "In progress";
        }
        return (
          <button
            key={p.id}
            className={`case-row${p.id === selectedId ? " selected" : ""}`}
            onClick={() => onSelect(p.id)}
          >
            <div className="case-avatar">{p.displayInitials}</div>
            <div>
              <div className="case-name">{p.name}</div>
              <div className="case-meta">
                <span>{p.segment}</span>
                <span className="dot" />
                <span>{p.riskRating}</span>
                <span className="dot" />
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

// Phone + waveform icon for ElevenLabs voice call card
const VoiceCallIcon = () => (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h1.2c.4 0 .75.27.85.65l.9 3.2a.9.9 0 0 1-.22.9L6.1 8.8a9.1 9.1 0 0 0 5.1 5.1l1.05-1.12a.9.9 0 0 1 .9-.22l3.2.9c.38.1.65.45.65.85V15.5A1.5 1.5 0 0 1 15.5 17C8.6 17 3 11.4 3 4.5z"/>
    <path d="M13 7c0-.55.2-1 .5-1.35M15.5 5.5a3 3 0 0 1 0 4.24" strokeWidth="1.2"/>
    <path d="M13.5 7.5a1 1 0 0 1 0 1.41" strokeWidth="1.2"/>
  </svg>
);

// Bot/agent icon — shared across all agent cards
const AgentBotIcon = () => (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    {/* head */}
    <rect x="4" y="6" width="12" height="9" rx="2.5"/>
    {/* antenna */}
    <line x1="10" y1="6" x2="10" y2="3.5"/>
    <circle cx="10" cy="3" r="0.8" fill="currentColor" stroke="none"/>
    {/* eyes */}
    <circle cx="7.5" cy="10" r="1" fill="currentColor" stroke="none"/>
    <circle cx="12.5" cy="10" r="1" fill="currentColor" stroke="none"/>
    {/* mouth */}
    <path d="M7.5 12.5h5" strokeWidth="1.2"/>
    {/* ear ports */}
    <line x1="4" y1="10" x2="2.5" y2="10"/>
    <line x1="16" y1="10" x2="17.5" y2="10"/>
  </svg>
);

// Keys wired to real Purple Fabric agents
const LIVE_AGENTS = new Set([
  "kyc_profile", "transactions", "pep", "sanctions",
  "adverse_media", "companies_house", "external_signals",
  "vulnerability", "risk_scoring", "pre_call", "post_call", "report", "sar",
]);

function fmtTimestamp(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

// ─── Agent card ───────────────────────────────────────────────────────────────
function AgentCard({ def, runState, onOpen }) {
  const sev = runState?.output?.severity || "info";
  const status = runState?.status || "idle";
  const isVoiceCall = def.key === "voice_call";
  const isLive = LIVE_AGENTS.has(def.key);
  const liveEvents = runState?.liveEvents || [];
  const completedAt = runState?.output?.completedAt || null;

  // Timer from actual startedAt — persists correctly across re-renders/tab switches
  const startedAt = runState?.startedAt || null;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (status !== "running" || isVoiceCall || !startedAt) return;
    const t = setInterval(() => setTick(n => n + 1), 1000);
    return () => clearInterval(t);
  }, [status, isVoiceCall, startedAt]);
  const elapsed = startedAt && status === "running"
    ? Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000)
    : 0;

  const lastEvent = liveEvents[liveEvents.length - 1];
  const pfLabel = lastEvent
    ? lastEvent.type === "invoked" ? "Invoked · waiting for model…"
    : lastEvent.type === "step" ? `${lastEvent.tool_name || "Agent"} · ${lastEvent.status || "running"}…`
    : "Connecting…"
    : "Connecting to Purple Fabric…";

  return (
    <div
      className={`agent-card ${status}${isLive ? " live-agent" : ""}${isVoiceCall ? " voice-call-card" : ""}${status === "complete" ? ` sev-${sev}` : ""}`}
      onClick={() => status === "complete" && onOpen(def.key)}
    >
      <div className="agent-icon">
        {isVoiceCall ? <VoiceCallIcon /> : <AgentBotIcon />}
      </div>
      <div className="agent-title">{def.name}</div>
      <div className="agent-source">{def.source}</div>

      {status === "running" && (
        <div className="live-events-feed">
          {isVoiceCall ? (
            <div className="voice-call-waiting">
              <span className="voice-call-dot" />
              Waiting for analyst to complete call form
            </div>
          ) : (
            <>
              <div className="live-running-label" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>{pfLabel}</span>
                <span style={{ fontFamily: "var(--pf-font-mono)", fontSize: 10, color: elapsed > 60 ? "var(--pf-status-warn)" : "var(--pf-ink-300)", fontWeight: 600 }}>
                  {fmtTime(elapsed)}
                </span>
              </div>
              {elapsed > 90 && (
                <div className="agent-timeout-warn">
                  ⚠ Taking longer than expected — PF may be slow or the request may have failed
                </div>
              )}
              {liveEvents.length > 0 && (
                <div className="live-event-list">
                  {liveEvents.map((ev, i) => (
                    <div key={i} className={`live-event-row ${ev.status === "Success" ? "success" : ""}`}>
                      <span className="live-event-dot" />
                      <span className="live-event-text">
                        {ev.type === "invoked" ? `Invoked · ${ev.trace_id?.slice(0, 8)}…`
                          : ev.type === "step" ? `${ev.tool_name} · ${ev.status}`
                          : ev.type}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="skeleton-line" style={{ marginTop: 8 }} />
            </>
          )}
        </div>
      )}

      {status === "complete" && (
        <>
          <div className={`agent-headline ${sev}`}>{runState.output.headline || "Complete"}</div>
          <div className="agent-timing">
            {fmt(runState.output.elapsedMs || 0)}
            {completedAt && <span className="agent-ran-at">· ran {fmtTimestamp(completedAt)}</span>}
          </div>
        </>
      )}
      {status === "skipped" && (
        <div className="agent-headline">Not invoked</div>
      )}
    </div>
  );
}

// ─── Voice panel (ElevenLabs real call) ──────────────────────────────────────
function VoicePanel({ persona, preCall, onComplete, onSkipToMock, onSkipVoice }) {
  const [mode, setMode] = useState("pre");
  const [inputMode, setInputMode] = useState("voice");
  const [messages, setMessages] = useState([]);
  const [elapsed, setElapsed] = useState(0);
  const [textInput, setTextInput] = useState("");
  const [textMuted, setTextMuted] = useState(false);
  const gainRef = useRef(null);
  const timerRef = useRef(null);
  const messagesEndRef = useRef(null);
  const textRef = useRef(null);
  // Ref mirrors messages state — avoids stale closure in callbacks
  const messagesRef = useRef([]);
  // Prevents onComplete firing twice (once from endCall, once from onDisconnect)
  const settledRef = useRef(false);

  const rawQuestions = preCall?.residualQuestions || [];

  // Pack into q1 + q2 slots:
  // q1 = first question
  // q2 = remaining questions combined (ElevenLabs only has 3 configured slots)
  function buildInitialSlots(qs) {
    if (qs.length === 0) return { q1: "", q2: "", q3: "" };
    if (qs.length === 1) return { q1: qs[0].question, q2: "", q3: "" };
    if (qs.length === 2) return { q1: qs[0].question, q2: qs[1].question, q3: "" };
    // 3+ questions: q1 stays, q2+q3 = remaining combined into one string
    const rest = qs.slice(1);
    if (rest.length <= 2) return { q1: qs[0].question, q2: rest[0].question, q3: rest[1]?.question || "" };
    // More than 3: q1 = first, q2 = middle ones combined, q3 = last
    const mid = rest.slice(0, rest.length - 1).map(q => q.question).join(" / ");
    return { q1: qs[0].question, q2: mid, q3: rest[rest.length - 1].question };
  }

  const [slots, setSlots] = useState(() => buildInitialSlots(rawQuestions));
  const [customerName, setCustomerName] = useState(persona.name?.trim() || persona.displayInitials || "Customer");

  // questions is still used for display in live mode
  const questions = rawQuestions;

  function completeCall() {
    if (settledRef.current) return;
    settledRef.current = true;
    clearInterval(timerRef.current);
    onComplete(messagesRef.current);
  }

  const conversation = useConversation({
    onConnect: () => {
      timerRef.current = setInterval(() => setElapsed((e) => e + 1), 1000);
    },
    // ElevenLabs ends the session itself (e.g. after all questions) — auto-advance
    onDisconnect: () => {
      // Small delay so any final onMessage events arrive before we read the ref
      setTimeout(() => completeCall(), 600);
    },
    onError: (err) => console.error("Voice error:", err),
    onMessage: useCallback((msg) => {
      if (msg.message) {
        const newMsg = { speaker: msg.source === "ai" ? "agent" : "customer", text: msg.message };
        messagesRef.current = [...messagesRef.current, newMsg];
        setMessages(messagesRef.current);
      }
    }, []),
  });

  const isConnected = conversation.status === "connected";
  const isConnecting = conversation.status === "connecting";

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => () => clearInterval(timerRef.current), []);

  // Focus text input when switching to text mode mid-call
  useEffect(() => {
    if (isConnected && inputMode === "text") textRef.current?.focus();
  }, [inputMode, isConnected]);

  async function startLiveCall() {
    try {
      const res = await fetch("/api/signed-url");
      if (!res.ok) throw new Error(`Server error: ${res.status}`);
      const { signed_url } = await res.json();

      const dynVars = {
        customer_name: customerName.trim() || persona.name?.trim() || "Customer",
        q1: slots.q1 || "",
        q2: slots.q2 || "",
        q3: slots.q3 || "",
      };

      if (inputMode === "text") {
        // Inject blank audio via a gain node so we can mute/unmute by setting gain to 0/1.
        // ElevenLabs requires a live audio pipeline — silence satisfies that requirement.
        const ctx = new AudioContext();
        const silent = ctx.createConstantSource();
        const gain = ctx.createGain();
        const dest = ctx.createMediaStreamDestination();
        gain.gain.value = 1;
        silent.connect(gain);
        gain.connect(dest);
        silent.start();
        gainRef.current = gain;
        setTextMuted(false);
        await conversation.startSession({
          signedUrl: signed_url,
          dynamicVariables: dynVars,
          inputStream: dest.stream,
        });
      } else {
        await navigator.mediaDevices.getUserMedia({ audio: true });
        await conversation.startSession({ signedUrl: signed_url, dynamicVariables: dynVars });
      }

      setMode("live");
    } catch (err) {
      console.error("Failed to start:", err);
      alert(`Failed to connect: ${err.message}`);
    }
  }

  function sendText() {
    const text = textInput.trim();
    if (!text || !isConnected) return;
    conversation.sendUserMessage(text);
    setMessages((prev) => [...prev, { speaker: "customer", text }]);
    setTextInput("");
  }

  function handleTextKey(e) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendText(); }
  }

  function toggleTextMute() {
    const next = !textMuted;
    setTextMuted(next);
    if (gainRef.current) gainRef.current.gain.value = next ? 0 : 1;
  }

  async function endCall() {
    await conversation.endSession();
    completeCall();
  }

  if (mode === "pre") {
    return (
      <div className="voice-panel">
        <div className="voice-head">
          <div className="voice-avatar">{persona.displayInitials}</div>
          <div>
            <div className="voice-title">Voice call · {persona.name}</div>
            <div className="voice-sub">
              {questions.length} authorised question{questions.length !== 1 ? "s" : ""} · 5-minute hard cap
            </div>
          </div>
        </div>

        <div className="voice-questions">
          <div className="qh" style={{ marginBottom: 12 }}>
            Fields passed to agent · edit before launching
          </div>

          {/* Customer name — always first slot */}
          <div className="slot-row">
            <div className="slot-label">Name</div>
            <input
              className="slot-textarea"
              style={{ padding: "8px 12px", borderRadius: "var(--pf-r-sm)", height: "auto" }}
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
            />
          </div>

          {/* Question slots */}
          {[
            { key: "q1", label: "Q1" },
            { key: "q2", label: slots.q3 ? "Q2 (combined)" : "Q2" },
            ...(slots.q3 ? [{ key: "q3", label: "Q3" }] : []),
          ].filter(({ key }) => slots[key]).map(({ key, label }) => (
            <div key={key} className="slot-row">
              <div className="slot-label">{label}</div>
              <textarea
                className="slot-textarea"
                value={slots[key]}
                onChange={(e) => setSlots((s) => ({ ...s, [key]: e.target.value }))}
                rows={2}
              />
            </div>
          ))}
          {rawQuestions.length > 3 && (
            <div className="slot-note">
              {rawQuestions.length} questions from Pre-Call · combined into 3 slots for the voice agent
            </div>
          )}
        </div>

        {/* Input mode toggle */}
        <div className="voice-mode-toggle">
          <span className="voice-mode-label">Respond via</span>
          <div className="voice-mode-seg">
            <button
              className={`voice-mode-btn${inputMode === "voice" ? " active" : ""}`}
              onClick={() => setInputMode("voice")}
            >
              🎙 Voice
            </button>
            <button
              className={`voice-mode-btn${inputMode === "text" ? " active" : ""}`}
              onClick={() => setInputMode("text")}
            >
              ⌨ Text
            </button>
          </div>
        </div>

        <div className="voice-pre-actions">
          <button className="btn primary" onClick={startLiveCall} disabled={isConnecting}>
            {isConnecting ? "Connecting…" : `▶ Start call (${inputMode} mode)`}
          </button>
          <button className="btn ghost" onClick={() => { setMode("mock"); onSkipToMock(); }}>
            Use mock transcript
          </button>
          <button className="btn ghost" style={{ color: "var(--pf-ink-500)", borderColor: "var(--pf-ink-200)" }} onClick={onSkipVoice}>
            Skip call · proceed without voice
          </button>
        </div>
      </div>
    );
  }

  if (mode === "live") {
    return (
      <div className="voice-panel">
        <div className="voice-head">
          <div className={`voice-avatar${isConnected ? " active" : ""}`}>{persona.displayInitials}</div>
          <div>
            <div className="voice-title">Voice call · {persona.name}</div>
            <div className="voice-sub">
              {inputMode === "text" ? (textMuted ? "Text mode · muted" : "Text mode · unmuted") : isConnected ? (conversation.isSpeaking ? "Agent speaking…" : "Listening…") : "Connecting…"}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginLeft: "auto" }}>
            {/* Mute toggle — only visible in text mode */}
            {inputMode === "text" && (
              <button
                className={`voice-mode-btn-sm${textMuted ? " active" : ""}`}
                onClick={toggleTextMute}
                title={textMuted ? "Unmute audio" : "Mute audio"}
              >{textMuted ? "🔇" : "🔈"}</button>
            )}
            {/* Toggle input mode mid-call */}
            <button
              className={`voice-mode-btn-sm${inputMode === "voice" ? " active" : ""}`}
              onClick={() => setInputMode("voice")}
              title="Switch to voice"
            >🎙</button>
            <button
              className={`voice-mode-btn-sm${inputMode === "text" ? " active" : ""}`}
              onClick={() => setInputMode("text")}
              title="Switch to text"
            >⌨</button>
            <div className="voice-timer">{fmtTime(elapsed)}</div>
          </div>
        </div>

        <div className="voice-questions">
          <div className="qh">Pre-call scope · authorised questions</div>
          <ol>
            {questions.map((q, i) => (
              <li key={q.id || i}>{q.question}</li>
            ))}
          </ol>
        </div>

        <div className="transcript-wrap">
          {messages.map((m, i) => (
            <div key={i} className={`turn ${m.speaker}`}>
              <div className="turn-avatar">{m.speaker === "agent" ? "AI" : persona.displayInitials}</div>
              <div className="turn-body">
                <div className="turn-meta">{m.speaker === "agent" ? "Voice Agent" : persona.name.split(" ")[0]}</div>
                <div className="turn-text">{m.text}</div>
              </div>
            </div>
          ))}
          <div ref={messagesEndRef} />
        </div>

        {/* Text input — shown when in text mode */}
        {inputMode === "text" && (
          <div className="voice-text-input-row">
            <textarea
              ref={textRef}
              className="voice-text-input"
              placeholder="Type your response and press Enter to send…"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              onKeyDown={handleTextKey}
              rows={2}
            />
            <button className="btn primary" onClick={sendText} disabled={!textInput.trim()}>
              Send
            </button>
          </div>
        )}

        <div style={{ marginTop: 16 }}>
          <button className="btn danger" onClick={endCall}>■ End call</button>
        </div>
      </div>
    );
  }

  return null;
}

// ─── Mock voice playback panel ────────────────────────────────────────────────
function MockVoicePanel({ persona, preCall, transcript, onComplete }) {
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
      const delay = Math.max(450, turn.text.length * 18);
      setTimeout(() => {
        if (cancelled) return;
        setTyping(false);
        setShownTurns(i + 1);
        i++;
        setTimeout(next, 280);
      }, delay);
    }
    next();
    return () => { cancelled = true; };
  }, [transcript]);

  useEffect(() => {
    containerRef.current?.scrollTo({ top: containerRef.current.scrollHeight, behavior: "smooth" });
  }, [shownTurns]);

  const lastTurn = shownTurns > 0 ? transcript[shownTurns - 1] : null;
  const callT = lastTurn ? lastTurn.t : 0;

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
    <div className="voice-panel">
      <div className="voice-head">
        <div className="voice-avatar active">{persona.displayInitials}</div>
        <div>
          <div className="voice-title">Voice call · {persona.name}</div>
          <div className="voice-sub">Mock playback · 3 scoped questions · 5-minute hard cap</div>
        </div>
        <div className="voice-timer">{fmtTime(callT)}</div>
      </div>
      <div className="voice-questions">
        <div className="qh">Pre-call scope · authorised questions</div>
        <ol>
          {preCall.residualQuestions.map((q) => (
            <li key={q.id} className={topicsAnswered.has(q.id) ? "answered" : ""}>{q.question}</li>
          ))}
        </ol>
      </div>
      <div className="transcript-wrap" ref={containerRef}>
        {transcript.slice(0, shownTurns).map((turn, i) => (
          <div key={i} className={`turn ${turn.speaker}`}>
            <div className="turn-avatar">{turn.speaker === "agent" ? "AI" : persona.displayInitials}</div>
            <div className="turn-body">
              <div className="turn-meta">{turn.speaker === "agent" ? "Voice Agent" : persona.name.split(" ")[0]}</div>
              <div className="turn-text">{turn.text}</div>
            </div>
          </div>
        ))}
        {typing && shownTurns < transcript.length && (
          <div className={`turn ${transcript[shownTurns].speaker}`}>
            <div className="turn-avatar">{transcript[shownTurns].speaker === "agent" ? "AI" : persona.displayInitials}</div>
            <div className="turn-body">
              <div className="turn-meta">{transcript[shownTurns].speaker === "agent" ? "Voice Agent" : persona.name.split(" ")[0]}</div>
              <div className="turn-text"><span className="typing" /></div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Voice suppressed banner ──────────────────────────────────────────────────
function VoiceSuppressed({ rationale }) {
  return (
    <div className="voice-suppressed">
      <div className="vs-head">Voice contact suppressed</div>
      <div className="vs-body">{rationale}</div>
    </div>
  );
}

// ─── Case file ────────────────────────────────────────────────────────────────
const DISPOSITION_OPTIONS = [
  {
    key: "auto-close",
    label: "Auto-close",
    description: "No material risks found. Close and schedule next periodic review.",
    cls: "auto-close",
  },
  {
    key: "escalate",
    label: "Escalate to L2",
    description: "Material gaps or risk triggers require documentary review by a senior analyst.",
    cls: "escalate",
  },
  {
    key: "escalate-human",
    label: "Route to specialist",
    description: "Vulnerable customer or complex case — hand off to specialist human team.",
    cls: "escalate",
  },
  {
    key: "exit-sar",
    label: "Exit / SAR",
    description: "Tipping-off risk or active SAR. Escalate to MLRO. No customer contact.",
    cls: "exit-sar",
  },
];

function downloadReportFile(traceId, fileId, filename) {
  const url = `/api/agents/report/download/${encodeURIComponent(traceId)}/${encodeURIComponent(fileId)}`;
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || fileId;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// ─── Markdown → React renderer (handles ** bold, * italic, \n paragraphs) ─────
function renderMd(text) {
  if (!text) return null;
  // Split on double-newlines for paragraphs, single newlines for line breaks
  const paragraphs = String(text).split(/\n{2,}/);
  return paragraphs.map((para, pi) => {
    // Split para into lines, then process each line for inline markdown
    const lines = para.split("\n");
    const lineNodes = lines.map((line, li) => {
      // Parse inline: **bold**, *italic*, plain
      const parts = [];
      const re = /(\*\*(.+?)\*\*)|(\*(.+?)\*)/g;
      let last = 0, m;
      while ((m = re.exec(line)) !== null) {
        if (m.index > last) parts.push(line.slice(last, m.index));
        if (m[1]) parts.push(<strong key={`b${li}-${m.index}`}>{m[2]}</strong>);
        else if (m[3]) parts.push(<em key={`i${li}-${m.index}`}>{m[4]}</em>);
        last = m.index + m[0].length;
      }
      if (last < line.length) parts.push(line.slice(last));
      return (
        <span key={li}>
          {parts}
          {li < lines.length - 1 && <br />}
        </span>
      );
    });
    return <p key={pi} className="cf-ai-body-para" style={{margin: "0 0 6px 0"}}>{lineNodes}</p>;
  });
}

// ─── PDF export — pure text via jsPDF, mirrors DOCX structure ────────────────
async function downloadAsPdf(data, filename) {
  const { persona, agg, chosenOption, notes, confirmedAt, confirmed, reportDoc } = data;
  const kycOut   = agg.agents?.kyc_profile?.structured    || {};
  const txOut    = agg.agents?.transactions?.structured   || {};
  const pepOut   = agg.agents?.pep?.structured            || {};
  const sanctOut = agg.agents?.sanctions?.structured      || {};
  const mediaOut = agg.agents?.adverse_media?.structured  || {};
  const chOut    = agg.agents?.companies_house?.structured|| {};
  const extOut   = agg.agents?.external_signals?.structured|| {};
  const riskOut  = agg.agents?.risk_scoring?.structured   || {};
  const postCall = agg.agents?.post_call?.structured      || {};
  const caseId   = agg.envelope?.caseId || persona.id;
  const fmt2 = (n) => n ? `GBP ${Number(n).toLocaleString()}` : "-";

  // jsPDF built-in helvetica only supports latin-1 — sanitise all strings
  const s = (str) => String(str || "-")
    .replace(/—/g, "-").replace(/–/g, "-")
    .replace(/→/g, "->").replace(/←/g, "<-")
    .replace(/·/g, "·")  // middle dot is latin-1 (0xB7), keep it
    .replace(/[^\x00-\xFF]/g, "?");

  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const PW = 210, PH = 297, ML = 15, MR = 15, MT = 15, MB = 15;
  const TW = PW - ML - MR;
  let y = MT;

  // Colours
  const PURPLE = [46, 10, 107];
  const INK    = [26, 26, 26];
  const MUTED  = [107, 107, 107];
  const DIVIDER= [220, 220, 220];

  function checkPage(needed = 8) {
    if (y + needed > PH - MB) { pdf.addPage(); y = MT; }
  }

  function h1(text) {
    checkPage(14);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(18);
    pdf.setTextColor(...PURPLE);
    pdf.text(s(text), ML, y);
    y += 8;
  }

  function h2(text) {
    checkPage(12);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(12);
    pdf.setTextColor(...PURPLE);
    pdf.text(s(text).toUpperCase(), ML, y);
    y += 1.5;
    pdf.setDrawColor(...PURPLE);
    pdf.setLineWidth(0.4);
    pdf.line(ML, y, ML + TW, y);
    y += 5;
  }

  function h3(text) {
    checkPage(8);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(10);
    pdf.setTextColor(...MUTED);
    pdf.text(s(text).toUpperCase(), ML, y);
    y += 5;
  }

  function body(text, indent = 0) {
    if (!text) return;
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(10);
    pdf.setTextColor(...INK);
    const lines = pdf.splitTextToSize(s(String(text)), TW - indent);
    for (const line of lines) {
      checkPage(5);
      pdf.text(line, ML + indent, y);
      y += 5;
    }
    y += 1;
  }

  function labelVal(label, val) {
    checkPage(5);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(9);
    pdf.setTextColor(...MUTED);
    pdf.text(s(label), ML, y);
    pdf.setFont("helvetica", "normal");
    pdf.setTextColor(...INK);
    pdf.text(s(String(val || "-")), ML + 52, y);
    y += 5;
  }

  function bullet(text, indent = 4) {
    if (!text) return;
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(10);
    pdf.setTextColor(...INK);
    const lines = pdf.splitTextToSize(s(String(text)), TW - indent - 3);
    checkPage(5);
    pdf.text("•", ML + indent, y);
    pdf.text(lines[0], ML + indent + 4, y);
    y += 5;
    for (let i = 1; i < lines.length; i++) {
      checkPage(5);
      pdf.text(lines[i], ML + indent + 4, y);
      y += 5;
    }
  }

  function divider() {
    y += 2;
    checkPage(4);
    pdf.setDrawColor(...DIVIDER);
    pdf.setLineWidth(0.2);
    pdf.line(ML, y, ML + TW, y);
    y += 5;
  }

  function gap(n = 4) { y += n; }

  // ── Title ──
  h1("CDD Case Report");
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  pdf.setTextColor(...MUTED);
  pdf.text(s(`${caseId}  ·  ${persona.name}  ·  ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}`), ML, y);
  y += 5;
  pdf.text(s(`Decision: ${chosenOption?.label || "-"}${confirmed ? `  ·  Confirmed ${confirmedAt}` : ""}`), ML, y);
  y += 7;
  divider();

  // ── AI narrative ──
  if (reportDoc?.narrative) {
    const rn = reportDoc.narrative;
    h2("AI Case Narrative");
    if (rn.customerOverview) { h3("Customer Overview"); body(rn.customerOverview); gap(2); }
    if (reportDoc.riskRating?.justification) { h3("Risk Rating Justification"); body(reportDoc.riskRating.justification); gap(2); }
    if (rn.evidenceSummary) { h3("Evidence Summary"); body(rn.evidenceSummary); gap(2); }
    if (rn.voiceEvidence) { h3("Voice Evidence"); body(rn.voiceEvidence); gap(2); }
    if (rn.recommendation) { h3("Recommendation"); body(rn.recommendation); gap(2); }
    divider();
  }

  // ── Customer identity ──
  h2("Customer Identity");
  labelVal("Full name", persona.name);
  labelVal("Case ID", caseId);
  labelVal("Segment", `${persona.segment} · ${persona.tenure || "—"}`);
  labelVal("Address", kycOut.currentAddress || persona.address || "—");
  labelVal("Occupation", kycOut.declaredOccupation || persona.occupation || "—");
  labelVal("Employer", kycOut.declaredEmployer || persona.employer || "—");
  labelVal("Income band", kycOut.declaredIncomeBand || "—");
  labelVal("Net worth", fmt2(kycOut.declaredNetWorth));
  labelVal("Source of wealth", kycOut.declaredSoW || "—");
  labelVal("Previous review date", kycOut.lastReviewDate || persona.lastReview || "—");
  divider();

  // ── Case overview ──
  h2("Case Overview");
  labelVal("Trigger", persona.reviewTypeLabel);
  labelVal("Current Risk Bucket", `${riskOut.currentRating || "-"} -> ${riskOut.proposedRating || "-"}`);
  labelVal("Voice contact", postCall.voiceEvidenceUsed ? "Yes · transcript embedded" : `None · ${postCall.customerContactStatus || "not contacted"}`);
  labelVal("Vulnerability", agg.agents?.vulnerability?.structured?.isVulnerable ? "Vulnerable" : "Not vulnerable");
  divider();

  // ── KYC changes ──
  if (kycOut.changesSinceLastReview?.length > 0) {
    h2("KYC Changes Since Last Review");
    kycOut.changesSinceLastReview.forEach(c => bullet(`${c.field}: ${c.from} -> ${c.to}  (${c.changedAt})`));
    divider();
  }

  // ── Transactions ──
  if (txOut.inflows12m) {
    h2("Transaction Summary · 12 Months");
    labelVal("Inflows", fmt2(txOut.inflows12m));
    labelVal("Outflows", fmt2(txOut.outflows12m));
    labelVal("YoY inflow Δ", txOut.yoyDeltaPct?.inflows != null ? `+${txOut.yoyDeltaPct.inflows}%` : "—");
    labelVal("International ratio", txOut.internationalTransferRatio != null ? `${Math.round(txOut.internationalTransferRatio * 100)}%` : "—");
    txOut.anomalies?.forEach(a => bullet(`${a.evidence || a.type}  ·  ${a.severity}`));
    divider();
  }

  // ── Screening ──
  h2("Screening Results");
  bullet(`PEP / RCA — ${pepOut.matches?.length > 0 ? `${pepOut.matches.length} match · ${pepOut.matches[0]?.tier || pepOut.matches[0]?.type}` : "Clean"}`);
  bullet(`Sanctions — ${sanctOut.matches?.length > 0 ? `${sanctOut.matches.length} match` : `Clean · ${sanctOut.counterpartiesChecked || 0} counterparties`}`);
  bullet(`Adverse media — ${mediaOut.hits?.length > 0 ? `${mediaOut.hits.length} hit(s)` : `Clean · ${mediaOut.filteredCount || 0} filtered`}`);
  divider();

  // ── Corporate appointments ──
  if (chOut.directorships?.length > 0 || chOut.crossJurisdictionalNotes?.length > 0) {
    h2("Corporate Appointments");
    [...(chOut.directorships || []), ...(chOut.crossJurisdictionalNotes || [])].forEach(d =>
      bullet(`${d.companyName} — ${d.role || d.customerRole}${d.newSinceLastReview ? " (new)" : ""}  [${d.registeredCountry || "UK"}]`)
    );
    divider();
  }

  // ── Policy triggers ──
  if (riskOut.policyTriggers?.length > 0) {
    h2("Policy Triggers Fired");
    riskOut.policyTriggers.forEach(t => bullet(t.evidence || t.rule));
    divider();
  }

  // ── Agent rationale ──
  if (postCall.rationale) {
    h2("Agent Rationale");
    body(postCall.rationale);
    divider();
  }

  // ── Analyst decision ──
  h2("Analyst Decision");
  labelVal("Decision", chosenOption?.label || "—");
  if (confirmed) labelVal("Confirmed at", confirmedAt || "—");
  if (notes) { gap(2); h3("Notes"); body(`"${notes}"`); }
  divider();

  // ── Evidence index ──
  if (reportDoc?.evidenceIndex?.length > 0) {
    h2("Evidence Index");
    const byAgent = {};
    for (const entry of reportDoc.evidenceIndex) {
      for (const src of (entry.sources || ["Unknown"])) {
        if (!byAgent[src]) byAgent[src] = [];
        byAgent[src].push(entry.claim);
      }
    }
    for (const [agent, claims] of Object.entries(byAgent)) {
      h3(`${AGENT_LABELS[agent] || agent} (${claims.length})`);
      claims.forEach(c => bullet(c, 4));
      gap(2);
    }
  }

  pdf.save(filename);
}

// ─── DOCX export — builds a structured Word document from case data ───────────
async function downloadAsDocx(data, filename) {
  const { persona, agg, chosenOption, notes, confirmedAt, confirmed, reportDoc } = data;
  const kycOut   = agg.agents?.kyc_profile?.structured    || {};
  const txOut    = agg.agents?.transactions?.structured   || {};
  const pepOut   = agg.agents?.pep?.structured            || {};
  const sanctOut = agg.agents?.sanctions?.structured      || {};
  const mediaOut = agg.agents?.adverse_media?.structured  || {};
  const chOut    = agg.agents?.companies_house?.structured|| {};
  const extOut   = agg.agents?.external_signals?.structured|| {};
  const riskOut  = agg.agents?.risk_scoring?.structured   || {};
  const postCall = agg.agents?.post_call?.structured      || {};
  const fmt2 = (n) => n ? `£${Number(n).toLocaleString()}` : "—";
  const caseId = agg.envelope?.caseId || persona.id;

  const h1 = (text) => new Paragraph({ text, heading: HeadingLevel.HEADING_1, spacing: { before: 320, after: 120 } });
  const h2 = (text) => new Paragraph({ text, heading: HeadingLevel.HEADING_2, spacing: { before: 240, after: 80 } });
  const h3 = (text) => new Paragraph({ text, heading: HeadingLevel.HEADING_3, spacing: { before: 200, after: 60 } });
  const body = (text) => new Paragraph({ children: [new TextRun({ text: text || "—", size: 22 })], spacing: { after: 80 } });
  const labelVal = (label, val) => new Paragraph({
    children: [
      new TextRun({ text: `${label}: `, bold: true, size: 22 }),
      new TextRun({ text: val || "—", size: 22 }),
    ],
    spacing: { after: 60 },
  });
  const bullet = (text) => new Paragraph({ text: text || "", bullet: { level: 0 }, spacing: { after: 40 } });
  const divider = () => new Paragraph({ text: "", border: { bottom: { color: "CCCCCC", size: 6, space: 1, style: BorderStyle.SINGLE } }, spacing: { after: 160 } });

  const children = [
    h1(`CDD Case Report — ${persona.name}`),
    labelVal("Case ID", caseId),
    labelVal("Date", new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })),
    labelVal("Analyst decision", chosenOption?.label || "—"),
    confirmed ? labelVal("Confirmed at", confirmedAt || "—") : new Paragraph(""),
    notes ? labelVal("Analyst notes", `"${notes}"`) : new Paragraph(""),
    divider(),

    // AI narrative if available
    ...(reportDoc?.narrative ? [
      h2("AI Case Narrative"),
      ...(reportDoc.narrative.customerOverview ? [h3("Customer Overview"), body(reportDoc.narrative.customerOverview)] : []),
      ...(reportDoc.narrative.trigger ? [h3("Review Trigger"), body(reportDoc.narrative.trigger)] : []),
      ...(reportDoc.riskRating?.justification ? [h3("Risk Rating Justification"), body(reportDoc.riskRating.justification)] : []),
      ...(reportDoc.narrative.evidenceSummary ? [h3("Evidence Summary"), body(reportDoc.narrative.evidenceSummary)] : []),
      ...(reportDoc.narrative.voiceEvidence ? [h3("Voice Evidence"), body(reportDoc.narrative.voiceEvidence)] : []),
      ...(reportDoc.narrative.recommendation ? [h3("Recommendation"), body(reportDoc.narrative.recommendation)] : []),
      divider(),
    ] : []),

    h2("Customer Identity"),
    labelVal("Full name", persona.name),
    labelVal("Case ID", persona.id),
    labelVal("Segment", persona.segment),
    labelVal("Tenure", persona.tenure || "—"),
    labelVal("Address", kycOut.currentAddress || persona.address || "—"),
    labelVal("Occupation", kycOut.declaredOccupation || persona.occupation || "—"),
    labelVal("Employer", kycOut.declaredEmployer || persona.employer || "—"),
    labelVal("Income band", kycOut.declaredIncomeBand || "—"),
    labelVal("Declared net worth", fmt2(kycOut.declaredNetWorth)),
    labelVal("Source of wealth", kycOut.declaredSoW || "—"),
    labelVal("Previous review date", kycOut.lastReviewDate || persona.lastReview || "—"),
    divider(),

    h2("Case Overview"),
    labelVal("Trigger", persona.reviewTypeLabel),
    labelVal("Current Risk Bucket", `${riskOut.currentRating || "-"} -> ${riskOut.proposedRating || "-"}`),
    labelVal("Voice contact", postCall.voiceEvidenceUsed ? "Yes · transcript embedded" : `None · ${postCall.customerContactStatus || "not contacted"}`),
    labelVal("Vulnerability", (agg.agents?.vulnerability?.structured?.isVulnerable) ? "Vulnerable" : "Not vulnerable"),
    divider(),

    ...(kycOut.changesSinceLastReview?.length > 0 ? [
      h2("KYC Changes Since Last Review"),
      ...kycOut.changesSinceLastReview.map(c => bullet(`${c.field} — ${c.from} → ${c.to}  (${c.changedAt})`)),
      divider(),
    ] : []),

    ...(txOut.inflows12m ? [
      h2("Transaction Summary · 12 Months"),
      labelVal("Inflows", fmt2(txOut.inflows12m)),
      labelVal("Outflows", fmt2(txOut.outflows12m)),
      labelVal("YoY inflow Δ", txOut.yoyDeltaPct?.inflows != null ? `+${txOut.yoyDeltaPct.inflows}%` : "—"),
      labelVal("International ratio", txOut.internationalTransferRatio != null ? `${Math.round(txOut.internationalTransferRatio * 100)}%` : "—"),
      ...(txOut.anomalies?.map(a => bullet(`${a.evidence || a.type} — ${a.severity}`)) || []),
      divider(),
    ] : []),

    h2("Screening Results"),
    bullet(`PEP / RCA — ${pepOut.matches?.length > 0 ? `${pepOut.matches.length} match · ${pepOut.matches[0]?.tier || pepOut.matches[0]?.type}` : "Clean"}`),
    bullet(`Sanctions — ${sanctOut.matches?.length > 0 ? `${sanctOut.matches.length} match` : `Clean · ${sanctOut.counterpartiesChecked || 0} counterparties`}`),
    bullet(`Adverse media — ${mediaOut.hits?.length > 0 ? `${mediaOut.hits.length} hit(s)` : `Clean · ${mediaOut.filteredCount || 0} filtered`}`),
    divider(),

    ...((chOut.crossJurisdictionalNotes?.length > 0 || chOut.directorships?.length > 0) ? [
      h2("Corporate Appointments"),
      ...[...(chOut.directorships || []), ...(chOut.crossJurisdictionalNotes || [])].map(d =>
        bullet(`${d.companyName} — ${d.role || d.customerRole}${d.newSinceLastReview ? " (new)" : ""}  [${d.registeredCountry || "UK"}]`)
      ),
      divider(),
    ] : []),

    ...(riskOut.policyTriggers?.length > 0 ? [
      h2("Policy Triggers Fired"),
      ...riskOut.policyTriggers.map(t => bullet(`${t.evidence || t.rule}`)),
      divider(),
    ] : []),

    ...(postCall.rationale ? [
      h2("Agent Rationale"),
      body(postCall.rationale),
      divider(),
    ] : []),

    // Evidence index
    ...(reportDoc?.evidenceIndex?.length > 0 ? [
      h2("Evidence Index"),
      ...(() => {
        const byAgent = {};
        for (const entry of reportDoc.evidenceIndex) {
          for (const src of (entry.sources || ["Unknown"])) {
            if (!byAgent[src]) byAgent[src] = [];
            byAgent[src].push(entry.claim);
          }
        }
        const rows = [];
        for (const [agent, claims] of Object.entries(byAgent)) {
          rows.push(h3(agent.replace(/Agent$/, "")));
          claims.forEach(c => rows.push(bullet(c)));
        }
        return rows;
      })(),
    ] : []),

  ];

  const doc = new Document({
    styles: {
      default: {
        document: { run: { font: "Calibri", size: 22 } },
      },
    },
    sections: [{ properties: {}, children }],
  });

  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ─── Standalone SAR PDF export ────────────────────────────────────────────────
async function downloadSarAsPdf(sarDoc, sarRawText, persona, filename) {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const PW = 210, PH = 297, ML = 14, MR = 14, MT = 14, MB = 14;
  const TW = PW - ML - MR;
  let y = MT;

  // Colour palette matching draft
  const NAVY   = [15, 40, 80];
  const INK    = [26, 26, 26];
  const MUTED  = [90, 90, 90];
  const RED_BG = [220, 30, 30];
  const STRIPE = [245, 247, 250];   // alternating table row
  const WHITE  = [255, 255, 255];
  const GREEN  = [22, 130, 60];

  const ROW_H  = 7;   // table row height
  const LBL_W  = 52;  // label column width

  const esc = (str) => String(str == null ? "-" : str)
    .replace(/—/g, "-").replace(/–/g, "-")
    .replace(/’/g, "'").replace(/‘/g, "'")
    .replace(/“/g, '"').replace(/”/g, '"')
    .replace(/£/g, "GBP ").replace(/[^\x00-\xFF]/g, "?");

  function checkPage(needed = 10) {
    if (y + needed > PH - MB) {
      // footer on current page
      pdf.setFont("helvetica", "italic"); pdf.setFontSize(7); pdf.setTextColor(...MUTED);
      pdf.text("POCA 2002 | Reporting Regime: Money Laundering | For NCA submission via SARs Online", ML, PH - 6);
      pdf.text(`Page ${pdf.internal.getNumberOfPages()}`, PW - MR - 10, PH - 6);
      pdf.addPage(); y = MT;
    }
  }

  // ── Section header: navy filled band ────────────────────────────────────────
  function sectionHeader(title) {
    checkPage(12);
    pdf.setFillColor(...NAVY);
    pdf.rect(ML, y, TW, 8, "F");
    pdf.setFont("helvetica", "bold"); pdf.setFontSize(9.5); pdf.setTextColor(...WHITE);
    pdf.text(esc(title).toUpperCase(), ML + 3, y + 5.5);
    y += 8;
  }

  // ── Two-column table row ─────────────────────────────────────────────────────
  let rowIdx = 0;
  function tableRow(label, value, opts = {}) {
    const valStr = esc(value);
    const valLines = pdf.splitTextToSize(valStr, TW - LBL_W - 6);
    const h = Math.max(ROW_H, valLines.length * 4.2 + 3);
    checkPage(h + 1);
    // row background
    if (opts.noStripe) {
      // no fill
    } else {
      pdf.setFillColor(...(rowIdx % 2 === 0 ? WHITE : STRIPE));
      pdf.rect(ML, y, TW, h, "F");
    }
    // label cell
    pdf.setFont("helvetica", "bold"); pdf.setFontSize(8.5); pdf.setTextColor(...MUTED);
    pdf.text(esc(label), ML + 2, y + h / 2 + 1.5);
    // vertical divider
    pdf.setDrawColor(210, 215, 225); pdf.setLineWidth(0.2);
    pdf.line(ML + LBL_W, y, ML + LBL_W, y + h);
    // value cell
    pdf.setFont("helvetica", "normal"); pdf.setFontSize(8.5); pdf.setTextColor(...INK);
    pdf.text(valLines, ML + LBL_W + 3, y + 4.5);
    // bottom border
    pdf.line(ML, y + h, ML + TW, y + h);
    y += h;
    rowIdx++;
  }

  // ── Full-width narrative row ──────────────────────────────────────────────────
  function narrativeRow(text) {
    if (!text) return;
    const lines = pdf.splitTextToSize(esc(text), TW - 6);
    const h = lines.length * 4.2 + 5;
    checkPage(h + 2);
    pdf.setFillColor(...STRIPE);
    pdf.rect(ML, y, TW, h, "F");
    pdf.setFont("helvetica", "normal"); pdf.setFontSize(8.5); pdf.setTextColor(...INK);
    pdf.text(lines, ML + 3, y + 4.8);
    pdf.setDrawColor(210, 215, 225); pdf.setLineWidth(0.2);
    pdf.line(ML, y + h, ML + TW, y + h);
    y += h;
  }

  // ── WHO/WHAT grid row (label bold left, text right — taller cells) ────────────
  function w5Row(label, text) {
    if (!text) return;
    const lines = pdf.splitTextToSize(esc(text), TW - LBL_W - 6);
    const h = Math.max(10, lines.length * 4.2 + 5);
    checkPage(h + 1);
    pdf.setFillColor(...(rowIdx % 2 === 0 ? WHITE : STRIPE));
    pdf.rect(ML, y, TW, h, "F");
    pdf.setFont("helvetica", "bold"); pdf.setFontSize(9); pdf.setTextColor(...NAVY);
    pdf.text(esc(label), ML + 2, y + 6);
    pdf.setDrawColor(210, 215, 225); pdf.setLineWidth(0.2);
    pdf.line(ML + LBL_W, y, ML + LBL_W, y + h);
    pdf.setFont("helvetica", "normal"); pdf.setFontSize(8.5); pdf.setTextColor(...INK);
    pdf.text(lines, ML + LBL_W + 3, y + 4.8);
    pdf.line(ML, y + h, ML + TW, y + h);
    y += h;
    rowIdx++;
  }

  // ── Table outer border ───────────────────────────────────────────────────────
  function startTable() { rowIdx = 0; }
  function endTable() {
    pdf.setDrawColor(180, 190, 205); pdf.setLineWidth(0.3);
    y += 6;
  }

  // ── Bullet item ──────────────────────────────────────────────────────────────
  function bullet(text) {
    const lines = pdf.splitTextToSize(esc(text), TW - 8);
    const h = lines.length * 4.2 + 2;
    checkPage(h + 1);
    pdf.setFont("helvetica", "normal"); pdf.setFontSize(8.5); pdf.setTextColor(...INK);
    pdf.text("•", ML + 2, y + 4.5);
    pdf.text(lines, ML + 7, y + 4.5);
    y += h + 1;
  }

  // ── Checkbox item (MLRO checklist) ───────────────────────────────────────────
  function checkItem(text) {
    const lines = pdf.splitTextToSize(esc(text), TW - 10);
    const h = Math.max(6, lines.length * 4.2 + 2);
    checkPage(h + 2);
    pdf.setFillColor(...NAVY);
    pdf.rect(ML + 2, y + 1, 4, 4, "F");
    pdf.setFont("helvetica", "normal"); pdf.setFontSize(8.5); pdf.setTextColor(...INK);
    pdf.text(lines, ML + 9, y + 4.5);
    y += h + 1;
  }

  // ── Numbered trace item ───────────────────────────────────────────────────────
  function traceItem(n, text) {
    const lines = pdf.splitTextToSize(esc(text), TW - 12);
    const h = Math.max(6, lines.length * 4.2 + 2);
    checkPage(h + 1);
    pdf.setFont("helvetica", "bold"); pdf.setFontSize(8.5); pdf.setTextColor(...NAVY);
    pdf.text(String(n) + ".", ML + 2, y + 4.5);
    pdf.setFont("helvetica", "normal"); pdf.setTextColor(...INK);
    pdf.text(lines, ML + 9, y + 4.5);
    y += h + 1;
  }

  // ── Highlighted notice box ────────────────────────────────────────────────────
  function noticeBox(text, bgColor) {
    const lines = pdf.splitTextToSize(esc(text), TW - 8);
    const h = lines.length * 4.2 + 7;
    checkPage(h + 3);
    pdf.setFillColor(...bgColor);
    pdf.rect(ML, y, TW, h, "F");
    pdf.setFont("helvetica", "bold"); pdf.setFontSize(8); pdf.setTextColor(...WHITE);
    pdf.text(lines, ML + 4, y + 5.5);
    y += h + 4;
  }

  function gap(n = 1) { y += n * 3; }

  // ═══════════════════════════════════════════════════════════════════════════
  // PAGE 1 — HEADER
  // ═══════════════════════════════════════════════════════════════════════════

  // Red confidentiality banner
  pdf.setFillColor(...RED_BG);
  pdf.rect(ML, y, TW, 7, "F");
  pdf.setFont("helvetica", "bold"); pdf.setFontSize(7.5); pdf.setTextColor(...WHITE);
  pdf.text("STRICTLY CONFIDENTIAL — NOT TO BE DISCLOSED — TIPPING-OFF PROHIBITION APPLIES (POCA 2002)", ML + 2, y + 4.8);
  y += 9;

  // Title
  pdf.setFont("helvetica", "bold"); pdf.setFontSize(18); pdf.setTextColor(...INK);
  pdf.text("SUSPICIOUS ACTIVITY REPORT", ML, y + 7);
  y += 12;

  // Metadata grid: SAR REF | CASE ID | STATUS | GENERATED | DAML | REGIME
  if (sarDoc?.section1_background) {
    const s1 = sarDoc.section1_background || {};
    const caseId = sarDoc.caseId || (persona?.id) || "-";
    const sarRef = sarDoc.sarReference || `${caseId}-internal-draft-1`;
    const today  = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
    const COLS = [38, 28, 22, 26, 20, 46];
    const labels = ["SAR REFERENCE", "CASE ID", "STATUS", "GENERATED", "DAML\nREQUESTED", "REPORTING REGIME"];
    const values = [sarRef, caseId, "COMPLETE", today, s1.damlRequested ? "YES" : "NO", "POCA 2002 — money laundering"];
    const gh = 14;
    let gx = ML;
    checkPage(gh + 4);
    pdf.setDrawColor(180, 190, 205); pdf.setLineWidth(0.3);
    COLS.forEach((w, i) => {
      pdf.setFillColor(...STRIPE);
      pdf.rect(gx, y, w, gh, "F");
      pdf.setDrawColor(180, 190, 205);
      pdf.rect(gx, y, w, gh, "S");
      pdf.setFont("helvetica", "bold"); pdf.setFontSize(6.5); pdf.setTextColor(...MUTED);
      // handle two-line labels
      const lparts = labels[i].split("\n");
      lparts.forEach((lp, li) => pdf.text(lp, gx + 2, y + 3.5 + li * 3));
      // value
      if (labels[i] === "DAML\nREQUESTED") {
        const damlNo = !s1.damlRequested;
        pdf.setFillColor(...(damlNo ? GREEN : RED_BG));
        pdf.rect(gx + 2, y + 7, w - 4, 5, "F");
        pdf.setFont("helvetica", "bold"); pdf.setFontSize(7); pdf.setTextColor(...WHITE);
        pdf.text(damlNo ? "NO" : "YES", gx + w / 2, y + 10.5, { align: "center" });
      } else {
        const vlines = pdf.splitTextToSize(esc(values[i]), w - 4);
        pdf.setFont("helvetica", "bold"); pdf.setFontSize(7.5); pdf.setTextColor(...INK);
        pdf.text(vlines[0] || "", gx + 2, y + 9);
        if (vlines[1]) pdf.text(vlines[1], gx + 2, y + 12.5);
      }
      gx += w;
    });
    y += gh + 4;

    // Legal threshold box
    const da_s = sarDoc?.section5_reasonForSuspicion;
    const legalText = sarDoc.thresholdTest ||
      `R v Da Silva [2006] EWCA Crim 1654 — on the information available, there is at least a suspicion (more than fanciful) that the customer${da_s?.predicateOffence ? " may be involved in " + da_s.predicateOffence.toLowerCase() : " may be engaged in financial crime"} via their accounts with the bank.`;
    const llns = pdf.splitTextToSize(esc(legalText), TW - 8);
    const lh = llns.length * 4.2 + 7;
    checkPage(lh + 2);
    pdf.setFillColor(235, 240, 250);
    pdf.rect(ML, y, TW, lh, "F");
    pdf.setDrawColor(...NAVY); pdf.setLineWidth(0.5);
    pdf.line(ML, y, ML, y + lh);
    pdf.setFont("helvetica", "bold"); pdf.setFontSize(8); pdf.setTextColor(...NAVY);
    pdf.text("Legal Threshold (Da Silva Test):", ML + 4, y + 5);
    pdf.setFont("helvetica", "normal"); pdf.setTextColor(...INK);
    pdf.text(llns, ML + 4, y + 9.5);
    y += lh + 6;

    // ── Section 1 ─────────────────────────────────────────────────────────────
    sectionHeader("1 Background & Reporting Details");
    startTable();
    tableRow("Reporting Institution", s1.reportingInstitution || "UK retail bank");
    tableRow("Reporter Type",         s1.reporterType);
    tableRow("Reported Under",        s1.reportSubmittedUnder);
    tableRow("Prior SAR Reference",   s1.priorSARReference || "none");
    tableRow("Related Disclosures",   s1.relatedDisclosures);
    tableRow("DAML Requested",        s1.damlRequested ? "Yes" : "No");
    tableRow("DAML Rationale",        s1.damlRationale);
    endTable();

    // ── Section 2 ─────────────────────────────────────────────────────────────
    const s2 = sarDoc.section2_mainParty || {};
    sectionHeader("2 Main Party (Subject of Report)");
    startTable();
    tableRow("Party Type",            "Individual");
    tableRow("Full Name",             s2.fullName);
    tableRow("Date of Birth",         s2.dateOfBirth);
    tableRow("Nationality",           s2.nationality);
    tableRow("Residential Address",   typeof s2.residentialAddress === "object" ? Object.values(s2.residentialAddress).filter(Boolean).join(", ") : s2.residentialAddress);
    tableRow("NI Number",             s2.nationalInsuranceNumber);
    tableRow("Occupation",            s2.occupation);
    tableRow("Customer ID",           s2.customerId);
    tableRow("Account Details",       s2.accountDetails);
    tableRow("Relationship to Bank",  s2.relationshipToInstitution);
    endTable();

    // ── Section 3 ─────────────────────────────────────────────────────────────
    const s3 = Array.isArray(sarDoc.section3_associatedParties) ? sarDoc.section3_associatedParties : [];
    if (s3.length) {
      sectionHeader("3 Associated Parties");
      startTable();
      s3.forEach(p => tableRow(p.role || "Party", p.detail));
      endTable();
    }

    // ── Section 4 ─────────────────────────────────────────────────────────────
    const s4 = sarDoc.section4_glossaryCodes || {};
    if (s4.primaryCode) {
      sectionHeader("4 Glossary / Activity Codes");
      // Code badges row
      checkPage(14);
      const codes = [s4.primaryCode, ...(s4.additionalCodes || [])];
      let bx = ML + 2;
      codes.forEach((code, i) => {
        const bw = 22;
        pdf.setFillColor(...NAVY);
        pdf.rect(bx, y, bw, 9, "F");
        pdf.setFont("helvetica", "bold"); pdf.setFontSize(9); pdf.setTextColor(...WHITE);
        pdf.text(esc(code), bx + bw / 2, y + 6, { align: "center" });
        if (i === 0) {
          pdf.setFont("helvetica", "normal"); pdf.setFontSize(7); pdf.setTextColor(...MUTED);
          pdf.text("(Primary)", bx, y + 11.5);
        }
        bx += bw + 4;
      });
      y += 15;
      startTable();
      if (s4.ncaAlertCodes?.length) tableRow("NCA Alert Codes", s4.ncaAlertCodes.join(", "));
      else tableRow("NCA Alert Codes", "None");
      tableRow("Code Rationale", s4.note);
      endTable();
    }

    // ── Section 5 ─────────────────────────────────────────────────────────────
    const s5 = sarDoc.section5_reasonForSuspicion || {};
    const w5 = s5.whoWhatWhereWhenWhyHow || {};
    sectionHeader("5 Reason for Suspicion");
    startTable();
    tableRow("Glossary Code Prefix",        s4.primaryCode);
    tableRow("Predicate Offence",           s5.predicateOffence);
    tableRow("Criminal Property Identified",s5.criminalPropertyIdentified);
    endTable();
    // Narrative block
    if (s5.narrative) { narrativeRow(s5.narrative); gap(1); }
    // WHO/WHAT table
    if (Object.values(w5).some(Boolean)) {
      checkPage(12);
      pdf.setFillColor(...NAVY);
      pdf.rect(ML, y, TW, 7, "F");
      pdf.setFont("helvetica", "bold"); pdf.setFontSize(9); pdf.setTextColor(...WHITE);
      pdf.text("WHO / WHAT / WHERE / WHEN / WHY / HOW", ML + 3, y + 5);
      y += 7;
      startTable();
      w5Row("Who",   w5.who);
      w5Row("What",  w5.what);
      w5Row("Where", w5.where);
      w5Row("When",  w5.when);
      w5Row("Why",   w5.why);
      w5Row("How",   w5.how);
      endTable();
    }

    // ── Section 6 ─────────────────────────────────────────────────────────────
    const s6 = sarDoc.section6_suspiciousTransactions || {};
    sectionHeader("6 Suspicious Transactions");
    startTable();
    tableRow("Transactions Included", s6.transactionsIncluded ? "Yes" : "No");
    tableRow("Summary", s6.summary);
    endTable();
    if (s6.transactions?.length) {
      checkPage(8);
      pdf.setFont("helvetica", "italic"); pdf.setFontSize(8); pdf.setTextColor(...MUTED);
      pdf.text("Note: Account numbers and sort codes not included — MLRO to insert before NCA submission.", ML + 2, y);
      y += 5;
      s6.transactions.forEach(t => bullet([t.date, t.type, t.amount, t.channel, t.counterparty, t.note].filter(Boolean).join(" - ")));
    } else {
      checkPage(8);
      pdf.setFont("helvetica", "italic"); pdf.setFontSize(8); pdf.setTextColor(...MUTED);
      const noteText = s6.accountFormatNote || "Account numbers and sort codes are not included in this draft — MLRO to insert in standard UK format (sort code 012345, account number 12345678) before final submission to the NCA.";
      pdf.text(esc(noteText), ML + 2, y, { maxWidth: TW - 4 });
      y += 8;
    }
    gap(1);

    // ── Section 7 ─────────────────────────────────────────────────────────────
    const s7 = sarDoc.section7_defence || {};
    sectionHeader("7 Defence (DAML / DATF)");
    startTable();
    tableRow("DAML Requested", s7.damlRequested ? "Yes" : "No");
    tableRow("DATF Requested", s7.datfRequested ? "Yes" : "No");
    tableRow("Note",           s7.note);
    endTable();

    // ── Section 8 ─────────────────────────────────────────────────────────────
    const s8 = sarDoc.section8_furtherInformation || {};
    sectionHeader("8 Further Information");
    startTable();
    tableRow("CDD Held",             s8.cddHeld);
    tableRow("Other Reports Made",   s8.otherReportsMade);
    tableRow("Crime Reference Numbers", s8.crimeReferenceNumbers);
    tableRow("Safeguarding Steps",   s8.safeguardingSteps);
    endTable();

    // ── Section 9 ─────────────────────────────────────────────────────────────
    const s9 = sarDoc.section9_reportSummary || {};
    sectionHeader("9 Report Summary");
    if (s9.summary) { narrativeRow(s9.summary); gap(1); }
    startTable();
    if (s9.reporterConfidence) tableRow("Reporter Confidence",  s9.reporterConfidence);
    if (s9.tippingOffControls) tableRow("Tipping-Off Controls", s9.tippingOffControls);
    endTable();

    // ── MLRO Checklist ──────────────────────────────────────────────────────
    if (sarDoc.mlroChecklist?.length) {
      sectionHeader("MLRO Sign-Off Checklist");
      gap(1);
      const items = Array.isArray(sarDoc.mlroChecklist) ? sarDoc.mlroChecklist : [sarDoc.mlroChecklist];
      items.forEach(item => checkItem(typeof item === "string" ? item : item.action || item.item || ""));
      gap(1);
    }

    // ── Agent Processing Trace ───────────────────────────────────────────────
    if (sarDoc.trace?.length) {
      sectionHeader("Agent Processing Trace");
      gap(1);
      sarDoc.trace.forEach((t, i) => traceItem(i + 1, t));
      gap(1);
    }

    // ── Legal notice ─────────────────────────────────────────────────────────
    noticeBox(
      "IMPORTANT — LEGAL NOTICE: This document is an INTERNAL DRAFT SAR prepared by the automated CDD platform for MLRO review. It is subject to the tipping-off prohibition under POCA 2002 s.333A and must not be disclosed to the subject or any third party. This document must be reviewed, verified and approved by the MLRO / Nominated Officer before submission to the National Crime Agency (NCA) via SARs Online. Incomplete fields (marked UNKNOWN) must be completed from the core banking system before external submission.",
      NAVY
    );

  } else if (sarDoc?.rawText || sarRawText) {
    // Fallback — raw text
    sectionHeader("SAR CONTENT");
    narrativeRow(sarDoc?.rawText || sarRawText);
  }

  // Footer on last page
  pdf.setFont("helvetica", "italic"); pdf.setFontSize(7); pdf.setTextColor(...MUTED);
  pdf.text("POCA 2002 | Reporting Regime: Money Laundering | For NCA submission via SARs Online", ML, PH - 6);
  pdf.text(`Page ${pdf.internal.getNumberOfPages()}`, PW - MR - 10, PH - 6);

  pdf.save(filename);
}

// ─── Standalone SAR DOCX export ──────────────────────────────────────────────
async function downloadSarAsDocx(sarDoc, sarRawText, persona, filename) {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, BorderStyle, ShadingType } = await import("docx");

  const h1 = (text) => new Paragraph({ text, heading: HeadingLevel.HEADING_1, spacing: { before: 320, after: 120 } });
  const h2 = (text) => new Paragraph({ text, heading: HeadingLevel.HEADING_2, spacing: { before: 240, after: 80 } });
  const body = (text) => new Paragraph({ children: [new TextRun({ text: text || "—", size: 22 })], spacing: { after: 80 } });
  const labelVal = (label, val) => new Paragraph({
    children: [new TextRun({ text: `${label}: `, bold: true, size: 22 }), new TextRun({ text: val || "—", size: 22 })],
    spacing: { after: 60 },
  });
  const bullet = (text) => new Paragraph({ text: text || "", bullet: { level: 0 }, spacing: { after: 40 } });
  const divider = () => new Paragraph({ text: "", border: { bottom: { color: "CCCCCC", size: 6, space: 1, style: BorderStyle.SINGLE } }, spacing: { after: 160 } });

  const children = [
    new Paragraph({
      children: [new TextRun({ text: "STRICTLY CONFIDENTIAL — PROTECTED DISCLOSURE — NOT FOR DISTRIBUTION", bold: true, color: "B40000", size: 18 })],
      shading: { type: ShadingType.SOLID, color: "FFF0F0" },
      spacing: { after: 160 },
    }),
    h1("Suspicious Activity Report (SAR)"),
    labelVal("Subject", persona?.name || "—"),
    labelVal("Date", new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })),
    divider(),
  ];

  if (sarDoc?.section1_background) {
    const s1=sarDoc.section1_background||{}, s2=sarDoc.section2_mainParty||{};
    const s3=sarDoc.section3_associatedParties||[], s4=sarDoc.section4_glossaryCodes||{};
    const s5=sarDoc.section5_reasonForSuspicion||{}, s6=sarDoc.section6_suspiciousTransactions||{};
    const s7=sarDoc.section7_defence||{}, s8=sarDoc.section8_furtherInformation||{};
    const s9=sarDoc.section9_reportSummary||{}, w5=s5.whoWhatWhereWhenWhyHow||{};
    if (sarDoc.sarReference)    children.push(labelVal("SAR Reference",    sarDoc.sarReference));
    if (sarDoc.reportingRegime) children.push(labelVal("Reporting regime", sarDoc.reportingRegime));
    if (sarDoc.thresholdTest)   children.push(body(sarDoc.thresholdTest));
    children.push(h2("1. Background & Reporting Details"));
    if (s1.reportingInstitution)  children.push(labelVal("Institution",     s1.reportingInstitution));
    if (s1.reporterType)          children.push(labelVal("Reporter",        s1.reporterType));
    if (s1.reportSubmittedUnder)  children.push(labelVal("Submitted under", s1.reportSubmittedUnder));
    if (s1.priorSARReference)     children.push(labelVal("Prior SAR ref",   s1.priorSARReference));
    children.push(labelVal("DAML requested", s1.damlRequested ? "Yes" : "No"));
    if (s1.relatedDisclosures)    children.push(body(s1.relatedDisclosures));
    if (s1.damlRationale)         children.push(body(s1.damlRationale));
    children.push(h2("2. Main Party (Subject)"));
    if (s2.fullName)                    children.push(labelVal("Full name",        s2.fullName));
    if (s2.dateOfBirth)                 children.push(labelVal("Date of birth",    s2.dateOfBirth));
    if (s2.nationality)                 children.push(labelVal("Nationality",      s2.nationality));
    if (s2.residentialAddress)          children.push(labelVal("Address",          typeof s2.residentialAddress === "object" ? Object.values(s2.residentialAddress).filter(Boolean).join(", ") : s2.residentialAddress));
    if (s2.nationalInsuranceNumber)     children.push(labelVal("NI number",        s2.nationalInsuranceNumber));
    if (s2.occupation)                  children.push(labelVal("Occupation",       s2.occupation));
    if (s2.employer)                    children.push(labelVal("Employer",         s2.employer));
    if (s2.customerId)                  children.push(labelVal("Customer ID",      s2.customerId));
    if (s2.accountDetails)              children.push(labelVal("Account",          s2.accountDetails));
    if (s2.currentRiskRating)           children.push(labelVal("Risk rating",      s2.currentRiskRating));
    if (s2.declaredIncome)              children.push(labelVal("Declared income",  s2.declaredIncome));
    if (s2.sourceOfWealth)              children.push(labelVal("Source of wealth", s2.sourceOfWealth));
    if (s2.relationshipToInstitution)   children.push(body(s2.relationshipToInstitution));
    if (s3.length) { children.push(h2("3. Associated Parties")); s3.forEach(p => children.push(bullet(`${p.role}: ${p.detail}`))); }
    if (s4.primaryCode) {
      children.push(h2("4. Glossary / Activity Codes"));
      children.push(labelVal("Primary code", s4.primaryCode));
      if (s4.additionalCodes?.length) children.push(labelVal("Additional codes", s4.additionalCodes.join(", ")));
      if (s4.note) children.push(body(s4.note));
    }
    children.push(h2("5. Reason for Suspicion"));
    if (s5.predicateOffence)            children.push(labelVal("Predicate offence",   s5.predicateOffence));
    if (s5.criminalPropertyIdentified)  children.push(labelVal("Criminal property",   s5.criminalPropertyIdentified));
    if (s5.narrative)                   children.push(body(s5.narrative));
    s5.adverseMediaFindings?.forEach(h => children.push(bullet(`${h.source} (${h.date}): ${h.headline}`)));
    if (w5.who)   children.push(labelVal("Who",   w5.who));
    if (w5.what)  children.push(labelVal("What",  w5.what));
    if (w5.where) children.push(labelVal("Where", w5.where));
    if (w5.when)  children.push(labelVal("When",  w5.when));
    if (w5.why)   children.push(labelVal("Why",   w5.why));
    if (w5.how)   children.push(labelVal("How",   w5.how));
    children.push(h2("6. Suspicious Transactions"));
    children.push(labelVal("Transactions included", s6.transactionsIncluded ? "Yes" : "No"));
    if (s6.incomeInflowGap)       children.push(labelVal("Income/inflow gap",  s6.incomeInflowGap));
    if (s6.cashDepositPercentage) children.push(labelVal("Cash deposits",      s6.cashDepositPercentage));
    if (s6.internationalExposure) children.push(labelVal("International",      s6.internationalExposure));
    if (s6.summary)               children.push(body(s6.summary));
    s6.transactions?.forEach(t => children.push(bullet([t.date, t.type, t.amount, t.channel, t.counterparty, t.note].filter(Boolean).join(" - "))));
    if (s6.counterparties?.length) s6.counterparties.forEach(cp => children.push(bullet(`${cp.name} (${cp.jurisdiction}) — ${cp.exposure}${cp.riskFlag ? " · " + cp.riskFlag : ""}`)));
    children.push(h2("7. Defence (DAML / DATF)"));
    children.push(labelVal("DAML requested", s7.damlRequested ? "Yes" : "No"));
    children.push(labelVal("DATF requested", s7.datfRequested ? "Yes" : "No"));
    if (s7.note) children.push(body(s7.note));
    if (s8.cddHeld || s8.safeguardingSteps) {
      children.push(h2("8. Further Information"));
      if (s8.otherReportsMade)       children.push(labelVal("Other reports",      s8.otherReportsMade));
      if (s8.crimeReferenceNumbers)  children.push(labelVal("Crime ref numbers",  s8.crimeReferenceNumbers));
      if (s8.cddHeld)                children.push(body(`CDD held: ${s8.cddHeld}`));
      if (s8.safeguardingSteps)      children.push(body(`Safeguarding: ${s8.safeguardingSteps}`));
    }
    children.push(h2("9. Report Summary"));
    if (s9.summary)            children.push(body(s9.summary));
    if (s9.reporterConfidence) children.push(body(`Reporter confidence: ${s9.reporterConfidence}`));
    if (s9.tippingOffControls) children.push(body(`Tipping-off controls: ${s9.tippingOffControls}`));
    if (sarDoc.mlroChecklist?.length) {
      children.push(h2("MLRO Sign-off Checklist"));
      const items = Array.isArray(sarDoc.mlroChecklist) ? sarDoc.mlroChecklist : [sarDoc.mlroChecklist];
      items.forEach(item => children.push(bullet(typeof item === "string" ? item : item.action || item.item || "")));
    }
  } else if (sarDoc?.sarDraft) {
    const draft = sarDoc.sarDraft;
    children.push(h1(`SAR — ${(sarDoc.sarDetermination || "").replace(/_/g, " ")}`));
    const gs = (suffix) => Object.entries(draft).find(([k]) => k.includes(suffix))?.[1] || {};
    const s5 = gs("reasonForSuspicion"), s6 = gs("transactionDetails");
    if (s5.suspicionNarrative) { children.push(h2("5. Reason for Suspicion")); children.push(body(s5.suspicionNarrative)); }
    if (s6.totalSuspiciousValue) { children.push(h2("6. Transactions")); children.push(labelVal("Total value", s6.totalSuspiciousValue)); }
  } else if (sarDoc?.rawText || sarRawText) {
    children.push(body(sarDoc?.rawText || sarRawText));
  }

  const doc = new Document({
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    sections: [{ properties: {}, children }],
  });
  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// Build a plain-text representation of the report for client-side download
const AGENT_LABELS = {
  KYCProfileAgent:       "KYC Profile",
  TransactionAgent:      "Transactions",
  PEPAgent:              "PEP / RCA",
  SanctionsAgent:        "Sanctions",
  AdverseMediaAgent:     "Adverse Media",
  CompaniesHouseAgent:   "Companies House",
  ExternalSignalsAgent:  "External Signals",
  VulnerabilityAgent:    "Vulnerability",
  RiskScoringAgent:      "Risk Scoring",
  PreCallAgent:          "Pre-Call",
  PostCallAgent:         "Post-Call",
};

// ─── Agent workflow data sources ─────────────────────────────────────────────
const STAGE_DATA_SOURCES = {
  tier1: [
    { name: "Internal KYC Vault",    type: "DATABASE", desc: "Customer identity, address history, occupation, declared income and wealth declarations" },
    { name: "Core Banking System",   type: "DATABASE", desc: "12-month transaction history — credits, debits, counterparties, channels, geo-corridors" },
    { name: "Dow Jones RiskCenter",  type: "API",      desc: "PEP registry — Tier 1–4 classifications, RCA links, foreign officials" },
    { name: "ComplyAdvantage",       type: "API",      desc: "PEP / sanctions cross-check, adverse media and enforcement actions" },
    { name: "OFSI / OFAC / UN / EU", type: "API",      desc: "Consolidated sanctions lists — financial sanctions, asset freezes, arms embargoes" },
    { name: "Dow Jones Factiva",     type: "DOCUMENT", desc: "News corpus — financial crime, fraud, regulatory, adverse media articles" },
    { name: "LexisNexis",            type: "API",      desc: "Legal and news database — court records, enforcement actions, press coverage" },
    { name: "UK Companies House",    type: "API",      desc: "Director / officer records, filings, incorporation dates, charges" },
    { name: "Electoral Roll",        type: "API",      desc: "Address verification — registered residential address matching" },
    { name: "Land Registry",         type: "API",      desc: "Property ownership records — UK residential and commercial title" },
    { name: "ICIJ Offshore Leaks",   type: "DATABASE", desc: "Panama Papers, Pandora Papers, FinCEN Files — offshore entity cross-reference" },
  ],
  tier2a: [
    { name: "Vulnerability Policy",  type: "DOCUMENT", desc: "Firm vulnerability framework — indicators, scoring thresholds, gating rules" },
    { name: "Tier 1 Outputs",        type: "SYSTEM",   desc: "All Tier 1 agent structured outputs — KYC, transactions, screening results" },
    { name: "Risk Scoring Policy",   type: "DOCUMENT", desc: "Firm AML/CDD risk policy — trigger rules, rating bands, delta thresholds" },
    { name: "Customer Risk Profile", type: "DATABASE", desc: "Historical risk ratings, prior review outcomes, rating trajectory" },
  ],
  tier2b: [
    { name: "Pre-Call Policy",       type: "DOCUMENT", desc: "Call gating rules — POCA tipping-off checks, vulnerability gate, question scoping" },
    { name: "Risk + Vuln Outputs",   type: "SYSTEM",   desc: "Risk scoring and vulnerability agent outputs — disposition indicators, open questions" },
    { name: "Tier 1 Outputs",        type: "SYSTEM",   desc: "Screening and KYC outputs — evidence gaps requiring customer verification" },
  ],
  call: [
    { name: "ElevenLabs Voice API",  type: "API",      desc: "Conversational AI voice agent — real-time customer call with scoped CDD questions" },
    { name: "Pre-Call Output",       type: "SYSTEM",   desc: "Scoped question set, call rationale, tipping-off clearance from pre-call agent" },
    { name: "Call Transcript",       type: "SYSTEM",   desc: "Full turn-by-turn voice transcript — customer responses to CDD questions" },
    { name: "Full Case Aggregate",   type: "SYSTEM",   desc: "All prior agent outputs — Tier 1 data, risk scoring, vulnerability, pre-call findings" },
  ],
  report: [
    { name: "Full Case Aggregate",   type: "SYSTEM",   desc: "All agent outputs — Tier 1 screening, risk scoring, call transcript, post-call disposition" },
    { name: "CDD Report Template",   type: "DOCUMENT", desc: "Firm CDD report schema — sections, evidence citations, narrative structure" },
    { name: "PF Report Writer Agent",type: "API",      desc: "Purple Fabric AI — structured case file generation with evidence index and citations" },
  ],
  sar: [
    { name: "Post-Call Output",      type: "SYSTEM",   desc: "Final disposition, suspicion narrative, predicate offence, glossary codes" },
    { name: "Full Case Aggregate",   type: "SYSTEM",   desc: "All Tier 1 + Tier 2 outputs consolidated into SAR evidence package" },
    { name: "NCA SAR Schema",        type: "DOCUMENT", desc: "NCA SARs Online 9-section format — Sections 1–9, MLRO checklist, POCA 2002 compliance" },
    { name: "PF SAR Writer Agent",   type: "API",      desc: "Purple Fabric AI — structured SAR draft generation for MLRO review" },
  ],
};

const TYPE_COLOR = { DATABASE: "#6366F1", API: "#0EA5E9", DOCUMENT: "#10B981", SYSTEM: "#8B5CF6" };

// ─── Live agent row — needs its own component for the elapsed timer hook ──────
function AgentRowLive({ def, runState, si, ai, activeStage, stageKey, onOpen, isVoice, persona, cs, selectedId, onVoiceComplete, onSkipVoice, mockVoiceActive, onSkipToMock }) {
  const status     = runState?.status || "idle";
  const sev        = runState?.output?.severity || "info";
  const liveEvents = runState?.liveEvents || [];
  const lastEvent  = liveEvents[liveEvents.length - 1];

  // Timer based on when agent actually started — not when this component mounted
  const startedAt = runState?.startedAt || null;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (status !== "running" || !startedAt) return;
    const t = setInterval(() => setTick(n => n + 1), 1000);
    return () => clearInterval(t);
  }, [status, startedAt]);
  const elapsed = startedAt && status === "running"
    ? Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000)
    : (runState?.output?.elapsedMs ? Math.round(runState.output.elapsedMs / 1000) : 0);

  const pfLabel = lastEvent
    ? lastEvent.type === "invoked" ? "Invoked · waiting for model…"
    : lastEvent.type === "step" ? `${lastEvent.tool_name || "Agent"} · ${lastEvent.status || "running"}…`
    : "Connecting…"
    : "Connecting to Purple Fabric…";

  const isActive = activeStage === stageKey;

  return (
    <div className={`aw-agent-row ${status}${status === "complete" ? ` sev-${sev}` : ""}${isActive ? " stage-active" : ""}`}>

      {/* Left half: agent card */}
      <div className={`aw-agent-card${status === "complete" ? " clickable" : ""}${status === "running" ? " aw-running-glow" : ""}`}
        onClick={() => status === "complete" && onOpen(def.key)}>

        <div className="aw-agent-card-top">
          <div className="aw-agent-num">{si + 1}.{ai + 1}</div>
          <div className="aw-agent-icon">{isVoice ? <VoiceCallIcon /> : <AgentBotIcon />}</div>
          <div className="aw-agent-name">{def.name}</div>
          <div className={`aw-agent-status-dot ${status}`} />
          {status === "complete" && <span className="aw-done-chip">Done</span>}
          {status === "running"  && (
            <span className="aw-running-chip">
              <span className="aw-chip-dot" />
              {fmtTime(elapsed)}
            </span>
          )}
          {status === "skipped" && <span className="aw-skipped-chip">Skipped</span>}
        </div>

        <div className="aw-agent-source">{def.source}</div>

        {/* Full live feed when running */}
        {status === "running" && !isVoice && (
          <div className="aw-live-feed">
            <div className="aw-live-feed-label">
              <span className="aw-live-dot" />
              <span className="aw-live-text">{pfLabel}</span>
              {elapsed > 90 && <span className="aw-timeout-warn">⚠ Slow</span>}
            </div>
            {liveEvents.length > 0 && (
              <div className="aw-live-event-list">
                {liveEvents.map((ev, i) => (
                  <div key={i} className={`aw-live-event-row${ev.status === "Success" ? " success" : ""}`}>
                    <span className="aw-live-event-dot" />
                    <span className="aw-live-event-text">
                      {ev.type === "invoked" ? `Invoked · ${ev.trace_id?.slice(0, 8)}…`
                        : ev.type === "step" ? `${ev.tool_name} · ${ev.status}`
                        : ev.type}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="aw-skeleton-line" />
          </div>
        )}

        {/* Summary when complete */}
        {status === "complete" && runState.output?.headline && (
          <div className={`aw-agent-headline sev-${sev}`}>{runState.output.headline}</div>
        )}
        {status === "complete" && runState.output?.summary && (
          <div className="aw-agent-summary">{runState.output.summary.slice(0, 120)}{runState.output.summary.length > 120 ? "…" : ""}</div>
        )}
        {status === "complete" && <div className="aw-click-hint">Click for details →</div>}
      </div>

      {/* Connector */}
      <div className="aw-connector">
        <div className="aw-connector-line" />
        <div className={`aw-connector-arrow${status === "running" ? " running" : ""}`}>›</div>
      </div>

      {/* Right half: output panel */}
      <div className={`aw-output-panel ${status}`}>
        <div className="aw-output-label">
          <span className="aw-output-num">{si + 1}.{ai + 2}</span>
          Output
        </div>

        {status === "idle" && <div className="aw-output-empty">Awaiting agent run</div>}
        {status === "skipped" && <div className="aw-output-empty">Not invoked for this case</div>}
        {status === "running" && (
          <div className="aw-output-running">
            <div className="aw-skeleton-line" />
            <div className="aw-skeleton-line short" />
            <div className="aw-skeleton-line" />
          </div>
        )}

        {/* Voice panels inline */}
        {isVoice && status !== "complete" && status !== "skipped" && (
          <div className="aw-voice-inline">
            {cs.phase === "voice" && cs.voicePreCall && !mockVoiceActive && (
              <VoicePanel persona={persona} preCall={cs.voicePreCall}
                onComplete={(t) => onVoiceComplete(selectedId, t)}
                onSkipToMock={() => onSkipToMock()}
                onSkipVoice={() => onSkipVoice(selectedId)} />
            )}
            {cs.phase === "voice" && mockVoiceActive && (
              <MockVoicePanel persona={persona} preCall={cs.voicePreCall}
                transcript={MOCK_VOICE_TRANSCRIPT}
                onComplete={() => onVoiceComplete(selectedId, MOCK_VOICE_TRANSCRIPT)} />
            )}
            {(cs.phase === "voice-skip" || (["calling","reporting","done"].includes(cs.phase) && cs.voicePreCall && !cs.voicePreCall.shouldCall)) && (
              <VoiceSuppressed rationale={cs.voicePreCall?.rationale} />
            )}
          </div>
        )}

        {status === "complete" && runState.output && (() => {
          const out = runState.output;
          const structured = out.structured || out._raw?.structured || {};
          const fields = [];
          if (out.headline)                    fields.push(["Finding",    out.headline]);
          if (structured.overallStatus)        fields.push(["Status",     structured.overallStatus]);
          if (structured.currentRating)        fields.push(["Rating",     structured.currentRating]);
          if (structured.proposedRating)       fields.push(["Proposed",   structured.proposedRating]);
          if (structured.disposition)          fields.push(["Disposition",structured.disposition]);
          if (structured.isVulnerable != null) fields.push(["Vulnerable", structured.isVulnerable ? "Yes" : "No"]);
          if (structured.shouldCall != null)   fields.push(["Call?",      structured.shouldCall ? "Yes — recommended" : "No — suppressed"]);
          if (structured.totalInflows || structured.inflows12m) fields.push(["Inflows", `£${((structured.totalInflows || structured.inflows12m || 0) / 1000).toFixed(0)}k`]);
          if (structured.voiceEvidenceUsed != null) fields.push(["Voice used", structured.voiceEvidenceUsed ? "Yes" : "No"]);
          if (out.elapsedMs)                   fields.push(["Time",       fmt(out.elapsedMs)]);
          return (
            <div className="aw-output-fields">
              {fields.slice(0, 5).map(([k, v]) => (
                <div key={k} className="aw-output-field">
                  <span className="aw-output-field-key">{k}</span>
                  <span className="aw-output-field-val">{String(v)}</span>
                </div>
              ))}
            </div>
          );
        })()}
      </div>
    </div>
  );
}

// ─── Three-pane agent workflow view ──────────────────────────────────────────
function AgentWorkflow({ cs, persona, onOpen, onVoiceComplete, onSkipVoice, mockVoiceActive, onSkipToMock, onInvokeSAR, onSkipSAR, runSarManually, selectedId }) {
  const scrollRef = useRef(null);
  const [activeStage, setActiveStage] = useState("tier1");

  const STAGES = [
    { key: "tier1",  label: "Data Collection",       sub: "Parallel · 7 agents",           agents: TIER1 },
    { key: "tier2a", label: "Risk + Vulnerability",   sub: "Parallel · 2 agents",           agents: TIER2A },
    { key: "tier2b", label: "Pre-Call Gating",        sub: "Sequential",                    agents: TIER2B },
    { key: "call",   label: "Voice Call",             sub: "Customer contact",              agents: TIER_CALL },
    { key: "report", label: "Report Writer",          sub: "Case file generation",          agents: TIER_REPORT },
    { key: "sar",    label: "SAR Writer",             sub: "Suspicion disclosure",          agents: TIER_SAR },
  ];

  // Scroll spy — IntersectionObserver on each section
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const sections = container.querySelectorAll("[data-stage]");
    const obs = new IntersectionObserver(
      (entries) => {
        // Pick the entry whose top is closest to the top of the scroll container
        const visible = entries.filter(e => e.isIntersecting);
        if (visible.length === 0) return;
        const topmost = visible.reduce((best, e) =>
          e.boundingClientRect.top < best.boundingClientRect.top ? e : best
        );
        setActiveStage(topmost.target.dataset.stage);
      },
      { root: container, threshold: 0, rootMargin: "0px 0px -60% 0px" }
    );
    sections.forEach(s => obs.observe(s));
    return () => obs.disconnect();
  }, []);

  function scrollToStage(key) {
    const el = scrollRef.current?.querySelector(`[data-stage="${key}"]`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // Stage completion status
  function stageStatus(agents) {
    const statuses = agents.map(a => cs.agents[a.key]?.status || "idle");
    if (statuses.every(s => s === "complete" || s === "skipped")) return "complete";
    if (statuses.some(s => s === "running")) return "running";
    return "idle";
  }

  const sarStatus = cs.agents?.sar?.status;
  const canSAR    = cs.phase === "sar-gate" || (cs.phase === "done" && sarStatus !== "running");

  return (
    <div className="aw-root">

      {/* ── Left pane: stage nav ── */}
      <div className="aw-left">
        <div className="aw-left-label">Workflow stages</div>
        {STAGES.map((stage, i) => {
          const st = stageStatus(stage.agents);
          return (
            <button
              key={stage.key}
              className={`aw-stage-btn${activeStage === stage.key ? " active" : ""}`}
              onClick={() => scrollToStage(stage.key)}
            >
              <div className={`aw-stage-num ${st}`}>{i + 1}</div>
              <div>
                <div className="aw-stage-name">{stage.label}</div>
                <div className={`aw-stage-sub ${st}`}>
                  {st === "complete" ? "Complete" : st === "running" ? "Running…" : stage.sub}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* ── Centre pane: agent rows ── */}
      <div className="aw-centre" ref={scrollRef}>

        {STAGES.map((stage, si) => (
          <div key={stage.key} data-stage={stage.key} className={`aw-stage-block${activeStage === stage.key ? " active" : ""}`}>
            {/* Stage header */}
            <div className="aw-stage-header">
              <div className={`aw-stage-header-num ${stageStatus(stage.agents)}`}>{si + 1}</div>
              <div className="aw-stage-header-title">{stage.label}</div>
              {stageStatus(stage.agents) === "complete" && <span className="aw-complete-badge">Complete</span>}
              {stageStatus(stage.agents) === "running"  && <span className="aw-running-badge">Running…</span>}
              {/* SAR controls */}
              {stage.key === "sar" && canSAR && (
                <div className="aw-sar-controls">
                  <button className="btn primary" style={{ padding: "4px 12px", fontSize: 12 }}
                    disabled={sarStatus === "running"}
                    onClick={() => cs.phase === "sar-gate" ? onInvokeSAR(selectedId) : runSarManually(selectedId)}>
                    {sarStatus === "complete" ? "Re-run SAR" : "Run SAR Writer"}
                  </button>
                  {cs.phase === "sar-gate" && (
                    <button className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}
                      onClick={() => onSkipSAR(selectedId)}>Skip</button>
                  )}
                </div>
              )}
            </div>

            {/* Agent rows — each in its own component for per-agent elapsed timer */}
            {stage.agents.map((def, ai) => (
              <AgentRowLive
                key={def.key}
                def={def}
                runState={cs.agents[def.key] || { status: "idle" }}
                si={si}
                ai={ai}
                activeStage={activeStage}
                stageKey={stage.key}
                onOpen={onOpen}
                isVoice={def.key === "voice_call"}
                persona={persona}
                cs={cs}
                selectedId={selectedId}
                onVoiceComplete={onVoiceComplete}
                onSkipVoice={onSkipVoice}
                mockVoiceActive={mockVoiceActive}
                onSkipToMock={onSkipToMock}
              />
            ))}

            {/* Connector to next stage */}
            {si < STAGES.length - 1 && (
              <div className="aw-stage-connector">
                <div className="aw-stage-connector-line" />
                <div className="aw-stage-connector-dot" />
              </div>
            )}
          </div>
        ))}
        <div className="aw-centre-pad-bottom" />
      </div>

      {/* ── Right pane: data sources ── */}
      <div className="aw-right">
        <div className="aw-right-label">Data Sources</div>
        <div className="aw-right-sub">Inputs used by each stage</div>
        {STAGES.map((stage, si) => {
          const sources = STAGE_DATA_SOURCES[stage.key] || [];
          const isActive = activeStage === stage.key;
          return (
            <div key={stage.key} className={`aw-ds-stage${isActive ? " active" : ""}`}>
              <div className="aw-ds-stage-header" onClick={() => scrollToStage(stage.key)}>
                <div className={`aw-ds-stage-num ${stageStatus(stage.agents)}`}>{si + 1}</div>
                <span className="aw-ds-stage-name">{stage.label}</span>
                {stageStatus(stage.agents) === "complete" && (
                  <span className="aw-ds-done">✓</span>
                )}
              </div>
              {isActive && sources.map(src => (
                <div key={src.name} className="aw-ds-item">
                  <div className="aw-ds-item-header">
                    <span className="aw-ds-name">{src.name}</span>
                    <span className="aw-ds-type" style={{ background: TYPE_COLOR[src.type] + "22", color: TYPE_COLOR[src.type] }}>{src.type}</span>
                  </div>
                  <div className="aw-ds-desc">{src.desc}</div>
                </div>
              ))}
            </div>
          );
        })}
      </div>

    </div>
  );
}

// ─── Settings — adjustable agent timeouts for real (non-harness) cases ────────
function SettingsPage() {
  const [settings, setSettings] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    fetch("/api/settings")
      .then(r => r.json())
      .then(s => { setSettings(s); setDraft(s); })
      .catch(() => setError("Could not load settings from server"));
  }, []);

  const FIELDS = [
    { key: "tier1TimeoutMs",  label: "Tier 1 agents", sub: "KYC, Transactions, PEP, Sanctions, Adverse Media, Companies House, External Signals", min: 5, max: 600 },
    { key: "tier2TimeoutMs",  label: "Tier 2 agents", sub: "Vulnerability, Risk Scoring, Pre-Call, Post-Call", min: 5, max: 600 },
    { key: "reportTimeoutMs", label: "Report Writer", sub: "Final case file generation", min: 5, max: 600 },
    { key: "sarTimeoutMs",    label: "SAR Writer", sub: "Suspicious Activity Report generation", min: 5, max: 600 },
  ];

  function setField(key, seconds) {
    setDraft(d => ({ ...d, [key]: Math.round(Number(seconds) * 1000) }));
    setSavedAt(null);
  }

  async function save() {
    setSaving(true); setError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!res.ok) { const e = await res.json(); throw new Error(e.error || "Save failed"); }
      const updated = await res.json();
      setSettings(updated); setDraft(updated);
      setSavedAt(new Date().toLocaleTimeString());
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function resetDefaults() {
    setSaving(true); setError(null);
    try {
      const res = await fetch("/api/settings/reset", { method: "POST" });
      const updated = await res.json();
      setSettings(updated); setDraft(updated);
      setSavedAt(new Date().toLocaleTimeString());
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  const dirty = settings && draft && FIELDS.some(f => settings[f.key] !== draft[f.key]);

  return (
    <div className="home-inner" style={{ paddingTop: 28, maxWidth: 720 }}>
      <div style={{ marginBottom: 24 }}>
        <div style={{ fontSize: 18, fontWeight: 700, color: "var(--pf-ink-900)", marginBottom: 4 }}>Settings</div>
        <div style={{ fontSize: 13, color: "var(--pf-ink-400)" }}>
          Agent timeouts for real CDD case reviews. These do not apply to the Load Testing
          Harness, which has no individual agent timeout — only the per-cycle max time you set there.
        </div>
      </div>

      {error && (
        <div style={{ background: "rgba(220,38,38,0.08)", border: "1px solid rgba(220,38,38,0.3)", borderRadius: "var(--pf-r-md)", padding: "10px 14px", marginBottom: 16, color: "#B91C1C", fontSize: 13 }}>
          {error}
        </div>
      )}

      {!draft ? (
        <div className="ht-empty">Loading settings…</div>
      ) : (
        <div className="ht-summary-box" style={{ padding: 24 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            {FIELDS.map(f => (
              <div key={f.key} className="ht-field">
                <label className="ht-label">{f.label}</label>
                <div className="ht-field-sub">{f.sub}</div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 6 }}>
                  <input
                    type="number"
                    className="ht-input"
                    style={{ width: 120 }}
                    min={f.min}
                    max={f.max}
                    value={Math.round((draft[f.key] ?? 0) / 1000)}
                    onChange={e => setField(f.key, e.target.value)}
                  />
                  <span style={{ fontSize: 13, color: "var(--pf-ink-400)" }}>seconds</span>
                  {settings && settings[f.key] !== draft[f.key] && (
                    <span style={{ fontSize: 11, color: "var(--pf-purple-600)", fontWeight: 600 }}>● unsaved</span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 24, paddingTop: 20, borderTop: "1px solid var(--pf-divider)" }}>
            <button className="btn primary" onClick={save} disabled={saving || !dirty}>
              {saving ? "Saving…" : "Save changes"}
            </button>
            <button className="btn ghost" onClick={resetDefaults} disabled={saving}>
              Reset to defaults
            </button>
            {savedAt && !dirty && <span style={{ fontSize: 12, color: "var(--pf-status-ok)" }}>✓ Saved {savedAt}</span>}
          </div>
        </div>
      )}

      <div className="ht-info-box" style={{ marginTop: 20 }}>
        <div className="ht-info-title">How this works</div>
        <div className="ht-info-body">
          Each value is the maximum time the server will wait for a Purple Fabric agent to
          complete before marking it as failed. Regular case reviews retry up to 3 times with a
          5-minute wait between attempts if an agent times out. Settings apply server-wide and
          take effect immediately for any case started after saving — cases already in progress
          keep the timeout that was active when they started.
        </div>
      </div>
    </div>
  );
}

// ─── Live View — unified view of all running cases (regular + harness) ────────
function LiveView({ caseStates, harnessProps, onSelectCase }) {
  const { running: harnessRunning, liveCases: harnessLiveCases = {}, currentCycle, totalCycles } = harnessProps;

  const runningCases = PERSONAS.filter(p => {
    const phase = caseStates[p.id]?.phase;
    return phase && phase !== "idle" && phase !== "done" && phase !== "stopped";
  });

  const totalActive = runningCases.length + Object.keys(harnessLiveCases).length;

  return (
    <div className="home-inner" style={{ paddingTop: 28 }}>
      <div style={{ marginBottom: 20 }}>
        <div style={{ fontSize: 18, fontWeight: 700, color: "var(--pf-ink-900)", marginBottom: 4 }}>Live</div>
        <div style={{ fontSize: 13, color: "var(--pf-ink-400)" }}>
          {totalActive > 0 ? `${totalActive} active case${totalActive !== 1 ? "s" : ""} running` : "No cases currently running"}
        </div>
      </div>

      {/* Regular CDD cases */}
      {runningCases.length > 0 && (
        <div className="ht-live-section">
          <div className="ht-section-title">Regular CDD cases</div>
          <div className="cases-list-card">
            <table className="cases-table">
              <thead><tr>
                <th>Customer</th><th>Risk</th><th>Phase</th><th>Agents done</th>
              </tr></thead>
              <tbody>
                {runningCases.map(p => {
                  const cs = caseStates[p.id] || {};
                  const agentStates = cs.agents || {};
                  const allKeys = [...TIER1,...TIER2A,...TIER2B,...TIER_CALL,...TIER_REPORT].map(a=>a.key);
                  const done = allKeys.filter(k=>agentStates[k]?.status==="complete"||agentStates[k]?.status==="skipped").length;
                  const phase = cs.phase === "tier1" ? "Data collection"
                    : cs.phase === "tier2" ? "Risk analysis"
                    : cs.phase === "voice" ? "Awaiting call"
                    : cs.phase === "calling" ? "Post-call"
                    : cs.phase === "reporting" ? "Report writing"
                    : cs.phase === "sar" ? "SAR writing"
                    : cs.phase;
                  return (
                    <tr key={p.id} className="cases-row" onClick={() => onSelectCase(p.id)}>
                      <td>
                        <div className="cases-row-customer">
                          <div className="cases-avatar avatar-running">{p.displayInitials}</div>
                          <div><div className="cases-name">{p.name}</div><div className="cases-id">{p.id}</div></div>
                        </div>
                      </td>
                      <td><span className={`cases-risk-badge risk-${(p.riskRating||"").toLowerCase()}`}>{p.riskRating}</span></td>
                      <td><span className="cases-phase running"><span className="cases-phase-dot"/>{phase}</span></td>
                      <td>
                        <div className="cases-progress-running" style={{minWidth:160}}>
                          <div className="cases-progress-top">
                            <span className="cases-phase running" style={{fontSize:11}}></span>
                            <span className="cases-progress-count">{done}/{allKeys.length}</span>
                          </div>
                          <div className="cases-progress-bar-track"><div className="cases-progress-bar-fill" style={{width:allKeys.length?`${Math.round(done/allKeys.length*100)}%`:"0%"}}/></div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Harness cases */}
      {harnessRunning && Object.keys(harnessLiveCases).length > 0 && (
        <div className="ht-live-section">
          <div className="ht-section-title" style={{ display:"flex", alignItems:"center", gap:8 }}>
            Load Test cases
            <span style={{fontSize:11,color:"var(--pf-ink-400)"}}>Cycle {currentCycle} of {totalCycles}</span>
          </div>
          <div className="ht-live-case-grid">
            {Object.entries(harnessLiveCases).map(([personaId, c]) => {
              const persona = PERSONAS.find(p=>p.id===personaId);
              const agents = c.agents||{};
              const done = Object.values(agents).filter(a=>a.status!=="running").length;
              const pct = Math.round((done/10)*100);
              return (
                <div key={personaId} className={`ht-live-case ht-case-${c.status}`}>
                  <div className="ht-live-case-head">
                    <div className="cases-avatar" style={{width:24,height:24,fontSize:9,flexShrink:0}}>{persona?.displayInitials}</div>
                    <div className="ht-live-case-name">{persona?.name}</div>
                    <span className="ht-live-status">{c.status}</span>
                  </div>
                  <div className="ht-live-prog-bar-track"><div className="ht-live-prog-bar-fill" style={{width:`${pct}%`}}/></div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {totalActive === 0 && (
        <div className="ht-empty">
          No cases are currently running. Go to <strong>Cases</strong> to trigger reviews or <strong>Load Testing</strong> to start a test.
        </div>
      )}
    </div>
  );
}

function CaseFile({ persona, agg, humanDecision, onHumanDecision }) {
  const postCallRaw = agg.agents?.post_call;
  // Only treat post_call as active if it actually ran (not skipped)
  const postCallActive = postCallRaw?.status !== "skipped" && !!postCallRaw;
  const postCall = postCallActive ? (postCallRaw?.structured || postCallRaw) : null;
  const callWasConducted = postCallActive && (postCall?.voiceEvidenceUsed === true || agg.callWasConducted === true);

  // Fall back to report writer disposition if post_call was skipped/errored
  const reportRaw = agg.agents?.report;
  const agentSuggested = postCall?.disposition
    || reportRaw?.structured?.reportDoc?.disposition
    || reportRaw?.structured?.disposition
    || null;
  const riskOut = agg.agents?.risk_scoring?.structured || {};
  const caseId = agg.envelope?.caseId || persona.id;

  // Human decision lifted to parent via humanDecision prop
  const selected     = humanDecision?.selected || null;
  const notes        = humanDecision?.notes || "";
  const confirmed    = humanDecision?.confirmed || false;
  const confirmedAt  = humanDecision?.confirmedAt || null;
  const setSelected  = (v)  => onHumanDecision({ ...humanDecision, selected: v });
  const setNotes     = (v)  => onHumanDecision({ ...humanDecision, notes: v });
  function confirm() {
    onHumanDecision({ ...humanDecision, confirmed: true, confirmedAt: new Date().toLocaleString() });
  }

  const [downloading, setDownloading] = useState(null);
  const [downloadingSar, setDownloadingSar] = useState(null);
  const [sarExpanded, setSarExpanded] = useState(false);
  const caseFileRef = useRef(null);

  const chosenOption = DISPOSITION_OPTIONS.find(d => d.key === selected) || null;

  const reportOut = agg.agents?.report?.structured || null;
  const reportDoc = reportOut?.reportDoc || null;
  const reportFiles = reportOut?.files || [];
  const reportTraceId = reportOut?.traceId || "";

  const sarOut = agg.agents?.sar?.structured || null;
  const sarDoc = sarOut?.sarDoc || null;
  const sarRawText = sarOut?.rawText || null;

  async function handleDownloadPdf() {
    setDownloading("pdf");
    try {
      await downloadAsPdf(
        { persona, agg, chosenOption, notes, confirmedAt, confirmed, reportDoc },
        `CDD_Report_${caseId}.pdf`
      );
    } finally {
      setDownloading(null);
    }
  }

  async function handleDownloadDocx() {
    setDownloading("docx");
    try {
      await downloadAsDocx({
        persona, agg, chosenOption, notes, confirmedAt, confirmed, reportDoc,
      }, `CDD_Report_${caseId}.docx`);
    } finally {
      setDownloading(null);
    }
  }

  async function handleDownloadSarPdf() {
    setDownloadingSar("pdf");
    try {
      await downloadSarAsPdf(sarDoc, sarRawText, persona, `SAR_${caseId}.pdf`);
    } finally {
      setDownloadingSar(null);
    }
  }

  async function handleDownloadSarDocx() {
    setDownloadingSar("docx");
    try {
      await downloadSarAsDocx(sarDoc, sarRawText, persona, `SAR_${caseId}.docx`);
    } finally {
      setDownloadingSar(null);
    }
  }

  const kycOut   = agg.agents?.kyc_profile?.structured    || {};
  const txOut    = agg.agents?.transactions?.structured   || {};
  const pepOut   = agg.agents?.pep?.structured            || {};
  const sanctOut = agg.agents?.sanctions?.structured      || {};
  const mediaOut = agg.agents?.adverse_media?.structured  || {};
  const chOut    = agg.agents?.companies_house?.structured|| {};
  const extOut   = agg.agents?.external_signals?.structured|| {};
  const vulnOut2 = agg.agents?.vulnerability?.structured  || {};

  const fmt2 = (n) => n ? `£${Number(n).toLocaleString()}` : "—";
  const completedAgents = Object.values(agg.agents || {}).filter(a => a?.structured || a?.summary).length;
  const totalAgents = [...TIER1, ...TIER2A, ...TIER2B, ...TIER_CALL, ...TIER_SAR].filter(d => d.key !== "voice_call").length;
  const isComplete = !!(agg.agents?.report?.structured || agg.agents?.report?.summary);

  // Build evidence index grouped by agent (from report doc)
  const evidenceByAgent = useMemo(() => {
    const map = {};
    for (const entry of (reportDoc?.evidenceIndex || [])) {
      for (const src of (entry.sources || ["Unknown"])) {
        if (!map[src]) map[src] = [];
        map[src].push(entry.claim);
      }
    }
    return map;
  }, [reportDoc]);

  const rn = reportDoc?.narrative || null;

  return (
    <div className="case-file" ref={caseFileRef}>
      <div className="cf-head">
        <div>
          <h2>CDD case file</h2>
          <div className="cf-id">
            {caseId}
            {isComplete
              ? ` · completed ${new Date().toLocaleString()}`
              : <span className="cf-building"> · building — {completedAgents}/{totalAgents} agents complete <span className="cf-building-dot" /></span>
            }
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", justifyContent: "flex-end" }}>
          {/* Download buttons — always shown, grayed when report not ready */}
          <button
            className="btn ghost cf-download-btn"
            disabled={downloading === "pdf"}
            onClick={handleDownloadPdf}
            title={!reportDoc ? "Download full case file as PDF" : "Download report as PDF"}
          >
            {downloading === "pdf" ? "Generating…" : "↓ PDF"}
          </button>
          <button
            className="btn ghost cf-download-btn"
            disabled={downloading === "docx"}
            onClick={handleDownloadDocx}
            title={!reportDoc ? "Download full case file as DOCX" : "Download report as DOCX"}
          >
            {downloading === "docx" ? "Generating…" : "↓ DOCX"}
          </button>
          {isComplete && chosenOption && (
            <div className={`disposition-badge ${chosenOption.cls}${confirmed ? " confirmed" : ""}`}>
              {confirmed ? `✓ ${chosenOption.label}` : chosenOption.label}
            </div>
          )}
          {!isComplete && (
            <div className="disposition-badge-pending">Awaiting agents…</div>
          )}
        </div>
      </div>

      {/* ── AI narrative — shown at top once report agent completes ── */}
      {rn ? (
        <div className="cf-ai-narrative">
          <div className="cf-ai-narrative-label">
            AI case narrative
            {reportDoc?.disposition && (
              <span className={`cf-ai-disposition sev-${reportDoc.disposition === "auto-close" ? "ok" : reportDoc.disposition === "exit-sar" ? "danger" : "warn"}`}>
                Report rec · {reportDoc.disposition}
              </span>
            )}
          </div>
          {(rn.ai_Summary || rn.customerOverview) && <div className="cf-ai-section"><span className="cf-ai-key">Case Summary</span><div className="cf-ai-body">{renderMd(rn.ai_Summary || rn.customerOverview)}</div></div>}
          {reportDoc?.riskRating?.justification && <div className="cf-ai-section"><span className="cf-ai-key">Risk justification</span><div className="cf-ai-body">{renderMd(reportDoc.riskRating.justification)}</div></div>}
          {rn.evidenceSummary && <div className="cf-ai-section"><span className="cf-ai-key">Evidence summary</span><div className="cf-ai-body">{renderMd(rn.evidenceSummary)}</div></div>}
          {callWasConducted && rn.voiceEvidence && <div className="cf-ai-section"><span className="cf-ai-key">Voice evidence</span><div className="cf-ai-body">{renderMd(rn.voiceEvidence)}</div></div>}
          {(rn.recommendation || rn.ai_Recommendation) && <div className="cf-ai-section cf-ai-rec"><span className="cf-ai-key">AI Recommendation</span><div className="cf-ai-body">{renderMd(rn.recommendation || rn.ai_Recommendation)}</div></div>}
        </div>
      ) : agg.agents?.report?.status === "running" ? (
        <div className="cf-ai-narrative cf-ai-generating">
          <div className="cf-ai-narrative-label">AI case narrative</div>
          <div className="cf-report-placeholder">Generating report narrative… <span className="cf-building-dot" /></div>
        </div>
      ) : null}

      {/* ── Customer identity ── */}
      <div className="cf-section-heading">Customer identity</div>
      <div className="cf-grid cf-grid-3">
        <div className="cf-field">
          <div className="label">Full name</div>
          <div className="value">{persona.name}</div>
          <div className="value mono" style={{ color: "var(--pf-ink-500)", marginTop: 2 }}>{persona.id}</div>
        </div>
        <div className="cf-field">
          <div className="label">Segment · Tenure</div>
          <div className="value">{persona.segment} · {persona.tenure || `${kycOut.tenureYears}y`}</div>
        </div>
        <div className="cf-field">
          <div className="label">Address</div>
          <div className="value">{kycOut.currentAddress || persona.address || "—"}</div>
        </div>
        <div className="cf-field">
          <div className="label">Occupation</div>
          <div className="value">{kycOut.declaredOccupation || persona.occupation || "—"}</div>
        </div>
        <div className="cf-field">
          <div className="label">Employer</div>
          <div className="value">{kycOut.declaredEmployer || persona.employer || "—"}</div>
        </div>
        <div className="cf-field">
          <div className="label">Income band</div>
          <div className="value">{kycOut.declaredIncomeBand || "—"}</div>
        </div>
        <div className="cf-field">
          <div className="label">Declared net worth</div>
          <div className="value">{fmt2(kycOut.declaredNetWorth)}</div>
        </div>
        <div className="cf-field">
          <div className="label">Source of wealth</div>
          <div className="value">{kycOut.declaredSoW || "—"}</div>
        </div>
        <div className="cf-field">
          <div className="label">Previous review date</div>
          <div className="value">{kycOut.lastReviewDate || persona.lastReview || "—"}</div>
        </div>
      </div>

      {/* ── Case overview ── */}
      <div className="cf-section-heading">Case overview</div>
      <div className="cf-grid">
        <div className="cf-field">
          <div className="label">Trigger</div>
          <div className="value">{persona.reviewTypeLabel}</div>
        </div>
        <div className="cf-field">
          <div className="label">Current Risk Bucket</div>
          <div className="value">{riskOut.currentRating || "—"} → <b>{riskOut.proposedRating || "—"}</b></div>
        </div>
        <div className="cf-field">
          <div className="label">Voice contact</div>
          <div className="value">
            {callWasConducted ? "Yes · transcript embedded" : "None · not conducted"}
          </div>
        </div>
        <div className="cf-field">
          <div className="label">Vulnerability</div>
          <div className="value">{vulnOut2.isVulnerable ? "⚠ Vulnerable" : "Not vulnerable"}</div>
        </div>
      </div>

      {/* ── KYC changes ── */}
      {kycOut.changesSinceLastReview?.length > 0 && (
        <div className="cf-section">
          <h3>KYC changes since last review</h3>
          <ul>
            {kycOut.changesSinceLastReview.map((c, i) => (
              <li key={i}>
                <span><b>{c.field}</b> — {c.from} → {c.to}</span>
                <span className="src">{c.changedAt}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── Transaction summary ── */}
      {txOut.inflows12m && (
        <div className="cf-section">
          <h3>Transaction summary · 12 months</h3>
          <div className="cf-grid">
            <div className="cf-field"><div className="label">Inflows</div><div className="value">{fmt2(txOut.inflows12m)}</div></div>
            <div className="cf-field"><div className="label">Outflows</div><div className="value">{fmt2(txOut.outflows12m)}</div></div>
            <div className="cf-field"><div className="label">YoY inflow Δ</div><div className="value">{txOut.yoyDeltaPct?.inflows != null ? `+${txOut.yoyDeltaPct.inflows}%` : "—"}</div></div>
            <div className="cf-field"><div className="label">International ratio</div><div className="value">{txOut.internationalTransferRatio != null ? `${Math.round(txOut.internationalTransferRatio * 100)}%` : "—"}</div></div>
          </div>
          {txOut.anomalies?.length > 0 && (
            <ul style={{ marginTop: 10 }}>
              {txOut.anomalies.map((a, i) => (
                <li key={i}>
                  <span>{a.evidence || a.type}</span>
                  <span className="src">{a.severity}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* ── PEP / Sanctions / Adverse media ── */}
      <div className="cf-section">
        <h3>Screening results</h3>
        <ul>
          <li>
            <span>PEP / RCA — {pepOut.matches?.length > 0 ? `${pepOut.matches.length} match · ${pepOut.matches[0]?.tier || pepOut.matches[0]?.type}` : "Clean"}</span>
            <span className="src">PEP</span>
          </li>
          <li>
            <span>Sanctions — {sanctOut.matches?.length > 0 ? `${sanctOut.matches.length} match` : `Clean · ${sanctOut.counterpartiesChecked || 0} counterparties`}</span>
            <span className="src">Sanctions</span>
          </li>
          <li>
            <span>Adverse media — {mediaOut.hits?.length > 0 ? `${mediaOut.hits.length} hit(s)` : `Clean · ${mediaOut.filteredCount || 0} filtered`}</span>
            <span className="src">Media</span>
          </li>
        </ul>
      </div>

      {/* ── Companies House ── */}
      {(chOut.crossJurisdictionalNotes?.length > 0 || chOut.directorships?.length > 0) && (
        <div className="cf-section">
          <h3>Corporate appointments</h3>
          <ul>
            {[...(chOut.directorships || []), ...(chOut.crossJurisdictionalNotes || [])].map((d, i) => (
              <li key={i}>
                <span>{d.companyName} — {d.role || d.customerRole}{d.newSinceLastReview ? " (new)" : ""}</span>
                <span className="src">{d.registeredCountry || "UK"}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── External signals ── */}
      {extOut.inconsistenciesDetected?.length > 0 && (
        <div className="cf-section">
          <h3>External signals</h3>
          <ul>
            {extOut.inconsistenciesDetected.map((s, i) => (
              <li key={i}>
                <span>{s.evidence || s.type}</span>
                <span className="src">{s.severity}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── Policy triggers ── */}
      {riskOut.policyTriggers?.length > 0 && (
        <div className="cf-section">
          <h3>Policy triggers fired</h3>
          <ul>
            {riskOut.policyTriggers.map((t, i) => (
              <li key={i}>
                <span>{t.evidence || t.rule}</span>
                <span className="src">{t.rule || "policy"}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── Agent rationale — only when post_call actually ran ── */}
      {postCallActive && postCall?.rationale && (
        <div className="cf-section">
          <h3>Agent rationale</h3>
          <div>{renderMd(postCall.rationale || postCallRaw?.summary || "—")}</div>
        </div>
      )}

      {postCallActive && postCall?.outstandingItems?.length > 0 && (
        <div className="cf-section">
          <h3>Outstanding items</h3>
          <ul>
            {postCall.outstandingItems.map((it, i) => (
              <li key={i}><span>{it}</span></li>
            ))}
          </ul>
        </div>
      )}

      {/* ── Evidence index (from report agent) — always expanded ── */}
      {Object.keys(evidenceByAgent).length > 0 && (
        <div className="cf-evidence-index">
          <div className="cf-evidence-index-head">
            Evidence index · {reportDoc?.evidenceIndex?.length || 0} claims across {Object.keys(evidenceByAgent).length} agents
          </div>
          <div className="cf-evidence-grid">
            {Object.entries(evidenceByAgent).map(([agent, claims]) => (
              <div key={agent} className="cf-evidence-agent">
                <div className="cf-evidence-agent-label">
                  {AGENT_LABELS[agent] || agent}
                  <span className="cf-evidence-count">{claims.length}</span>
                </div>
                <ul className="cf-evidence-list">
                  {claims.map((c, i) => <li key={i}>{c}</li>)}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── SAR — separate downloadable report at the bottom ── */}
      {(sarDoc || sarRawText || agg.agents?.sar?.status === "running" || agg.agents?.sar?.status === "complete") && <div className="cf-sar-container">

        {/* Download bar — always visible */}
        <div className="cf-sar-download-bar">
          <div className="cf-sar-download-label">
            <span className="cf-sar-badge">SAR</span>
            Suspicious Activity Report
          </div>
          <div className="cf-sar-download-actions">
            <button
              className="btn ghost cf-download-btn"
              disabled={!sarDoc || downloadingSar === "pdf"}
              onClick={handleDownloadSarPdf}
              title={sarDoc ? "Download SAR as PDF" : "SAR not yet generated"}
            >
              {downloadingSar === "pdf" ? "Generating…" : "↓ SAR PDF"}
            </button>
            <button
              className="btn ghost cf-download-btn"
              disabled={!sarDoc || downloadingSar === "docx"}
              onClick={handleDownloadSarDocx}
              title={sarDoc ? "Download SAR as DOCX" : "SAR not yet generated"}
            >
              {downloadingSar === "docx" ? "Generating…" : "↓ SAR DOCX"}
            </button>
          </div>
        </div>

        {/* Toggle row — only when SAR content exists */}
        {(sarDoc || sarRawText || agg.agents?.sar?.status === "running") && (
          <div className="cf-sar-toggle" onClick={() => setSarExpanded(x => !x)}>
            <span>{sarExpanded ? "Hide SAR details" : "View SAR details"}</span>
            <span className="cf-collapsible-chevron">{sarExpanded ? "▲" : "▼"}</span>
          </div>
        )}

        {/* SAR body — collapsed by default */}
        {sarExpanded && (() => {
        // New schema: section1_background … section9_reportSummary
        const isNewSchema = sarDoc && sarDoc.section1_background;
        // Old schema fallback: sarDraft object with fuzzy-keyed sections
        const isOldSchema = sarDoc && sarDoc.sarDraft;

        if (isNewSchema) {
          const s1 = sarDoc.section1_background      || {};
          const s2 = sarDoc.section2_mainParty        || {};
          const s3 = sarDoc.section3_associatedParties || [];
          const s4 = sarDoc.section4_glossaryCodes    || {};
          const s5 = sarDoc.section5_reasonForSuspicion || {};
          const s6 = sarDoc.section6_suspiciousTransactions || {};
          const s7 = sarDoc.section7_defence          || {};
          const s8 = sarDoc.section8_furtherInformation || {};
          const s9 = sarDoc.section9_reportSummary    || {};
          const w5 = s5.whoWhatWhereWhenWhyHow        || {};
          return (
            <div className="cf-sar-block">
              <div className="cf-sar-head">
                <span className="cf-sar-badge">SAR</span>
                Suspicious Activity Report
                {sarDoc.sarReference && <span className="cf-sar-ref">{sarDoc.sarReference}</span>}
                <span className="cf-sar-det cf-sar-det-req">{sarDoc.reportingRegime || "POCA 2002"}</span>
              </div>

              {sarDoc.thresholdTest && (
                <div className="cf-sar-section cf-sar-notes">
                  <div className="cf-sar-body" style={{fontStyle:"italic"}}>{renderMd(sarDoc.thresholdTest)}</div>
                </div>
              )}

              {/* S1 — Background */}
              <div className="cf-sar-section">
                <div className="cf-sar-section-title">1 · Background &amp; Reporting Details</div>
                <div className="cf-sar-grid">
                  {s1.reportingInstitution && <><span className="cf-sar-label">Institution</span><span>{s1.reportingInstitution}</span></>}
                  {s1.reporterType         && <><span className="cf-sar-label">Reporter</span><span>{s1.reporterType}</span></>}
                  {s1.reportSubmittedUnder && <><span className="cf-sar-label">Submitted under</span><span>{s1.reportSubmittedUnder}</span></>}
                  {s1.priorSARReference    && <><span className="cf-sar-label">Prior SAR ref</span><span>{s1.priorSARReference}</span></>}
                  <><span className="cf-sar-label">DAML requested</span><span>{s1.damlRequested ? "Yes" : "No"}</span></>
                </div>
                {s1.relatedDisclosures && <div className="cf-sar-body" style={{marginTop:6}}>{renderMd(s1.relatedDisclosures)}</div>}
                {s1.damlRationale      && <div className="cf-sar-body" style={{marginTop:4, color:"var(--pf-ink-500)"}}>{renderMd(s1.damlRationale)}</div>}
              </div>

              {/* S2 — Main Party */}
              <div className="cf-sar-section">
                <div className="cf-sar-section-title">2 · Main Party (Subject)</div>
                <div className="cf-sar-grid">
                  {s2.fullName              && <><span className="cf-sar-label">Full name</span><span>{s2.fullName}</span></>}
                  {s2.dateOfBirth           && <><span className="cf-sar-label">Date of birth</span><span>{s2.dateOfBirth}</span></>}
                  {s2.nationality           && <><span className="cf-sar-label">Nationality</span><span>{s2.nationality}</span></>}
                  {s2.residentialAddress    && <><span className="cf-sar-label">Address</span><span>{typeof s2.residentialAddress === "object" ? Object.values(s2.residentialAddress).filter(Boolean).join(", ") : s2.residentialAddress}</span></>}
                  {s2.nationalInsuranceNumber && <><span className="cf-sar-label">NI number</span><span>{s2.nationalInsuranceNumber}</span></>}
                  {s2.occupation            && <><span className="cf-sar-label">Occupation</span><span>{s2.occupation}</span></>}
                  {s2.employer              && <><span className="cf-sar-label">Employer</span><span>{s2.employer}</span></>}
                  {s2.customerId            && <><span className="cf-sar-label">Customer ID</span><span>{s2.customerId}</span></>}
                  {s2.accountDetails        && <><span className="cf-sar-label">Account</span><span>{s2.accountDetails}</span></>}
                  {s2.currentRiskRating     && <><span className="cf-sar-label">Risk rating</span><span>{s2.currentRiskRating}</span></>}
                  {s2.declaredIncome        && <><span className="cf-sar-label">Declared income</span><span>{s2.declaredIncome}</span></>}
                  {s2.sourceOfWealth        && <><span className="cf-sar-label">Source of wealth</span><span>{s2.sourceOfWealth}</span></>}
                </div>
                {s2.relationshipToInstitution && <div className="cf-sar-body" style={{marginTop:6}}>{renderMd(s2.relationshipToInstitution)}</div>}
              </div>

              {/* S3 — Associated Parties */}
              {s3.length > 0 && (
                <div className="cf-sar-section">
                  <div className="cf-sar-section-title">3 · Associated Parties</div>
                  <ul className="cf-sar-list">
                    {s3.map((p, i) => <li key={i}><strong>{p.role}</strong> — {p.detail}</li>)}
                  </ul>
                </div>
              )}

              {/* S4 — Glossary Codes */}
              {(s4.primaryCode || s4.note) && (
                <div className="cf-sar-section">
                  <div className="cf-sar-section-title">4 · Glossary / Activity Codes</div>
                  <div className="cf-sar-grid">
                    {s4.primaryCode      && <><span className="cf-sar-label">Primary code</span><span style={{fontWeight:600}}>{s4.primaryCode}</span></>}
                    {s4.additionalCodes?.length > 0 && <><span className="cf-sar-label">Additional</span><span>{s4.additionalCodes.join(", ")}</span></>}
                    {s4.ncaAlertCodes?.length > 0 && <><span className="cf-sar-label">NCA alert codes</span><span>{s4.ncaAlertCodes.join(", ")}</span></>}
                  </div>
                  {s4.note && <div className="cf-sar-body" style={{marginTop:6}}>{renderMd(s4.note)}</div>}
                </div>
              )}

              {/* S5 — Reason for Suspicion */}
              {(s5.narrative || s5.predicateOffence || Object.keys(w5).length > 0) && (
                <div className="cf-sar-section">
                  <div className="cf-sar-section-title">5 · Reason for Suspicion</div>
                  {s5.predicateOffence && (
                    <div className="cf-sar-grid" style={{marginBottom:8}}>
                      <span className="cf-sar-label">Predicate offence</span><span>{s5.predicateOffence}</span>
                      {s5.criminalPropertyIdentified && <><span className="cf-sar-label">Criminal property</span><span>{s5.criminalPropertyIdentified}</span></>}
                    </div>
                  )}
                  {s5.narrative && <div className="cf-sar-body">{renderMd(s5.narrative)}</div>}
                  {s5.adverseMediaFindings?.length > 0 && (
                    <ul className="cf-sar-list" style={{marginTop:6}}>
                      {s5.adverseMediaFindings.map((h, i) => <li key={i}>{h.source} ({h.date}): {h.headline} — severity {h.severity}, relevance {h.relevanceScore}</li>)}
                    </ul>
                  )}
                  {Object.keys(w5).length > 0 && (
                    <div className="cf-sar-grid" style={{marginTop:8}}>
                      {w5.who   && <><span className="cf-sar-label">Who</span><span>{w5.who}</span></>}
                      {w5.what  && <><span className="cf-sar-label">What</span><span>{w5.what}</span></>}
                      {w5.where && <><span className="cf-sar-label">Where</span><span>{w5.where}</span></>}
                      {w5.when  && <><span className="cf-sar-label">When</span><span>{w5.when}</span></>}
                      {w5.why   && <><span className="cf-sar-label">Why</span><span>{w5.why}</span></>}
                      {w5.how   && <><span className="cf-sar-label">How</span><span>{w5.how}</span></>}
                    </div>
                  )}
                </div>
              )}

              {/* S6 — Suspicious Transactions */}
              <div className="cf-sar-section">
                <div className="cf-sar-section-title">6 · Suspicious Transactions</div>
                <div className="cf-sar-grid" style={{marginBottom:6}}>
                  <><span className="cf-sar-label">Transactions included</span><span>{s6.transactionsIncluded ? "Yes" : "No"}</span></>
                  {s6.incomeInflowGap        && <><span className="cf-sar-label">Income/inflow gap</span><span>{s6.incomeInflowGap}</span></>}
                  {s6.cashDepositPercentage  && <><span className="cf-sar-label">Cash deposits</span><span>{s6.cashDepositPercentage}</span></>}
                  {s6.internationalExposure  && <><span className="cf-sar-label">International</span><span>{s6.internationalExposure}</span></>}
                </div>
                {s6.summary && <div className="cf-sar-body">{renderMd(s6.summary)}</div>}
                {s6.transactions?.length > 0 && (
                  <ul className="cf-sar-list" style={{marginTop:6}}>
                    {s6.transactions.map((t, i) => (
                      <li key={i}>{[t.date, t.type, t.amount, t.channel, t.counterparty, t.note].filter(Boolean).join(" · ")}</li>
                    ))}
                  </ul>
                )}
                {s6.counterparties?.length > 0 && (
                  <>
                    <div className="cf-sar-section-title" style={{marginTop:10, fontSize:"0.78rem"}}>Counterparties</div>
                    <ul className="cf-sar-list">
                      {s6.counterparties.map((cp, i) => <li key={i}>{cp.name} ({cp.jurisdiction}) — {cp.exposure}{cp.riskFlag ? ` · ${cp.riskFlag}` : ""}</li>)}
                    </ul>
                  </>
                )}
              </div>

              {/* S7 — Defence */}
              <div className="cf-sar-section">
                <div className="cf-sar-section-title">7 · Defence (DAML / DATF)</div>
                <div className="cf-sar-grid">
                  <><span className="cf-sar-label">DAML requested</span><span>{s7.damlRequested ? "Yes" : "No"}</span></>
                  <><span className="cf-sar-label">DATF requested</span><span>{s7.datfRequested ? "Yes" : "No"}</span></>
                </div>
                {s7.note && <div className="cf-sar-body" style={{marginTop:6}}>{renderMd(s7.note)}</div>}
              </div>

              {/* S8 — Further Information */}
              {(s8.cddHeld || s8.safeguardingSteps) && (
                <div className="cf-sar-section">
                  <div className="cf-sar-section-title">8 · Further Information</div>
                  <div className="cf-sar-grid">
                    {s8.otherReportsMade       && <><span className="cf-sar-label">Other reports</span><span>{s8.otherReportsMade}</span></>}
                    {s8.crimeReferenceNumbers  && <><span className="cf-sar-label">Crime ref numbers</span><span>{s8.crimeReferenceNumbers}</span></>}
                  </div>
                  {s8.cddHeld         && <div className="cf-sar-body" style={{marginTop:6}}><strong>CDD held:</strong> {renderMd(s8.cddHeld)}</div>}
                  {s8.safeguardingSteps && <div className="cf-sar-body" style={{marginTop:4}}><strong>Safeguarding:</strong> {renderMd(s8.safeguardingSteps)}</div>}
                </div>
              )}

              {/* S9 — Summary */}
              {(s9.summary || s9.reporterConfidence) && (
                <div className="cf-sar-section">
                  <div className="cf-sar-section-title">9 · Report Summary</div>
                  {s9.summary             && <div className="cf-sar-body">{renderMd(s9.summary)}</div>}
                  {s9.reporterConfidence  && <div className="cf-sar-body" style={{marginTop:4}}><strong>Reporter confidence:</strong> {renderMd(s9.reporterConfidence)}</div>}
                  {s9.tippingOffControls  && <div className="cf-sar-body" style={{marginTop:4, color:"var(--pf-status-danger)"}}>{renderMd(s9.tippingOffControls)}</div>}
                </div>
              )}

              {/* MLRO Checklist */}
              {sarDoc.mlroChecklist?.length > 0 && (
                <div className="cf-sar-section cf-sar-mlro">
                  <div className="cf-sar-section-title">MLRO Sign-off Checklist</div>
                  <ul className="cf-sar-list">
                    {(Array.isArray(sarDoc.mlroChecklist) ? sarDoc.mlroChecklist : [sarDoc.mlroChecklist]).map((item, i) => (
                      <li key={i}>{typeof item === "string" ? item : item.action || item.item || JSON.stringify(item)}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          );
        }

        if (isOldSchema) {
          // Legacy schema fallback (cached cases)
          const draft = sarDoc.sarDraft;
          const det   = sarDoc.sarDetermination || "";
          const noSar = det === "NO_SAR_REQUIRED" || det === "SAR_NOT_REQUIRED";
          const gs = (suffix) => Object.entries(draft).find(([k]) => k.includes(suffix))?.[1] || {};
          const s1=gs("reportingEntity"), s2=gs("subjectIdentity"), s5=gs("reasonForSuspicion");
          const s6=gs("transactionDetails"), s9=gs("tippingOff");
          return (
            <div className="cf-sar-block">
              <div className="cf-sar-head">
                <span className={`cf-sar-badge${noSar?" cf-sar-badge-ok":""}`}>{noSar?"NO SAR":"SAR"}</span>
                Suspicious Activity Report
                <span className={`cf-sar-det ${noSar?"cf-sar-det-ok":"cf-sar-det-req"}`}>{det.replace(/_/g," ")}</span>
              </div>
              {s1.institutionName && <div className="cf-sar-section"><div className="cf-sar-section-title">1 · Reporting Entity</div><div className="cf-sar-grid"><span className="cf-sar-label">Institution</span><span>{s1.institutionName}</span></div></div>}
              {s2.fullNameAsKnown && <div className="cf-sar-section"><div className="cf-sar-section-title">2 · Subject</div><div className="cf-sar-grid"><span className="cf-sar-label">Name</span><span>{s2.fullNameAsKnown}</span></div></div>}
              {s5.suspicionNarrative && <div className="cf-sar-section"><div className="cf-sar-section-title">5 · Reason for Suspicion</div><p className="cf-sar-body">{s5.suspicionNarrative}</p></div>}
              {s6.totalSuspiciousValue && <div className="cf-sar-section"><div className="cf-sar-section-title">6 · Transactions</div><div className="cf-sar-grid"><span className="cf-sar-label">Total value</span><span>{s6.totalSuspiciousValue}</span></div></div>}
              {s9.tippingOffNarrative && <div className="cf-sar-section"><div className="cf-sar-section-title">9 · Tipping-Off</div><p className="cf-sar-body">{s9.tippingOffNarrative}</p></div>}
            </div>
          );
        }

        if (sarDoc?.rawText || sarRawText) {
          return (
            <div className="cf-sar-block">
              <div className="cf-sar-head"><span className="cf-sar-badge">SAR</span>Suspicious Activity Report</div>
              <pre className="cf-sar-raw">{sarDoc?.rawText || sarRawText}</pre>
            </div>
          );
        }

        if (agg.agents?.sar?.status === "running") {
          return (
            <div className="cf-sar-block cf-sar-generating">
              <div className="cf-sar-head"><span className="cf-sar-badge">SAR</span>Suspicious Activity Report</div>
              <div className="cf-report-placeholder">Generating SAR… <span className="cf-building-dot" /></div>
            </div>
          );
        }

        return null;
      })()}
      </div>}

      {/* ── Analyst decision — at the very bottom ── */}
      <div className="cf-analyst-decision-bottom">
      {!confirmed ? (
        <div className="analyst-decision">
          <div className="decision-heading">
            <div className="decision-title">Analyst decision</div>
            <div className="decision-sub">
              {agentSuggested
                ? <>Post-call agent recommends <strong>{DISPOSITION_OPTIONS.find(d => d.key === agentSuggested)?.label}</strong> · select to confirm or choose another</>
                : <span style={{ color: "var(--pf-ink-300)" }}>No recommendation yet · select a decision below</span>
              }
            </div>
          </div>

          <div className="decision-options">
            {DISPOSITION_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                className={`decision-btn ${opt.cls}${selected === opt.key ? " selected" : ""}${agentSuggested === opt.key ? " suggested" : ""}`}
                onClick={() => setSelected(opt.key)}
              >
                <div className="decision-btn-top">
                  <span className="decision-btn-label">{opt.label}</span>
                  {agentSuggested === opt.key && <span className="agent-rec-tag">Agent rec</span>}
                  {selected === opt.key && <span className="decision-check">✓</span>}
                </div>
                <div className="decision-btn-desc">{opt.description}</div>
              </button>
            ))}
          </div>

          <div className="decision-notes">
            <label className="decision-notes-label">Analyst notes (optional)</label>
            <textarea
              className="decision-notes-input"
              placeholder="Add any context, override rationale, or observations…"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
            />
          </div>

          <div className="decision-actions">
            <button className="btn primary" onClick={confirm} disabled={!selected}>
              {selected ? `Confirm · ${chosenOption.label}` : "Select a decision above"}
            </button>
            {agentSuggested && selected && selected !== agentSuggested && (
              <span className="override-warning">⚠ Overriding agent recommendation</span>
            )}
          </div>
        </div>
      ) : (
        <div className="decision-confirmed">
          <div className="confirmed-icon">✓</div>
          <div className="confirmed-body">
            <div className="confirmed-title">{chosenOption?.label}</div>
            <div className="confirmed-meta">Confirmed by analyst · {confirmedAt}</div>
            {notes && <div className="confirmed-notes">"{notes}"</div>}
            {agentSuggested && selected && selected !== agentSuggested && (
              <div className="confirmed-override">
                Agent recommended {DISPOSITION_OPTIONS.find(d => d.key === agentSuggested)?.label} — analyst overrode
              </div>
            )}
          </div>
        </div>
      )}
      </div>
      {/* end cf-analyst-decision-bottom */}
    </div>
  );
}

// ─── Agent detail drawer ──────────────────────────────────────────────────────
function AgentDetailDrawer({ agentKey, output, liveEvents = [], onClose }) {
  const isLive = LIVE_AGENTS.has(agentKey);
  const [tab, setTab] = useState(isLive ? "traces" : "output");
  const def = [...TIER1, ...TIER2, ...TIER3, ...TIER_SAR].find((a) => a.key === agentKey);
  if (!output || !def) return null;

  const raw = output._raw || {};
  const traces = Array.isArray(raw.trace) ? raw.trace : [];
  const citations = output.citations || raw.citations || [];
  const pfEventsRaw = liveEvents.filter(e => e.type === "step" || e.type === "invoked");
  const pfEventMap = new Map();
  for (const ev of pfEventsRaw) {
    const key = ev.tool_name || ev.trace_id || ev.type;
    pfEventMap.set(key, ev);
  }
  const pfEvents = Array.from(pfEventMap.values());

  const TABS = [
    { key: "output",  label: "Output" },
    { key: "traces",  label: `Traces${traces.length ? ` (${traces.length})` : ""}` },
    { key: "input",   label: "Raw Input" },
    { key: "pf_raw",  label: "PF Response" },
    { key: "json",    label: "Full JSON" },
  ];

  return (
    <div className="json-drawer" style={{ width: 660 }}>
      <div className="jh">
        <div>
          <h3>{def.name}</h3>
          <div style={{ fontSize: 11, color: "var(--pf-ink-500)", marginTop: 3 }}>
            {isLive ? "Purple Fabric · real agent output" : "Mock output · stub data"}
            {output.startedAt && <span> · started {fmtTimestamp(output.startedAt)}</span>}
            {output.completedAt && <span> · completed {fmtTimestamp(output.completedAt)}</span>}
            {output.elapsedMs ? ` · ${fmt(output.elapsedMs)}` : ""}
          </div>
        </div>
        <button className="jclose" onClick={onClose}>×</button>
      </div>

      {/* Tab bar */}
      <div className="drawer-tabs">
        {TABS.map(({ key, label }) => (
          <button
            key={key}
            className={`drawer-tab${tab === key ? " active" : ""}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="drawer-body">
        {tab === "output" && (
          <div className="drawer-output">
            {output.summary && (
              <div className="drawer-section">
                <div className="drawer-section-label">Summary</div>
                <div className="drawer-summary">{renderMd(output.summary)}</div>
              </div>
            )}
            {output.headline && (
              <div className="drawer-section">
                <div className="drawer-section-label">Finding</div>
                <div className={`agent-headline ${output.severity || "info"}`} style={{ paddingTop: 0 }}>
                  {output.headline}
                </div>
              </div>
            )}
            {output.structured && (
              <div className="drawer-section">
                <div className="drawer-section-label">Structured output</div>
                <pre className="drawer-pre">{JSON.stringify(output.structured, null, 2)}</pre>
              </div>
            )}
            {citations.length > 0 && (
              <div className="drawer-section">
                <div className="drawer-section-label">Citations</div>
                <ul className="drawer-citations">
                  {citations.map((c, i) => (
                    <li key={i}>
                      <span className="src">{c.source}</span>
                      {c.ref && <span style={{ fontSize: 12, color: "var(--pf-ink-500)" }}>{c.ref}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {tab === "traces" && (
          <div className="drawer-output">
            <div className="trace-meta-strip">
              <div className="trace-meta-item">
                <span className="trace-meta-label">Agent</span>
                <span className="trace-meta-value">{raw.agent || def.name}</span>
              </div>
              <div className="trace-meta-item">
                <span className="trace-meta-label">Status</span>
                <span className="trace-meta-value">{raw.status || "complete"}</span>
              </div>
              {output.startedAt && (
                <div className="trace-meta-item">
                  <span className="trace-meta-label">Started</span>
                  <span className="trace-meta-value">{fmtTimestamp(output.startedAt)}</span>
                </div>
              )}
              {output.completedAt && (
                <div className="trace-meta-item">
                  <span className="trace-meta-label">Completed</span>
                  <span className="trace-meta-value">{fmtTimestamp(output.completedAt)}</span>
                </div>
              )}
            </div>

            {pfEvents.length > 0 && (
              <div className="drawer-section">
                <div className="drawer-section-label">Purple Fabric · pipeline execution</div>
                <div className="pf-event-list">
                  {pfEvents.map((ev, i) => (
                    <div key={i} className="pf-event-row success">
                      <div className="pf-event-dot success" />
                      <div className="pf-event-body">
                        <div className="pf-event-name">{ev.tool_name || "Agent"}</div>
                        <div className="pf-event-meta">
                          {ev.status || "InProgress"}
                          {ev.start_time && <span> · started {new Date(ev.start_time).toLocaleTimeString()}</span>}
                          {ev.end_time && <span> · finished {new Date(ev.end_time).toLocaleTimeString()}</span>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {traces.length === 0 ? (
              <div className="trace-empty">No reasoning steps returned by this agent.</div>
            ) : (
              <div className="drawer-section">
                <div className="drawer-section-label">Agent reasoning steps</div>
                <ol className="drawer-trace-list">
                  {traces.map((step, i) => {
                    const match = step.match(/^(Step\s*\d+[:\s—-]*)(.*)/s);
                    const label = match ? match[1].replace(/[:\s—-]+$/, "").trim() : `Step ${i + 1}`;
                    const body  = match ? match[2].trim() : step;
                    return (
                      <li key={i} className="drawer-trace-step">
                        <div className="trace-num">{i + 1}</div>
                        <div className="trace-body">
                          <div className="trace-step-label">{label}</div>
                          <div className="trace-text">{body}</div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}
          </div>
        )}

        {tab === "input" && (
          <div className="drawer-output">
            <div className="drawer-section">
              <div className="drawer-section-label">Raw input sent to Purple Fabric</div>
              {output.rawInput
                ? <pre className="drawer-json" style={{ flex: "none", margin: 0 }}>{JSON.stringify(output.rawInput, null, 2)}</pre>
                : <div className="trace-empty">Raw input not captured (run a new review to see it).</div>
              }
            </div>
          </div>
        )}

        {tab === "pf_raw" && (
          <div className="drawer-output">
            <div className="drawer-section">
              <div className="drawer-section-label">Raw Purple Fabric API response</div>
              {output.rawPfResponse
                ? <pre className="drawer-json" style={{ flex: "none", margin: 0 }}>{JSON.stringify(output.rawPfResponse, null, 2)}</pre>
                : <div className="trace-empty">PF response not captured (run a new review to see it).</div>
              }
            </div>
          </div>
        )}

        {tab === "json" && (
          <pre className="drawer-json">{JSON.stringify(output, null, 2)}</pre>
        )}
      </div>

      <div className="json-sub">
        {isLive
          ? <span>Live · Purple Fabric MagicPlatform · asset <kbd>{def.key}</kbd></span>
          : <span>Mock · cached locally · real agent will replace this</span>
        }
      </div>
    </div>
  );
}

// ─── Tiny SVG bar chart ───────────────────────────────────────────────────────
function BarChart({ data, color = "var(--pf-purple-500)", height = 80 }) {
  const max = Math.max(...data.map((d) => d.value), 1);
  return (
    <div className="chart-bar-wrap" style={{ height }}>
      {data.map((d, i) => (
        <div key={i} className="chart-bar-col">
          <div
            className="chart-bar-fill"
            style={{
              height: `${(d.value / max) * 100}%`,
              background: color,
            }}
          />
          <div className="chart-bar-label">{d.label}</div>
        </div>
      ))}
    </div>
  );
}

// ─── Donut chart ─────────────────────────────────────────────────────────────
function DonutChart({ segments, size = 120 }) {
  const total = segments.reduce((s, d) => s + d.value, 0);
  let cumAngle = -90;
  const cx = size / 2, cy = size / 2, r = size * 0.38, strokeW = size * 0.18;

  function arcPath(startDeg, sweepDeg) {
    const toRad = (d) => (d * Math.PI) / 180;
    const x1 = cx + r * Math.cos(toRad(startDeg));
    const y1 = cy + r * Math.sin(toRad(startDeg));
    const endDeg = startDeg + sweepDeg;
    const x2 = cx + r * Math.cos(toRad(endDeg));
    const y2 = cy + r * Math.sin(toRad(endDeg));
    const large = sweepDeg > 180 ? 1 : 0;
    return `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}`;
  }

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      {segments.map((seg, i) => {
        const sweep = total > 0 ? (seg.value / total) * 360 : 0;
        const path = arcPath(cumAngle, sweep - 1.5);
        cumAngle += sweep;
        return (
          <path
            key={i}
            d={path}
            fill="none"
            stroke={seg.color}
            strokeWidth={strokeW}
            strokeLinecap="round"
          />
        );
      })}
      <text x={cx} y={cy + 2} textAnchor="middle" dominantBaseline="middle"
        fontSize={size * 0.2} fontWeight="700" fill="var(--pf-ink-900)"
        fontFamily="var(--pf-font-sans)">
        {total}
      </text>
      <text x={cx} y={cy + size * 0.17} textAnchor="middle" dominantBaseline="middle"
        fontSize={size * 0.11} fill="var(--pf-ink-500)"
        fontFamily="var(--pf-font-sans)">
        total
      </text>
    </svg>
  );
}

// ─── Home dashboard ───────────────────────────────────────────────────────────
function HomeDashboard({ caseStates, onSelectCase, activeTab = "dashboard", onTabChange, onStartReview, onStopCase, onResetCase, onSkipVoiceFromTable, onHumanDecisionFromTable, filter, setFilter, pageSize, setPageSize, page, setPage, harnessProps = {} }) {
  const total = PERSONAS.length;

  // Rich per-case derived state
  const personaStats = PERSONAS.map((p) => {
    const cs = caseStates[p.id];
    const phase = cs?.phase || "idle";
    const agents = cs?.aggregate?.agents || {};
    const postCallRaw = agents?.post_call;
    const postCallActive = postCallRaw?.status !== "skipped" && !!postCallRaw;
    const reportRaw = agents?.report;
    // Agent decision: prefer post_call, fall back to report writer disposition
    const agentDecision = postCallActive
      ? (postCallRaw?.structured?.disposition || postCallRaw?.disposition)
      : (reportRaw?.structured?.reportDoc?.disposition || reportRaw?.structured?.disposition || null);
    // pre_call output lives in aggregate.agents; status/liveEvents in cs.agents
    const preCallOutput = agents?.pre_call; // from aggregate (has .structured)
    const preCallStatus = cs?.agents?.pre_call?.status; // "complete", "skipped", etc.
    const preCallRan    = preCallStatus === "complete" || preCallStatus === "skipped";
    const preCall       = preCallOutput?.structured || preCallOutput;
    const callRecommended = preCall?.shouldCall === true;
    const voiceSkipped  = cs?.voiceSkippedByAnalyst === true;
    const voiceDone     = cs?.voiceComplete === true;

    // callState: null = pre_call hasn't run; otherwise reflect actual outcome
    const callState = !preCallRan ? null
      : voiceDone                                          ? "done"
      : voiceSkipped                                       ? "skipped"
      : callRecommended && phase === "voice"               ? "awaiting-analyst"
      : callRecommended                                    ? "recommended"
      : "suppressed"; // pre_call ran and said no call needed
    const humanDecision = cs?.humanDecision || {};
    const needsHumanReview = phase === "done" && !humanDecision?.confirmed;

    // Agent progress counts — status lives in cs.agents, not cs.aggregate.agents
    const agentStates = cs?.agents || {};
    const allAgentKeys = [...TIER1, ...TIER2A, ...TIER2B, ...TIER_CALL, ...TIER_REPORT].map(a => a.key);
    const totalAgents = allAgentKeys.length;
    const doneAgents  = allAgentKeys.filter(k => {
      const s = agentStates[k]?.status;
      return s === "complete" || s === "skipped";
    }).length;

    return { ...p, phase, agentDecision, callState, callRecommended, voiceSkipped, voiceDone, humanDecision, needsHumanReview, doneAgents, totalAgents };
  });

  // Filter state
  const [selected, setSelected] = useState(new Set());

  // Mutually exclusive bucketing — every case belongs to exactly one bucket
  function caseBucket(p) {
    if (p.humanDecision?.confirmed)                                                return "done";
    if (p.phase === "done")                                                        return "needs-decision";
    if (p.callState === "awaiting-analyst")                                        return "needs-call";
    if (p.phase !== "idle" && p.phase !== "stopped")                               return "running";
    return "idle";
  }

  const filteredStats = personaStats.filter(p => {
    if (filter === "all") return true;
    return caseBucket(p) === filter;
  });

  const filterCounts = {
    all:              personaStats.length,
    idle:             personaStats.filter(p => caseBucket(p) === "idle").length,
    running:          personaStats.filter(p => caseBucket(p) === "running").length,
    "needs-call":     personaStats.filter(p => caseBucket(p) === "needs-call").length,
    "needs-decision": personaStats.filter(p => caseBucket(p) === "needs-decision").length,
    done:             personaStats.filter(p => caseBucket(p) === "done").length,
  };

  const totalPages = Math.max(1, Math.ceil(filteredStats.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedStats = filteredStats.slice((safePage - 1) * pageSize, safePage * pageSize);

  function changeFilter(f) { setFilter(f); setPage(1); setSelected(new Set()); }
  function changePageSize(s) { setPageSize(s); setPage(1); setSelected(new Set()); }

  function toggleSelect(id) {
    setSelected(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }
  function toggleAll() {
    // select/deselect all on current page
    const pageIds = pagedStats.map(p => p.id);
    const allPageSelected = pageIds.every(id => selected.has(id));
    setSelected(prev => {
      const n = new Set(prev);
      if (allPageSelected) pageIds.forEach(id => n.delete(id));
      else pageIds.forEach(id => n.add(id));
      return n;
    });
  }
  function triggerSelected() {
    selected.forEach(id => {
      const p = personaStats.find(x => x.id === id);
      if (p && (p.phase === "idle" || p.phase === "stopped")) onStartReview(id);
    });
    setSelected(new Set());
  }

  function stopSelected() {
    selected.forEach(id => {
      const p = personaStats.find(x => x.id === id);
      if (p && p.phase !== "idle" && p.phase !== "done" && p.phase !== "stopped") onStopCase(id);
    });
    setSelected(new Set());
  }

  function resetSelected() {
    selected.forEach(id => onResetCase(id));
    setSelected(new Set());
  }

  // ── Queue pipeline stats ─────────────────────────────────────────────────────
  const notStarted    = personaStats.filter(p => p.phase === "idle").length;
  const inProgress    = personaStats.filter(p => p.phase !== "idle" && p.phase !== "done" && p.phase !== "stopped").length;
  const awaitingCall  = personaStats.filter(p => p.callState === "awaiting-analyst").length;
  const needsDecision = personaStats.filter(p => p.agentDecision && !p.humanDecision?.confirmed).length;
  const humanDone     = personaStats.filter(p => p.humanDecision?.confirmed).length;

  // ── Agent decision breakdown ──────────────────────────────────────────────────
  const agentAutoClose  = personaStats.filter(p => p.agentDecision === "auto-close").length;
  const agentEscalate   = personaStats.filter(p => p.agentDecision === "escalate" || p.agentDecision === "escalate-human").length;
  const agentSAR        = personaStats.filter(p => p.agentDecision === "exit-sar").length;
  const agentPending    = personaStats.filter(p => !p.agentDecision && p.phase !== "idle").length;

  // ── Human decision breakdown ──────────────────────────────────────────────────
  const humanConfirmed  = personaStats.filter(p => p.humanDecision?.confirmed && p.humanDecision?.selected === p.agentDecision).length;
  const humanOverride   = personaStats.filter(p => p.humanDecision?.confirmed && p.humanDecision?.selected !== p.agentDecision).length;
  const humanPending    = personaStats.filter(p => p.agentDecision && !p.humanDecision?.confirmed).length;

  // ── Call outcomes ─────────────────────────────────────────────────────────────
  const callConducted   = personaStats.filter(p => p.voiceDone).length;
  const callSkipped     = personaStats.filter(p => p.callState === "skipped").length;
  const callSuppressed  = personaStats.filter(p => p.callState === "suppressed").length;

  // ── Risk breakdown ────────────────────────────────────────────────────────────
  const riskCounts = { High: 0, Medium: 0, Low: 0 };
  for (const p of PERSONAS) riskCounts[p.riskRating] = (riskCounts[p.riskRating] || 0) + 1;
  const riskBreakdown = [
    { label: "High",   value: riskCounts.High,   color: "var(--pf-status-danger)" },
    { label: "Medium", value: riskCounts.Medium, color: "var(--pf-status-warn)" },
    { label: "Low",    value: riskCounts.Low,    color: "var(--pf-status-ok)" },
  ];

  // ── Agent decision donut ──────────────────────────────────────────────────────
  const agentDecisionBreakdown = [
    { label: "Auto-close",  value: agentAutoClose,  color: "var(--pf-status-ok)" },
    { label: "Escalate L2", value: agentEscalate,   color: "var(--pf-status-warn)" },
    { label: "SAR / Exit",  value: agentSAR,        color: "var(--pf-status-danger)" },
    { label: "Pending",     value: agentPending,    color: "var(--pf-purple-300)" },
  ].filter(s => s.value > 0);

  // ── Review type bar ───────────────────────────────────────────────────────────
  const rtCounts = {};
  for (const p of PERSONAS) {
    const key = p.reviewType === "periodic" ? "Periodic" : p.reviewType === "event-driven" ? "Event-driven" : "Targeted";
    rtCounts[key] = (rtCounts[key] || 0) + 1;
  }
  const reviewTypeData = Object.entries(rtCounts).map(([label, value]) => ({ label, value }));

  // ── Recent activity — most-progressed, non-idle first, cap at 8 ──────────────
  const recentActivity = [...personaStats]
    .filter(p => p.phase !== "idle")
    .sort((a, b) => {
      const order = { done: 0, calling: 1, reporting: 1, "sar-gate": 1, sar: 1, tier2: 2, voice: 2, "voice-skip": 2, tier1: 3 };
      return (order[a.phase] ?? 5) - (order[b.phase] ?? 5);
    })
    .slice(0, 8);

  return (
    <div className="home-layout">
      {/* ── Left sidebar nav ── */}
      <aside className="home-sidebar">
        <div className="home-sidebar-section">Navigation</div>
        <button className={`home-nav-item${activeTab === "dashboard" ? " active" : ""}`} onClick={() => onTabChange("dashboard")}>
          <svg className="home-nav-icon" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="2" width="6" height="6" rx="1"/><rect x="10" y="2" width="6" height="6" rx="1"/>
            <rect x="2" y="10" width="6" height="6" rx="1"/><rect x="10" y="10" width="6" height="6" rx="1"/>
          </svg>
          Dashboard
        </button>
        <button className={`home-nav-item${activeTab === "cases" ? " active" : ""}`} onClick={() => onTabChange("cases")}>
          <svg className="home-nav-icon" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="3" width="14" height="12" rx="1.5"/>
            <line x1="5" y1="7" x2="13" y2="7"/><line x1="5" y1="10" x2="10" y2="10"/>
          </svg>
          Cases
          <span className="home-nav-count">{PERSONAS.length}</span>
        </button>
        <button className={`home-nav-item${activeTab === "live" ? " active" : ""}`} onClick={() => onTabChange("live")}>
          <svg className="home-nav-icon" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="9" cy="9" r="3"/><circle cx="9" cy="9" r="6" strokeDasharray="2 2"/><circle cx="9" cy="9" r="1" fill="currentColor" stroke="none"/>
          </svg>
          Live
          {(() => { const n = Object.values(caseStates).filter(c => c?.phase && c.phase !== "idle" && c.phase !== "done" && c.phase !== "stopped").length + (harnessProps.running ? Object.keys(harnessProps.liveCases || {}).length : 0); return n > 0 ? <span className="home-nav-count" style={{ background: "#E07B00", color: "white" }}>{n}</span> : null; })()}
        </button>
        <button className={`home-nav-item${activeTab === "testing" ? " active" : ""}`} onClick={() => onTabChange("testing")}>
          <svg className="home-nav-icon" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 3h5v5H3zM10 3h5v5h-5zM3 10h5v5H3zM10 13h2m2 0h-2m0 0v-2m0 2v2"/>
          </svg>
          Load Testing
          {harnessProps.running && <span className="home-nav-count" style={{ background: "var(--pf-purple-600)", color: "white" }}>●</span>}
        </button>
        <button className={`home-nav-item${activeTab === "settings" ? " active" : ""}`} onClick={() => onTabChange("settings")}>
          <svg className="home-nav-icon" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="9" cy="9" r="2.5"/>
            <path d="M9 2.5v2M9 13.5v2M15.5 9h-2M4.5 9h-2M13.5 4.5l-1.4 1.4M5.9 12.1l-1.4 1.4M13.5 13.5l-1.4-1.4M5.9 5.9 4.5 4.5"/>
          </svg>
          Settings
        </button>
      </aside>

      {/* ── Main content area ── */}
      <div className="home-scroll">

      {activeTab === "testing" ? (
        <TestingHarness {...harnessProps} />
      ) : activeTab === "live" ? (
        <LiveView caseStates={caseStates} harnessProps={harnessProps} onSelectCase={onSelectCase} />
      ) : activeTab === "settings" ? (
        <SettingsPage />
      ) : activeTab === "cases" ? (
        <div className="home-inner cases-inner">

          {/* ── Filter pills + bulk actions ── */}
          <div className="cases-toolbar">
            <div className="cases-filters">
              {[
                { key: "all",              label: "All" },
                { key: "idle",             label: "Not started" },
                { key: "running",          label: "In progress" },
                { key: "needs-call",       label: "Awaiting call" },
                { key: "needs-decision",   label: "Needs decision" },
                { key: "done",             label: "Done" },
              ].map(f => (
                <button
                  key={f.key}
                  className={`cases-filter-pill${filter === f.key ? " active" : ""}`}
                  onClick={() => changeFilter(f.key)}
                >
                  {f.label}
                  {filterCounts[f.key] > 0 && <span className="cases-filter-count">{filterCounts[f.key]}</span>}
                </button>
              ))}
            </div>
            <div className="cases-bulk">
              {selected.size === 0 ? (
                <button className="btn ghost small" onClick={toggleAll}>Select all</button>
              ) : (
                <>
                  <span className="cases-bulk-label">{selected.size} of {filteredStats.length} selected</span>
                  {selected.size < filteredStats.length && <button className="cases-select-all-link" onClick={() => setSelected(new Set(filteredStats.map(p => p.id)))}>Select all {filteredStats.length}</button>}
                  {(() => {
                    const canTrigger = [...selected].some(id => { const p = personaStats.find(x=>x.id===id); return p?.phase==="idle"||p?.phase==="stopped"; });
                    const canStop    = [...selected].some(id => { const p = personaStats.find(x=>x.id===id); return p?.phase!=="idle"&&p?.phase!=="done"&&p?.phase!=="stopped"; });
                    const canReset   = [...selected].some(id => { const p = personaStats.find(x=>x.id===id); return p?.phase!=="idle"; });
                    return <>
                      {canTrigger && <button className="btn primary small" onClick={triggerSelected}>Trigger agents</button>}
                      {canStop    && <button className="btn danger small"  onClick={stopSelected}>■ Stop</button>}
                      {canReset   && <button className="btn ghost small"   onClick={resetSelected}>Reset</button>}
                    </>;
                  })()}
                  <button className="btn ghost small" onClick={() => setSelected(new Set())}>Clear</button>
                </>
              )}
            </div>
          </div>

          {/* ── Table ── */}
          <div className="cases-list-card">
            <table className="cases-table">
              <thead>
                <tr>
                  <th className="cases-th-check">
                    <input type="checkbox"
                      checked={pagedStats.length > 0 && pagedStats.every(p => selected.has(p.id))}
                      onChange={toggleAll} />
                  </th>
                  <th>Customer</th>
                  <th>Risk</th>
                  <th>Review type</th>
                  <th>Progress</th>
                  <th>Agent decision</th>
                  <th>Phone call</th>
                  <th>Human decision</th>
                </tr>
              </thead>
              <tbody>
                {pagedStats.map((p) => {
                  const isIdle    = p.phase === "idle" || p.phase === "stopped";
                  const isRunning = !isIdle && p.phase !== "done" && p.phase !== "stopped";
                  const agentDispLabel = p.agentDecision === "auto-close" ? "Auto-close"
                    : p.agentDecision === "exit-sar"   ? "Exit / SAR"
                    : p.agentDecision === "escalate"   ? "Escalate L2"
                    : p.agentDecision === "escalate-human" ? "Escalate"
                    : p.agentDecision || null;
                  const agentDispCls = p.agentDecision === "auto-close" ? "done"
                    : p.agentDecision === "exit-sar" ? "danger"
                    : p.agentDecision ? "attention" : "";
                  const humanConfirmed  = p.humanDecision?.confirmed;
                  const humanSelected   = p.humanDecision?.selected;
                  const humanLabel = humanSelected === "auto-close" ? "Auto-close"
                    : humanSelected === "exit-sar"   ? "Exit / SAR"
                    : humanSelected === "escalate"   ? "Escalate L2"
                    : humanSelected === "escalate-human" ? "Escalate"
                    : null;
                  const isOverride = humanSelected && p.agentDecision && humanSelected !== p.agentDecision;

                  // Progress indicator
                  const progressPhase = p.phase === "idle" ? "Not started"
                    : p.phase === "tier1"    ? "Data collection"
                    : p.phase === "tier2"    ? "Risk analysis"
                    : p.phase === "voice"    ? "Awaiting call"
                    : p.phase === "voice-skip" ? "Post-call"
                    : p.phase === "calling"  ? "Post-call"
                    : p.phase === "reporting"? "Report writing"
                    : p.phase === "sar-gate" ? "SAR gate"
                    : p.phase === "sar"      ? "SAR writing"
                    : p.phase === "done"     ? "Complete"
                    : p.phase === "stopped"  ? "Stopped"
                    : p.phase;

                  const rowCls = [
                    "cases-row",
                    selected.has(p.id)    ? "row-selected"     : "",
                    isRunning             ? "row-running"       : "",
                    p.needsHumanReview    ? "row-needs-review"  : "",
                  ].filter(Boolean).join(" ");

                  return (
                    <tr key={p.id} className={rowCls}>
                      {/* Checkbox */}
                      <td className="cases-td-check">
                        <input type="checkbox" checked={selected.has(p.id)}
                          onChange={e => { e.stopPropagation(); toggleSelect(p.id); }}
                          onClick={e => e.stopPropagation()} />
                      </td>

                      {/* Customer — click to open */}
                      <td className="cases-td-customer" onClick={() => onSelectCase(p.id)}>
                        <div className="cases-row-customer">
                          <div className={`cases-avatar${isRunning ? " avatar-running" : ""}`}>{p.displayInitials}</div>
                          <div>
                            <div className="cases-name">{p.name}</div>
                            <div className="cases-id">{p.id} · {p.segment}</div>
                          </div>
                        </div>
                      </td>

                      {/* Risk */}
                      <td onClick={() => onSelectCase(p.id)}>
                        <span className={`cases-risk-badge risk-${(p.riskRating || "").toLowerCase()}`}>{p.riskRating}</span>
                      </td>

                      {/* Review type */}
                      <td className="cases-td-review" onClick={() => onSelectCase(p.id)}>
                        {p.reviewTypeLabel}
                      </td>

                      {/* Progress — phase label + mini progress bar when running */}
                      <td onClick={() => onSelectCase(p.id)}>
                        <div className="cases-progress">
                          {isIdle ? (
                            <span className="cases-phase idle">{progressPhase}</span>
                          ) : isRunning ? (
                            <div className="cases-progress-running">
                              <div className="cases-progress-top">
                                <span className="cases-phase running">
                                  <span className="cases-phase-dot" />{progressPhase}
                                </span>
                                <span className="cases-progress-count">{p.doneAgents}/{p.totalAgents}</span>
                              </div>
                              <div className="cases-progress-bar-track">
                                <div
                                  className="cases-progress-bar-fill"
                                  style={{ width: p.totalAgents > 0 ? `${Math.round((p.doneAgents / p.totalAgents) * 100)}%` : "0%" }}
                                />
                              </div>
                            </div>
                          ) : (
                            <span className="cases-phase done">Complete</span>
                          )}
                        </div>
                      </td>

                      {/* Agent decision */}
                      <td>
                        {isIdle ? (
                          <button className="cases-action-btn trigger" onClick={e => { e.stopPropagation(); onStartReview(p.id); }}>
                            Trigger agents
                          </button>
                        ) : isRunning ? (
                          <span className="cases-dash muted">Pending…</span>
                        ) : agentDispLabel ? (
                          <span className={`case-status-tag ${agentDispCls}`}>{agentDispLabel}</span>
                        ) : (
                          <span className="cases-dash">—</span>
                        )}
                      </td>

                      {/* Phone call */}
                      <td>
                        {p.callState === null ? (
                          <span className="cases-dash">—</span>
                        ) : p.callState === "awaiting-analyst" ? (
                          <div className="cases-call-actions" onClick={e => e.stopPropagation()}>
                            <button className="cases-action-btn call" onClick={() => onSelectCase(p.id)}>
                              Start call
                            </button>
                            <button className="cases-action-btn skip" onClick={() => onSkipVoiceFromTable(p.id)}>
                              Skip
                            </button>
                          </div>
                        ) : p.callState === "done" ? (
                          <span className="cases-call-done">Call complete</span>
                        ) : p.callState === "skipped" ? (
                          <span className="cases-phase idle">Skipped</span>
                        ) : p.callState === "suppressed" ? (
                          <span className="cases-phase idle">Suppressed</span>
                        ) : p.callState === "recommended" ? (
                          <span className="cases-phase running"><span className="cases-phase-dot" />Pending</span>
                        ) : (
                          <span className="cases-dash">—</span>
                        )}
                      </td>

                      {/* Human decision */}
                      <td className={p.needsHumanReview ? "td-needs-review" : ""} onClick={e => e.stopPropagation()}>
                        {!p.agentDecision ? (
                          <span className="cases-dash">—</span>
                        ) : humanConfirmed ? (
                          <div className="cases-human-done">
                            <span className={`case-status-tag ${humanSelected === "auto-close" ? "done" : humanSelected === "exit-sar" ? "danger" : "attention"}`}>
                              {isOverride ? "Override: " : ""}{humanLabel}
                            </span>
                            {isOverride && <span className="cases-override-badge">Override</span>}
                          </div>
                        ) : (
                          <div className="cases-needs-action">
                            <div className="cases-needs-action-label">
                              <span className="cases-needs-dot" />
                              Action needed
                            </div>
                            <div className="cases-decision-inline">
                              <button
                                className="cases-action-btn confirm"
                                onClick={() => onHumanDecisionFromTable(p.id, { selected: p.agentDecision, confirmed: true, confirmedAt: new Date().toLocaleString() })}
                              >
                                ✓ Confirm
                              </button>
                              <button className="cases-action-btn override" onClick={() => onSelectCase(p.id)}>
                                Override
                              </button>
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* ── Pagination footer ── */}
            <div className="cases-pagination">
              <div className="cases-pagination-info">
                Showing {filteredStats.length === 0 ? 0 : (safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filteredStats.length)} of {filteredStats.length} cases
              </div>
              <div className="cases-pagination-controls">
                <span className="cases-page-size-label">Rows per page</span>
                <select className="cases-page-size-select" value={pageSize} onChange={e => changePageSize(Number(e.target.value))}>
                  {[10, 20, 50, 100].map(n => <option key={n} value={n}>{n}</option>)}
                </select>
                <button className="cases-page-btn" disabled={safePage === 1} onClick={() => setPage(1)}>«</button>
                <button className="cases-page-btn" disabled={safePage === 1} onClick={() => setPage(p => p - 1)}>‹</button>
                <span className="cases-page-indicator">Page {safePage} of {totalPages}</span>
                <button className="cases-page-btn" disabled={safePage === totalPages} onClick={() => setPage(p => p + 1)}>›</button>
                <button className="cases-page-btn" disabled={safePage === totalPages} onClick={() => setPage(totalPages)}>»</button>
              </div>
            </div>
          </div>
        </div>
      ) : (
      <div className="home-inner">

        {/* ── Welcome strip ── */}
        <div className="home-welcome">
          <div>
            <h1 className="home-h1">Good morning, Rhea</h1>
            <div className="home-sub">CDD Workbench · {new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</div>
          </div>
          <button className="btn primary" onClick={() => onTabChange("cases")}>
            View all cases →
          </button>
        </div>

        {/* ── Pipeline strip — the workflow funnel ── */}
        <div className="db-pipeline">
          {[
            { label: "Total",           value: total,        color: "var(--pf-purple-900)", action: null },
            { label: "Not started",     value: notStarted,   color: "var(--pf-ink-400)",    action: "idle" },
            { label: "In progress",     value: inProgress,   color: "var(--pf-purple-600)", action: "running" },
            { label: "Awaiting call",   value: awaitingCall, color: "var(--pf-status-warn)", action: "needs-call" },
            { label: "Needs decision",  value: needsDecision,color: "#E07B00",              action: "needs-decision" },
            { label: "Human confirmed", value: humanDone,    color: "var(--pf-status-ok)",  action: "done" },
          ].map(({ label, value, color, action }, i, arr) => (
            <div key={label} className="db-pipeline-step"
              style={{ cursor: action ? "pointer" : "default" }}
              onClick={() => action && onTabChange("cases")}>
              <div className="db-pipeline-val" style={{ color }}>{value}</div>
              <div className="db-pipeline-label">{label}</div>
              {i < arr.length - 1 && <div className="db-pipeline-arrow">›</div>}
            </div>
          ))}
        </div>

        {/* ── Three-column charts ── */}
        <div className="db-charts-row">

          {/* Agent decisions */}
          <div className="chart-card">
            <div className="chart-card-head">
              <div className="chart-card-title">Agent decisions</div>
              <div className="chart-card-sub">Recommendations so far</div>
            </div>
            {agentDecisionBreakdown.length > 0 ? (
              <div className="chart-donut-row">
                <DonutChart segments={agentDecisionBreakdown} size={110} />
                <div className="chart-legend">
                  {agentDecisionBreakdown.map(s => (
                    <div key={s.label} className="chart-legend-item">
                      <span className="chart-legend-dot" style={{ background: s.color }} />
                      <span className="chart-legend-label">{s.label}</span>
                      <span className="chart-legend-val">{s.value}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : <div className="chart-empty">No agents run yet</div>}
          </div>

          {/* Human decisions */}
          <div className="chart-card">
            <div className="chart-card-head">
              <div className="chart-card-title">Human decisions</div>
              <div className="chart-card-sub">Analyst confirmations</div>
            </div>
            <div className="db-stat-list">
              {[
                { label: "Confirmed agent rec", value: humanConfirmed, color: "var(--pf-status-ok)" },
                { label: "Override",            value: humanOverride,  color: "var(--pf-status-warn)" },
                { label: "Pending",             value: humanPending,   color: "var(--pf-ink-300)" },
              ].map(({ label, value, color }) => (
                <div key={label} className="db-stat-row">
                  <span className="db-stat-dot" style={{ background: color }} />
                  <span className="db-stat-label">{label}</span>
                  <span className="db-stat-val">{value}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Call outcomes */}
          <div className="chart-card">
            <div className="chart-card-head">
              <div className="chart-card-title">Phone call outcomes</div>
              <div className="chart-card-sub">Voice contact decisions</div>
            </div>
            <div className="db-stat-list">
              {[
                { label: "Call conducted",  value: callConducted,  color: "var(--pf-status-ok)" },
                { label: "Skipped",         value: callSkipped,    color: "var(--pf-status-warn)" },
                { label: "Suppressed",      value: callSuppressed, color: "var(--pf-status-danger)" },
                { label: "Awaiting",        value: awaitingCall,   color: "var(--pf-purple-500)" },
              ].map(({ label, value, color }) => (
                <div key={label} className="db-stat-row">
                  <span className="db-stat-dot" style={{ background: color }} />
                  <span className="db-stat-label">{label}</span>
                  <span className="db-stat-val">{value}</span>
                </div>
              ))}
            </div>
          </div>

        </div>

        {/* ── Second row: risk distribution + review type ── */}
        <div className="db-charts-row db-charts-row-2">

          <div className="chart-card">
            <div className="chart-card-head">
              <div className="chart-card-title">Risk distribution</div>
              <div className="chart-card-sub">Queue composition</div>
            </div>
            <div className="chart-donut-row">
              <DonutChart segments={riskBreakdown.filter(r => r.value > 0)} size={110} />
              <div className="chart-legend">
                {riskBreakdown.filter(r => r.value > 0).map(s => (
                  <div key={s.label} className="chart-legend-item">
                    <span className="chart-legend-dot" style={{ background: s.color }} />
                    <span className="chart-legend-label">{s.label}</span>
                    <span className="chart-legend-val">{s.value}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="chart-card">
            <div className="chart-card-head">
              <div className="chart-card-title">Review type</div>
              <div className="chart-card-sub">Queue composition</div>
            </div>
            <BarChart data={reviewTypeData} color="rgba(46,10,107,0.55)" height={90} />
          </div>

        </div>

        {/* ── Recent activity ── */}
        {recentActivity.length > 0 && (
          <div className="activity-card">
            <div className="activity-head">
              <div className="chart-card-title">Active cases</div>
              <div className="chart-card-sub">Cases currently in progress · click to open</div>
            </div>
            <table className="activity-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Risk</th>
                  <th>Progress</th>
                  <th>Agent decision</th>
                  <th>Human decision</th>
                </tr>
              </thead>
              <tbody>
                {recentActivity.map(p => {
                  const agentLabel = p.agentDecision === "auto-close" ? "Auto-close"
                    : p.agentDecision === "exit-sar" ? "Exit / SAR"
                    : p.agentDecision === "escalate" ? "Escalate L2"
                    : p.agentDecision || null;
                  const agentCls = p.agentDecision === "auto-close" ? "done"
                    : p.agentDecision === "exit-sar" ? "danger"
                    : p.agentDecision ? "attention" : "";
                  const humanLabel = p.humanDecision?.confirmed
                    ? (p.humanDecision.selected === "auto-close" ? "Auto-close"
                      : p.humanDecision.selected === "exit-sar" ? "Exit / SAR"
                      : p.humanDecision.selected === "escalate" ? "Escalate L2"
                      : p.humanDecision.selected)
                    : null;
                  const progressLabel = p.phase === "tier1" ? "Data collection"
                    : p.phase === "tier2" ? "Risk analysis"
                    : p.phase === "voice" ? "Awaiting call"
                    : p.phase === "calling" ? "Post-call"
                    : p.phase === "reporting" ? "Report writing"
                    : p.phase === "sar-gate" ? "SAR gate"
                    : p.phase === "sar" ? "SAR writing"
                    : p.phase === "done" ? "Complete"
                    : p.phase;
                  return (
                    <tr key={p.id} onClick={() => onSelectCase(p.id)} className="activity-row">
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <div className="cases-avatar" style={{ width: 24, height: 24, fontSize: 10 }}>{p.displayInitials}</div>
                          <div>
                            <div className="activity-name">{p.name}</div>
                            <div style={{ fontSize: 11, color: "var(--pf-ink-400)" }}>{p.id}</div>
                          </div>
                        </div>
                      </td>
                      <td><span className={`cases-risk-badge risk-${(p.riskRating||"").toLowerCase()}`}>{p.riskRating}</span></td>
                      <td>
                        <span className={`cases-phase ${p.phase === "done" ? "done" : "running"}`}>
                          {p.phase !== "done" && <span className="cases-phase-dot" />}
                          {progressLabel}
                        </span>
                      </td>
                      <td>{agentLabel ? <span className={`case-status-tag ${agentCls}`}>{agentLabel}</span> : <span className="cases-dash">—</span>}</td>
                      <td>{humanLabel ? <span className="case-status-tag done">{humanLabel}</span> : <span className="cases-dash">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

      </div>
      )}
      </div>
    </div>
  );
}

// ─── Main workbench ───────────────────────────────────────────────────────────
function Workbench() {
  const [selectedId, setSelectedId] = useState("home");
  const [caseStates, setCaseStates] = useState({});
  const [agentDetail, setAgentDetail] = useState(null);
  const [mockVoiceActive, setMockVoiceActive] = useState(false);
  const [cfTab, setCfTab] = useState("report");
  // Persisted across case navigation
  const [caseListFilter, setCaseListFilter] = useState("all");
  const [caseListPageSize, setCaseListPageSize] = useState(10);
  const [caseListPage, setCaseListPage] = useState(1);
  // Harness state — lifted so it survives tab switches
  const [harnessStep,        setHarnessStep]        = useState(1);
  const [harnessSelectedCases, setHarnessSelectedCases] = useState(null); // null = use all
  const [harnessConfig,      setHarnessConfig]      = useState({ startCases: 1, stepCases: 2, maxCases: 10, maxTimeMin: 10, staggerMs: 500, numCycles: 3 });
  const [harnessRunning,     setHarnessRunning]     = useState(false);
  const [harnessCurrentCycle,setHarnessCurrentCycle]= useState(0);
  const [harnessTotalCycles, setHarnessTotalCycles] = useState(0);
  const [harnessLiveCases,   setHarnessLiveCases]   = useState({});
  const [harnessCycleLog,    setHarnessCycleLog]    = useState([]);
  const [harnessScheduleQueue, setHarnessScheduleQueue] = useState([]); // [{id, label, config, nextAt, days, hour, minute, timerRef}]
  const harnessCancelRef = useRef(false);
  const harnessJobIdRef  = useRef(null);
  const cancelRef     = useRef({});
  const saveTimers    = useRef({});
  const voiceResolvers = useRef({}); // { personaId: (result) => void }

  useEffect(() => {
    const restored = {};
    for (const p of PERSONAS) {
      const cached = loadCase(p.id);
      if (cached) restored[p.id] = cached;
    }
    setCaseStates(restored);
  }, []);

  // "home"/"list" = main page; a real persona ID = case detail
  const inCaseView2 = !!selectedId && selectedId !== "home" && selectedId !== "list";
  const persona = PERSONAS.find((p) => p.id === selectedId);
  const cs = caseStates[selectedId] || { phase: "idle", agents: {}, aggregate: null };

  // Internal state writer — always works, used by stopCase/resetCase
  const forceSetCS = useCallback((personaId, updater) => {
    setCaseStates((prev) => {
      const cur = prev[personaId] || { phase: "idle", agents: {}, aggregate: { agents: {} } };
      const next = typeof updater === "function" ? updater(cur) : updater;
      clearTimeout(saveTimers.current[personaId]);
      saveTimers.current[personaId] = setTimeout(() => saveCase(personaId, next), 200);
      return { ...prev, [personaId]: next };
    });
  }, []);

  // Agent-safe writer — dropped after case is cancelled to prevent stale overwrites
  const setCS = useCallback((personaId, updater) => {
    if (cancelRef.current[personaId] === true) return;
    forceSetCS(personaId, updater);
  }, [forceSetCS]);

  async function startReview(personaId) {
    const p = PERSONAS.find((x) => x.id === personaId);

    cancelRef.current[personaId] = false;
    const cancelled = () => cancelRef.current[personaId];

    const envelope = buildCaseEnvelope(p);
    setCS(personaId, {
      phase: "tier1",
      agents: Object.fromEntries([...TIER1, ...TIER2, ...TIER3, ...TIER_SAR].map((a) => [a.key, { status: "idle" }])),
      aggregate: { envelope, agents: {} },
      voicePreCall: null,
      voiceComplete: false,
      realTranscript: [],
    });

    // Capture tier1 outputs in-closure — avoids stale localStorage reads
    const tier1OutputsMap = {};

    // Tier 1 — all real PF agents via SSE, progress events stored per agent
    const tier1 = TIER1.map(async (def) => {
      if (cancelled()) return;
      const startedAt = new Date().toISOString();
      setCS(personaId, (cur) => ({
        ...cur,
        agents: { ...cur.agents, [def.key]: { status: "running", liveEvents: [], startedAt } },
      }));

      let out = null;
      let lastErr;
      for (let attempt = 0; attempt <= 2; attempt++) {
        if (cancelled()) return;
        if (attempt > 0) {
          console.warn(`[${def.key}] retrying in 5 min (attempt ${attempt + 1})…`);
          // Wait 5 minutes but bail immediately if cancelled
          await new Promise(r => { const t = setTimeout(r, 300_000); if (cancelled()) { clearTimeout(t); r(); } });
          if (cancelled()) return;
        }
        try {
          out = await callRealAgentStream(def.key, p, (event) => {
            if (cancelled()) return;
            setCS(personaId, (cur) => {
              const agentState = cur.agents[def.key] || { status: "running", liveEvents: [] };
              const prev = agentState.liveEvents || [];
              return { ...cur, agents: { ...cur.agents, [def.key]: { ...agentState, liveEvents: [...prev, event] } } };
            });
          });
          lastErr = null;
          break; // success
        } catch (err) {
          lastErr = err;
          console.warn(`[${def.key}] attempt ${attempt + 1} failed: ${err.message}`);
        }
      }

      if (cancelled()) return;
      if (lastErr) {
        console.error(`[${def.key}] FAILED after retries:`, lastErr.message);
        setCS(personaId, (cur) => ({
          ...cur,
          agents: { ...cur.agents, [def.key]: { status: "complete", liveEvents: cur.agents[def.key]?.liveEvents || [], output: { headline: `Error: ${lastErr.message}`, severity: "danger", summary: lastErr.message, elapsedMs: 0 } } },
        }));
        return;
      }
      // Store in closure map for immediate use by getTier1()
      if (out) {
        const { rawPfResponse, rawInput, _raw, ...clean } = out;
        tier1OutputsMap[def.key] = clean;
      }
      setCS(personaId, (cur) => ({
        ...cur,
        agents: {
          ...cur.agents,
          [def.key]: { status: "complete", liveEvents: cur.agents[def.key]?.liveEvents || [], output: out },
        },
        aggregate: { ...cur.aggregate, agents: { ...cur.aggregate.agents, [def.key]: out } },
      }));
    });
    await Promise.all(tier1);
    if (cancelled()) return;

    // Helper: run a Tier 2/3 agent with SSE, retry up to 2× on transient errors
    async function runTier2(agentKey, payload, maxRetries = 2) {
      if (cancelled()) return null;
      const startedAt = new Date().toISOString();
      setCS(personaId, (cur) => ({
        ...cur,
        agents: { ...cur.agents, [agentKey]: { status: "running", liveEvents: [], startedAt } },
      }));

      let lastErr;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (cancelled()) return null;
        if (attempt > 0) {
          setCS(personaId, (cur) => ({
            ...cur,
            agents: { ...cur.agents, [agentKey]: { ...cur.agents[agentKey],
              liveEvents: [...(cur.agents[agentKey]?.liveEvents || []),
                { type: "retry", tool_name: agentKey, status: `Retrying in 5 min (attempt ${attempt + 1})…` }] } },
          }));
          // 5-minute wait; bail immediately on cancel
          await new Promise(r => { const t = setTimeout(r, 300_000); if (cancelled()) { clearTimeout(t); r(); } });
          if (cancelled()) return null;
        }

        try {
          const out = await callTier2AgentStream(agentKey, payload, (event) => {
            if (cancelled()) return;
            setCS(personaId, (cur) => {
              const prev = cur.agents[agentKey]?.liveEvents || [];
              return { ...cur, agents: { ...cur.agents, [agentKey]: { ...cur.agents[agentKey], liveEvents: [...prev, event] } } };
            });
          });
          // Success — store and return
          if (cancelled()) return null;
          setCS(personaId, (cur) => ({
            ...cur,
            agents: { ...cur.agents, [agentKey]: { status: "complete", liveEvents: cur.agents[agentKey]?.liveEvents || [], output: out } },
            aggregate: { ...cur.aggregate, agents: { ...cur.aggregate.agents, [agentKey]: out } },
          }));
          return out;
        } catch (err) {
          lastErr = err;
          console.warn(`[${agentKey}] attempt ${attempt + 1} failed: ${err.message}`);
        }
      }

      // All retries exhausted
      console.error(`[${agentKey}] FAILED after ${maxRetries + 1} attempts:`, lastErr.message);
      if (cancelled()) return null;
      setCS(personaId, (cur) => ({
        ...cur,
        agents: {
          ...cur.agents,
          [agentKey]: {
            status: "complete",
            liveEvents: cur.agents[agentKey]?.liveEvents || [],
            output: {
              headline: `Error: ${lastErr.message}`,
              severity: "danger",
              summary: lastErr.message,
              elapsedMs: Date.now() - new Date(startedAt).getTime(),
              completedAt: new Date().toISOString(),
            },
          },
        },
      }));
      return null;
    }

    // Get current tier1 aggregate snapshot — reads from closure map populated above,
    // which is always fresh (no localStorage read, no stale closure issue)
    const getTier1 = () => ({ ...tier1OutputsMap });

    // Tier 2a — Vulnerability + Risk Scoring in parallel (both only need Tier 1)
    setCS(personaId, (cur) => ({ ...cur, phase: "tier2" }));

    const tier1Outputs = getTier1();
    const [vulnOut, riskOut] = await Promise.all([
      runTier2("vulnerability", { tier1Outputs }),
      runTier2("risk_scoring",  { tier1Outputs }),
    ]);
    if (cancelled()) return;

    // Tier 2b — Pre-Call needs both Tier 2a outputs
    const preCallOut = await runTier2("pre_call", {
      tier1Outputs,
      vulnerabilityOutput: vulnOut?.structured || vulnOut || {},
      riskScoringOutput:   riskOut?.structured || riskOut || {},
    });
    if (cancelled()) return;

    // Voice gate — driven by real pre_call output
    const shouldCall = preCallOut?.structured?.shouldCall ?? false;
    let voiceTranscriptForPostCall = null;

    if (shouldCall) {
      setCS(personaId, (cur) => ({
        ...cur,
        phase: "voice",
        voicePreCall: preCallOut?.structured || preCallOut,
        voiceSkippedByAnalyst: false,
        agents: { ...cur.agents, voice_call: { status: "running", liveEvents: [], startedAt: new Date().toISOString() } },
      }));
      // Wait for voice completion via resolver — no localStorage polling
      const voiceResult = await new Promise((resolve) => {
        voiceResolvers.current[personaId] = resolve;
        // Fallback: if cancelled externally, resolve immediately
        const check = setInterval(() => { if (cancelled()) { clearInterval(check); resolve({ skipped: true, transcript: [] }); } }, 500);
        voiceResolvers.current[`${personaId}_cleanup`] = () => clearInterval(check);
      });
      delete voiceResolvers.current[personaId];
      if (voiceResolvers.current[`${personaId}_cleanup`]) {
        voiceResolvers.current[`${personaId}_cleanup`]();
        delete voiceResolvers.current[`${personaId}_cleanup`];
      }
      if (cancelled()) return;
      if (voiceResult.skipped) {
        setCS(personaId, (cur) => ({
          ...cur,
          agents: { ...cur.agents, voice_call: { status: "skipped", liveEvents: [] } },
        }));
        voiceTranscriptForPostCall = [];
      } else {
      const realTranscript = voiceResult.transcript || [];
      voiceTranscriptForPostCall = realTranscript;
      setCS(personaId, (cur) => ({
        ...cur,
        aggregate: { ...cur.aggregate, voice_transcript: realTranscript },
        agents: {
          ...cur.agents,
          voice_call: {
            status: "complete",
            liveEvents: [],
            output: {
              headline: `${realTranscript.length} turns · call complete`,
              severity: "ok",
              summary: `ElevenLabs call completed. ${realTranscript.filter(t => t.speaker === "customer").length} customer turns captured.`,
              elapsedMs: null,
              completedAt: new Date().toISOString(),
            },
          },
        },
      }));
      } // end else (not skipped by analyst)
    } else {
      setCS(personaId, (cur) => ({
        ...cur,
        phase: "voice-skip",
        voicePreCall: preCallOut?.structured || preCallOut,
        agents: {
          ...cur.agents,
          voice_call: { status: "skipped", liveEvents: [] },
        },
      }));
      await new Promise((r) => setTimeout(r, 600));
      if (cancelled()) return;
    }

    // Was a call actually conducted? (shouldCall=true AND analyst didn't skip)
    const callWasConducted = shouldCall && (voiceTranscriptForPostCall?.length > 0);

    const fullAggregate = {
      caseEnvelope: loadCase(personaId)?.aggregate?.envelope,
      tier1Outputs: getTier1(),
      vulnerability: vulnOut?.structured || {},
      riskScoring:   riskOut?.structured || {},
      preCall:       preCallOut?.structured || {},
      voiceTranscript: callWasConducted ? voiceTranscriptForPostCall : [],
      callWasConducted,
    };

    if (callWasConducted) {
      // Post-call agent only runs when a real call happened
      setCS(personaId, (cur) => ({ ...cur, phase: "calling" }));
      await runTier2("post_call", fullAggregate);
      if (cancelled()) return;
    } else {
      // No call — skip post_call agent entirely
      setCS(personaId, (cur) => ({
        ...cur,
        phase: "reporting",
        agents: {
          ...cur.agents,
          post_call: { status: "skipped", output: { headline: "No call conducted", severity: "ok", summary: "Voice call was not triggered for this case." } },
        },
      }));
    }

    // Report writer — runs after post_call (or skipping it) with full aggregate
    setCS(personaId, (cur) => ({ ...cur, phase: "reporting" }));
    await runTier2("report", fullAggregate);
    if (cancelled()) return;

    // SAR writer — gate: wait for analyst to opt in or skip
    const freshSnapshot = loadCase(personaId)?.aggregate?.agents || {};
    const postCallAgent = freshSnapshot?.post_call;
    const reportAgent   = freshSnapshot?.report;
    const postCallDisp  = postCallAgent?.structured?.disposition
      || postCallAgent?.disposition
      || reportAgent?.structured?.reportDoc?.disposition
      || reportAgent?.structured?.disposition
      || null;
    if (postCallDisp === "exit-sar") {
      setCS(personaId, (cur) => ({ ...cur, phase: "sar-gate" }));
      // Wait for analyst to invoke/skip SAR via resolver — no localStorage polling
      const sarDecision = await new Promise((resolve) => {
        voiceResolvers.current[`sar_${personaId}`] = resolve;
        // Cancellation fallback
        const check = setInterval(() => { if (cancelled()) { clearInterval(check); resolve("skip"); } }, 500);
        voiceResolvers.current[`sar_${personaId}_cleanup`] = () => clearInterval(check);
      });
      const sarCleanup = voiceResolvers.current[`sar_${personaId}_cleanup`];
      if (sarCleanup) { sarCleanup(); delete voiceResolvers.current[`sar_${personaId}_cleanup`]; }
      delete voiceResolvers.current[`sar_${personaId}`];
      if (cancelled()) return;
      if (sarDecision === "invoke") {
        setCS(personaId, (cur) => ({ ...cur, phase: "sar" }));

        // Build SAR payload from freshest localStorage state (post_call + report now complete)
        const freshCase = loadCase(personaId);
        function stripRaw(obj) {
          if (!obj) return {};
          const { rawPfResponse, rawInput, _raw, ...rest } = obj;
          return rest;
        }
        const freshTier1 = {};
        for (const d of TIER1) {
          const s = freshCase?.aggregate?.agents?.[d.key];
          if (s) { const { rawPfResponse, rawInput, _raw, ...clean } = s; freshTier1[d.key] = clean; }
        }
        const freshVuln     = stripRaw(freshCase?.aggregate?.agents?.vulnerability);
        const freshRisk     = stripRaw(freshCase?.aggregate?.agents?.risk_scoring);
        const freshPreCall  = stripRaw(freshCase?.aggregate?.agents?.pre_call);
        const freshPostCall = stripRaw(freshCase?.aggregate?.agents?.post_call);
        const freshReport   = stripRaw(freshCase?.aggregate?.agents?.report);

        const sarPayload = {
          caseEnvelope:        freshCase?.aggregate?.envelope || fullAggregate.caseEnvelope,
          tier1Outputs:        freshTier1,
          vulnerabilityOutput: freshVuln?.structured || freshVuln || fullAggregate.vulnerability,
          riskScoringOutput:   freshRisk?.structured || freshRisk || fullAggregate.riskScoring,
          preCallOutput:       freshPreCall?.structured || freshPreCall || fullAggregate.preCall,
          callResult:          { voiceTranscript: fullAggregate.voiceTranscript },
          postCallOutput:      freshPostCall?.structured || freshPostCall || {},
          reportWriterOutput:  freshReport?.structured || freshReport || {},
          sarRequired:         postCallDisp === "exit-sar",
        };
        await runTier2("sar", sarPayload);
        if (cancelled()) return;
      } else {
        setCS(personaId, (cur) => ({
          ...cur,
          agents: { ...cur.agents, sar: { status: "skipped", liveEvents: [] } },
        }));
      }
    }

    setCS(personaId, (cur) => ({ ...cur, phase: "done" }));
  }

  function stopCase(personaId) {
    cancelRef.current[personaId] = true;
    setMockVoiceActive(false);
    // Unblock any pending voice wait
    const vr = voiceResolvers.current[personaId];
    if (vr) { vr({ skipped: true, transcript: [] }); delete voiceResolvers.current[personaId]; }
    // Unblock any pending SAR gate wait
    const sr = voiceResolvers.current[`sar_${personaId}`];
    if (sr) { sr("skip"); delete voiceResolvers.current[`sar_${personaId}`]; }
    // Use forceSetCS — setCS is now blocked because cancelRef is true
    forceSetCS(personaId, (cur) => ({ ...cur, phase: "stopped" }));
  }

  function resetCase(personaId) {
    cancelRef.current[personaId] = true;
    setMockVoiceActive(false);
    // Unblock any pending voice wait
    const vr = voiceResolvers.current[personaId];
    if (vr) vr({ skipped: true, transcript: [] });
    clearCase(personaId);
    const freshState = {
      phase: "idle",
      agents: Object.fromEntries(
        [...TIER1, ...TIER2, ...TIER3, ...TIER_SAR].map((a) => [a.key, { status: "idle" }])
      ),
      aggregate: null,
      voicePreCall: null,
      voiceComplete: false,
      realTranscript: [],
      sarInvoked: false,
      sarSkipped: false,
    };
    setCaseStates((prev) => ({ ...prev, [personaId]: freshState }));
  }

  function onVoiceComplete(personaId, transcript) {
    setCS(personaId, (cur) => ({ ...cur, voiceComplete: true, realTranscript: transcript || [] }));
    setMockVoiceActive(false);
    // Unblock startReview voice wait
    const resolve = voiceResolvers.current[personaId];
    if (resolve) resolve({ skipped: false, transcript: transcript || [] });
  }

  function onSkipVoice(personaId) {
    setCS(personaId, (cur) => ({ ...cur, voiceSkippedByAnalyst: true }));
    setMockVoiceActive(false);
    // Unblock startReview voice wait
    const resolve = voiceResolvers.current[personaId];
    if (resolve) resolve({ skipped: true, transcript: [] });
  }

  function onInvokeSAR(personaId) {
    setCS(personaId, (cur) => ({ ...cur, sarInvoked: true }));
    const r = voiceResolvers.current[`sar_${personaId}`];
    if (r) { r("invoke"); delete voiceResolvers.current[`sar_${personaId}`]; }
  }

  function onSkipSAR(personaId) {
    setCS(personaId, (cur) => ({ ...cur, sarSkipped: true }));
    const r = voiceResolvers.current[`sar_${personaId}`];
    if (r) { r("skip"); delete voiceResolvers.current[`sar_${personaId}`]; }
  }

  async function runSarManually(personaId) {
    const sarRunState = caseStates[personaId]?.agents?.sar;
    if (sarRunState?.status === "running") return;

    cancelRef.current[personaId] = false;
    const cancelToken = { cancelled: false };
    const cancelled = () => cancelToken.cancelled || cancelRef.current[personaId];

    setCS(personaId, (cur) => ({ ...cur, phase: "sar" }));

    const freshCase = loadCase(personaId);
    function stripRaw(obj) {
      if (!obj) return {};
      const { rawPfResponse, rawInput, _raw, ...rest } = obj;
      return rest;
    }
    const freshTier1 = {};
    for (const d of TIER1) {
      const s = freshCase?.aggregate?.agents?.[d.key];
      if (s) { const { rawPfResponse, rawInput, _raw, ...clean } = s; freshTier1[d.key] = clean; }
    }
    const freshVuln     = stripRaw(freshCase?.aggregate?.agents?.vulnerability);
    const freshRisk     = stripRaw(freshCase?.aggregate?.agents?.risk_scoring);
    const freshPreCall  = stripRaw(freshCase?.aggregate?.agents?.pre_call);
    const freshPostCall = stripRaw(freshCase?.aggregate?.agents?.post_call);
    const freshReport   = stripRaw(freshCase?.aggregate?.agents?.report);

    const postCallDisp  = freshPostCall?.structured?.disposition || freshPostCall?.disposition || "";

    const sarPayload = {
      caseEnvelope:        freshCase?.aggregate?.envelope || {},
      tier1Outputs:        freshTier1,
      vulnerabilityOutput: freshVuln?.structured  || freshVuln  || {},
      riskScoringOutput:   freshRisk?.structured  || freshRisk  || {},
      preCallOutput:       freshPreCall?.structured || freshPreCall || {},
      callResult:          { voiceTranscript: freshCase?.realTranscript || [] },
      postCallOutput:      freshPostCall?.structured || freshPostCall || {},
      reportWriterOutput:  freshReport?.structured  || freshReport  || {},
      sarRequired:         postCallDisp === "exit-sar",
    };

    const startedAt = new Date().toISOString();
    setCS(personaId, (cur) => ({
      ...cur,
      agents: { ...cur.agents, sar: { status: "running", liveEvents: [], startedAt } },
    }));

    try {
      const out = await callTier2AgentStream("sar", sarPayload, (event) => {
        if (cancelled()) return;
        setCS(personaId, (cur) => {
          const prev = cur.agents.sar?.liveEvents || [];
          return { ...cur, agents: { ...cur.agents, sar: { ...cur.agents.sar, liveEvents: [...prev, event] } } };
        });
      });
      if (cancelled()) return;
      setCS(personaId, (cur) => ({
        ...cur,
        phase: "done",
        agents: { ...cur.agents, sar: { status: "complete", liveEvents: cur.agents.sar?.liveEvents || [], output: out } },
        aggregate: { ...cur.aggregate, agents: { ...cur.aggregate?.agents, sar: out } },
      }));
    } catch (err) {
      if (cancelled()) return;
      setCS(personaId, (cur) => ({
        ...cur,
        phase: "done",
        agents: { ...cur.agents, sar: { status: "complete", liveEvents: cur.agents.sar?.liveEvents || [], output: { headline: `Error: ${err.message}`, severity: "danger", summary: err.message } } },
      }));
    }
  }

  let stripLabel = "Idle", stripDetail = "Press Start review to orchestrate all agents.", stripSpinner = false;
  if (cs.phase === "tier1")       { stripLabel = "Data collection · running";       stripDetail = "7 data agents running in parallel"; stripSpinner = true; }
  else if (cs.phase === "tier2")      { stripLabel = "Reasoning · running";             stripDetail = "Vulnerability + Risk Scoring, then Pre-Call"; stripSpinner = true; }
  else if (cs.phase === "voice")      { stripLabel = "Voice contact";                   stripDetail = "Awaiting analyst to complete call or skip"; stripSpinner = true; }
  else if (cs.phase === "voice-skip") { stripLabel = "Voice contact skipped";           stripDetail = cs.voicePreCall?.rationale || "Routed without voice"; }
  else if (cs.phase === "calling")    { stripLabel = "Post-call integration · running"; stripDetail = "Integrating evidence and issuing final disposition"; stripSpinner = true; }
  else if (cs.phase === "reporting")  { stripLabel = "Report writer · running";          stripDetail = "Generating narrative case report"; stripSpinner = true; }
  else if (cs.phase === "sar-gate")   { stripLabel = "SAR writer · awaiting analyst";     stripDetail = "Run SAR or skip below"; stripSpinner = false; }
  else if (cs.phase === "sar")        { stripLabel = "SAR writer · running";              stripDetail = "Generating Suspicious Activity Report"; stripSpinner = true; }
  else if (cs.phase === "stopped")    { stripLabel = "Stopped";                         stripDetail = "Review paused · partial results shown below"; }
  else if (cs.phase === "done")       { stripLabel = "Complete";                         stripDetail = "All agents complete · case file ready"; }

  // "home"/"list" = main page, persona ID = case detail
  const inCaseView = !!selectedId && selectedId !== "home" && selectedId !== "list" && selectedId !== "testing" && selectedId !== "live" && selectedId !== "settings";

  return (
    <div className="app">
      <TopBar />

      {/* ── Main page — dashboard + cases list ── */}
      {!inCaseView && (
        <HomeDashboard
          caseStates={caseStates}
          onSelectCase={(id) => { setSelectedId(id); setMockVoiceActive(false); setCfTab("report"); }}
          activeTab={selectedId === "home" || !selectedId ? "dashboard" : selectedId === "list" ? "cases" : selectedId === "testing" ? "testing" : selectedId === "live" ? "live" : selectedId === "settings" ? "settings" : "cases"}
          onTabChange={(tab) => setSelectedId(tab === "dashboard" ? "home" : tab === "testing" ? "testing" : tab === "live" ? "live" : tab === "settings" ? "settings" : "list")}
          onStartReview={(id) => startReview(id)}
          onStopCase={(id) => stopCase(id)}
          onResetCase={(id) => resetCase(id)}
          onSkipVoiceFromTable={(id) => onSkipVoice(id)}
          onHumanDecisionFromTable={(id, dec) => setCS(id, (cur) => ({ ...cur, humanDecision: dec }))}
          filter={caseListFilter}        setFilter={setCaseListFilter}
          pageSize={caseListPageSize}    setPageSize={setCaseListPageSize}
          page={caseListPage}            setPage={setCaseListPage}
          harnessProps={{
            step: harnessStep, setStep: setHarnessStep,
            selectedCases: harnessSelectedCases, setSelectedCases: setHarnessSelectedCases,
            config: harnessConfig, setConfig: setHarnessConfig,
            running: harnessRunning, setRunning: setHarnessRunning,
            currentCycle: harnessCurrentCycle, setCurrentCycle: setHarnessCurrentCycle,
            totalCycles: harnessTotalCycles, setTotalCycles: setHarnessTotalCycles,
            liveCases: harnessLiveCases, setLiveCases: setHarnessLiveCases,
            cycleLog: harnessCycleLog, setCycleLog: setHarnessCycleLog,
            scheduleQueue: harnessScheduleQueue, setScheduleQueue: setHarnessScheduleQueue,
            cancelRef: harnessCancelRef,
          jobIdRef: harnessJobIdRef,
          }}
        />
      )}

      {/* ── Case detail view — no sidebar ── */}
      {inCaseView && (
      <>
      {/* Sticky back button — always visible regardless of scroll */}
      <button
        className="btn-back-fixed"
        onClick={() => { setSelectedId("list"); setMockVoiceActive(false); }}
      >
        ← Back
      </button>
      <main className="workbench workbench-full">
        <div className="case-header">
          <div style={{ display: "flex", alignItems: "flex-start", gap: 16 }}>
            <div>
              <h1>{persona.name}</h1>
              <div className="pill-row">
                <span className="pill">{persona.reviewTypeLabel}</span>
                <span className="pill outline">Current Risk Bucket · {persona.riskRating}</span>
                {persona.tenure && <span className="pill outline">Tenure · {persona.tenure}</span>}
                <span className="pill outline">{persona.id}</span>
              </div>
            </div>
          </div>
          <div className="cta-group">
              {cs.phase === "idle" && (
                <button className="btn primary" onClick={() => startReview(persona.id)}>
                  Start review <span className="arrow">↗</span>
                </button>
              )}
              {cs.phase === "stopped" && (
                <>
                  <button className="btn primary" onClick={() => startReview(persona.id)}>
                    Restart <span className="arrow">↗</span>
                  </button>
                  <button className="btn ghost" onClick={() => resetCase(persona.id)}>
                    Reset
                  </button>
                </>
              )}
              {!["idle", "stopped", "done"].includes(cs.phase) && (
                <button className="btn danger" onClick={() => stopCase(persona.id)}>
                  ■ Stop
                </button>
              )}
              {cs.phase === "done" && (
                <button className="btn ghost" onClick={() => resetCase(persona.id)}>
                  Reset case
                </button>
              )}
            </div>
          </div>

          {/* Customer brief — always visible */}
          <div className="customer-brief">
            <div className="brief-grid">
              {[
                { label: "Occupation",      value: persona.occupation || "—" },
                { label: "Employer",        value: persona.employer || "—" },
                { label: "Segment",         value: persona.segment },
              ].map(({ label, value }) => (
                <div key={label} className="brief-field">
                  <div className="brief-label">{label}</div>
                  <div className="brief-value">{value}</div>
                </div>
              ))}
            </div>
          </div>

          {cs.phase !== "idle" && cs.phase !== undefined && (
            <div className={`run-status-strip${cs.phase === "stopped" ? " stopped" : ""}`}>
              {stripSpinner && <div className="rs-spinner" />}
              <div className="rs-label">{stripLabel}</div>
              <div className="rs-detail">· {stripDetail}</div>
            </div>
          )}

          {/* ── Case file tabs ── */}
          <div className="cf-tabs">
            <button className={`cf-tab${cfTab === "report" ? " active" : ""}`} onClick={() => setCfTab("report")}>
              Report
            </button>
            <button className={`cf-tab${cfTab === "agents" ? " active" : ""}`} onClick={() => setCfTab("agents")}>
              Agents
              {Object.values(cs.agents || {}).some(a => a?.status === "running") && (
                <span className="cf-tab-dot" />
              )}
            </button>
          </div>

          {/* ── Tab: Report ── */}
          {cfTab === "report" && (
            <CaseFile
              persona={persona}
              agg={cs.aggregate || { agents: {} }}
              humanDecision={cs.humanDecision || {}}
              onHumanDecision={(dec) => setCS(selectedId, (cur) => ({ ...cur, humanDecision: dec }))}
            />
          )}

          {/* ── Tab: Agents ── */}
          {cfTab === "agents" && (
            <AgentWorkflow
              cs={cs}
              persona={persona}
              onOpen={setAgentDetail}
              onVoiceComplete={onVoiceComplete}
              onSkipVoice={onSkipVoice}
              mockVoiceActive={mockVoiceActive}
              onSkipToMock={() => setMockVoiceActive(true)}
              onInvokeSAR={onInvokeSAR}
              onSkipSAR={onSkipSAR}
              runSarManually={runSarManually}
              selectedId={selectedId}
            />
          )}
        </main>
      </>
      )}

      {agentDetail && inCaseView && cs.agents[agentDetail]?.output && (
        <AgentDetailDrawer
          agentKey={agentDetail}
          output={cs.agents[agentDetail].output}
          liveEvents={cs.agents[agentDetail]?.liveEvents || []}
          onClose={() => setAgentDetail(null)}
        />
      )}

    </div>
  );
}
