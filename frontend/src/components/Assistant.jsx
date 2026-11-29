/* Vigil: the assistant in the bottom-right corner of every signed-in page.
   It asks POST /api/assistant/ask, which answers from the signed-in bank's own cases and
   from how the product works. Three sizes: a corner box, a side panel (a quarter of the
   window) and full screen. The conversation lasts for the browser session; the size is remembered. */
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../auth/api.js';

export const ASSISTANT_NAME = 'Vigil';
const CHAT_KEY = 'pf-fincrime-vigil-chat', MODE_KEY = 'pf-fincrime-vigil-mode', CONV_KEY = 'pf-fincrime-vigil-conversation';
const AGENT_WAIT_MS = 90000;   // how long to wait for the conversational digital expert before showing the built-in answer
const MODES = [
    { id: 'corner', label: 'Corner box', d: 'M4 5h16v14H4zM12 12h7v6h-7z' },
    { id: 'side', label: 'Side panel (quarter of the window)', d: 'M4 5h16v14H4zM15 5v14' },
    { id: 'full', label: 'Full screen', d: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5' },
];
const HELLO = {
    from: 'bot',
    text: `I'm **${ASSISTANT_NAME}**, your FinCrime assistant. Ask me about a case, your queue, or how to do something in the product.\nI answer from your bank's own records and I do not decide cases.`,
    suggestions: ['Which cases are waiting for a decision?', 'Give me an overview of my cases', 'How do I approve a gate?', 'What are the six stages?'],
};

const read = (store, key, fallback) => { try { const v = store.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
const write = (store, key, value) => { try { store.setItem(key, JSON.stringify(value)); } catch { /* storage is a convenience only */ } };

const Svg = ({ d, size = 16, sw = 1.9 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
/** The mark: a shield with a spark, for a watchful assistant. */
const Mark = ({ size = 20 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 2.5l7.5 3v6.2c0 4.6-3.1 8-7.5 9.8-4.4-1.8-7.5-5.2-7.5-9.8V5.5l7.5-3z" fill="currentColor" opacity=".22" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M12 7.2l1.2 3.1 3.1 1.2-3.1 1.2L12 15.8l-1.2-3.1-3.1-1.2 3.1-1.2L12 7.2z" fill="currentColor" />
    </svg>
);

/** **bold** inside a line, as React nodes (never as HTML). */
function inline(text) {
    return String(text).split(/(\*\*[^*]+\*\*)/g).map((part, i) => (/^\*\*[^*]+\*\*$/.test(part) ? <b key={i}>{part.slice(2, -2)}</b> : part));
}
/** Paragraphs and "- " bullet lists. */
function Rich({ text }) {
    const blocks = [];
    String(text || '').split('\n').forEach(line => {
        const bullet = /^\s*[-•]\s+/.test(line);
        const body = line.replace(/^\s*[-•]\s+/, '');
        if (!body.trim()) return;
        const last = blocks[blocks.length - 1];
        if (bullet && last && last.list) last.items.push(body);
        else if (bullet) blocks.push({ list: true, items: [body] });
        else blocks.push({ text: body });
    });
    return blocks.map((b, i) => (b.list ? <ul key={i}>{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ul> : <p key={i}>{inline(b.text)}</p>));
}

export default function Assistant() {
    const loc = useLocation();
    const nav = useNavigate();
    const [open, setOpen] = useState(false);
    const [mode, setMode] = useState(() => { const m = read(localStorage, MODE_KEY, 'corner'); return MODES.some(x => x.id === m) ? m : 'corner'; });
    const [messages, setMessages] = useState(() => { const m = read(sessionStorage, CHAT_KEY, null); return Array.isArray(m) && m.length ? m : [HELLO]; });
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);
    const [nudge, setNudge] = useState(false);
    const scroller = useRef(null), input = useRef(null), lastCase = useRef(null);
    const alive = useRef(true), run = useRef(0);   // run changes when a new conversation is started, so a late reply is dropped
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

    // the case on screen: /fraud/case?id=CASE-…; kept while the person stays on the case page
    const onCase = loc.pathname === '/fraud/case';
    const idInUrl = onCase ? new URLSearchParams(loc.search).get('id') : null;
    if (idInUrl) lastCase.current = idInUrl;
    const caseRef = onCase ? lastCase.current : null;

    useEffect(() => { write(sessionStorage, CHAT_KEY, messages.slice(-60)); }, [messages]);
    useEffect(() => { write(localStorage, MODE_KEY, mode); }, [mode]);
    useEffect(() => { if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; }, [messages, busy, open, mode]);
    useEffect(() => { if (open && input.current) input.current.focus(); }, [open, mode]);
    useEffect(() => {
        document.body.classList.toggle('vg-open', open);
        document.body.classList.toggle('vg-side', open && mode === 'side');
        return () => { document.body.classList.remove('vg-open', 'vg-side'); };
    }, [open, mode]);
    useEffect(() => {
        if (!open) return undefined;
        const onKey = e => { if (e.key === 'Escape') { if (mode === 'full') setMode('corner'); else setOpen(false); } };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [open, mode]);
    // one gentle invitation per browser, the first time
    useEffect(() => {
        if (read(localStorage, 'pf-fincrime-vigil-met', false)) return undefined;
        const t = setTimeout(() => setNudge(true), 1800), u = setTimeout(() => setNudge(false), 9000);
        return () => { clearTimeout(t); clearTimeout(u); };
    }, []);

    const openChat = () => { setOpen(true); setNudge(false); write(localStorage, 'pf-fincrime-vigil-met', true); };

    // With a conversational agent configured, the first answer says "pending": the agent's reply is
    // then polled every two seconds. The built-in answer that came with it is shown if the agent
    // fails or has not replied within AGENT_WAIT_MS.
    async function agentReply(first) {
        const until = Date.now() + AGENT_WAIT_MS;
        while (alive.current && Date.now() < until) {
            await new Promise(r => setTimeout(r, 2000));
            if (run.current !== first.run) return null;                 // a new conversation was started meanwhile
            try {
                const r = await api(`/api/assistant/reply?conversation_id=${encodeURIComponent(first.conversation_id)}&message_id=${encodeURIComponent(first.message_id)}`);
                if (r.status === 'COMPLETED' && r.answer) return r.answer;
                if (r.status === 'FAILED') break;
            } catch { /* a dropped check: try again */ }
        }
        return undefined;
    }

    async function send(text) {
        const q = String(text ?? draft).trim();
        if (!q || busy) return;
        setDraft('');
        setMessages(m => [...m, { from: 'me', text: q }]);
        setBusy(true);
        const mine = run.current;
        try {
            const r = await api('/api/assistant/ask', { method: 'POST', body: { message: q, case_id: caseRef, conversation_id: read(sessionStorage, CONV_KEY, null) } });
            let answer = r.answer, suggestions = r.suggestions || [];
            if (r.pending) {
                write(sessionStorage, CONV_KEY, r.conversation_id);
                const fromAgent = await agentReply({ ...r, run: mine });
                if (fromAgent === null) return;
                if (fromAgent) { answer = fromAgent; suggestions = []; }
            }
            if (run.current === mine && alive.current) setMessages(m => [...m, { from: 'bot', text: answer, sources: r.sources || [], suggestions }]);
        } catch (e) {
            if (run.current === mine && alive.current) setMessages(m => [...m, { from: 'bot', error: true, text: e.status === 401 ? 'Your session has ended. Sign in again and ask me once more.' : `I could not get an answer just now (${e.message}). Nothing was changed. Try again in a moment.` }]);
        } finally { if (run.current === mine && alive.current) setBusy(false); }
    }
    const onKeyDown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
    const go = to => { nav(to); if (mode === 'full') setMode('corner'); };
    // a new conversation: the agent starts with no memory of the old one
    const reset = () => { run.current += 1; try { sessionStorage.removeItem(CONV_KEY); } catch { /* ignore */ } setBusy(false); setMessages([HELLO]); };
    const lastBot = messages.length - 1;

    return (
        <div className={`vg ${open ? 'open' : ''} vg-${mode}`}>
            {mode === 'full' && open && <div className="vg-scrim" onClick={() => setMode('corner')}></div>}
            {!open && (
                <>
                    {nudge && <button type="button" className="vg-nudge" onClick={openChat}>Ask me about a case or how to do something</button>}
                    <button type="button" className="vg-launch" onClick={openChat} aria-label={`Open ${ASSISTANT_NAME}, the FinCrime assistant`}>
                        <span className="vg-launch-ic"><Mark size={20} /></span><span>Ask {ASSISTANT_NAME}</span>
                    </button>
                </>
            )}
            {open && (
                <section className="vg-panel" role="dialog" aria-label={`${ASSISTANT_NAME}, the FinCrime assistant`}>
                    <header className="vg-head">
                        <span className="vg-avatar"><Mark size={20} /></span>
                        <div className="vg-title"><b>{ASSISTANT_NAME}</b><small>FinCrime assistant · answers from your bank&rsquo;s records</small></div>
                        <div className="vg-sizes" role="group" aria-label="Chat size">
                            {MODES.map(m => (
                                <button key={m.id} type="button" className={mode === m.id ? 'on' : ''} onClick={() => setMode(m.id)} title={m.label} aria-label={m.label} aria-pressed={mode === m.id}><Svg d={m.d} size={15} /></button>
                            ))}
                        </div>
                        <button type="button" className="vg-hbtn" onClick={reset} title="Start a new conversation" aria-label="Start a new conversation"><Svg d="M4 12a8 8 0 0113.7-5.6L20 9M20 4v5h-5M20 12a8 8 0 01-13.7 5.6L4 15M4 20v-5h5" size={15} /></button>
                        <button type="button" className="vg-hbtn" onClick={() => setOpen(false)} title="Close" aria-label="Close the assistant"><Svg d="M6 6l12 12M18 6L6 18" size={15} sw={2.2} /></button>
                    </header>
                    {caseRef && <div className="vg-context"><span className="vg-dot"></span>Looking at <b>{caseRef}</b>. “This case” means this one.</div>}
                    <div className="vg-body" ref={scroller} aria-live="polite">
                        <div className="vg-thread">
                            {messages.map((m, i) => (
                                <div key={i} className={`vg-msg ${m.from}${m.error ? ' err' : ''}`}>
                                    {m.from === 'bot' && <span className="vg-avatar sm"><Mark size={14} /></span>}
                                    <div className="vg-bubble">
                                        {m.from === 'bot' ? <Rich text={m.text} /> : <p>{m.text}</p>}
                                        {m.sources && m.sources.length > 0 && (
                                            <div className="vg-sources">{m.sources.map((s, j) => <button key={j} type="button" onClick={() => go(s.to)}>{s.label}<Svg d="M5 12h14M13 6l6 6-6 6" size={11} sw={2.2} /></button>)}</div>
                                        )}
                                        {i === lastBot && !busy && m.suggestions && m.suggestions.length > 0 && (
                                            <div className="vg-sugs">{m.suggestions.map((s, j) => <button key={j} type="button" onClick={() => send(s)}>{s}</button>)}</div>
                                        )}
                                    </div>
                                </div>
                            ))}
                            {busy && <div className="vg-msg bot"><span className="vg-avatar sm"><Mark size={14} /></span><div className="vg-bubble vg-typing" aria-label="Looking that up"><i></i><i></i><i></i></div></div>}
                        </div>
                    </div>
                    <form className="vg-form" onSubmit={e => { e.preventDefault(); send(); }}>
                        <div className="vg-inputwrap">
                            <textarea ref={input} rows={1} value={draft} maxLength={2000} onChange={e => setDraft(e.target.value)} onKeyDown={onKeyDown}
                                placeholder={caseRef ? 'Ask about this case, another case, or the product…' : 'Ask about a case, your queue, or the product…'} aria-label="Your question" />
                            <button type="submit" disabled={!draft.trim() || busy} aria-label="Send"><Svg d="M5 12h14M13 6l6 6-6 6" size={16} sw={2.3} /></button>
                        </div>
                        <small>{ASSISTANT_NAME} reports what is recorded. Check the case before you decide.</small>
                    </form>
                </section>
            )}
        </div>
    );
}
