/* F3 Obligations centre (/fraud/obligations): every obligation and document
   across the bank's cases, grouped by urgency. Reads GET /api/obligations.
   Clicking a row opens that case's workspace on the Obligations tab. Rendered
   as a suite page section like LivePage; it loads each time it becomes active
   (no polling), and the last answer is kept so the page paints at once. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { AudienceChip, Countdown, DocStatusChip, OwedChip, roleLabel, signerRoleFor } from '../../components/workspace/DocumentDrawer.jsx';
import { api } from '../../auth/api.js';
import { useSession } from '../../auth/SessionProvider.jsx';
import '../../styles/obligations.css';

const GROUPS = [
    { id: 'overdue', label: 'Overdue', cls: 'bad' },
    { id: 'due_today', label: 'Due today', cls: 'warn' },
    { id: 'due_week', label: 'Due this week', cls: '' },
    { id: 'awaiting_review', label: 'Awaiting review', cls: '' },
    { id: 'awaiting_signature', label: 'Awaiting signature', cls: '' },
    { id: 'approved_not_sent', label: 'Approved, not sent', cls: '' },
    { id: 'sent', label: 'Sent', cls: 'ok' },
    { id: 'not_owed', label: 'Not owed', cls: 'dim' },
];
let lastAnswer = null; // module-level so the page paints at once on return

function rowKey(r, i) { return `${r.kind || 'row'}-${r.id ?? r.document_ref ?? r.code ?? i}`; }

export default function ObligationsCentre({ active, onOpenCase }) {
    const { membership } = useSession();
    const myRole = signerRoleFor(membership && membership.role);
    const [data, setData] = useState(lastAnswer);
    const [err, setErr] = useState(null);
    const [loading, setLoading] = useState(false);
    const [instrument, setInstrument] = useState('');
    const [audience, setAudience] = useState('');
    const [mine, setMine] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        try { const fresh = await api('/api/obligations'); lastAnswer = fresh; setData(fresh); setErr(null); }
        catch (e) { setErr(e.message); }
        finally { setLoading(false); }
    }, []);
    useEffect(() => { if (active) load(); }, [active, load]);

    const groups = useMemo(() => (data && data.groups && typeof data.groups === 'object' ? data.groups : {}), [data]);
    const allRows = useMemo(() => GROUPS.flatMap(g => (Array.isArray(groups[g.id]) ? groups[g.id] : [])), [groups]);
    const instruments = useMemo(() => Array.from(new Set(allRows.map(r => r.instrument_code || r.code).filter(Boolean))).sort(), [allRows]);
    const audiences = useMemo(() => Array.from(new Set(allRows.map(r => r.audience).filter(Boolean))).sort(), [allRows]);
    const keep = r => (!instrument || (r.instrument_code || r.code) === instrument) && (!audience || r.audience === audience) && (!mine || (myRole && r.signer_role === myRole));
    const kpis = data && data.kpis && typeof data.kpis === 'object' ? data.kpis : null;
    const n = v => (v === null || v === undefined ? '—' : v);
    const open = r => { if (r.case_reference && onOpenCase) onOpenCase(r.case_reference, 'obligations'); };

    return (
        <section className={`page${active ? ' active' : ''}`} id="page-obligations">
            <div className="page-head">
                <div><div className="page-title">Obligations</div><div className="page-sub">Statutory and contractual duties across your cases: what is due, who signs, what went out.</div></div>
                <button className="pbtn" disabled={loading} onClick={load}><Icon name="refresh" size={13} /> {loading ? 'Refreshing…' : 'Refresh'}</button>
            </div>
            <div className="ob ob-page">
                {kpis && (
                    <div className="ob-tiles five">
                        <div className={`ob-tile${Number(kpis.overdue) > 0 ? ' bad' : ''}`}><div className="l">Overdue</div><div className="v">{n(kpis.overdue)}</div></div>
                        <div className={`ob-tile${Number(kpis.due_today) > 0 ? ' warn' : ''}`}><div className="l">Due today</div><div className="v">{n(kpis.due_today)}</div></div>
                        <div className="ob-tile"><div className="l">Awaiting review</div><div className="v">{n(kpis.awaiting_review)}</div></div>
                        <div className="ob-tile meta"><div className="l">Awaiting signature</div><div className="v">{n(kpis.awaiting_signature)}</div></div>
                        <div className="ob-tile ok"><div className="l">Sent this week</div><div className="v">{n(kpis.sent_week)}</div></div>
                    </div>
                )}
                {err && !data && <div className="ob-empty">Could not load the obligations: {err}<div style={{ marginTop: 10 }}><button className="pbtn" onClick={load}>Try again</button></div></div>}
                {err && data && <div className="ob-inline-err">Last refresh failed: {err}</div>}
                {!data && !err && <div className="ob-empty">Loading obligations…</div>}

                {data && (
                    <>
                        <div className="ob-filters">
                            <label>Instrument<select className="mt-input" value={instrument} onChange={e => setInstrument(e.target.value)}><option value="">All</option>{instruments.map(c => <option key={c} value={c}>{c}</option>)}</select></label>
                            <label>Audience<select className="mt-input" value={audience} onChange={e => setAudience(e.target.value)}><option value="">All</option>{audiences.map(a => <option key={a} value={a}>{a}</option>)}</select></label>
                            <label className="ob-toggle" title={myRole ? `Documents signed by ${roleLabel(myRole)}` : 'Your role has no signing mapping'}><input type="checkbox" checked={mine} disabled={!myRole} onChange={e => setMine(e.target.checked)} /> Mine to sign{myRole ? <span className="ob-muted"> · {roleLabel(myRole)}</span> : null}</label>
                            {(instrument || audience || mine) && <button className="mt-link" onClick={() => { setInstrument(''); setAudience(''); setMine(false); }}>Clear</button>}
                        </div>

                        {GROUPS.map(g => {
                            const rows = (Array.isArray(groups[g.id]) ? groups[g.id] : []).filter(keep);
                            const total = Array.isArray(groups[g.id]) ? groups[g.id].length : 0;
                            return (
                                <section key={g.id} className={`ob-group ${g.cls}`}>
                                    <div className="ob-section-h"><span className="ob-group-dot" />{g.label} <span className="ob-group-n mono">{rows.length}{rows.length !== total ? ` of ${total}` : ''}</span></div>
                                    {!rows.length && <div className="ob-empty-small">{total ? 'Nothing matches the filters.' : 'Nothing here.'}</div>}
                                    {rows.length > 0 && (
                                        <div className="ob-tablewrap">
                                            <table className="ob-table">
                                                <thead><tr><th>Case</th><th>Customer</th><th>Document / instrument</th><th>Audience</th><th>Signer</th><th>Countdown</th><th>Status</th><th></th></tr></thead>
                                                <tbody>
                                                    {rows.map((r, i) => (
                                                        <tr key={rowKey(r, i)} className="rowlink" onClick={() => open(r)}>
                                                            <td className="mono">{r.case_reference || '—'}</td>
                                                            <td>{r.customer_name || '—'}</td>
                                                            <td>
                                                                <div className="ob-td-title">{r.kind === 'obligation' ? (r.name || r.code) : (r.title || r.template_name || r.name || '—')}</div>
                                                                <div className="ob-muted mono">{[r.kind === 'obligation' ? 'instrument' : 'document', r.instrument_code || (r.kind === 'obligation' ? r.code : null), r.template_id].filter(Boolean).join(' · ')}</div>
                                                            </td>
                                                            <td><AudienceChip audience={r.audience} /></td>
                                                            <td>{r.signer_role ? <span className={myRole && r.signer_role === myRole ? 'ob-mine' : ''}>{roleLabel(r.signer_role)}</span> : <span className="ob-muted">—</span>}</td>
                                                            <td>{g.id === 'sent' || r.status === 'sent' ? <span className="ob-muted">{r.sent_at ? 'sent' : '—'}</span> : <Countdown deadline={r.countdown || r.deadline} deadlineAt={r.deadline_at} />}</td>
                                                            <td>{r.kind === 'obligation' ? <OwedChip owed={r.owed} status={r.status} /> : <DocStatusChip status={r.status} />}</td>
                                                            <td className="ob-td-open"><button type="button" className="ob-openbtn" onClick={ev => { ev.stopPropagation(); open(r); }}>Open case ›</button></td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                </section>
                            );
                        })}
                    </>
                )}
            </div>
        </section>
    );
}
