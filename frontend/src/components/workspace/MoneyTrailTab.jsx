/* F2 Money trail: where the disputed value went, hop by hop, and the recovery
   conversation with each counterparty. Reads GET /api/cases/{ref}/money-trail
   and posts requests, uploaded replies, simulated replies and confirmations.
   Pure SVG graph, no library. Platform feature inside the Card Fraud workspace.

   The page shows the totals, alerts, graph and hop table; clicking a hop opens
   the shared side drawer with the hop's facts and three tabs (Request, Replies,
   Upload). Responses are cached per case (caseCache) and refreshed in the
   background; polling only runs while a request awaits a confirmed reply. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import SideDrawer, { DrawerTabs, FactsTable } from './SideDrawer.jsx';
import { api } from '../../auth/api.js';
import { dbCaseReference } from '../../suites/fraud/caseRefs.js';
import { showToast } from '../../store/toastStore.js';
import { formatMoney } from '../../store/caseStore.js';
import { getCached, setCached, invalidateCase } from '../../lib/caseCache.js';
import RecoveryRace, { HopSparkline } from './MoneyTrailRace.jsx';
import { NextActions, SecurePackDrawer } from './MoneyTrailActions.jsx';
import '../../styles/moneytrail.css';

const STATUS = {
    identified: { label: 'Identified', color: 'var(--text-3)', hex: '#8079A0', dashed: false },
    requested: { label: 'Requested', color: 'var(--blue-700, #1D4ED8)', hex: '#1D4ED8', dashed: false },
    held: { label: 'Held', color: 'var(--green-700, #15803D)', hex: '#15803D', dashed: false },
    returned: { label: 'Returned', color: '#14532D', hex: '#14532D', dashed: false },
    declined: { label: 'Declined', color: 'var(--red-700, #B91C1C)', hex: '#B91C1C', dashed: false },
    'moved-on': { label: 'Moved on', color: 'var(--amber-700, #B45309)', hex: '#B45309', dashed: false },
    'no-funds': { label: 'No funds', color: 'var(--text-3)', hex: '#8079A0', dashed: true },
    unclear: { label: 'Unclear', color: 'var(--text-3)', hex: '#8079A0', dashed: true },
};
const statusOf = s => STATUS[s] || { label: s ? String(s) : 'Unknown', color: 'var(--text-3)', hex: '#8079A0', dashed: true };
const NODE_TYPE_LABEL = { customer: 'Customer', merchant: 'Merchant', bank: 'Bank', casp: 'Crypto service', wallet: 'Wallet', mule: 'Mule account', acquirer: 'Acquirer' };
const SOURCE_LABEL = { email: 'Email', upload: 'Upload', simulator: 'Simulator', simulate: 'Simulator', manual: 'Manual' };
const POLL_MS = 10000;   // a reply arrives by email within ~15 s of being sent

function fmtWhen(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function windowLabel(h) {
    const w = h.window || {};
    const hours = w.hoursLeft !== undefined && w.hoursLeft !== null ? Number(w.hoursLeft) : null;
    if (w.closed || (hours !== null && hours <= 0)) return { text: 'Closed', cls: 'closed' };
    if (hours === null) return { text: w.closesAt || h.windowClosesAt ? `Closes ${fmtWhen(w.closesAt || h.windowClosesAt)}` : '—', cls: w.closing ? 'closing' : '' };
    const text = hours < 1 ? `${Math.max(1, Math.round(hours * 60))} min left` : hours < 48 ? `${Math.round(hours)} h left` : `${Math.round(hours / 24)} d left`;
    return { text, cls: w.closing || hours < 24 ? 'closing' : '' };
}
function pct(c) { return c === null || c === undefined || Number.isNaN(Number(c)) ? null : `${Math.round(Number(c) * (Number(c) <= 1 ? 100 : 1))}%`; }
function num(v) { const n = Number(v); return v === null || v === undefined || v === '' || Number.isNaN(n) ? null : n; }
/* Recovery likelihood percentages are not shown: no agent or bank record supplies them (the backend value is a demo rule).
   Kept as a function so the graph, the table column, the legend and the hop drawer all hide them in one place. */
function likelihoodPct() { return null; }
const BEARER = { bank: { label: 'Bank', cls: 'bank' }, customer: { label: 'Customer', cls: 'customer' }, undecided: { label: 'Undecided', cls: 'undecided' } };
function bearerOf(h) {
    const e = h && h.exposure && typeof h.exposure === 'object' ? h.exposure : null;
    if (!e) return null;
    const b = BEARER[e.bearer] || (e.bearer ? { label: String(e.bearer), cls: 'undecided' } : BEARER.undecided);
    // shares are amounts; a value in 0..1 is read as a fraction of the hop amount
    const asAmount = v => { const n = num(v); if (n === null) return null; const amt = num(h.amount); return n <= 1 && amt !== null && amt > 1 ? n * amt : n; };
    const share = e.bearer === 'bank' ? asAmount(e.share_bank) : e.bearer === 'customer' ? asAmount(e.share_customer) : null;
    return { ...b, share, rule: e.rule || null, basis: e.basis || null, shareBank: asAmount(e.share_bank), shareCustomer: asAmount(e.share_customer) };
}
function lastReply(h) {
    const ups = Array.isArray(h.updates) ? h.updates : [];
    if (!ups.length) return null;
    return ups.reduce((a, u) => (!a || Date.parse(u.received_at || 0) > Date.parse(a.received_at || 0) ? u : a), null);
}
function hopLabel(h, nodeById) {
    const f = nodeById.get(h.fromNode), t = nodeById.get(h.toNode);
    return `${f ? f.label : h.fromNode || '?'} → ${t ? t.label : h.toNode || '?'}`;
}

/* ---------- graph layout: columns by depth from the customer ---------- */
const NODE_W = 212, NODE_H = 66, COL_GAP = 130, ROW_GAP = 30, PAD = 24, CAPTION = 18;
function layoutGraph(nodes, hops) {
    const byId = new Map(nodes.map(n => [n.id, n]));
    const depth = new Map();
    const seeds = nodes.filter(n => n.type === 'customer');
    const queue = [];
    (seeds.length ? seeds : nodes.slice(0, 1)).forEach(n => { depth.set(n.id, 0); queue.push(n.id); });
    while (queue.length) {
        const id = queue.shift();
        const d = depth.get(id);
        hops.filter(h => h.fromNode === id).forEach(h => {
            if (byId.has(h.toNode) && !depth.has(h.toNode)) { depth.set(h.toNode, d + 1); queue.push(h.toNode); }
        });
    }
    let maxD = 0; depth.forEach(d => { maxD = Math.max(maxD, d); });
    nodes.forEach(n => { if (!depth.has(n.id)) depth.set(n.id, maxD + 1); });
    maxD = 0; depth.forEach(d => { maxD = Math.max(maxD, d); });
    const cols = [];
    nodes.forEach(n => { const d = depth.get(n.id); (cols[d] = cols[d] || []).push(n); });
    const maxRows = Math.max(1, ...cols.map(c => (c ? c.length : 0)));
    const inner = maxRows * NODE_H + (maxRows - 1) * ROW_GAP;
    const height = PAD * 2 + inner + CAPTION;
    const width = PAD * 2 + (maxD + 1) * NODE_W + maxD * COL_GAP;
    const pos = new Map();
    cols.forEach((col, d) => {
        if (!col) return;
        const colH = col.length * NODE_H + (col.length - 1) * ROW_GAP;
        const y0 = PAD + (inner - colH) / 2;
        col.forEach((n, i) => pos.set(n.id, { x: PAD + d * (NODE_W + COL_GAP), y: y0 + i * (NODE_H + ROW_GAP) }));
    });
    return { pos, width, height };
}

function TrailGraph({ nodes, hops, selected, onSelect }) {
    const { pos, width, height } = useMemo(() => layoutGraph(nodes, hops), [nodes, hops]);
    const hopInto = id => hops.filter(h => h.toNode === id);
    if (!nodes.length) return <div className="mt-empty-small">No nodes to draw yet.</div>;
    return (
        <div className="mt-graph-wrap">
            <svg className="mt-graph" viewBox={`0 0 ${width} ${height}`} width={width} height={height} style={{ minWidth: Math.min(width, 900) }} role="img" aria-label="Money trail graph">
                <defs>
                    {Object.keys(STATUS).map(k => (
                        <marker key={k} id={`mt-arrow-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                            <path d="M 0 0 L 10 5 L 0 10 z" fill={STATUS[k].hex} />
                        </marker>
                    ))}
                    <marker id="mt-arrow-unknown" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#8079A0" /></marker>
                </defs>
                {hops.map(h => {
                    const a = pos.get(h.fromNode), b = pos.get(h.toNode);
                    if (!a || !b) return null;
                    const x1 = a.x + NODE_W, y1 = a.y + NODE_H / 2, x2 = b.x, y2 = b.y + NODE_H / 2;
                    const cx = (x2 - x1) / 2;
                    const d = `M ${x1} ${y1} C ${x1 + cx} ${y1}, ${x2 - cx} ${y2}, ${x2} ${y2}`;
                    const st = statusOf(h.status);
                    const sel = selected === h.hopId;
                    const lk = likelihoodPct(h);
                    const label = lk === null ? formatMoney(h.amount, h.currency) : `${formatMoney(h.amount, h.currency)} · ${lk}%`;
                    const lw = label.length * 7 + 16;
                    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
                    const bankBears = !!(h.exposure && h.exposure.bearer === 'bank');
                    return (
                        <g key={h.hopId} className={`mt-edge${sel ? ' sel' : ''}${bankBears ? ' bank' : ''}`} onClick={() => onSelect(h.hopId)} style={{ cursor: 'pointer' }}>
                            <path d={d} fill="none" stroke="transparent" strokeWidth="16" />
                            {bankBears && <path d={d} fill="none" stroke="var(--amber-700, #B45309)" strokeWidth={sel ? 7 : 6} opacity="0.35" strokeLinecap="round" />}
                            <path d={d} fill="none" stroke={st.hex} strokeWidth={sel ? 3 : 2} strokeDasharray={st.dashed ? '6 5' : h.knownSoFar === false ? '2 4' : undefined} markerEnd={`url(#mt-arrow-${STATUS[h.status] ? h.status : 'unknown'})`} />
                            <rect x={mx - lw / 2} y={my - 11} width={lw} height={22} rx="11" fill="var(--white, #fff)" stroke={sel ? 'var(--purple-700)' : st.hex} strokeWidth={sel ? 1.5 : 1} />
                            <text x={mx} y={my + 4} textAnchor="middle" fontSize="11" fontFamily="var(--mono)" fill="var(--text)">{label}</text>
                            <text x={mx} y={my + 24} textAnchor="middle" fontSize="9.5" fill={st.hex} fontWeight="600">{st.label.toUpperCase()}</text>
                        </g>
                    );
                })}
                {nodes.map(n => {
                    const p = pos.get(n.id);
                    if (!p) return null;
                    const into = hopInto(n.id);
                    const sel = into.some(h => h.hopId === selected) || (n.type === 'customer' && hops.some(h => h.hopId === selected && h.fromNode === n.id));
                    const nodeStatus = into.length ? statusOf(into[0].status) : null;
                    const unknown = n.knownSoFar === false || into.some(h => h.knownSoFar === false);
                    const label = n.label || n.id;
                    const sub = [n.institution, n.accountRef].filter(Boolean).join(' · ');
                    const onClick = () => { if (into.length) onSelect(into[0].hopId); else { const out = hops.find(h => h.fromNode === n.id); if (out) onSelect(out.hopId); } };
                    return (
                        <g key={n.id} className={`mt-node mt-node-${n.type || 'other'}${sel ? ' sel' : ''}`} transform={`translate(${p.x}, ${p.y})`} onClick={onClick} style={{ cursor: 'pointer' }}>
                            <rect width={NODE_W} height={NODE_H} rx="12" fill={n.type === 'customer' ? 'var(--purple-50, #F8F6FE)' : 'var(--white, #fff)'} stroke={sel ? 'var(--purple-700)' : 'var(--border)'} strokeWidth={sel ? 2 : 1.2} strokeDasharray={unknown ? '5 4' : undefined} />
                            <text x="12" y="17" fontSize="9.5" fontWeight="700" letterSpacing=".06em" fill="var(--text-3)">{(NODE_TYPE_LABEL[n.type] || n.type || 'node').toUpperCase()}</text>
                            <text x="12" y="35" fontSize="13" fontWeight="700" fill="var(--text)">{label.length > 26 ? `${label.slice(0, 25)}…` : label}</text>
                            <text x="12" y="52" fontSize="10.5" fill="var(--text-2)">{sub.length > 34 ? `${sub.slice(0, 33)}…` : sub || ' '}</text>
                            {nodeStatus && (
                                <g transform={`translate(${NODE_W - 12 - (nodeStatus.label.length * 6 + 14)}, 8)`}>
                                    <rect width={nodeStatus.label.length * 6 + 14} height="16" rx="8" fill={nodeStatus.hex} opacity="0.14" />
                                    <text x={(nodeStatus.label.length * 6 + 14) / 2} y="11.5" textAnchor="middle" fontSize="9.5" fontWeight="700" fill={nodeStatus.hex}>{nodeStatus.label}</text>
                                </g>
                            )}
                            {unknown && <text x={NODE_W / 2} y={NODE_H + 13} textAnchor="middle" fontSize="10" fontStyle="italic" fill="var(--text-3)">known so far</text>}
                        </g>
                    );
                })}
            </svg>
        </div>
    );
}

/* ---------- small pieces ---------- */
function StatusChip({ status }) {
    const st = statusOf(status);
    return <span className="mt-st" style={{ color: st.color, borderColor: st.color }}>{st.label}</span>;
}
function LikelihoodBar({ hop }) {
    const lk = likelihoodPct(hop);
    if (lk === null) return <span className="muted">—</span>;
    return (
        <span className="mt-lk" title={num(hop.expected_now) !== null ? `expected now ${formatMoney(hop.expected_now, hop.currency)}` : undefined}>
            <span className="mt-lk-bar"><span className={`mt-lk-fill${lk >= 60 ? ' hi' : lk >= 30 ? ' mid' : ' lo'}`} style={{ width: `${lk}%` }} /></span>
            <span className="mono">{lk}%</span>
        </span>
    );
}
function BearerChip({ hop, currency }) {
    const b = bearerOf(hop);
    if (!b) return <span className="muted">—</span>;
    return (
        <span className="mt-bearer" title={b.rule || undefined}>
            <span className={`mt-bearer-chip ${b.cls}`}>{b.label}</span>
            {b.share !== null && <span className="mono muted">{formatMoney(b.share, hop.currency || currency)}</span>}
        </span>
    );
}

/* Why a reply was quarantined, in words (verification is an object from the server). */
function quarantineReason(u, hop) {
    const v = u.verification || {};
    if (v.unsafe) return `The text asks for something a bank desk never asks for (${(v.unsafe_categories || []).join(', ')}). Do not act on it.`;
    const desk = (hop && hop.counterparty && hop.counterparty.name) || 'this counterparty';
    if (v.domain) return `Sent from ${v.domain}, which is not a trusted domain for ${desk}. Check it is genuine before confirming, or reject it.`;
    return (u.parsed && u.parsed.quarantine_reason) || 'The sender could not be verified.';
}

function ReplyCard({ u, hop, allowed, busy, onConfirm, onReject }) {
    const [note, setNote] = useState('');
    const parsed = u.parsed || {};
    const quarantined = u.status === 'quarantined';
    const proposed = u.status === 'proposed';
    const canConfirm = !!allowed && (proposed || (quarantined && note.trim().length > 0));
    const srcLabel = SOURCE_LABEL[u.source] || (u.source ? String(u.source) : 'Reply');
    const verified = u.sender_verified === true;
    // the desk cannot hold or return more than reached it, less what it passed on to a later hop
    const field = parsed.status === 'returned' ? 'amountReturned' : parsed.status === 'held' ? 'amountHeld' : null;
    const stated = field && parsed[field] != null ? Number(parsed[field]) : null;
    const others = (hop.updates || []).filter(x => x.status === 'confirmed' && x.id !== u.id);
    const already = Math.max(others.reduce((a, x) => a + Number((x.parsed || {}).amountHeld || 0), 0), others.reduce((a, x) => a + Number((x.parsed || {}).amountReturned || 0), 0));
    const cap = hop.amount_at_bank != null ? Number(hop.amount_at_bank) : Number(hop.amount || 0);
    const room = field === 'amountReturned' ? cap : Math.max(0, cap - already);
    const over = (proposed || quarantined) && stated != null && stated > room + 0.01;
    const [fix, setFix] = useState('');
    const fixNum = fix === '' ? null : Number(String(fix).replace(/[^\d.]/g, ''));
    const fixOk = fixNum != null && fixNum > 0 && fixNum <= room + 0.01;
    const summaryBits = [
        parsed.status ? `Status: ${statusOf(parsed.status).label}` : null,
        parsed.amountHeld !== undefined && parsed.amountHeld !== null ? `Held ${formatMoney(parsed.amountHeld, hop.currency)}` : null,
        parsed.amountReturned !== undefined && parsed.amountReturned !== null ? `Returned ${formatMoney(parsed.amountReturned, hop.currency)}` : null,
        parsed.onwardTo ? `Onward to ${parsed.onwardTo}${parsed.onwardAmount !== undefined && parsed.onwardAmount !== null ? ` (${formatMoney(parsed.onwardAmount, hop.currency)})` : ''}` : null,
        parsed.reference ? `Ref ${parsed.reference}` : null,
    ].filter(Boolean);
    return (
        <div className={`mt-reply ${u.status || ''}`}>
            <div className="mt-reply-head">
                <span className={`mt-src ${u.source || ''}`}>{srcLabel}</span>
                {verified ? <span className="mt-badge ok">Verified sender</span> : <span className="mt-badge bad">Unverified{quarantined ? ' · quarantined' : ''}</span>}
                <span className={`mt-badge st-${u.status || 'unknown'}`}>{u.status || 'unknown'}</span>
                <span className="mt-reply-when">{fmtWhen(u.received_at)}</span>
            </div>
            <div className="mt-reply-from">{u.sender_name || u.sender || 'Unknown sender'}{u.sender && u.sender_name ? <span className="muted"> · {u.sender}</span> : null}{u.subject ? <span className="muted"> · {u.subject}</span> : null}</div>
            {quarantined && <div className="mt-reply-quar"><Icon name="alert" size={12} /> {quarantineReason(u, hop)}</div>}
            {summaryBits.length > 0 && <div className="mt-reply-parsed">{summaryBits.map((b, i) => <span key={i}>{b}</span>)}{pct(parsed.confidence) && <span className="conf">confidence {pct(parsed.confidence)}</span>}</div>}
            {parsed.summary && <div className="mt-reply-summary">{parsed.summary}</div>}
            {(u.raw_text || u.attachment_name) && (
                <details className="mt-reply-raw"><summary>{u.attachment_name ? `Original text · ${u.attachment_name}` : 'Original text'}</summary><pre>{u.raw_text || '(attachment only)'}</pre></details>
            )}
            {over && (
                <div className="mt-reply-over">
                    <div><Icon name="alert" size={12} /> <b>The reply says {formatMoney(stated, hop.currency)} {parsed.status}, but at most {formatMoney(room, hop.currency)} can be {parsed.status} at {hop.institution || 'this desk'}.</b></div>
                    <div className="muted">{formatMoney(hop.amount, hop.currency)} reached it{hop.moved_on_amount ? `, ${formatMoney(hop.moved_on_amount, hop.currency)} moved on to the next hop` : ''}{already && field === 'amountHeld' ? `, ${formatMoney(already, hop.currency)} is already secured` : ''}. Check the desk&apos;s figure, then confirm the right amount or reject the reply.</div>
                    <label className="mt-over-row">Amount {parsed.status}
                        <input className="mt-input" inputMode="decimal" placeholder={String(room)} value={fix} onChange={e => setFix(e.target.value)} />
                        <button type="button" className="mz-link" onClick={() => setFix(String(room))}>Use {formatMoney(room, hop.currency)}</button>
                    </label>
                </div>
            )}
            {(proposed || quarantined) && (
                <div className="mt-reply-actions">
                    <input className="mt-input" placeholder={quarantined ? 'Why you trust this reply (required to confirm)' : 'Note (optional)'} value={note} onChange={e => setNote(e.target.value)} />
                    <button className="btn primary pill-btn" disabled={busy || !canConfirm || (over && !fixOk)} title={over && !fixOk ? `Enter an amount up to ${room}` : !allowed ? 'You may not confirm replies' : quarantined && !note.trim() ? 'A note is required to override the quarantine' : ''} onClick={() => onConfirm(u, note, over ? fixNum : undefined)}>{over ? 'Confirm corrected amount' : 'Confirm'}</button>
                    <button className="btn ghost pill-btn" disabled={busy || !allowed} onClick={() => onReject(u, note)}>Reject</button>
                </div>
            )}
            {u.status === 'confirmed' && <div className="mt-reply-foot ok"><Icon name="check" size={12} /> Confirmed by {u.confirmed_by_name || 'a person'} {u.confirmed_at ? `· ${fmtWhen(u.confirmed_at)}` : ''}{u.note ? ` · ${u.note}` : ''}</div>}
            {u.status === 'rejected' && <div className="mt-reply-foot bad">Rejected{u.confirmed_by_name ? ` by ${u.confirmed_by_name}` : ''}{u.confirmed_at ? ` · ${fmtWhen(u.confirmed_at)}` : ''}{u.note ? ` · ${u.note}` : ''}</div>}
        </div>
    );
}

/* ---------- the selected hop, in the side drawer ---------- */
const DRAWER_TABS = [{ id: 'request', label: 'Request' }, { id: 'replies', label: 'Replies' }, { id: 'upload', label: 'Upload' }];

function HopDrawer({ hop, nodeById, allowed, currency, onAction, busy, onClose, initialTab, tabNonce }) {
    const updates = useMemo(() => (Array.isArray(hop.updates) ? hop.updates : []), [hop.updates]);
    // lands on the replies once a request is out and something has come back, unless the opener asked for a tab
    const [tab, setTab] = useState(() => initialTab || (hop.request && updates.length ? 'replies' : 'request'));
    useEffect(() => { if (initialTab) setTab(initialTab); }, [initialTab, tabNonce]);
    const [draft, setDraft] = useState({ channel: 'email', subject: '', body: '' });
    const [showForm, setShowForm] = useState(false);
    const [upload, setUpload] = useState({ sender: '', received_at: '', subject: '', text: '', attachment_name: '', attachment_text: '' });
    const [simMsg, setSimMsg] = useState(null);
    const fileRef = useRef(null);

    useEffect(() => {
        const d = hop.draft || {};
        setDraft({ channel: hop.request && hop.request.channel ? hop.request.channel : 'email', subject: d.subject || '', body: d.body || '' });
        setShowForm(!hop.request);
        setUpload({ sender: (hop.counterparty && hop.counterparty.contact_email) || '', received_at: '', subject: '', text: '', attachment_name: '', attachment_text: '' });
        setSimMsg(null);
        if (fileRef.current) fileRef.current.value = '';
    }, [hop.hopId, hop.request, hop.draft, hop.counterparty]);

    const from = nodeById.get(hop.fromNode), to = nodeById.get(hop.toNode);
    const win = windowLabel(hop);
    const cp = hop.counterparty;
    const closesAt = (hop.window && hop.window.closesAt) || hop.windowClosesAt;
    const lk = likelihoodPct(hop);
    const bearer = bearerOf(hop);

    const send = () => {
        if (!draft.subject.trim() || !draft.body.trim()) { showToast('Subject and body are both needed before sending.', 'flag', 'flag'); return; }
        onAction(`hops/${encodeURIComponent(hop.hopId)}/request`, { channel: draft.channel, to: (draft.to ?? ((cp && cp.contact_email) || '')) || undefined, subject: draft.subject, body: draft.body, force: !!hop.request }, hop.request ? 'Follow-up sent' : 'Request sent').then(ok => { if (ok) setShowForm(false); });
    };
    const onFile = ev => {
        const f = ev.target.files && ev.target.files[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => setUpload(u => ({ ...u, attachment_name: f.name, attachment_text: String(reader.result || '') }));
        reader.onerror = () => showToast(`Could not read ${f.name}`, 'flag', 'flag');
        reader.readAsText(f);
    };
    const doUpload = () => {
        if (!upload.sender.trim()) { showToast('Who sent the reply? Fill in the sender.', 'flag', 'flag'); return; }
        if (!upload.text.trim() && !upload.attachment_text) { showToast('Paste the reply text or choose a file.', 'flag', 'flag'); return; }
        const body = {
            sender: upload.sender.trim(),
            received_at: upload.received_at ? new Date(upload.received_at).toISOString() : new Date().toISOString(),
            subject: upload.subject || '',
            text: upload.text || '',
        };
        if (upload.attachment_name) { body.attachment_name = upload.attachment_name; body.attachment_text = upload.attachment_text; }
        onAction(`hops/${encodeURIComponent(hop.hopId)}/upload`, body, 'Reply uploaded · parsed as a proposal').then(ok => {
            if (ok) { setUpload(u => ({ ...u, subject: '', text: '', attachment_name: '', attachment_text: '' })); if (fileRef.current) fileRef.current.value = ''; setTab('replies'); }
        });
    };
    const simulate = () => {
        setSimMsg(null);
        onAction(`hops/${encodeURIComponent(hop.hopId)}/simulate`, undefined, 'Desk reply received', { on404: () => setSimMsg('No more canned replies for this hop.') })
            .then(res => {
                if (res && typeof res === 'object' && res.remaining !== undefined) setSimMsg(`${res.remaining} canned repl${Number(res.remaining) === 1 ? 'y' : 'ies'} left for this hop.`);
                if (res) setTab('replies');
            });
    };
    const confirm = (u, note, amount) => onAction(`updates/${encodeURIComponent(u.id)}/confirm`, { ...(note ? { note } : {}), ...(amount !== undefined ? { amount } : {}) }, amount !== undefined ? 'Reply confirmed with the corrected amount' : 'Reply confirmed');
    const reject = (u, note) => onAction(`updates/${encodeURIComponent(u.id)}/reject`, note ? { note } : {}, 'Reply rejected');

    const facts = [
        { l: 'From → to', v: hopLabel(hop, nodeById) },
        { l: 'Amount', v: `${formatMoney(hop.amount, hop.currency || currency)}${hop.at ? ` · moved ${fmtWhen(hop.at)}` : ''}`, mono: true },
        { l: 'Recommended action', v: hop.recommendedAction },
        { l: 'Recovery window', v: <span className={`mt-win ${win.cls}`}>{win.text}{closesAt ? <span className="muted"> · closes {fmtWhen(closesAt)}</span> : null}</span> },
        {
            l: 'Counterparty',
            v: cp ? (
                <span>
                    <b>{cp.name}</b>{cp.type ? <span className="mt-badge" style={{ marginLeft: 6 }}>{cp.type}</span> : null}{cp.rail ? <span className="muted"> · {cp.rail}</span> : null}
                    {cp.contact_email ? <div><a href={`mailto:${cp.contact_email}`}>{cp.contact_email}</a></div> : null}
                    {cp.portal_url ? <div><a href={cp.portal_url} target="_blank" rel="noreferrer">{cp.portal_url}</a></div> : null}
                </span>
            ) : <span className="muted">Not in the directory yet; requests go out by hand.</span>,
        },
        { l: 'Receiver', v: [NODE_TYPE_LABEL[hop.toType] || hop.toType, hop.institution, hop.accountRef].filter(Boolean).join(' · ') || null },
        hop.amountHeld !== null && hop.amountHeld !== undefined ? { l: 'Held', v: formatMoney(hop.amountHeld, hop.currency || currency), mono: true } : null,
        hop.amountReturned !== null && hop.amountReturned !== undefined ? { l: 'Returned', v: formatMoney(hop.amountReturned, hop.currency || currency) + (hop.amountAssumed ? ' (amount not stated in the reply)' : ''), mono: true } : null,
        hop.onwardTo ? { l: 'Onward to', v: hop.onwardTo } : null,
        hop.knownSoFar === false ? { l: 'Known so far', v: 'No — later hops may exist' } : null,
        lk !== null ? { l: 'Likelihood now', v: <LikelihoodBar hop={hop} /> } : null,
        num(hop.expected_now) !== null ? { l: 'Expected recovery now', v: `${formatMoney(hop.expected_now, hop.currency || currency)}${num(hop.hours_since_left) !== null ? ` · ${Math.round(num(hop.hours_since_left))} h since the money left` : ''}`, mono: true } : null,
        bearer ? {
            l: 'Who bears the loss',
            v: (
                <span>
                    <BearerChip hop={hop} currency={currency} />
                    {(bearer.shareBank !== null || bearer.shareCustomer !== null) && <div className="muted mono" style={{ marginTop: 3 }}>bank {formatMoney(bearer.shareBank, hop.currency || currency)} · customer {formatMoney(bearer.shareCustomer, hop.currency || currency)}</div>}
                    {bearer.rule && <div className="muted" style={{ marginTop: 3 }}>{bearer.rule}{bearer.basis ? ` · ${bearer.basis}` : ''}</div>}
                </span>
            ),
        } : null,
    ];

    return (
        <SideDrawer open onClose={onClose} label="Hop detail" wide
            chips={<><span className="mt-badge mono">{hop.hopId}</span><StatusChip status={hop.status} />{hop.statusSource ? <span className="mt-badge">status from {hop.statusSource}</span> : null}</>}
            title={`${from ? from.label : hop.fromNode} → ${to ? to.label : hop.toNode}`}
            subtitle={`${formatMoney(hop.amount, hop.currency || currency)}${hop.at ? ` · moved ${fmtWhen(hop.at)}` : ''}`}>
            <FactsTable rows={facts} />
            <HopSparkline curve={hop.curve} currency={hop.currency || currency} />

            <DrawerTabs active={tab} onChange={setTab} tabs={DRAWER_TABS.map(t => (t.id === 'replies' ? { ...t, count: updates.length } : t))} />

            {tab === 'request' && (
                <div className="mt-dtab">
                    {hop.next_step && <div className={`mt-next ${hop.next_step.key}`}><b>Next:</b> {hop.next_step.text}
                        {hop.next_step.key === 'wait-return' && !showForm && <button className="mt-link" style={{ marginLeft: 8 }} onClick={() => setShowForm(true)}>Send a reminder</button>}</div>}
                    {hop.request && (
                        <div className="mt-sent">
                            <div className="mt-sent-top"><span className={`mt-badge st-${hop.request.status || 'sent'}`}>{hop.request.status || 'sent'}</span> <span className="mt-badge">{hop.request.channel || 'email'}</span> <span className="muted">{fmtWhen(hop.request.sent_at)}{hop.request.sent_by_name ? ` · by ${hop.request.sent_by_name}` : ''}</span></div>
                            <div className="mt-sent-to">To {hop.request.counterparty_name || (cp && cp.name) || 'counterparty'}{hop.request.to ? <span className="mono"> &lt;{hop.request.to}&gt;</span> : null}</div>
                            <DeliveryLine d={hop.request.delivery} channel={hop.request.channel} />
                            <div className="mt-sent-subject">{hop.request.subject}</div>
                            <pre>{hop.request.body}</pre>
                            {!showForm && hop.next_step?.key !== 'wait-return' && <button className="mt-link" onClick={() => setShowForm(true)}>Send a follow-up</button>}
                        </div>
                    )}
                    {!hop.request && hop.failed_request && (
                        <div className="mt-deliv bad"><b>The last request did not go out.</b> {fmtWhen(hop.failed_request.sent_at)} to <span className="mono">{hop.failed_request.to}</span>: {hop.failed_request.delivery && hop.failed_request.delivery.error ? hop.failed_request.delivery.error : 'the mail server refused it'}. Check the email settings, then send it again below.</div>
                    )}
                    {showForm && (
                        <div className="mt-form">
                            <label>To<input className="mt-input" value={draft.to ?? ((cp && cp.contact_email) || '')} placeholder="counterparty desk address" onChange={e => setDraft(d => ({ ...d, to: e.target.value }))} /></label>
                            <div className="muted" style={{ fontSize: 12, marginTop: -6, marginBottom: 8 }}>{cp && cp.contact_email ? `${cp.name} · ${cp.rail || cp.type || ''}`.trim() : 'No desk address in the directory for this receiver yet: type one above, or add it under Admin console, Email.'}</div>
                            <label>Channel<select className="mt-input" value={draft.channel} onChange={e => setDraft(d => ({ ...d, channel: e.target.value }))}><option value="email">Email</option><option value="portal">Portal</option><option value="manual">Manual</option></select></label>
                            <label>Subject<input className="mt-input" value={draft.subject} onChange={e => setDraft(d => ({ ...d, subject: e.target.value }))} /></label>
                            <label>Body<textarea className="mt-input" rows={9} value={draft.body} onChange={e => setDraft(d => ({ ...d, body: e.target.value }))} /></label>
                            <div className="mt-form-foot">
                                {!allowed.request && <span className="muted">You may not send requests on this case.</span>}
                                {hop.request && <button className="mt-link" onClick={() => setShowForm(false)}>Cancel</button>}
                                <button className="btn primary pill-btn" disabled={busy || !allowed.request} onClick={send}><Icon name="send" size={12} /> Send request</button>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {tab === 'replies' && (
                <div className="mt-dtab mt-replies">
                    {!updates.length && <div className="mt-empty-small">No replies for this hop yet.{!hop.request ? ' Send the request first, or upload a reply you received by hand.' : ''}</div>}
                    {updates.slice().sort((a, b) => Date.parse(a.received_at || 0) - Date.parse(b.received_at || 0)).map(u => (
                        <ReplyCard key={u.id} u={u} hop={hop} allowed={!!allowed.confirm} busy={busy} onConfirm={confirm} onReject={reject} />
                    ))}
                </div>
            )}

            {tab === 'upload' && (
                <div className="mt-dtab">
                    <div className="mt-box-h"><Icon name="filetext" size={13} /> Upload a reply</div>
                    <div className="mt-form">
                        <label>Sender<input className="mt-input" placeholder="recoveries@counterparty.example" value={upload.sender} onChange={e => setUpload(u => ({ ...u, sender: e.target.value }))} /></label>
                        <div className="mt-form-row">
                            <label>Received at<input className="mt-input" type="datetime-local" value={upload.received_at} onChange={e => setUpload(u => ({ ...u, received_at: e.target.value }))} /></label>
                            <label>Subject<input className="mt-input" value={upload.subject} onChange={e => setUpload(u => ({ ...u, subject: e.target.value }))} /></label>
                        </div>
                        <label>Reply text<textarea className="mt-input" rows={6} placeholder="Paste the email or letter here" value={upload.text} onChange={e => setUpload(u => ({ ...u, text: e.target.value }))} /></label>
                        <label className="mt-file">Or a .txt / .eml file<input ref={fileRef} type="file" accept=".txt,.eml,text/plain,message/rfc822" onChange={onFile} />{upload.attachment_name && <span className="mt-badge ok">{upload.attachment_name} · {upload.attachment_text.length.toLocaleString()} chars</span>}</label>
                        <div className="mt-form-foot"><button className="btn primary pill-btn" disabled={busy} onClick={doUpload}>Upload reply</button></div>
                    </div>
                    <div className="mt-box demo">
                        <div className="mt-box-h"><Icon name="radio" size={13} /> Simulate desk reply <span className="mt-badge">demo</span></div>
                        <div className="mt-box-b muted">Plays the counterparty desk: the next canned reply for this hop arrives through the same inbound path as a real email, verified and parsed, and still needs your confirmation.</div>
                        <div className="mt-form-foot"><button className="btn ghost pill-btn" disabled={busy} onClick={simulate}>Receive next reply</button></div>
                        {simMsg && <div className="mt-sim-msg">{simMsg}</div>}
                    </div>
                </div>
            )}
        </SideDrawer>
    );
}

/* ---------- the tab ---------- */
export default function MoneyTrailTab({ caseId, stage }) {
    const ref = dbCaseReference(caseId);
    const [data, setData] = useState(() => getCached(ref, 'moneyTrail') || null);
    const [err, setErr] = useState(null);
    const [selected, setSelected] = useState(null);
    const [open, setOpen] = useState(false);
    const [drawerTab, setDrawerTab] = useState({ tab: null, nonce: 0 });
    const [packOpen, setPackOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const timer = useRef(null);

    const load = useCallback(async () => {
        if (!ref) return;
        try {
            const fresh = await api(`/api/cases/${encodeURIComponent(ref)}/money-trail`);
            setCached(ref, 'moneyTrail', fresh);
            setData(fresh); setErr(null);
        } catch (e) { setErr(e.message); }
    }, [ref]);
    useEffect(() => { setData(getCached(ref, 'moneyTrail') || null); setErr(null); setSelected(null); setOpen(false); setPackOpen(false); load(); }, [ref, load]);
    const openHop = useCallback((id, tab) => {
        if (!id) return;
        setSelected(id); setOpen(true); setPackOpen(false);
        setDrawerTab(t => ({ tab: tab || null, nonce: t.nonce + 1 }));
    }, []);
    const closeDrawer = useCallback(() => setOpen(false), []);
    const closePack = useCallback(() => setPackOpen(false), []);

    const hops = useMemo(() => (data && Array.isArray(data.hops) ? data.hops : []), [data]);
    const nodes = useMemo(() => (data && Array.isArray(data.nodes) ? data.nodes : []), [data]);
    const nodeById = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);
    const allowed = (data && data.allowed) || { request: false, confirm: false };
    const currency = (data && data.totals && data.totals.currency) || (data && data.case && data.case.currency) || null;

    // poll while a request is out without a confirmed reply
    const waiting = hops.some(h => h.request && !(Array.isArray(h.updates) && h.updates.some(u => u.status === 'confirmed')));
    useEffect(() => {
        clearInterval(timer.current);
        if (waiting) timer.current = setInterval(load, POLL_MS);
        return () => clearInterval(timer.current);
    }, [waiting, load]);

    const onAction = useCallback(async (path, body, okMsg, opts) => {
        setBusy(true);
        try {
            const res = await api(`/api/cases/${encodeURIComponent(ref)}/money-trail/${path}`, { method: 'POST', body: body === undefined ? {} : body });
            if (okMsg) showToast(okMsg, 'success', 'check');
            invalidateCase(ref);
            await load();
            return res || true;
        } catch (e) {
            if (e.status === 404 && opts && opts.on404) { opts.on404(e); return false; }
            showToast(`${e.status === 403 ? 'Not allowed' : 'Failed'}: ${e.message}`, 'flag', 'flag');
            return false;
        } finally { setBusy(false); }
    }, [ref, load]);

    // the "Secure everything" pack: one rationale, every ready draft
    const sendPack = useCallback(async rationale => {
        setBusy(true);
        try {
            const res = await api(`/api/cases/${encodeURIComponent(ref)}/money-trail/pack`, { method: 'POST', body: { rationale } });
            const sent = res && Array.isArray(res.sent) ? res.sent.length : null;
            const skipped = res && Array.isArray(res.skipped) ? res.skipped.length : 0;
            showToast(sent === null ? 'Pack sent' : `${sent} request${sent === 1 ? '' : 's'} sent${skipped ? ` · ${skipped} skipped` : ''}`, 'success', 'check');
            setPackOpen(false);
            invalidateCase(ref);
            await load();
        } catch (e) {
            if (e.status === 409) { showToast('Nothing to send', 'flag', 'flag'); invalidateCase(ref); load(); }
            else showToast(`${e.status === 403 ? 'Not allowed' : 'Failed'}: ${e.message}`, 'flag', 'flag');
        } finally { setBusy(false); }
    }, [ref, load]);

    if (!ref) return <div className="mt"><div className="mt-empty">This case has no record in the platform database yet, so there is no money trail for it.</div></div>;
    if (err && !data) return <div className="mt"><div className="mt-empty">Could not load the money trail: {err}<div style={{ marginTop: 10 }}><button className="pbtn" onClick={load}>Try again</button></div></div></div>;
    if (!data) return <div className="mt"><div className="mt-empty">Loading money trail…</div></div>;

    const caseStage = data.case && data.case.stage !== undefined && data.case.stage !== null ? Number(data.case.stage) : Number(stage || 0);
    if (data.available === false) {
        return (
            <div className="mt">
                <div className="mt-empty">
                    <b>No money trail yet.</b>
                    <div style={{ marginTop: 6 }}>{data.reason || 'Funds Trace has not produced a register for this case.'}</div>
                    {caseStage < 3 && <div className="muted" style={{ marginTop: 8 }}>Funds Trace runs at stage 3 (Recovery Assessment); the trail appears once that stage has run.</div>}
                </div>
            </div>
        );
    }

    const t = data.totals || {};
    const secured = (Number(t.secured) || 0) || ((Number(t.held) || 0) + (Number(t.returned) || 0));
    const alerts = Array.isArray(data.alerts) ? data.alerts : [];
    const sel = hops.find(h => h.hopId === selected) || null;
    const race = data.race && typeof data.race === 'object' ? data.race : null;
    const actions = Array.isArray(data.actions) ? data.actions : null;
    const pack = data.pack && typeof data.pack === 'object' ? data.pack : null;
    const exposure = data.exposure && typeof data.exposure === 'object' && (num(data.exposure.bank) !== null || num(data.exposure.customer) !== null || num(data.exposure.undecided) !== null) ? data.exposure : null;
    const exposureCcy = (exposure && exposure.currency) || currency;
    const anyBankBears = hops.some(h => h.exposure && h.exposure.bearer === 'bank');
    const hasLikelihood = hops.some(h => likelihoodPct(h) !== null);
    const hasBearer = hops.some(h => bearerOf(h));
    const cols = 8 + (hasLikelihood ? 1 : 0) + (hasBearer ? 1 : 0);
    const winOfAction = a => windowLabel({ window: { hoursLeft: a.hours_left, closesAt: a.due_by } });

    return (
        <div className="mt">
            {/* totals */}
            <div className="mt-totals">
                <div className="mt-total"><div className="l">Disputed</div><div className="v">{formatMoney(t.disputed, currency)}</div></div>
                <div className="mt-total ok"><div className="l">Secured</div><div className="v">{formatMoney(secured, currency)}</div><div className="s">held {formatMoney(t.held, currency)} · returned {formatMoney(t.returned, currency)}</div></div>
                <div className="mt-total warn"><div className="l">In play</div><div className="v">{formatMoney(t.recoverable, currency)}</div><div className="s">open amounts whose window is still open</div></div>
                <div className="mt-total bad"><div className="l">Unlikely</div><div className="v">{formatMoney(t.unlikely, currency)}</div></div>
                <div className="mt-total meta"><div className="l">Currency</div><div className="v">{currency || '—'}</div><div className="s">{hops.length} hop{hops.length === 1 ? '' : 's'} · {nodes.length} nodes{waiting ? ' · waiting for replies' : ''}</div></div>
            </div>
            {alerts.map((a, i) => (
                <div key={i} className={`mt-alert ${a.level === 'danger' ? 'danger' : 'warn'}`} onClick={() => openHop(a.hopId)} role={a.hopId ? 'button' : undefined}>
                    <Icon name="alert" size={14} /> <span>{a.text}</span>{a.hopId && <span className="mt-alert-hop">{a.hopId}</span>}
                </div>
            ))}
            {err && <div className="mt-inline-err">Last refresh failed: {err}</div>}

            {/* graph */}
            <div className="mt-section-h">Where the money went <span className="muted">left to right, by hop; click a node, an edge or a row to open the hop</span></div>
            <TrailGraph nodes={nodes} hops={hops} selected={selected} onSelect={openHop} />
            <div className="mt-legend">
                {Object.keys(STATUS).map(k => <span key={k} className="mt-legend-item"><span className="mt-legend-line" style={{ background: STATUS[k].dashed ? 'transparent' : STATUS[k].hex, borderTop: STATUS[k].dashed ? `2px dashed ${STATUS[k].hex}` : 'none' }} />{STATUS[k].label}</span>)}
                <span className="mt-legend-item"><span className="mt-legend-line" style={{ borderTop: '2px dashed var(--text-3)', background: 'transparent' }} />known so far = later hops may exist</span>
                {anyBankBears && <span className="mt-legend-item"><span className="mt-legend-line bank" />bank bears the loss if not recovered</span>}
                {hasLikelihood && <span className="mt-legend-item"><span className="mt-legend-pill">amount · %</span>likelihood of recovery now</span>}
            </div>

            {/* recovery race: what is still recoverable and how fast it decays */}
            <RecoveryRace race={race} currency={currency} onOpenHop={openHop} inPlay={t.recoverable} />

            {/* next actions, ranked */}
            <NextActions actions={actions} pack={pack} currency={currency} winOf={winOfAction} onOpenHop={openHop} canSend={!!allowed.request} onSecure={pack && Array.isArray(pack.ready) && pack.ready.length > 0 ? () => setPackOpen(true) : null} />

            {/* exposure: who carries the loss if nothing more comes back */}
            {exposure && (
                <section className="mt-exposure" aria-label="Exposure">
                    <div className="mt-exposure-tiles">
                        <div className="mt-exp bank"><div className="l">Bank&apos;s exposure</div><div className="v mono">{formatMoney(exposure.bank, exposureCcy)}</div></div>
                        <div className="mt-exp customer"><div className="l">Customer&apos;s exposure</div><div className="v mono">{formatMoney(exposure.customer, exposureCcy)}</div></div>
                        <div className="mt-exp undecided"><div className="l">Undecided</div><div className="v mono">{formatMoney(exposure.undecided, exposureCcy)}</div></div>
                    </div>
                    {exposure.rule && <div className="mt-exposure-rule muted">{exposure.rule}</div>}
                </section>
            )}

            {/* hop table */}
            <div className="mt-section-h">Hops <span className="muted">open a hop to send the recall or hold request, upload the counterparty&apos;s reply, or confirm a parsed reply</span></div>
            <div className="mt-tablewrap">
                <table className="mt-table">
                    <thead><tr><th>Hop</th><th>From → To</th><th>Amount</th><th title="What we ask the receiving desk to do. It is not the status.">We ask for</th><th>Window</th><th>Status</th><th>Last reply</th>{hasLikelihood && <th>Likelihood</th>}{hasBearer && <th>Bears loss</th>}<th></th></tr></thead>
                    <tbody>
                        {!hops.length && <tr><td colSpan={cols} className="muted" style={{ textAlign: 'center', padding: 18 }}>No hops in the register.</td></tr>}
                        {hops.map(h => {
                            const win = windowLabel(h);
                            const lr = lastReply(h);
                            return (
                                <tr key={h.hopId} className={`rowlink${selected === h.hopId ? ' sel' : ''}`} onClick={() => openHop(h.hopId)}>
                                    <td className="mono">{h.hopId}</td>
                                    <td>{hopLabel(h, nodeById)}{h.knownSoFar === false && <span className="mt-badge" style={{ marginLeft: 6 }}>known so far</span>}</td>
                                    <td className="mono">{formatMoney(h.amount, h.currency || currency)}{(() => {
                                        const onward = hops.filter(x => x.fromNode && x.fromNode === h.toNode);
                                        const moved = onward.reduce((a, x) => a + (Number(x.amount) || 0), 0);
                                        return moved > 0 ? <div className="muted" style={{ fontSize: 11, fontFamily: 'inherit' }}>{formatMoney(moved, h.currency || currency)} moved on ({onward.map(x => x.hopId).join(', ')}); {formatMoney(Math.max(0, h.amount - moved), h.currency || currency)} still here</div> : null;
                                    })()}</td>
                                    <td className="mt-cell-action">{h.recommendedAction || '—'}</td>
                                    <td><span className={`mt-win ${win.cls}`}>{win.text}</span></td>
                                    <td><StatusChip status={h.status} /></td>
                                    <td className="mt-cell-last">{lr ? <><span className={`mt-badge st-${lr.status || 'unknown'}`}>{lr.status}</span> <span className="muted">{fmtWhen(lr.received_at)}</span></> : h.request ? <span className="muted">requested {fmtWhen(h.request.sent_at)}</span> : <span className="muted">—</span>}</td>
                                    {hasLikelihood && <td className="mt-cell-lk"><LikelihoodBar hop={h} /></td>}
                                    {hasBearer && <td className="mt-cell-bearer"><BearerChip hop={h} currency={currency} /></td>}
                                    <td className="mt-cell-open"><button type="button" className="mt-openbtn" onClick={ev => { ev.stopPropagation(); openHop(h.hopId); }}>{h.request ? (lr ? 'Replies' : 'Awaiting reply') : 'Send request'} ›</button></td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            {open && sel && <HopDrawer key={sel.hopId} hop={sel} nodeById={nodeById} allowed={allowed} currency={currency} onAction={onAction} busy={busy} onClose={closeDrawer} initialTab={drawerTab.tab} tabNonce={drawerTab.nonce} />}
            {packOpen && !open && pack && <SecurePackDrawer pack={pack} currency={currency} busy={busy} canSend={!!allowed.request} onSend={sendPack} onClose={closePack} onOpenHop={openHop} />}
        </div>
    );
}


/* What happened to the email of a request: emailed, recorded only (email not set up), or failed. */
function DeliveryLine({ d, channel }) {
    if (channel && channel !== 'email') return <div className="mt-deliv">Sent by {channel}; nothing was emailed from here.</div>;
    if (!d || !d.status) return null;
    if (d.status === 'delivered') return <div className="mt-deliv ok">Emailed{d.delivered_at ? ` ${fmtWhen(d.delivered_at)}` : ''}. Replies come back to the case automatically.</div>;
    if (d.status === 'recorded') return <div className="mt-deliv warn">Recorded, not emailed: email is not set up on this server. Send it from your own mail client or upload the reply when it comes.</div>;
    return <div className="mt-deliv bad">Not delivered: {d.error || 'the mail server refused it'}</div>;
}
