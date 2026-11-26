import { useEffect, useRef, useState } from 'react';
import { AGENTS, SCREENS } from '../data/constants.js';
import { useCaseStore, caseState, visiblePersonas, visibleFiller } from '../store/caseStore.js';
import { api } from '../auth/api.js';
import { useTick } from '../hooks/useTick.js';
import { formatWallClock } from '../lib/agentReports.js';
import {
    caseCounts, formatSlaCountdown, gateActionLabel, isAgentFinished, isGenuinelyDone, toneColor,
} from '../lib/caseSelectors.js';

/** Counts up from 0 to `value` with an ease-out curve. */
function CountUp({ value, duration = 550 }) {
    // Counts from the last shown value to the new one; the final value is also set on a
    // timer so the number is right even where animation frames do not run.
    const [shown, setShown] = useState(value);
    const from = useRef(value);
    useEffect(() => {
        let frame;
        const start = performance.now(), base = from.current;
        const tick = now => {
            const t = Math.min(1, (now - start) / duration);
            const eased = 1 - Math.pow(1 - t, 3);
            setShown(t < 1 ? Math.round(base + (value - base) * eased) : value);
            if (t < 1) frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        const done = setTimeout(() => { from.current = value; setShown(value); }, duration + 50);
        return () => { cancelAnimationFrame(frame); clearTimeout(done); from.current = value; };
    }, [value, duration]);
    return shown;
}

function KvRow({ color, label, value, valueStyle, onClick }) {
    return (
        <div className={`kv-row${onClick ? ' kv-clickable' : ''}`} onClick={onClick}>
            <div className="kv-left"><span className="kv-dot" style={{ background: color }}></span>{label}</div>
            {value !== undefined && <div className="kv-val" style={valueStyle}>{value}</div>}
        </div>
    );
}

const TIME_STYLE = { fontFamily: 'var(--mono)', fontSize: '10px', color: 'var(--text-3)' };

function StatBar({ counts }) {
    const stats = [
        { n: counts.total, l: 'Total', cls: '' }, { n: counts.notStarted, l: 'Not started', cls: '' }, { n: counts.inProgress, l: 'In progress', cls: '' },
        { n: counts.awaitingGate, l: 'Awaiting gate', cls: 'c-amber' }, { n: counts.needsDecision, l: 'Needs decision', cls: 'c-amber' }, { n: counts.resolved, l: 'Resolved', cls: 'c-green' },
    ];
    return (
        <div className="statbar" id="statbar">
            {stats.map((s, i) => (
                <div key={s.l} className="stat counting" style={{ animationDelay: `${i * 60}ms` }}>
                    <div className={`stat-num ${s.cls}`}><CountUp value={s.n} duration={500 + i * 60} /></div>
                    <div className="stat-label">{s.l}</div>
                </div>
            ))}
        </div>
    );
}

function AgentDecisions() {
    const PERSONAS = visiblePersonas();
    const decisions = [];
    PERSONAS.forEach(p => Object.keys(p.a).forEach(k => {
        if (isAgentFinished(p, k)) decisions.push({ label: `${AGENTS[k].label} — ${p.customer}`, tone: p.a[k].tone });
    }));
    if (!decisions.length) return <div className="panel-empty">No agents run yet</div>;
    return decisions.slice(-6).reverse().map((d, i) => <KvRow key={i} color={toneColor(d.tone)} label={d.label} />);
}

function HumanDecisions({ onNavigate }) {
    const PERSONAS = visiblePersonas(), FILLER = visibleFiller();
    let approved = 0, overridden = 0;
    PERSONAS.forEach(p => caseState(p.id).gates.forEach(g => { if (g === 'approve') approved++; else if (g === 'override') overridden++; }));
    // Every filler case has the same 6 gate slots as a real case, all pending.
    const pending = PERSONAS.reduce((a, p) => a + caseState(p.id).gates.filter(g => g === null).length, 0) + FILLER.length * 6;
    const toCases = () => onNavigate('cases');
    return (
        <>
            <KvRow color="var(--green-700)" label="Approved" value={approved} onClick={toCases} />
            <KvRow color="var(--amber-700)" label="Overridden" value={overridden} onClick={toCases} />
            <KvRow color="#D7D2E8" label="Pending" value={pending} onClick={toCases} />
        </>
    );
}

function ComposerPanel() {
    const PERSONAS = visiblePersonas();
    const [c, setC] = useState(null);
    useEffect(() => { api('/api/messages/summary').then(setC).catch(() => setC(null)); }, []);
    return (
        <>
            <KvRow color="var(--purple-700)" label="Customer emails sent" value={c ? c.sent : '…'} />
            <KvRow color="var(--amber-700)" label="Drafts awaiting review" value={c ? c.drafts : '…'} />
            <KvRow color="var(--green-700)" label="Customer replies not read" value={c ? c.unread : '…'} />
        </>
    );
}

// Recoverability distribution reflects real progress, not each case's
// eventual outcome: a case only counts toward a category once it has
// actually reached that point. Anything earlier (and every filler case)
// stays "Pending".
function recoverabilitySegments() {
    const PERSONAS = visiblePersonas(), FILLER = visibleFiller();
    const dist = { recognised: 0, recoverable: 0, notrecoverable: 0, mixed: 0, pending: FILLER.length };
    const distCase = { recognised: null, recoverable: null, notrecoverable: null, mixed: null };
    PERSONAS.forEach(p => {
        const s = caseState(p.id);
        const classified = isGenuinelyDone(p, 'transactionClassification');
        if (s.closed && p.recognised) { dist.recognised++; distCase.recognised = p.id; }
        else if (classified && p.classification === 'recoverable') { dist.recoverable++; distCase.recoverable = p.id; }
        else if (classified && p.classification === 'not-recoverable') { dist.notrecoverable++; distCase.notrecoverable = p.id; }
        else if (classified && p.classification === 'mixed') { dist.mixed++; distCase.mixed = p.id; }
        else dist.pending++;
    });
    return [
        { v: dist.recognised, c: '#7C3AED', l: 'Recognised — deflected', caseId: distCase.recognised },
        { v: dist.recoverable, c: '#15803D', l: 'Recoverable (CNP)', caseId: distCase.recoverable },
        { v: dist.notrecoverable, c: '#B91C1C', l: 'Chase & Repatriate', caseId: distCase.notrecoverable },
        { v: dist.mixed, c: '#B45309', l: 'Mixed rails / Sim Swap', caseId: distCase.mixed },
        { v: dist.pending, c: '#E5E2F0', l: 'Pending' },
    ];
}

function Donut({ segments, onOpenCase }) {
    const total = segments.reduce((a, s) => a + s.v, 0) || 1;
    const r = 50, cx = 60, cy = 60;
    const rad = deg => deg * Math.PI / 180;
    let angle = -90;
    const slices = [];
    segments.forEach(s => {
        if (s.v <= 0) return;
        const sweep = (s.v / total) * 360;
        const x1 = cx + r * Math.cos(rad(angle)), y1 = cy + r * Math.sin(rad(angle));
        angle += sweep;
        const x2 = cx + r * Math.cos(rad(angle)), y2 = cy + r * Math.sin(rad(angle));
        // A single segment covering the whole circle can't be drawn as one arc.
        slices.push(sweep >= 359.999
            ? <circle key={s.l} cx={cx} cy={cy} r={r} fill={s.c} />
            : <path key={s.l} d={`M${cx},${cy} L${x1.toFixed(2)},${y1.toFixed(2)} A${r},${r} 0 ${sweep > 180 ? 1 : 0} 1 ${x2.toFixed(2)},${y2.toFixed(2)} Z`} fill={s.c} />);
    });
    return (
        <div className="donut-wrap">
            <svg width="118" height="118" viewBox="0 0 120 120" id="donutSvg">
                {slices}
                <circle cx="60" cy="60" r="30" fill="#fff" />
                <text x="60" y="56" textAnchor="middle" fontSize="18" fontWeight="800" fill="#150F26" fontFamily="Plus Jakarta Sans">{total}</text>
                <text x="60" y="70" textAnchor="middle" fontSize="8.5" fill="#9791A8" fontFamily="Plus Jakarta Sans">total</text>
            </svg>
            <div className="donut-legend" id="donutLegend">
                {segments.map(s => (
                    <KvRow key={s.l} color={s.c} label={s.l} value={s.v} onClick={s.caseId ? () => onOpenCase(s.caseId) : undefined} />
                ))}
            </div>
        </div>
    );
}

// Closest statutory and contractual deadlines, from the Obligations module (real clocks on
// real documents), most urgent first. Replaces the old per-case estimate.
let obligationsCache = null;
function RegClocks({ onOpenCase }) {
    const [rows, setRows] = useState(obligationsCache);
    useEffect(() => {
        let alive = true;
        api('/api/obligations').then(d => {
            const g = d && d.groups ? d.groups : {};
            const list = [...(g.overdue || []), ...(g.due_today || []), ...(g.due_week || [])].filter(r => r.deadline_at && r.status !== 'sent' && r.status !== 'rejected').slice(0, 6);
            obligationsCache = list; if (alive) setRows(list);
        }).catch(() => { if (alive) setRows([]); });
        return () => { alive = false; };
    }, []);
    if (!rows) return <div className="panel-empty">Loading clocks…</div>;
    if (!rows.length) return <div className="panel-empty">Nothing due this week</div>;
    return rows.map(r => {
        const remainingMs = new Date(r.deadline_at).getTime() - Date.now();
        return (
            <KvRow
                key={`${r.kind}-${r.document_ref || r.code}-${r.case_reference}`}
                color={remainingMs <= 0 ? 'var(--red-700)' : remainingMs < 24 * 3600000 ? 'var(--amber-700)' : 'var(--green-700)'}
                label={`${r.title || r.name || r.code} — ${r.customer_name || r.case_reference}`}
                value={r.label || formatSlaCountdown(remainingMs)}
                valueStyle={{ fontFamily: 'var(--mono)', fontSize: '10.5px' }}
                onClick={onOpenCase ? () => onOpenCase(r.case_reference, 'obligations') : undefined}
            />
        );
    });
}

// Every completed agent and every human gate decision across all cases,
// most recent first.
function ActivityFeed() {
    const PERSONAS = visiblePersonas();
    const items = [];
    PERSONAS.forEach(p => {
        const s = caseState(p.id);
        Object.keys(p.a).forEach(ak => {
            const data = p.a[ak];
            if (!isAgentFinished(p, ak) || !data.completedAt) return;
            items.push({ key: `${p.id}-${ak}`, ts: data.completedAt, color: toneColor(data.tone), label: `${AGENTS[ak].label} — ${p.customer}` });
        });
        s.gates.forEach((g, i) => {
            if (!g || !s.gateDecidedAt[i]) return;
            const scr = SCREENS[i];
            items.push({ key: `${p.id}-gate-${i}`, ts: s.gateDecidedAt[i], color: 'var(--purple-700)', label: `${gateActionLabel(g)} — ${scr ? scr.title : 'Gate ' + (i + 1)} · ${p.customer}` });
        });
    });
    if (!items.length) return <div className="panel-empty">Nothing has happened yet</div>;
    items.sort((a, b) => new Date(b.ts) - new Date(a.ts));
    return items.slice(0, 10).map(it => (
        <KvRow key={it.key} color={it.color} label={it.label} value={formatWallClock(it.ts)} valueStyle={TIME_STYLE} />
    ));
}

export default function DashboardPage({ active, user, visit, onNavigate, onOpenCase }) {
    useCaseStore();
    useTick(60000, active);
    const today = new Date().toLocaleDateString('en-ZA', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

    return (
        <section className={`page${active ? ' active' : ''}`} id="page-dashboard">
            <div className="page-head">
                <div>
                    <div className="page-title" id="greeting">{user ? `Good day, ${user.name}` : 'Good day'}</div>
                    <div className="page-sub">Card Fraud Dispute Management · <span id="todayStr">{today}</span></div>
                </div>
                <button className="btn primary pill-btn" onClick={() => onNavigate('cases')}>View all cases →</button>
            </div>
            {/* keyed by visit so the count-up replays each time the dashboard is opened */}
            <StatBar key={visit} counts={caseCounts()} />
            <div className="grid-3">
                <div className="panel"><div className="panel-sub">Recommendations so far</div><div className="panel-title" style={{ marginBottom: '10px' }}>Agent decisions</div><div id="panelAgentDecisions"><AgentDecisions /></div></div>
                <div className="panel"><div className="panel-sub">Investigator confirmations</div><div className="panel-title" style={{ marginBottom: '10px' }}>Human decisions</div><div id="panelHumanDecisions"><HumanDecisions onNavigate={onNavigate} /></div></div>
                <div className="panel"><div className="panel-sub">Customer &amp; artefact triggers</div><div className="panel-title" style={{ marginBottom: '10px' }}>Message Composer</div><div id="panelComposer"><ComposerPanel /></div></div>
            </div>
            <div className="grid-2">
                <div className="panel">
                    <div className="panel-sub">Queue composition</div><div className="panel-title" style={{ marginBottom: '14px' }}>Recoverability distribution</div>
                    <Donut segments={recoverabilitySegments()} onOpenCase={onOpenCase} />
                </div>
                <div className="panel">
                    <div className="panel-sub">Regulatory clocks</div><div className="panel-title" style={{ marginBottom: '10px' }}>Closest deadlines</div>
                    <div id="panelRegClocks"><RegClocks onOpenCase={onOpenCase} /></div>
                </div>
            </div>
            <div className="panel">
                <div className="panel-sub">Across all cases</div><div className="panel-title" style={{ marginBottom: '10px' }}>Live activity</div>
                <div id="panelActivityFeed"><ActivityFeed /></div>
            </div>
        </section>
    );
}
