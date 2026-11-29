/* F1 Forensic timeline: every event around a case in one ordered list.
   Reads GET /api/cases/{ref}/timeline (case_sources + agent_runs + decisions, key
   events marked by Case Intake). Platform feature; the suite's own tabs are untouched.

   Layout: the headline sentence, a horizontal key-events track with the gaps
   bracketed above it, the filter row, then the vertical list of events.
   Clicking an event (row or track circle) opens the shared side drawer with
   the facts and the raw record. Responses are cached per case (caseCache) so a
   tab shows instantly on re-open and refreshes in the background. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import SideDrawer, { DrawerSection, FactsTable } from './SideDrawer.jsx';
import { api } from '../../auth/api.js';
import { dbCaseReference } from '../../suites/fraud/caseRefs.js';
import { showToast } from '../../store/toastStore.js';
import { getCached, setCached, getSourceRecord, setSourceRecord } from '../../lib/caseCache.js';
import RichHtml from '../RichHtml.jsx';
import { renderRecord } from '../../lib/agentPlain.js';
import { currencyPrefix, formatMoney } from '../../lib/fmt.js';
import '../../styles/timeline.css';

const LANE_CLS = { Contact: 'grey', Telco: 'red', Auth: 'red', Device: 'amber', Profile: 'amber', Card: 'blue', Payment: 'purple', Counterparty: 'green', Scheme: 'blue', Case: 'purple', 'Digital expert': 'purple', Human: 'amber', Source: 'grey' };
const OWN_RECORD_TABLES = ['agent_runs', 'decisions'];
const POLL_MS = 3000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad2 = n => String(n).padStart(2, '0');
// Times are shown in the bank's zone (the API sends case.tz), not the viewer's.
let ZONE = undefined;
export function setZone(tz) { ZONE = tz || undefined; }
function parts(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    try {
        const f = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
        const o = {};
        f.formatToParts(d).forEach(x => { o[x.type] = x.value; });
        return { day: o.day, month: o.month, year: o.year, hh: o.hour === '24' ? '00' : o.hour, mm: o.minute, ss: o.second };
    } catch {
        return { day: pad2(d.getDate()), month: MONTHS[d.getMonth()], year: String(d.getFullYear()), hh: pad2(d.getHours()), mm: pad2(d.getMinutes()), ss: pad2(d.getSeconds()) };
    }
}
function fmtTime(iso) { const t = parts(iso); return t ? `${t.hh}:${t.mm}` : '--:--'; }
function fmtDayTime(iso) { const t = parts(iso); return t ? `${t.day} ${t.month} ${t.hh}:${t.mm}` : String(iso || '—'); }
function fmtFull(iso) { const t = parts(iso); return t ? `${t.day} ${t.month} ${t.year} ${t.hh}:${t.mm}:${t.ss}` : String(iso || '—'); }
function fmtAmount(amount, currency) {
    if (amount === null || amount === undefined || amount === '') return null;
    const n = Number(amount);
    return Number.isNaN(n) ? `${currencyPrefix(currency)}${amount}` : formatMoney(n, currency);
}
// Unique per row: a 'stated' key moment can cite the same record as a source row, so the kind and time are part of the key.
function eventKey(e, i) { return e.record && e.record.id ? `${e.kind || 'source'}:${e.record.table}/${e.record.id}${e.kind === 'stated' ? `@${e.at}` : ''}` : `ev-${i}`; }
function domId(ref, k) { return `ftl-${ref}-${String(k).replace(/[^a-zA-Z0-9_-]/g, '_')}`; }
const hasRecord = e => !!(e.record && e.record.table && e.record.id);
const ownRecord = e => hasRecord(e) && OWN_RECORD_TABLES.includes(e.record.table);

function csvCell(v) {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function exportCsv(ref, events) {
    const cols = ['at', 'lane', 'source', 'source_system', 'evidence_id', 'kind', 'title', 'detail', 'is_key', 'key_reason', 'relied_on_by', 'amount', 'currency', 'status', 'record_table', 'record_id'];
    const lines = [cols.join(',')];
    events.forEach(e => {
        lines.push([e.at, e.lane, e.source, e.source_system, e.evidence_id, e.kind, e.title, e.detail, e.is_key ? 'yes' : 'no', e.key_reason,
            Array.isArray(e.relied_on_by) ? e.relied_on_by.join('; ') : '', e.amount, e.currency, e.status, e.record && e.record.table, e.record && e.record.id].map(csvCell).join(','));
    });
    const bom = String.fromCharCode(0xFEFF); // lets spreadsheet apps read the UTF-8 correctly
    const blob = new Blob([bom + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `${ref}-timeline.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
        return true;
    } catch { return false; }
}

/* ---------- horizontal key-events track ---------- */
const TR = { padX: 28, slotMin: 108, r: 6.5, rowH: 108, bracketY: 22, lineY: 40, labelW: 15 };

function wrapLabel(text, max) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    words.forEach(w => {
        if ((cur + ' ' + w).trim().length <= max) cur = (cur + ' ' + w).trim();
        else { if (cur) lines.push(cur); cur = w; }
    });
    if (cur) lines.push(cur);
    if (lines.length > 2) { lines.length = 2; lines[1] = lines[1].length > max - 1 ? `${lines[1].slice(0, max - 2)}…` : `${lines[1]}…`; }
    return lines.length ? lines : ['—'];
}

// Every key event gets an equal slot; when the slots would be narrower than
// slotMin the sequence continues on the next row. Nothing ever scrolls or overlaps.
function layoutTrack(keys, gaps, width) {
    const n = keys.length;
    const inner = Math.max(200, width - TR.padX * 2);
    // one row always; when the slots would be narrower than slotMin the track grows and scrolls sideways
    const perRow = n;
    const rowCount = 1;
    const slotW = Math.max(TR.slotMin, inner / Math.max(1, n));
    const pos = keys.map((_, i) => {
        const row = Math.floor(i / perRow), col = i % perRow;
        return { row, x: TR.padX + slotW * (col + 0.5), y: row * TR.rowH + TR.lineY };
    });
    const times = keys.map(x => Date.parse(x.e.at));
    const findIdx = (at, short) => {
        const t = Date.parse(at);
        let i = Number.isNaN(t) ? -1 : times.indexOf(t);
        if (i < 0 && short) i = keys.findIndex(x => (x.e.short || x.e.title) === short);
        return i;
    };
    const brackets = [];
    gaps.forEach((g, gi) => {
        const a = findIdx(g.from_at, g.from_short), b = findIdx(g.to_at, g.to_short);
        if (a < 0 || b < 0 || a === b) return;
        const full = [g.label, g.from_short && g.to_short ? `${g.from_short} to ${g.to_short}` : ''].filter(Boolean).join(' · ');
        if (pos[a].row === pos[b].row) {
            brackets.push({ x1: Math.min(pos[a].x, pos[b].x) + TR.r + 4, x2: Math.max(pos[a].x, pos[b].x) - TR.r - 4, row: pos[a].row, label: g.label, full, pivotal: gi === 0, from: a, to: b });
        } else {
            // the gap crosses a row break: show it at the start of the next row
            brackets.push({ x1: TR.padX - 6, x2: pos[b].x - TR.r - 4, row: pos[b].row, label: `${g.label}`, full, pivotal: gi === 0, from: a, to: b, lead: true });
        }
    });
    const maxChars = Math.max(10, Math.floor(slotW / 7.2));
    const labels = keys.map(x => wrapLabel(x.e.short || x.e.title || '', Math.min(TR.labelW + 4, maxChars)));
    const totalW = Math.max(width, TR.padX * 2 + slotW * n);
    return { pos, brackets, rowCount, slotW, labels, height: rowCount * TR.rowH + 4, lineX1: TR.padX - 10, lineX2: totalW - TR.padX + 10, totalW };
}

function KeyTrack({ keys, gaps, selectedKey, onSelect }) {
    const wrapRef = useRef(null);
    const [width, setWidth] = useState(800);
    useLayoutEffect(() => {
        const el = wrapRef.current;
        if (!el) return undefined;
        const measure = () => setWidth(Math.max(320, Math.floor(el.clientWidth)));
        measure();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    const lay = useMemo(() => layoutTrack(keys, gaps, width), [keys, gaps, width]);
    if (!keys.length) return null;
    const pivotal = lay.brackets.find(b => b.pivotal);
    const pivotalIdx = new Set(pivotal ? [pivotal.from, pivotal.to] : []);
    return (
        <div className="ftl-track-wrap" ref={wrapRef}>
            <svg className="ftl-track" width={lay.totalW} height={lay.height} viewBox={`0 0 ${lay.totalW} ${lay.height}`} role="img" aria-label="Key events in time order">
                {Array.from({ length: lay.rowCount }, (_, r) => {
                    const y = r * TR.rowH + TR.lineY;
                    const lastInRow = Math.min(keys.length - 1, (r + 1) * (Math.ceil(keys.length / lay.rowCount)) - 1);
                    const x2 = r === lay.rowCount - 1 ? lay.pos[keys.length - 1].x + lay.slotW * 0.5 : lay.lineX2;
                    return <line key={r} x1={lay.lineX1} y1={y} x2={Math.min(lay.lineX2, x2)} y2={y} className="ftl-track-line" data-last={lastInRow} />;
                })}
                {lay.brackets.map((b, i) => {
                    const y = b.row * TR.rowH + TR.bracketY;
                    return (
                        <g key={i} className={`ftl-bracket${b.pivotal ? ' pivotal' : ''}`}>
                            <title>{b.full}</title>
                            <path d={`M ${b.x1} ${y + 7} V ${y} H ${b.x2} V ${y + 7}`} fill="none" />
                            <rect x={(b.x1 + b.x2) / 2 - (b.label.length * 3.4 + 8)} y={y - 14} width={b.label.length * 6.8 + 16} height={16} rx={8} className="ftl-bracket-pill" />
                            <text x={(b.x1 + b.x2) / 2} y={y - 2.5} textAnchor="middle">{b.label}</text>
                        </g>
                    );
                })}
                {keys.map((x, i) => {
                    const { x: cx, y: cy } = lay.pos[i];
                    const sel = selectedKey === x.k;
                    const lines = lay.labels[i];
                    return (
                        <g key={x.k} className={`ftl-track-ev${pivotalIdx.has(i) ? ' pivotal' : ''}${sel ? ' sel' : ''}`} onClick={() => onSelect(x.k)} role="button" tabIndex={0}
                            onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onSelect(x.k); } }}>
                            <title>{`${fmtDayTime(x.e.at)} · ${x.e.title}`}</title>
                            <circle cx={cx} cy={cy} r={20} fill="transparent" />
                            <circle cx={cx} cy={cy} r={TR.r} className="ftl-track-dot" />
                            <text x={cx} y={cy + 22} textAnchor="middle" className="ftl-track-time">{fmtTime(x.e.at)}</text>
                            {lines.map((ln, li) => <text key={li} x={cx} y={cy + 37 + li * 14} textAnchor="middle" className="ftl-track-short">{ln}</text>)}
                        </g>
                    );
                })}
            </svg>
        </div>
    );
}

/* ---------- drawer for one event ---------- */
function EventDrawer({ ev, record, loading, onClose }) {
    const [copied, setCopied] = useState(false);
    useEffect(() => { setCopied(false); }, [ev]);
    if (!ev) return null;
    const refText = ev.evidence_id || (hasRecord(ev) ? `${ev.record.table}/${ev.record.id}` : ev.title);
    const copy = async () => { if (await copyText(refText)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } else showToast('Could not copy to the clipboard', 'flag', 'flag'); };
    const relied = Array.isArray(ev.relied_on_by) && ev.relied_on_by.length ? ev.relied_on_by.join(', ') : '—';
    const amount = fmtAmount(ev.amount, ev.currency);
    const facts = [
        { l: 'When', v: fmtFull(ev.at) },
        { l: 'Evidence id', v: ev.evidence_id || (hasRecord(ev) ? `${ev.record.table}/${ev.record.id}` : null), mono: true },
        { l: 'Source system', v: ev.source_system || ev.source || null },
        { l: 'Relied on by', v: relied },
        { l: 'Lane', v: ev.lane },
        amount ? { l: 'Amount', v: amount, mono: true } : null,
        ev.status ? { l: 'Status', v: ev.status } : null,
    ];
    let source;
    if (ownRecord(ev) || !hasRecord(ev)) {
        const own = { ...ev };
        delete own.is_key; delete own.key_reason; delete own.relied_on_by; delete own.short;
        source = <RichHtml html={renderRecord(own)} />;
    } else if (record === undefined && loading) {
        source = <div className="sd-muted">Loading record…</div>;
    } else if (record && record.error) {
        source = <div className="sd-err">Could not load the record: {record.error}</div>;
    } else if (record !== undefined) {
        source = <RichHtml html={renderRecord(record)} />;
    } else {
        source = <div className="sd-muted">No record loaded.</div>;
    }
    return (
        <SideDrawer open onClose={onClose} label="Event record"
            chips={<><span className={`ftl-chip ${LANE_CLS[ev.lane] || 'grey'}`}>{ev.lane}</span>{ev.is_key && <span className="ftl-chip key">Key event</span>}{ev.quarantined && <span className="ftl-chip red">Quarantined</span>}{ev.supplementary && <span className="ftl-chip grey" title="Supplementary log generated from the bundle facts, not part of the persona bundle itself">Supplementary log</span>}</>}
            title={ev.title}
            footer={<><span>Read-only view of the record.</span><button className="sd-btn" onClick={copy}>{copied ? 'Copied' : 'Copy reference'}</button></>}>
            {ev.is_key && ev.key_reason && <div className="sd-why"><b>Why it matters.</b>{ev.key_reason}</div>}
            <FactsTable rows={facts} />
            <DrawerSection>Source record</DrawerSection>
            {source}
        </SideDrawer>
    );
}

/* ---------- the tab ---------- */
export default function TimelineTab({ caseId }) {
    // keep the bank's zone current for every formatter in this module

    const ref = dbCaseReference(caseId);
    const [data, setData] = useState(() => getCached(ref, 'timeline') || null);
    const [err, setErr] = useState(null);
    const [lane, setLane] = useState(null);
    const [keyOnly, setKeyOnly] = useState(false);
    const [q, setQ] = useState('');
    const [openKey, setOpenKey] = useState(null);
    const [records, setRecords] = useState({});
    const [loadingRec, setLoadingRec] = useState(false);
    const [flash, setFlash] = useState(null);
    const [starting, setStarting] = useState(false);
    const timer = useRef(null);
    const flashTimer = useRef(null);

    const load = useCallback(async () => {
        if (!ref) return;
        try {
            const fresh = await api(`/api/cases/${encodeURIComponent(ref)}/timeline`);
            setCached(ref, 'timeline', fresh);
            setZone(fresh && fresh.case && fresh.case.tz); setData(fresh); setErr(null);
        } catch (e) { setErr(e.message); }
    }, [ref]);

    useEffect(() => {
        { const c = getCached(ref, 'timeline'); setZone(c && c.case && c.case.tz); setData(c || null); } setErr(null); setOpenKey(null); setRecords({}); setLane(null);
        load();
    }, [ref, load]);

    // while mock or live agents are running, refresh every 3 s
    const running = Number(data && data.runs_running) || 0;
    useEffect(() => {
        clearInterval(timer.current);
        if (running > 0) timer.current = setInterval(load, POLL_MS);
        return () => clearInterval(timer.current);
    }, [running, load]);
    useEffect(() => () => clearTimeout(flashTimer.current), []);

    const start = async () => {
        setStarting(true);
        try { await api(`/api/cases/${encodeURIComponent(ref)}/start`, { method: 'POST' }); showToast('Case started · stage 1 is running', 'msg', 'msg'); await load(); }
        catch (e) { setErr(e.message); showToast(`Could not start the case: ${e.message}`, 'flag', 'flag'); }
        finally { setStarting(false); }
    };

    const allEvents = useMemo(() => (data && Array.isArray(data.events) ? data.events : []), [data]);
    const indexed = useMemo(() => allEvents.map((e, i) => ({ e, i, k: eventKey(e, i) })), [allEvents]);
    const lanes = useMemo(() => {
        const fromApi = data && Array.isArray(data.lanes) && data.lanes.length ? data.lanes : [];
        const seen = new Set(fromApi);
        allEvents.forEach(e => { if (e.lane && !seen.has(e.lane)) { seen.add(e.lane); fromApi.push(e.lane); } });
        return Array.from(seen);
    }, [data, allEvents]);
    const laneCounts = useMemo(() => {
        const counts = data && data.lane_counts && typeof data.lane_counts === 'object' ? { ...data.lane_counts } : {};
        lanes.forEach(l => { if (counts[l] === undefined) counts[l] = allEvents.filter(e => e.lane === l).length; });
        return counts;
    }, [data, lanes, allEvents]);
    const keys = useMemo(() => indexed.filter(x => x.e.is_key).slice().sort((a, b) => Date.parse(a.e.at) - Date.parse(b.e.at)), [indexed]);
    const gaps = useMemo(() => (data && Array.isArray(data.gaps) ? data.gaps : []), [data]);

    const events = useMemo(() => {
        const s = q.trim().toLowerCase();
        return indexed.filter(({ e }) =>
            (!lane || e.lane === lane)
            && (!keyOnly || e.is_key)
            && (!s || `${e.title} ${e.detail || ''} ${e.key_reason || ''} ${e.lane} ${e.source || ''} ${e.source_system || ''} ${e.evidence_id || ''}`.toLowerCase().includes(s)));
    }, [indexed, lane, keyOnly, q]);

    const fetchRecord = useCallback(async (e, k) => {
        if (!hasRecord(e) || ownRecord(e)) return;
        const cached = getSourceRecord(ref, e.record.table, e.record.id);
        if (cached !== undefined) { setRecords(m => (m[k] !== undefined ? m : { ...m, [k]: cached })); return; }
        setLoadingRec(true);
        try {
            const r = await api(`/api/cases/${encodeURIComponent(ref)}/sources/${encodeURIComponent(e.record.table)}/${encodeURIComponent(e.record.id)}`);
            const rec = r && r.record !== undefined ? r.record : r;
            setSourceRecord(ref, e.record.table, e.record.id, rec);
            setRecords(m => ({ ...m, [k]: rec }));
        } catch (ex) { setRecords(m => ({ ...m, [k]: { error: ex.message } })); }
        finally { setLoadingRec(false); }
    }, [ref]);

    const openEvent = (e, k) => {
        setOpenKey(k);
        if (records[k] === undefined) fetchRecord(e, k);
    };
    const closeDrawer = useCallback(() => setOpenKey(null), []);

    const selectFromTrack = k => {
        const item = indexed.find(x => x.k === k);
        if (!item) return;
        openEvent(item.e, k);
        // The row must be visible to be scrolled to: lift the filters that hide it.
        const hidden = !events.some(x => x.k === k);
        if (hidden) { setLane(null); setKeyOnly(false); setQ(''); }
        // Opening an event never moves the page: the row is only highlighted where it is.
        setTimeout(() => {
            const el = document.getElementById(domId(ref, k));
            if (el) {
                setFlash(k);
                clearTimeout(flashTimer.current);
                flashTimer.current = setTimeout(() => setFlash(null), 1600);
            }
        }, hidden ? 60 : 0);
    };

    if (!ref) return <div className="ftl"><div className="ftl-empty">This case has no record in the platform database yet, so there is no forensic timeline for it.</div></div>;
    if (err && !data) return <div className="ftl"><div className="ftl-empty">Could not load the timeline: {err}<div style={{ marginTop: 10 }}><button className="pbtn" onClick={load}>Try again</button></div></div></div>;
    if (!data) return <div className="ftl"><div className="ftl-empty">Loading timeline…</div></div>;

    const headline = data.headline && typeof data.headline === 'object' ? data.headline : null;
    const caseRef = (data.case && data.case.reference) || ref;
    const openItem = openKey ? indexed.find(x => x.k === openKey) : null;
    const pivot = headline && gaps[0] ? indexed.find(x => x.e.is_key && Date.parse(x.e.at) === Date.parse(gaps[0].to_at)) : null;
    const pivotShort = pivot ? (pivot.e.short || pivot.e.title) : gaps[0] && gaps[0].to_short;
    const pivotTime = gaps[0] && gaps[0].to_at ? fmtTime(gaps[0].to_at) : null;

    return (
        <div className="ftl">
            <div className="ftl-tiles">
                <div className="ftl-tile"><div className="l">Case</div><div className="v mono">{caseRef}</div></div>
                <div className="ftl-tile"><div className="l">Events</div><div className="v">{data.count}</div></div>
                <div className="ftl-tile"><div className="l">Key moments</div><div className="v">{data.key_count || 0}</div></div>
                <div className="ftl-tile"><div className="l">First contact → containment</div><div className="v">{headline && headline.span_label ? headline.span_label : '—'}</div></div>
                <div className="ftl-tile"><div className="l">Digital experts</div><div className={`v${data.runs_running ? ' live' : ''}`}>{data.runs_running ? `${data.runs_running} running` : 'idle'}</div></div>
            </div>
            {headline && (headline.main || headline.rest) && (
                <div className="ftl-headline"><b>{headline.main}</b>{headline.rest ? <span className="muted"> {headline.rest}</span> : null}</div>
            )}
            {headline && keys.length > 0 && (
                <>
                    <KeyTrack keys={keys} gaps={gaps} selectedKey={openKey} onSelect={selectFromTrack} />
                    {pivotTime && pivotShort && (
                        <div className="ftl-pivot muted">The {pivotTime} {pivotShort} is the pivotal event for liability. Highlighted rows below are the events the digital experts relied on.</div>
                    )}
                </>
            )}

            {/* filter row */}
            <div className="ftl-top">
                <div className="ftl-lanes">
                    <button className={`ftl-lane${lane === null ? ' on' : ''}`} onClick={() => setLane(null)}>All <span className="n">{data.count ?? allEvents.length}</span></button>
                    {lanes.map(l => (
                        <button key={l} className={`ftl-lane${lane === l ? ' on' : ''}`} onClick={() => setLane(lane === l ? null : l)}>
                            <span className={`ftl-ldot ${LANE_CLS[l] || 'grey'}`} />{l} <span className="n">{laneCounts[l] ?? 0}</span>
                        </button>
                    ))}
                </div>
                <div className="ftl-tools">
                    <label className="ftl-check"><input type="checkbox" checked={keyOnly} onChange={e => setKeyOnly(e.target.checked)} /> Key events only</label>
                    <input className="ftl-search" placeholder="Search events…" value={q} onChange={e => setQ(e.target.value)} />
                    <span className={`ftl-live${running > 0 ? ' on' : ''}`} title={running > 0 ? `${running} digital expert run${running === 1 ? '' : 's'} in progress` : 'No digital expert running'}><span className="dot" />{running > 0 ? 'Live' : 'Idle'}</span>
                    <button className="ftl-tool" title="Download the visible events as CSV" disabled={!events.length} onClick={() => exportCsv(caseRef, events.map(x => x.e))}><Icon name="download" size={12} /> Export</button>
                </div>
            </div>

            {data.allowed && data.allowed.start && (
                <div className="ftl-start">
                    <div><b>Stage 1 has not run.</b> Start the case to run Case Intake and Recognition Check; their findings and key events will appear here.{data.allowed.case_runs_left != null && <span className="muted"> {data.allowed.case_runs_left} of {data.allowed.case_run_limit} case runs left.</span>}</div>
                    <button className="pbtn pri" disabled={starting} onClick={start}>{starting ? 'Starting…' : 'Start case · run stage 1'}</button>
                </div>
            )}
            {data.allowed && !data.allowed.start && data.allowed.not_started && (
                <div className="ftl-start blocked">
                    <div><b>Stage 1 has not run.</b> {data.allowed.start_blocked_by === 'case_run_limit'
                        ? <>You have used all {data.allowed.case_run_limit} of your case runs, so this case cannot be started by you. Ask your client admin to raise the limit (Admin console, Users &amp; access).</>
                        : <>Your access is read-only on this bank, so you cannot start a case.</>} The events below are the bank&apos;s own records; digital expert findings and key moments appear once the case runs.</div>
                </div>
            )}
            {err && <div className="ftl-inline-err">Last refresh failed: {err}</div>}

            {allEvents.length === 0 && <div className="ftl-empty">No events loaded for this case yet.</div>}
            {allEvents.length > 0 && events.length === 0 && <div className="ftl-empty">No events match the current filters.</div>}

            {/* event rows */}
            <div className="ftl-list">
                {events.map(({ e, k }) => {
                    const live = e.status === 'running' || e.status === 'queued';
                    const amount = fmtAmount(e.amount, e.currency);
                    return (
                        <div key={k} id={domId(ref, k)} className={`ftl-ev${e.is_key ? ' key' : ''}${live ? ' running' : ''}${openKey === k ? ' open' : ''}${flash === k ? ' flash' : ''}`}
                            onClick={() => openEvent(e, k)} role="button" tabIndex={0} onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openEvent(e, k); } }}>
                            <div className="tm">{fmtDayTime(e.at)}</div>
                            <span className={`ftl-chip ${LANE_CLS[e.lane] || 'grey'}`}>{e.lane}</span>
                            <div className="bd">
                                <div className="h">{e.title}{live && <span className="ftl-live-tag">{e.status}</span>}{e.quarantined && <span className="ftl-chip red small">quarantined</span>}</div>
                                {(e.detail || amount) && <div className="d">{e.detail}{amount ? <span className="amt">{amount}</span> : null}</div>}
                            </div>
                            <div className="ev-id">{e.supplementary && <span className="ftl-evid sup" title="Supplementary log: generated from the bundle facts for the demo">mock log</span>}{e.evidence_id ? <span className="ftl-evid" title="Evidence id">{e.evidence_id}</span> : hasRecord(e) ? <span className="ftl-evid muted" title={`${e.record.table}/${e.record.id}`}>{String(e.record.id).slice(0, 12)}</span> : null}</div>
                        </div>
                    );
                })}
            </div>

            {openItem && <EventDrawer ev={openItem.e} record={records[openItem.k]} loading={loadingRec} onClose={closeDrawer} />}
        </div>
    );
}
