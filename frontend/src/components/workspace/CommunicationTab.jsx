/* Communication tab: every email on the case, one thread per counterparty desk plus the customer.
   Reads GET /api/cases/{ref}/communications; refreshes every 15 s so a reply shows up on its own.
   Acting on a reply (confirm, reject) stays in the Money trail; writing to the customer stays in
   the Customer thread. This tab is the record of what was said. */
import { useCallback, useEffect, useState } from 'react';
import Icon from '../Icon.jsx';
import { api } from '../../auth/api.js';
import { getCached, setCached } from '../../lib/caseCache.js';

const when = v => (v ? new Date(v).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const ACTION = { recall: 'Recall request', hold: 'Hold request', block: 'Hold request', chargeback: 'Chargeback', letter: 'Preservation request' };
const OUTCOME = { held: ['Held', 'green'], returned: ['Returned', 'green'], 'moved-on': ['Moved on', 'amber'], declined: ['Declined', 'red'], 'no-funds': ['No funds', 'red'], unclear: ['Unclear', ''] };
const REPLY_STATE = { confirmed: ['Confirmed', 'green'], proposed: ['Waiting for a person', 'gold'], quarantined: ['Quarantined', 'red'], rejected: ['Rejected', ''] };

function Delivery({ it }) {
    const d = it.delivery || {};
    if (it.status === 'failed' || d.status === 'failed') return <span className="mz-chip red">Not delivered</span>;
    if (it.status === 'draft') return <span className="mz-chip gold">Draft</span>;
    if (d.mode === 'historical record') return <span className="mz-chip">Sent (historical record)</span>;
    if (d.mode === 'recorded' || d.status === 'recorded') return <span className="mz-chip amber">Recorded, not emailed</span>;
    if (it.channel && it.channel !== 'email') return <span className="mz-chip">Sent by {it.channel}</span>;
    return <span className="mz-chip green">Emailed</span>;
}

function Mail({ it, kind }) {
    const [open, setOpen] = useState(false);
    const out = it.dir === 'out';
    const body = it.body || '';
    const long = body.length > 420;
    const [oc, octone] = OUTCOME[it.outcome] || [];
    const [rs, rstone] = REPLY_STATE[it.status] || [];
    return (
        <div className={`mz-mail ${out ? 'out' : 'in'}`}>
            <div className="mz-mail-h">
                <span className={`mz-mail-dir ${out ? 'out' : 'in'}`}><Icon name={out ? 'send' : 'msg'} size={12} />{out ? 'Sent' : 'Received'}</span>
                <b>{out ? (kind === 'customer' ? 'To the customer' : ACTION[it.action] || 'Request') : (it.from || 'Unknown sender')}</b>
                {it.hop_id && <span className="mz-chip">Hop {it.hop_id}</span>}
                <span className="mz-mail-at">{when(it.at)}</span>
            </div>
            <div className="mz-mail-meta">
                {out ? <>{it.from ? `by ${it.from}` : ''}{it.to ? ` · to ${it.to}` : ''}{it.pack ? ' · sent with Secure everything' : ''}</> : <>{it.from_address && it.from_address !== it.from ? it.from_address : ''}{it.source && it.source !== 'email' ? ` · ${it.source === 'upload' ? 'uploaded by hand' : it.source}` : ''}</>}
            </div>
            {it.subject && <div className="mz-mail-sub">{it.subject}</div>}
            <div className={`mz-mail-body${open || !long ? '' : ' clip'}`}>{body || <span className="muted">(no text)</span>}</div>
            {long && <button className="mz-link" onClick={() => setOpen(o => !o)}>{open ? 'Show less' : 'Show the whole email'}</button>}
            <div className="mz-mail-f">
                {out ? <Delivery it={it} /> : (
                    <>
                        {kind !== 'customer' && !it.verified && <span className="mz-chip red">Unverified sender</span>}
                        {oc && <span className={`mz-chip ${octone}`}>{oc}{it.summary && /\d/.test(it.summary) ? ` · ${it.summary.replace(/^[^:]*:\s*/, '')}` : ''}</span>}
                        {rs && <span className={`mz-chip ${rstone}`}>{rs}</span>}
                        {it.confirmed_by && <span className="mz-mail-who">{it.status === 'rejected' ? 'Rejected' : 'Confirmed'} by {it.confirmed_by}{it.confirmed_at ? ` · ${when(it.confirmed_at)}` : ''}{it.note ? ` · “${it.note}”` : ''}</span>}
                    </>
                )}
            </div>
        </div>
    );
}

export default function CommunicationTab({ caseId, onOpenMoneyTrail, onOpenThread }) {
    const [data, setData] = useState(() => getCached(caseId, 'communications') || null);
    const [err, setErr] = useState(null);
    const [sel, setSel] = useState(null);
    const load = useCallback(async () => {
        try { const d = await api(`/api/cases/${encodeURIComponent(caseId)}/communications`); setCached(caseId, 'communications', d); setData(d); setErr(null); }
        catch (e) { setErr(e.message); }
    }, [caseId]);
    useEffect(() => { setData(getCached(caseId, 'communications') || null); setSel(null); load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [caseId, load]);

    const threads = data?.threads || [];
    const current = threads.find(t => t.name === sel) || threads[0] || null;
    return (
        <div className="mz-comm">
            <div className="mz-jhead"><div style={{ flex: 1, minWidth: 240 }}><div className="t">Communication</div>
                <div className="s">Every email on this case, one thread per counterparty desk and one for the customer. Replies arrive here on their own; confirm what they say in the Money trail.</div></div></div>
            {err && <div className="mz-callout red" style={{ marginTop: 10 }}>{err}</div>}
            {!data ? <div className="mz-wait" style={{ marginTop: 14 }}>Loading…</div> : threads.length === 0 ? (
                <div className="mz-callout" style={{ marginTop: 14 }}><b>No emails yet</b>Requests to counterparties are sent from the Money trail; messages to the customer from the Customer thread. Both appear here once sent.
                    <div style={{ display: 'flex', gap: 8, marginTop: 10 }}><button className="mz-btn sm" onClick={onOpenMoneyTrail}>Open the money trail</button><button className="mz-btn sm" onClick={onOpenThread}>Open the customer thread</button></div></div>
            ) : (
                <div className="mz-comm-grid">
                    <div className="mz-comm-list">
                        {threads.map(t => (
                            <button key={t.name} className={`mz-comm-t${current && current.name === t.name ? ' on' : ''}`} onClick={() => setSel(t.name)}>
                                <span className={`mz-comm-ic ${t.kind}`}><Icon name={t.kind === 'customer' ? 'user' : 'card'} size={13} /></span>
                                <span className="mz-comm-tx"><b>{t.name}</b><small>{t.kind === 'customer' ? 'Customer' : `Hop ${t.hops.join(', ')}`} · {t.sent} sent · {t.received} received</small></span>
                                {t.waiting > 0 && <span className="mz-chip gold" title="Replies waiting for a person">{t.waiting}</span>}
                            </button>
                        ))}
                    </div>
                    {current && (
                        <div className="mz-comm-thread">
                            <div className="mz-comm-th">
                                <div><b>{current.name}</b><div className="sub">{current.kind === 'customer' ? 'Customer emails' : `Counterparty desk · hop ${current.hops.join(', ')}`} · last activity {when(current.last_at)}</div></div>
                                <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                                    {current.kind === 'customer' ? <button className="mz-btn sm" onClick={onOpenThread}><Icon name="msg" size={12} />Write to the customer</button>
                                        : <button className="mz-btn sm" onClick={onOpenMoneyTrail}><Icon name="trace" size={12} />{current.waiting ? 'Confirm in the money trail' : 'Open in the money trail'}</button>}
                                </div>
                            </div>
                            {current.items.map(it => <Mail key={it.id} it={it} kind={current.kind} />)}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
