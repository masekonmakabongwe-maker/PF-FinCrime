/* My day: what needs this person now, then how the whole queue stands.
   Everything on the page is read from the cases already loaded for the signed-in bank
   (caseStore), the Obligations centre (/api/obligations) and the customer messages
   summary (/api/messages/summary). Nothing here is a made-up figure. */
import { useEffect, useRef, useState } from 'react';
import { AGENTS, SCREENS } from '../data/constants.js';
import { useCaseStore, caseState, visiblePersonas, casesLoaded } from '../store/caseStore.js';
import { api } from '../auth/api.js';
import { useTick } from '../hooks/useTick.js';
import { fmtMoney } from '../lib/fmt.js';
import {
    caseStatusLabel, formatSlaCountdown, gateActionLabel, isAgentFinished, isGenuinelyDone, lastAgentFinding, slaInfo,
} from '../lib/caseSelectors.js';

/** Counts from the last shown value to the new one with an ease-out curve. */
function CountUp({ value, duration = 550 }) {
    const [shown, setShown] = useState(value);
    const from = useRef(value);
    useEffect(() => {
        let frame;
        const start = performance.now(), base = from.current;
        const tick = now => {
            const t = Math.min(1, (now - start) / duration);
            setShown(t < 1 ? Math.round(base + (value - base) * (1 - Math.pow(1 - t, 3))) : value);
            if (t < 1) frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        // the final value is also set on a timer so the number is right where animation frames do not run
        const done = setTimeout(() => { from.current = value; setShown(value); }, duration + 50);
        return () => { cancelAnimationFrame(frame); clearTimeout(done); from.current = value; };
    }, [value, duration]);
    return shown;
}

const I = {
    decide: 'M9 12l2 2 4-4M12 3l7 3v6c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V6l7-3z',
    run: 'M13 2L4 14h7l-1 8 9-12h-7l1-8z',
    inbox: 'M3 13l3-8h12l3 8M3 13v6h18v-6M3 13h5l1 3h6l1-3h5',
    done: 'M20 6L9 17l-5-5',
    money: 'M12 2v20M17 6.5C17 4.6 14.8 3.5 12 3.5S7 4.6 7 6.5 9 9.5 12 10.5s5 1.5 5 4-2.2 4-5 4-5-1.1-5-3',
    clock: 'M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
    arrow: 'M5 12h14M13 6l6 6-6 6',
    person: 'M16 19v-1.5a4 4 0 00-4-4H8a4 4 0 00-4 4V19M10 9.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7z',
    bot: 'M12 3v3M6 6h12a2 2 0 012 2v8a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2zM9 12h.01M15 12h.01M9 15.5h6',
    mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
    flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
};
const Svg = ({ d, size = 16, sw = 1.9 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);

const PRIORITY = { 'Needs decision': 0, 'Awaiting gate': 1, 'In progress': 3, 'Not started': 4, Done: 9 };
const URGENCY_RANK = { Critical: 0, High: 1, Medium: 2, Low: 3 };

function ago(ts) {
    const ms = Date.now() - new Date(ts).getTime();
    if (!Number.isFinite(ms)) return '';
    const m = Math.max(0, Math.round(ms / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} h ago`;
    const d = Math.round(h / 24);
    return d < 30 ? `${d} d ago` : new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** One pass over the visible cases: everything the page shows comes from here. */
function readCases(user) {
    const personas = visiblePersonas();
    const out = { total: personas.length, needYou: [], running: [], notStarted: [], closed: 0, open: 0, stopped: 0, valueOpen: 0, currency: null, byStage: SCREENS.map(() => 0),
        gates: { approve: 0, override: 0, escalate: 0 }, outlook: { recoverable: 0, mixed: 0, notRecoverable: 0, recognised: 0, pending: 0 }, vulnerable: 0, activity: [] };
    personas.forEach(p => {
        const s = caseState(p.id);
        if (!s) return;
        const label = s.stopped && !s.closed ? 'Needs decision' : caseStatusLabel(p);
        const sla = slaInfo(p);
        const item = { p, s, label, sla, stage: Math.min(s.screenIdx, SCREENS.length - 1), finding: lastAgentFinding(p) };
        out.currency = out.currency || p.currency;
        if (label === 'Done') out.closed++;
        else {
            out.open++;
            out.valueOpen += Number(p.disputedTotal) || 0;
            if (p.vulnerable) out.vulnerable++;
            if (label === 'Not started') out.notStarted.push(item);
            else {
                out.byStage[item.stage]++;
                if (label === 'In progress') out.running.push(item);
                else {
                    item.why = s.stopped ? 'A digital expert failed' : s.escalated ? 'Escalated' : 'Waiting at the gate';
                    const mayDecide = s.allowed && s.allowed.gates ? !!s.allowed.gates[item.stage + 1] : true;
                    item.yours = s.stopped ? true : s.escalated ? !!(s.allowed && s.allowed.take) || (user && user.rank >= 3) : mayDecide;
                    out.needYou.push(item);
                }
            }
        }
        if (s.stopped && !s.closed) out.stopped++;
        s.gates.forEach((g, i) => {
            if (g && out.gates[g] !== undefined) out.gates[g]++;
            if (g && s.gateDecidedAt[i]) out.activity.push({ key: `${p.id}-g${i}`, ts: s.gateDecidedAt[i], kind: g === 'escalate' ? 'flag' : 'person', id: p.id,
                title: `${gateActionLabel(g)}: ${SCREENS[i] ? SCREENS[i].title : `Gate ${i + 1}`}`, sub: `${p.customer}${s.gateApprover[i] ? ` · ${s.gateApprover[i]}` : ''}` });
        });
        Object.keys(p.a).forEach(ak => {
            const a = p.a[ak];
            if (isAgentFinished(p, ak) && a.completedAt && AGENTS[ak]) out.activity.push({ key: `${p.id}-${ak}`, ts: a.completedAt, kind: 'bot', id: p.id, title: `${AGENTS[ak].label} finished`, sub: `${p.customer}${a.finding ? ` · ${a.finding}` : ''}` });
        });
        const classified = isGenuinelyDone(p, 'transactionClassification');
        if (s.closed && p.recognised) out.outlook.recognised++;
        else if (classified && p.classification === 'recoverable') out.outlook.recoverable++;
        else if (classified && p.classification === 'mixed') out.outlook.mixed++;
        else if (classified && p.classification === 'not-recoverable') out.outlook.notRecoverable++;
        else out.outlook.pending++;
    });
    const rank = it => [it.yours ? 0 : 1, PRIORITY[it.label] ?? 5, it.sla ? it.sla.remainingMs : Number.MAX_SAFE_INTEGER, URGENCY_RANK[it.p.urgency] ?? 2];
    out.needYou.sort((a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; });
    out.activity.sort((a, b) => new Date(b.ts) - new Date(a.ts));
    return out;
}

function Tile({ icon, tone, label, value, sub, onClick, delay = 0 }) {
    return (
        <button type="button" className={`md-tile ${tone || ''}`} onClick={onClick} style={{ animationDelay: `${delay}ms` }}>
            <span className="md-tile-ic"><Svg d={icon} size={17} /></span>
            <span className="md-tile-l">{label}</span>
            <span className="md-tile-v">{value}</span>
            <span className="md-tile-s">{sub}</span>
        </button>
    );
}

function SlaPill({ sla }) {
    if (!sla) return null;
    const tone = sla.overdue ? 'red' : sla.remainingMs < 4 * 3600000 ? 'amber' : 'ok';
    return <span className={`md-pill ${tone}`} title="Time left on the service target, counted from the end of Case Intake"><Svg d={I.clock} size={11} sw={2.2} />{formatSlaCountdown(sla.remainingMs)}</span>;
}

function NeedsYou({ items, onOpenCase, onNavigate, notStarted }) {
    if (!items.length) {
        return (
            <div className="md-empty">
                <span className="md-empty-ic"><Svg d={I.done} size={20} sw={2.4} /></span>
                <b>Nothing is waiting for a decision.</b>
                <span>{notStarted ? `${notStarted} case${notStarted === 1 ? ' has' : 's have'} not started yet. Open one and the digital experts begin.` : 'Every open case is with the digital experts or closed.'}</span>
                <button className="md-link" onClick={() => onNavigate('cases')}>Go to the case queue <Svg d={I.arrow} size={12} sw={2.2} /></button>
            </div>
        );
    }
    return (
        <ul className="md-list">
            {items.slice(0, 6).map(it => (
                <li key={it.p.id}>
                    <button type="button" className="md-case" onClick={() => onOpenCase(it.p.id)}>
                        <span className={`md-step ${it.s.escalated ? 'esc' : it.s.stopped ? 'stop' : ''}`}><small>Gate</small>{it.stage + 1}</span>
                        <span className="md-case-main">
                            <span className="md-case-top"><b>{it.p.customer}</b><span className="md-ref">{it.p.id}</span>{it.p.vulnerable && <span className="md-pill amber">Vulnerable</span>}{!it.yours && <span className="md-pill mute">Needs a senior</span>}</span>
                            <span className="md-case-sub">{it.why} · {SCREENS[it.stage].title}{it.finding ? ` · ${it.finding}` : ''}</span>
                        </span>
                        <span className="md-case-side"><b>{it.p.amount}</b><SlaPill sla={it.sla} /></span>
                        <span className="md-go"><Svg d={I.arrow} size={14} sw={2.2} /></span>
                    </button>
                </li>
            ))}
            {items.length > 6 && <li className="md-more"><button className="md-link" onClick={() => onNavigate('cases')}>{items.length - 6} more in the case queue <Svg d={I.arrow} size={12} sw={2.2} /></button></li>}
        </ul>
    );
}

// Closest regulatory and policy deadlines, from the Obligations centre, most urgent first.
let obligationsCache = null;
function useDeadlines(visit) {
    const [rows, setRows] = useState(obligationsCache);
    useEffect(() => {
        let alive = true;
        api('/api/obligations').then(d => {
            const g = d && d.groups ? d.groups : {};
            const tag = (list, bucket) => (list || []).map(r => ({ ...r, bucket }));
            const list = [...tag(g.overdue, 'overdue'), ...tag(g.due_today, 'today'), ...tag(g.due_week, 'week')].filter(r => r.deadline_at && r.status !== 'sent' && r.status !== 'rejected');
            obligationsCache = list; if (alive) setRows(list);
        }).catch(() => { if (alive) setRows([]); });
        return () => { alive = false; };
    }, [visit]);
    return rows;
}

function Deadlines({ rows, onOpenCase, onNavigate }) {
    if (!rows) return <div className="md-quiet">Loading deadlines…</div>;
    if (!rows.length) return <div className="md-quiet">Nothing falls due this week.</div>;
    return (
        <ul className="md-dl">
            {rows.slice(0, 6).map(r => {
                const left = new Date(r.deadline_at).getTime() - Date.now();
                const tone = left <= 0 ? 'red' : left < 24 * 3600000 ? 'amber' : 'ok';
                return (
                    <li key={`${r.kind}-${r.document_ref || r.code}-${r.case_reference}`}>
                        <button type="button" onClick={() => onOpenCase(r.case_reference, 'obligations')}>
                            <span className={`md-dot ${tone}`}></span>
                            <span className="md-dl-main"><b>{r.title || r.name || r.code}</b><small>{r.customer_name || r.case_reference}</small></span>
                            <span className={`md-pill ${tone}`}>{r.label || formatSlaCountdown(left)}</span>
                        </button>
                    </li>
                );
            })}
            {rows.length > 6 && <li><button className="md-link" onClick={() => onNavigate('obligations')}>All {rows.length} deadlines <Svg d={I.arrow} size={12} sw={2.2} /></button></li>}
        </ul>
    );
}

function StageFlow({ data, onNavigate }) {
    const steps = [{ t: 'Not started', n: data.notStarted.length, k: 'pre' }, ...SCREENS.map((sc, i) => ({ t: sc.title, n: data.byStage[i], k: i + 1 })), { t: 'Closed', n: data.closed, k: 'end' }];
    const max = Math.max(1, ...steps.map(x => x.n));
    return (
        <div className="md-flow" role="list">
            {steps.map(x => (
                <button type="button" role="listitem" key={x.k} className={`md-flow-step${x.n ? '' : ' zero'}${x.k === 'end' ? ' end' : ''}`} onClick={() => onNavigate('cases')} title={`${x.n} case${x.n === 1 ? '' : 's'}: ${x.t}`}>
                    <span className="md-flow-bar"><i style={{ height: `${x.n ? Math.max(14, (x.n / max) * 100) : 0}%` }}></i></span>
                    <b>{x.n}</b>
                    <small>{typeof x.k === 'number' ? <em>{x.k}</em> : null}{x.t}</small>
                </button>
            ))}
        </div>
    );
}

function Split({ parts, empty }) {
    const total = parts.reduce((a, x) => a + x.v, 0);
    if (!total) return <div className="md-quiet">{empty}</div>;
    return (
        <>
            <div className="md-split" aria-hidden="true">{parts.filter(x => x.v).map(x => <i key={x.l} className={x.c} style={{ flexGrow: x.v }}></i>)}</div>
            <ul className="md-legend">{parts.map(x => <li key={x.l}><span className={`md-sw ${x.c}`}></span>{x.l}<b>{x.v}</b></li>)}</ul>
        </>
    );
}

function Messages({ visit }) {
    const [c, setC] = useState(null);
    useEffect(() => { let alive = true; api('/api/messages/summary').then(d => { if (alive) setC(d); }).catch(() => { if (alive) setC({}); }); return () => { alive = false; }; }, [visit]);
    const n = k => (c ? (c[k] ?? 0) : '…');
    return (
        <ul className="md-nums">
            <li><b>{n('drafts')}</b><span>Drafts to review</span></li>
            <li><b>{n('unread')}</b><span>Replies not read</span></li>
            <li><b>{n('sent')}</b><span>Sent to customers</span></li>
        </ul>
    );
}

function Activity({ items, onOpenCase }) {
    if (!items.length) return <div className="md-quiet">Nothing has happened yet. Open a case and the digital experts start.</div>;
    return (
        <ol className="md-feed">
            {items.slice(0, 8).map(it => (
                <li key={it.key}>
                    <button type="button" onClick={() => onOpenCase(it.id)}>
                        <span className={`md-feed-ic ${it.kind}`}><Svg d={I[it.kind]} size={13} sw={2} /></span>
                        <span className="md-feed-main"><b>{it.title}</b><small>{it.sub}</small></span>
                        <time>{ago(it.ts)}</time>
                    </button>
                </li>
            ))}
        </ol>
    );
}

function headline(d, deadlines) {
    const mine = d.needYou.filter(x => x.yours).length, others = d.needYou.length - mine;
    const due = deadlines ? deadlines.filter(r => r.bucket !== 'week').length : 0;
    const bits = [];
    if (mine) bits.push(`${mine} case${mine === 1 ? ' is' : 's are'} waiting for your decision`);
    if (others) bits.push(`${others} ${others === 1 ? 'is' : 'are'} with a senior case handler`);
    if (d.running.length) bits.push(`digital experts are working on ${d.running.length}`);
    if (!bits.length) bits.push(d.notStarted.length ? `${d.notStarted.length} case${d.notStarted.length === 1 ? ' is' : 's are'} ready to start` : d.total ? 'every case is closed' : 'there are no cases in your queue yet');
    let text = bits.join(', ');
    text = text.charAt(0).toUpperCase() + text.slice(1) + '.';
    if (due) text += ` ${due} deadline${due === 1 ? ' is' : 's are'} overdue or due today.`;
    return text;
}

export default function DashboardPage({ active, user, visit, onNavigate, onOpenCase }) {
    useCaseStore();
    useTick(60000, active);
    const deadlines = useDeadlines(visit);
    const d = readCases(user);
    const loaded = casesLoaded();
    const now = new Date();
    const hour = now.getHours();
    const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
    const today = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const first = user && user.name ? user.name.split(' ')[0] : '';
    const next = d.needYou.find(x => x.yours) || d.needYou[0] || d.notStarted[0] || null;
    const mine = d.needYou.filter(x => x.yours).length;
    const money = v => fmtMoney(v, d.currency);

    return (
        <section className={`page${active ? ' active' : ''}`} id="page-dashboard">
            <div className="md">
                <header className="md-hero">
                    <div className="md-hero-text">
                        <div className="md-eyebrow">{today}{user && user.title ? ` · ${user.title}` : ''}</div>
                        <h1 id="greeting">{hello}{first ? `, ${first}` : ''}</h1>
                        <p>{loaded ? headline(d, deadlines) : 'Loading your cases…'}</p>
                        <div className="md-hero-acts">
                            {next && <button className="md-btn solid" onClick={() => onOpenCase(next.p.id)}>{next.label === 'Not started' ? 'Start' : 'Open'} {next.p.customer} <Svg d={I.arrow} size={14} sw={2.2} /></button>}
                            <button className="md-btn ghost" onClick={() => onNavigate('cases')}>Case queue</button>
                        </div>
                    </div>
                    <div className="md-hero-side">
                        <div className="md-hero-fig"><small>In dispute on open cases</small><b>{loaded ? money(d.valueOpen) : '…'}</b><span>{d.open} open case{d.open === 1 ? '' : 's'}{d.vulnerable ? ` · ${d.vulnerable} vulnerable customer${d.vulnerable === 1 ? '' : 's'}` : ''}</span></div>
                    </div>
                </header>

                {/* keyed by visit so the count-up replays each time the page is opened */}
                <div className="md-tiles" key={visit}>
                    <Tile icon={I.decide} tone="amber" label="Needs a decision" value={<CountUp value={d.needYou.length} />} sub={d.needYou.length ? `${mine} for you${d.stopped ? ` · ${d.stopped} stopped` : ''}` : 'All clear'} onClick={() => onNavigate('cases')} />
                    <Tile icon={I.run} tone="brand" label="Digital experts working" value={<CountUp value={d.running.length} />} sub={d.running.length ? 'No action needed yet' : 'None running'} onClick={() => onNavigate('live')} delay={50} />
                    <Tile icon={I.inbox} label="Not started" value={<CountUp value={d.notStarted.length} />} sub="Start when a case is opened" onClick={() => onNavigate('cases')} delay={100} />
                    <Tile icon={I.done} tone="green" label="Closed" value={<CountUp value={d.closed} />} sub={`of ${d.total} case${d.total === 1 ? '' : 's'}`} onClick={() => onNavigate('cases')} delay={150} />
                    <Tile icon={I.clock} tone={deadlines && deadlines.some(r => r.bucket === 'overdue') ? 'red' : ''} label="Deadlines this week" value={deadlines ? <CountUp value={deadlines.length} /> : '…'}
                        sub={deadlines && deadlines.length ? `${deadlines.filter(r => r.bucket === 'overdue').length} overdue · ${deadlines.filter(r => r.bucket === 'today').length} today` : 'Nothing due'} onClick={() => onNavigate('obligations')} delay={200} />
                </div>

                <div className="md-cols">
                    <section className="md-card">
                        <div className="md-card-h"><div><h2>Needs you now</h2><p>Cases stopped at a gate, most pressing first</p></div>{d.needYou.length > 0 && <span className="md-count">{d.needYou.length}</span>}</div>
                        <NeedsYou items={d.needYou} onOpenCase={onOpenCase} onNavigate={onNavigate} notStarted={d.notStarted.length} />
                    </section>
                    <section className="md-card">
                        <div className="md-card-h"><div><h2>Closest deadlines</h2><p>Regulatory and policy clocks</p></div></div>
                        <div id="panelRegClocks"><Deadlines rows={deadlines} onOpenCase={onOpenCase} onNavigate={onNavigate} /></div>
                    </section>
                </div>

                <section className="md-card">
                    <div className="md-card-h"><div><h2>Where the cases are</h2><p>Open cases by the stage they have reached</p></div></div>
                    <StageFlow data={d} onNavigate={onNavigate} />
                </section>

                <div className="md-cols three">
                    <section className="md-card">
                        <div className="md-card-h"><div><h2>Recovery outlook</h2><p>What Transaction Classification found</p></div></div>
                        <Split empty="No case has been classified yet." parts={[
                            { l: 'Recoverable by scheme dispute', v: d.outlook.recoverable, c: 'green' }, { l: 'Mixed routes', v: d.outlook.mixed, c: 'amber' },
                            { l: 'Recall from the receiving bank', v: d.outlook.notRecoverable, c: 'red' }, { l: 'Recognised by the customer', v: d.outlook.recognised, c: 'brand' },
                            { l: 'Not classified yet', v: d.outlook.pending, c: 'mute' }]} />
                    </section>
                    <section className="md-card">
                        <div className="md-card-h"><div><h2>Human decisions</h2><p>Gates decided across your cases</p></div></div>
                        <Split empty="No gate has been decided yet." parts={[
                            { l: 'Approved as recommended', v: d.gates.approve, c: 'green' }, { l: 'Overridden', v: d.gates.override, c: 'amber' }, { l: 'Escalated', v: d.gates.escalate, c: 'brand' }]} />
                    </section>
                    <section className="md-card">
                        <div className="md-card-h"><div><h2>Customer contact</h2><p>Messages across your cases</p></div></div>
                        <Messages visit={visit} />
                    </section>
                </div>

                <section className="md-card">
                    <div className="md-card-h"><div><h2>Recent activity</h2><p>Digital experts and people, newest first</p></div></div>
                    <div id="panelActivityFeed"><Activity items={d.activity} onOpenCase={onOpenCase} /></div>
                </section>
            </div>
        </section>
    );
}
