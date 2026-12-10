/* F4 Intelligence (/fraud/intel): syndicates, not single cases.

   One call (GET /api/intel/syndicates) brings the whole page: parties that keep
   appearing together are grouped into syndicates, each with its cases, the record
   that links every case, the briefing and the next actions. Selecting a card is
   client-side, so it is instant. Human actions go to the existing intel endpoints
   (tag / assign / status / refer / remove link). The Vigil assistant (bottom-right,
   on every page) is the only chat; this page has no copilot window of its own.
   ?party=type:key (from a case flag or the command centre) selects the syndicate
   that contains that party. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Icon from '../../components/Icon.jsx';
import SideDrawer, { FactsTable } from '../../components/workspace/SideDrawer.jsx';
import { api } from '../../auth/api.js';
import { useSession } from '../../auth/SessionProvider.jsx';
import { showToast } from '../../store/toastStore.js';
import { fmtMoney } from '../../lib/fmt.js';
import '../../styles/intel.css';

const STATUS = ['open', 'watching', 'referred', 'closed'];
const day = v => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '—');
let cached = null;

export default function IntelligencePage({ active, onOpenCase }) {
    const { membership, user } = useSession();
    const senior = !!membership && ['senior_case_handler', 'client_admin'].includes(membership.role);
    // F14: a case handler opens only their own cases; for others, Intelligence says who handles them
    const mayOpen = c => !(membership && membership.role === 'case_handler' && c.handler_id && c.handler_id !== user?.id);
    const loc = useLocation();
    const nav = useNavigate();
    const [data, setData] = useState(cached);
    const [err, setErr] = useState(null);
    const [loading, setLoading] = useState(false);
    const [selId, setSelId] = useState(null);
    const [record, setRecord] = useState(null);
    const [how, setHow] = useState(false);

    const load = useCallback(async (quiet = false) => {
        if (!quiet) setLoading(true);
        try { const d = await api('/api/intel/syndicates'); cached = d; setData(d); setErr(null); }
        catch (e) { if (!quiet) setErr(e.message); }
        finally { if (!quiet) setLoading(false); }
    }, []);
    useEffect(() => { if (active) load(); }, [active, load]);
    // Intelligence follows the cases: a new finding joins and a rerun leaves without a click (every 20 s while the page is open and visible)
    useEffect(() => {
        if (!active) return undefined;
        const tick = () => { if (document.visibilityState === 'visible') load(true); };
        const id = setInterval(tick, 20000);
        document.addEventListener('visibilitychange', tick);
        return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
    }, [active, load]);

    const syns = useMemo(() => data?.syndicates || [], [data]);
    // ?party=type:key -> the syndicate holding that party; otherwise the first one
    useEffect(() => {
        if (!syns.length) return;
        const q = new URLSearchParams(loc.search).get('party');
        const hit = q ? syns.find(s => s.parties.some(p => `${p.party_type}:${p.party_key}` === q)) : null;
        if (hit) setSelId(hit.id);
        else if (!selId || !syns.some(s => s.id === selId)) setSelId(syns[0].id);
    }, [syns, loc.search]); // eslint-disable-line react-hooks/exhaustive-deps
    const sel = useMemo(() => syns.find(s => s.id === selId) || null, [syns, selId]);

    const select = (s, scroll = true) => { setSelId(s.id); nav(`/fraud/intel?party=${encodeURIComponent(s.id)}`, { replace: true }); if (scroll) setTimeout(() => document.getElementById('it-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0); };
    const patch = updated => { // one syndicate changed on the server: merge without a full reload
        setData(d => d && { ...d, syndicates: d.syndicates.map(s => (s.id === updated.id ? updated : s)) });
    };
    const openRecord = async (caseRef, table, id) => {
        setRecord({ case_reference: caseRef, source_table: table, record_id: id, data: null });
        try { const r = await api(`/api/cases/${encodeURIComponent(caseRef)}/sources/${encodeURIComponent(table)}/${encodeURIComponent(id)}`); setRecord(x => x && { ...x, data: r && r.record !== undefined ? r.record : r }); }
        catch (e) { setRecord(x => x && { ...x, data: { error: e.message } }); }
    };
    const sig = data?.signals;
    const ccy = sig?.currency;

    return (
        <section className={`page${active ? ' active' : ''}`} id="page-intel">
            <div className="page-head">
                <div><div className="page-title">Intelligence</div><div className="page-sub">Syndicates behind the bank&apos;s fraud cases, found by the parties that keep coming back.</div></div>
                <div className="row" style={{ gap: 8 }}>
                    <span className="it-how">
                        <button className="pbtn" onClick={() => setHow(h => !h)}>How this works</button>
                        {how && <div className="pop" onMouseLeave={() => setHow(false)}>
                            <b>Three rules, no magic.</b>
                            <ol>
                                <li>Every case&apos;s records are scanned for parties: the receiving account, the merchant, an unknown device, an IP, the caller&apos;s number, a crypto wallet. Card numbers are never used.</li>
                                <li>Two cases of this bank are linked when they share a party. Parties that appear in the same cases are grouped into one syndicate.</li>
                                <li>A syndicate is ranked by cases, customers hit, money and speed. Every link shows the record it came from; a senior can remove a wrong one.</li>
                                <li>A case joins once its digital experts have a finding (fraud assessment, classification or funds trace). While a case is being run or rerun it is left out, and it comes back with the new finding.</li>
                            </ol>
                        </div>}
                    </span>
                    <button className="pbtn" disabled={loading} onClick={() => load()}><Icon name="refresh" size={13} /> {loading ? 'Refreshing…' : 'Refresh'}</button>
                </div>
            </div>
            <div className="it">
                {err && <div className="ob-inline-err" style={{ marginBottom: 10 }}>{err}</div>}
                {sig?.waiting?.total > 0 && (
                    <div className="it-waiting" role="status">
                        <Icon name="timer" size={13} />
                        <span><b>{sig.waiting.total}</b> fraud case{sig.waiting.total === 1 ? ' is' : 's are'} not in Intelligence yet{sig.waiting.running > 0 ? <> · <b>{sig.waiting.running}</b> being run now</> : null}. They join when their digital experts finish with a finding; this page updates on its own.</span>
                    </div>
                )}
                <div className="it-signals">
                    <Signal bad icon="alert" v={sig ? sig.syndicates : '…'} l={sig ? <><b>{sig.alerts}</b> over the bank&apos;s threshold</> : 'active syndicates'} title="Active syndicates" />
                    <Signal icon="trace" v={sig ? `${sig.linked_cases}` : '…'} l={sig ? <>of <b>{sig.total_cases}</b> fraud cases are linked to another</> : 'linked cases'} title="Linked cases" />
                    <Signal icon="piggy" v={sig ? fmtMoney(sig.in_play, ccy) : '…'} l={<>still disputed in <b>open</b> cases of a syndicate</>} title="Money in play" />
                    <Signal icon="timer" v={sig?.fastest ? sig.fastest.recent_30d : '…'} l={sig?.fastest ? <>new cases in 30 days · <b>{sig.fastest.name}</b></> : 'fastest growing'} title="Fastest growing" />
                </div>
                {sel && (
                    <div className={`it-netcard it-tone-${sel.tone}`}>
                        <div className="it-net-h">
                            <h2>Network</h2>
                            <SynPicker syns={syns} sel={sel} onPick={t => select(t, false)} />
                            <span className="hint">{sel.anchor.label} {sel.anchor.party_key} in the middle · click a case to open it</span>
                        </div>
                        <Graph s={sel} onOpenCase={onOpenCase} mayOpen={mayOpen} />
                        <div className="it-legend"><span><i style={{ background: 'var(--tone)' }} />shared party</span><span><i style={{ background: '#fff', border: '2px solid var(--tone)' }} />open case</span><span><i style={{ background: '#fff', border: '1px solid #D4D4D8' }} />closed case</span><span><i style={{ background: 'var(--surface-3)', border: '1px solid #D4D4D8' }} />also shared</span></div>
                    </div>
                )}
                <div className="it-section-h"><h2>Syndicates</h2><span className="hint">one card per ring · click one to show its network and details</span></div>
                {!data ? <div className="it-cards"><div className="it-skel" /><div className="it-skel" /><div className="it-skel" /></div>
                    : syns.length === 0 ? <div className="it-empty">No two cases of this bank share a party yet. Syndicates appear here as soon as they do.</div>
                        : <div className="it-cards">{syns.map(s => <SyndicateCard key={s.id} s={s} on={s.id === selId} onClick={() => select(s)} />)}</div>}
                {sel && <Detail s={sel} senior={senior} mayOpen={mayOpen} onOpenCase={onOpenCase} onOpenRecord={openRecord} onPatched={patch} patterns={data.patterns || []} />}
            </div>
            <SideDrawer open={!!record} onClose={() => setRecord(null)} label="Source record" chips={record && <><span className="it-chip">{record.source_table}</span><span className="it-chip">{record.case_reference}</span></>} title={record?.record_id} subtitle="The bank record this link comes from">
                {record && (record.data === null ? <div className="it-toast">Loading…</div> : record.data.error ? <div className="ob-inline-err">{record.data.error}</div> : (
                    <FactsTable rows={Object.entries(record.data).filter(([, v]) => v !== null && typeof v !== 'object').map(([k, v]) => ({ l: k.replace(/_/g, ' '), v: String(v), mono: /ref|id|token|arn|address/i.test(k) }))} />
                ))}
                {record && record.data && !record.data.error && Object.entries(record.data).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => <div key={k} style={{ marginTop: 10 }}><div className="ob-section-h">{k.replace(/_/g, ' ')}</div><pre style={{ fontSize: 11, whiteSpace: 'pre-wrap', background: 'var(--surface-2)', padding: 8, borderRadius: 6 }}>{JSON.stringify(v, null, 1)}</pre></div>)}
            </SideDrawer>
        </section>
    );
}

function Signal({ icon, v, l, title, bad }) {
    return <div className={`it-signal${bad ? ' bad' : ''}`} title={title}><div className="ico"><Icon name={icon} size={18} /></div><div style={{ minWidth: 0 }}><div className="v">{v}</div><div className="l">{l}</div></div></div>;
}

/* ---------------------------------------------------------------- card */
function Spark({ s }) {
    const now = Date.now(), span = 60 * 86400000, from = now - span;
    const dots = s.cases.filter(c => c.opened_at).map(c => ({ x: Math.max(0, Math.min(100, ((new Date(c.opened_at).getTime() - from) / span) * 100)), open: c.open, ref: c.reference }));
    return (
        <div className="it-spark" title="When the cases were reported, last 60 days">
            <div className="axis" />
            {dots.map((d, i) => <span key={i} className={`dot${d.open ? ' open' : ''}`} style={{ left: `${d.x}%` }} title={d.ref} />)}
            <span className="lab">60 days ago</span><span className="lab r">today</span>
        </div>
    );
}

function SyndicateCard({ s, on, onClick }) {
    const story = s.briefing.narrative.split('. ').slice(1, 2).join('. ');
    return (
        <button className={`it-card it-tone-${s.tone}${on ? ' on' : ''}`} onClick={onClick}>
            <div className="top" />
            <div className="body">
                <div className="name"><b>{s.name}</b>{s.alert && <span className="alert">Over threshold</span>}<span className="status">{s.cluster.status}</span></div>
                <div className="anchor"><span className={`it-type ${s.anchor.party_type}`}>{s.anchor.label}</span><span className="mono">{s.anchor.party_key}</span></div>
                <div className="story">{story || s.briefing.narrative.slice(0, 140)}</div>
                <div className="nums">
                    <div><div className="v">{s.n_cases}</div><div className="l">cases</div></div>
                    <div><div className="v">{s.victims}</div><div className="l">customers</div></div>
                    <div><div className="v">{fmtMoney(s.value, s.currency)}</div><div className="l">disputed</div></div>
                    <div className="open"><div className="v">{s.n_open}</div><div className="l">open · {fmtMoney(s.in_play, s.currency)}</div></div>
                </div>
                <Spark s={s} />
                <div className="chips">{s.parties.slice(0, 5).map(p => <span key={p.party_type + p.party_key} className={`it-pchip${p.anchor ? ' anchor' : ''}`} title={`${p.label} ${p.display} in ${p.cases} cases`}><span className={`it-type ${p.party_type}`}>{p.label.split(' ')[0]}</span><span className="k">{['account', 'wallet'].includes(p.party_type) ? p.party_key : p.display}</span><span className="n">{p.cases}</span></span>)}{s.parties.length > 5 && <span className="it-pchip">+{s.parties.length - 5}</span>}</div>
                <div className="foot"><span>{s.cluster.assigned_to_name ? `Owner: ${s.cluster.assigned_to_name}` : 'No owner yet'}{s.cluster.tag ? ` · ${s.cluster.tag}` : ''}</span><span className="go">Open →</span></div>
            </div>
        </button>
    );
}

/* ---------------------------------------------------------------- detail */
function Detail({ s, senior, mayOpen = () => true, onOpenCase, onOpenRecord, onPatched, patterns }) {
    const a = s.anchor;
    const [assignees, setAssignees] = useState(null);
    const [removing, setRemoving] = useState(null);
    const [reason, setReason] = useState('');
    const [tag, setTag] = useState(s.cluster.tag || '');
    useEffect(() => { setTag(s.cluster.tag || ''); setRemoving(null); setReason(''); }, [s.id]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (senior && !assignees) api('/api/intel/assignees').then(d => setAssignees(d.users)).catch(() => setAssignees([])); }, [senior, assignees]);
    const refresh = async () => { try { const d = await api('/api/intel/syndicates'); cached = d; const u = d.syndicates.find(x => x.id === s.id); if (u) onPatched(u); } catch { /* keep what we have */ } };
    const post = async body => {
        try {
            await api(`/api/intel/clusters/${encodeURIComponent(a.party_type)}/${encodeURIComponent(a.party_key)}`, { method: 'POST', body });
            const name = body.assigned_to === undefined ? s.cluster.assigned_to_name : body.assigned_to ? (assignees || []).find(u => u.id === body.assigned_to)?.name || null : null;
            onPatched({ ...s, cluster: { ...s.cluster, ...body, assigned_to_name: name } });
        } catch (e) { showToast(e.message, 'flag', 'flag'); }
    };
    const refer = async () => {
        if (!window.confirm(`Refer ${s.name} to Obligations? An Intelligence note is drafted on the newest open case and routed to a senior for review.`)) return;
        try { const r = await api(`/api/intel/clusters/${encodeURIComponent(a.party_type)}/${encodeURIComponent(a.party_key)}/refer`, { method: 'POST' }); showToast(`${r.document_ref} drafted on ${r.case_reference} · awaiting senior review`, 'check', 'check'); onPatched({ ...s, cluster: { ...s.cluster, status: 'referred' } }); }
        catch (e) { showToast(`Could not refer: ${e.message}`, 'flag', 'flag'); }
    };
    const removeLink = async c => {
        if (!reason.trim()) { showToast('Give a reason for removing the link', 'flag', 'flag'); return; }
        const p = c.parties[0] || a;
        try { await api('/api/intel/links/remove', { method: 'POST', body: { party_type: p.party_type, party_key: p.party_key, case_reference: c.reference, reason: reason.trim() } }); setRemoving(null); setReason(''); showToast(`${c.reference} removed from ${s.name}`, 'check', 'check'); refresh(); }
        catch (e) { showToast(e.message, 'flag', 'flag'); }
    };
    const restore = async r => {
        try { await api('/api/intel/links/restore', { method: 'POST', body: { party_type: r.party_type, party_key: r.party_key, case_reference: r.reference } }); refresh(); }
        catch (e) { showToast(e.message, 'flag', 'flag'); }
    };
    const act = x => { if (x.kind === 'refer') refer(); else if (x.kind === 'hold' && x.case_reference) onOpenCase && onOpenCase(x.case_reference); else if (x.kind === 'tag') document.querySelector('#it-detail input')?.focus(); };
    const label = x => ({ hold: 'Open the case', refer: 'Refer to Obligations', tag: 'Tag & assign' }[x.kind]);
    const maxBar = Math.max(1, ...patterns.flatMap(p => [p.last_30_days, p.previous_30_days]));
    return (
        <div className={`it-detail it-tone-${s.tone}`} id="it-detail">
            <div className="bar" />
            <div className="head">
                <div style={{ minWidth: 0 }}>
                    <h2>{s.name}</h2>
                    <div className="sub">{s.briefing.narrative}</div>
                </div>
                <div className="acts">
                    <button className="pbtn pri" onClick={refer}><Icon name="filetext" size={12} /> Refer to Obligations</button>
                    <button className="pbtn" disabled title="Needs the bank's SABRIC process · planned">Draft SABRIC share</button>
                </div>
            </div>
            <div className="it-meta">
                <div><div className="l">Tag</div><input value={tag} placeholder="e.g. CL-0419" onChange={e => setTag(e.target.value)} onBlur={() => { if (tag !== (s.cluster.tag || '')) post({ tag }); }} onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }} /></div>
                <div><div className="l">Owner</div>{senior ? <select value={s.cluster.assigned_to || ''} onChange={e => post({ assigned_to: e.target.value })}><option value="">Nobody</option>{(assignees || []).map(u => <option key={u.id} value={u.id}>{u.name} · {u.role.replace(/_/g, ' ')}</option>)}</select> : <div className="v">{s.cluster.assigned_to_name || 'Nobody'}</div>}</div>
                <div><div className="l">Status</div>{senior ? <select value={s.cluster.status} onChange={e => post({ status: e.target.value })}>{STATUS.map(x => <option key={x} value={x}>{x}</option>)}</select> : <div className="v">{s.cluster.status}</div>}</div>
            </div>
            <div className="it-cols">
                <div>
                    <div className="it-sub-h"><h3>What to do next</h3><span className="hint">in order · from the records</span></div>
                    <div className="it-next">{s.briefing.actions.map((x, i) => <div key={i} className="it-step"><span className="n">{i + 1}</span><span className="t">{x.text}</span>{label(x) && <button className="pbtn sm" onClick={() => act(x)}>{label(x)}</button>}</div>)}</div>
                </div>
                <div>
                    <div className="it-sub-h"><h3>Trend by modus</h3><span className="hint">last 30 days vs the 30 before</span></div>
                    <div className="it-trend">{patterns.map(p => (
                        <div key={p.modus}>
                            <div className="row"><span>{p.modus}</span><span className="bars"><i style={{ height: `${Math.max(2, p.previous_30_days / maxBar * 14)}px` }} title={`${p.previous_30_days} before`} /><i className="now" style={{ height: `${Math.max(2, p.last_30_days / maxBar * 14)}px` }} title={`${p.last_30_days} in the last 30 days`} /><span style={{ fontSize: 11, color: 'var(--text-3)', marginLeft: 6 }}>{p.last_30_days} vs {p.previous_30_days}</span></span><span className={`tr ${p.trend}`}>{p.trend}</span></div>
                            <div className="s">{p.suggest}</div>
                        </div>))}</div>
                </div>
            </div>
            <div className="it-sub-h" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}><h3>How we know</h3><span className="hint">one record per case links it · open it to check{senior ? ' · a senior can remove a wrong link' : ''}</span></div>
            <div className="it-ev">
                {s.cases.map(c => {
                    const p = c.parties[0];
                    return (
                        <div key={c.reference} className="row">
                            <span className={`st${c.open ? ' open' : ''}`} title={c.open ? 'open' : 'closed'} />
                            <div className="who"><b>{c.reference}</b> · {c.customer_name || '—'}<small>{fmtMoney(c.disputed_total, c.currency)} · {day(c.opened_at)} · {c.open ? `open · stage ${c.stage || 0}` : 'closed'}{c.archetype ? ` · ${c.archetype}` : ''} · handled by {c.handled_by || 'nobody yet'}</small></div>
                            <div className="how">{p ? <><span className={`it-type ${p.party_type}`}>{p.label}</span><code>{p.display}</code> in <code>{p.source_table} {p.record_id}</code>{c.parties.length > 1 && <span style={{ color: 'var(--text-3)' }}>+{c.parties.length - 1} more</span>}</> : 'linked'}</div>
                            <div className="acts">
                                {p && mayOpen(c) && <button className="it-link" onClick={() => onOpenRecord(c.reference, p.source_table, p.record_id)}>Open record</button>}
                                {mayOpen(c) ? <button className="it-link" onClick={() => onOpenCase && onOpenCase(c.reference)}>Open case</button>
                                    : <span className="it-link" style={{ cursor: 'default', opacity: .8 }} title={`Only ${c.handled_by} and senior case handlers can open this case`}>Ask {c.handled_by}</span>}
                                {senior && removing !== c.reference && <button className="it-link danger" onClick={() => setRemoving(c.reference)}>Remove link</button>}
                            </div>
                            {removing === c.reference && <div className="it-reason"><input autoFocus value={reason} placeholder="Why is this link wrong?" onChange={e => setReason(e.target.value)} /><button className="pbtn sm pri" onClick={() => removeLink(c)}>Remove</button><button className="pbtn sm" onClick={() => { setRemoving(null); setReason(''); }}>Cancel</button></div>}
                        </div>);
                })}
                {s.removed.map(r => <div key={r.reference + r.party_key} className="row removed"><span className="st" /><div className="who"><b>{r.reference}</b> · link removed by {r.removed_by_name || 'a senior'} on {day(r.removed_at)}<small>Reason: {r.reason}</small></div><div className="how"><code>{r.party_key}</code></div><div className="acts">{senior && <button className="it-link" onClick={() => restore(r)}>Restore</button>}</div></div>)}
            </div>
        </div>
    );
}

/* The network: anchor in the middle, cases in a ring, other shared parties outside. */
/* Themed picker for the network graph: one row per syndicate, its colour, cases and status. */
function SynPicker({ syns, sel, onPick }) {
    const [open, setOpen] = useState(false);
    const [hi, setHi] = useState(0);
    const ref = useRef(null);
    useEffect(() => {
        if (!open) return undefined;
        const off = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
        document.addEventListener('mousedown', off);
        return () => document.removeEventListener('mousedown', off);
    }, [open]);
    const pick = t => { onPick(t); setOpen(false); };
    const key = e => {
        if (e.key === 'Escape') { setOpen(false); return; }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) { setOpen(true); setHi(Math.max(0, syns.findIndex(x => x.id === sel.id))); return; }
            setHi(h => (h + (e.key === 'ArrowDown' ? 1 : syns.length - 1)) % syns.length);
        }
        if ((e.key === 'Enter' || e.key === ' ') && open) { e.preventDefault(); pick(syns[hi]); }
    };
    const chev = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>;
    return (
        <div className={`it-pick${open ? ' open' : ''}`} ref={ref}>
            <button type="button" className="it-pick-btn" aria-haspopup="listbox" aria-expanded={open} onClick={() => { setOpen(o => !o); setHi(Math.max(0, syns.findIndex(x => x.id === sel.id))); }} onKeyDown={key}>
                <i className={`it-pick-dot it-tone-${sel.tone}`} />
                <span className="it-pick-name">{sel.name}</span>
                <span className="it-pick-n">{sel.n_cases} cases</span>
                <span className="it-pick-chev">{chev}</span>
            </button>
            {open && (
                <div className="it-pick-list" role="listbox">
                    {syns.map((x, i) => (
                        <button type="button" key={x.id} role="option" aria-selected={x.id === sel.id} className={`it-pick-opt${x.id === sel.id ? ' on' : ''}${i === hi ? ' hi' : ''}`} onMouseEnter={() => setHi(i)} onClick={() => pick(x)}>
                            <i className={`it-pick-dot it-tone-${x.tone}`} />
                            <span className="it-pick-name">{x.name}</span>
                            <span className="it-pick-n">{x.n_cases} cases</span>
                            <span className="it-pick-tick">{x.id === sel.id ? '✓' : ''}</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

function Graph({ s, onOpenCase, mayOpen = () => true }) {
    const W = 720, H = 380, cx = W / 2, cy = H / 2, r = 125;
    const cases = s.cases;
    const pos = cases.map((k, i) => { const ang = -Math.PI / 2 + i * 2 * Math.PI / Math.max(cases.length, 1); return { ...k, x: cx + r * 1.55 * Math.cos(ang), y: cy + r * Math.sin(ang) }; });
    const shared = s.parties.filter(p => !p.anchor).slice(0, 4);
    const corners = [[112, 44], [W - 112, 44], [W - 112, H - 44], [112, H - 44]];
    return (
        <svg className="it-graph" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Network of ${s.name}`}>
            {pos.map(p => <line key={'l' + p.reference} x1={cx} y1={cy} x2={p.x} y2={p.y} stroke="var(--tone)" strokeWidth="1.6" opacity=".45" />)}
            {shared.map((sp, i) => pos.filter(p => sp.case_refs.includes(p.reference)).map(p => <line key={'s' + i + p.reference} x1={corners[i][0]} y1={corners[i][1]} x2={p.x} y2={p.y} stroke="#C4B5FD" strokeDasharray="3 3" />))}
            {shared.map((sp, i) => (
                <g key={'g' + i} transform={`translate(${corners[i][0]},${corners[i][1]})`}>
                    <rect x="-86" y="-13" width="172" height="26" rx="13" fill="var(--surface-3, #F4F4F5)" stroke="#D4D4D8" />
                    <text textAnchor="middle" y="4" fontSize="10.5" fill="var(--text-2, #52525B)">{(sp.label.split(' ')[0] + ' ' + sp.display.split(' ').slice(-1)[0]).slice(0, 24)} · {sp.cases}</text>
                </g>))}
            {pos.map(p => (
                <g key={p.reference} className="case" transform={`translate(${p.x},${p.y})`} style={mayOpen(p) ? undefined : { cursor: 'default' }} onClick={() => mayOpen(p) && onOpenCase && onOpenCase(p.reference)}><title>{`Handled by ${p.handled_by || 'nobody yet'}`}</title>
                    <rect x="-64" y="-21" width="128" height="42" rx="9" fill="#fff" stroke={p.open ? 'var(--tone)' : '#D4D4D8'} strokeWidth={p.open ? 2 : 1.2} />
                    <text textAnchor="middle" y="-4" fontSize="11" fontWeight="650" fill="var(--text, #18181B)">{(p.customer_name || p.reference).slice(0, 19)}</text>
                    <text textAnchor="middle" y="11" fontSize="10" fill="var(--text-3, #71717A)">{fmtMoney(p.disputed_total, p.currency)} · {day(p.opened_at)}</text>
                </g>))}
            <g transform={`translate(${cx},${cy})`}>
                <circle r="58" fill="var(--tone-soft)" stroke="var(--tone)" strokeWidth="2" />
                <text textAnchor="middle" y="-4" fontSize="11" fontWeight="700" fill="var(--tone-ink)">{s.anchor.party_key.length > 17 ? s.anchor.party_key.slice(-17) : s.anchor.party_key}</text>
                <text textAnchor="middle" y="11" fontSize="9.5" fill="var(--text-2, #52525B)">{s.anchor.label.toLowerCase()} · {cases.length} cases</text>
            </g>
        </svg>
    );
}
