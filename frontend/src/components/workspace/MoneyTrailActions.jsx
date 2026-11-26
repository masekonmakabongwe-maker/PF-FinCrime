/* Next actions for the money trail: the ranked list of what to do next
   (send a request, chase a counterparty, file a report) and the "Secure
   everything" pack review that sends every ready draft in one go.
   Reads `actions` and `pack` from GET /api/cases/{ref}/money-trail.
   Every field is optional; the caller hides the block when `actions` is
   missing or empty. */
import { useEffect, useMemo, useState } from 'react';
import Icon from '../Icon.jsx';
import SideDrawer from './SideDrawer.jsx';
import { formatMoney } from '../../store/caseStore.js';

const SHOW = 5;
const KIND = {
    send: { label: 'Open request ›', tab: 'request' },
    chase: { label: 'Draft chase ›', tab: 'replies' },
    file: { label: 'Open ›', tab: null },
};
function num(v) { const n = Number(v); return v === null || v === undefined || v === '' || Number.isNaN(n) ? null : n; }

function ActionRow({ a, currency, winOf, onOpen }) {
    const k = KIND[a.kind] || KIND.file;
    const win = winOf ? winOf(a) : null;
    const open = num(a.amount_open), exp = num(a.expected_now);
    return (
        <li className={`mt-action${a.done ? ' done' : ''}`}>
            <span className="mt-action-rank">{a.done ? <Icon name="check" size={13} /> : a.rank !== undefined && a.rank !== null ? a.rank : '·'}</span>
            <div className="mt-action-main">
                <div className="mt-action-top">
                    <b>{a.action || 'Action'}</b>
                    {a.counterparty_name && <span className="mt-action-cp">{a.counterparty_name}</span>}
                    {win && win.text && win.text !== '—' && <span className={`mt-win mt-action-win ${win.cls || ''}`}>{win.text}</span>}
                </div>
                {(open !== null || exp !== null) && (
                    <div className="mt-action-amts mono">
                        {open !== null && <span>open {formatMoney(open, currency)}</span>}
                        {exp !== null && <span>expected now {formatMoney(exp, currency)}</span>}
                    </div>
                )}
                {a.reason && <div className="mt-action-reason muted">{a.reason}</div>}
            </div>
            {a.hopId && <button type="button" className="mt-openbtn" onClick={() => onOpen(a.hopId, k.tab)}>{k.label}</button>}
        </li>
    );
}

export function NextActions({ actions, pack, currency, winOf, onOpenHop, onSecure, canSend }) {
    const [all, setAll] = useState(false);
    const list = useMemo(() => (Array.isArray(actions) ? actions.filter(a => a && typeof a === 'object') : []), [actions]);
    const pending = useMemo(() => list.filter(a => !a.done).sort((x, y) => (num(x.rank) ?? 999) - (num(y.rank) ?? 999)), [list]);
    const done = useMemo(() => list.filter(a => a.done), [list]);
    if (!list.length) return null;
    const ready = pack && Array.isArray(pack.ready) ? pack.ready.length : 0;
    const shown = all ? pending : pending.slice(0, SHOW);
    return (
        <section className="mt-actions" aria-label="Next actions">
            <div className="mt-section-h mt-actions-h">
                Next actions <span className="muted">{pending.length} open{done.length ? ` · ${done.length} done` : ''}</span>
                {ready > 0 && onSecure && (
                    <button type="button" className="btn primary pill-btn mt-secure" disabled={!canSend} title={!canSend ? 'You may not send requests on this case' : ''} onClick={onSecure}>
                        <Icon name="send" size={12} /> Secure everything <span className="mt-secure-n">{ready}</span>
                    </button>
                )}
            </div>
            <ol className="mt-action-list">
                {shown.map((a, i) => <ActionRow key={a.hopId ? `${a.hopId}-${a.kind || i}` : i} a={a} currency={currency} winOf={winOf} onOpen={onOpenHop} />)}
                {!pending.length && <li className="mt-action-none muted">Nothing left to do; every open hop has been handled.</li>}
            </ol>
            {pending.length > SHOW && <button type="button" className="mt-link" onClick={() => setAll(v => !v)}>{all ? 'Show fewer' : `Show all ${pending.length}`}</button>}
            {done.length > 0 && (
                <details className="mt-action-done">
                    <summary><Icon name="check" size={12} /> {done.length} done</summary>
                    <ol className="mt-action-list">
                        {done.map((a, i) => <ActionRow key={a.hopId ? `${a.hopId}-${a.kind || i}` : i} a={a} currency={currency} winOf={winOf} onOpen={onOpenHop} />)}
                    </ol>
                </details>
            )}
        </section>
    );
}

/* The pack review: every ready draft, one rationale, one approval. */
export function SecurePackDrawer({ pack, currency, busy, canSend, onSend, onClose, onOpenHop }) {
    const drafts = useMemo(() => (pack && Array.isArray(pack.drafts) ? pack.drafts.filter(d => d && typeof d === 'object') : []), [pack]);
    const readyIds = useMemo(() => (pack && Array.isArray(pack.ready) ? pack.ready : []), [pack]);
    const [rationale, setRationale] = useState('');
    const [bodies, setBodies] = useState({});
    useEffect(() => { setBodies(Object.fromEntries(drafts.map((d, i) => [d.hopId || i, d.body || '']))); }, [drafts]);
    const n = readyIds.length || drafts.length;
    const ok = rationale.trim().length > 0 && n > 0 && !!canSend && !busy;
    return (
        <SideDrawer open onClose={onClose} label="Secure everything" wide
            chips={<><span className="mt-badge">{n} request{n === 1 ? '' : 's'} ready</span>{currency ? <span className="mt-badge mono">{currency}</span> : null}</>}
            title="Secure everything"
            subtitle="Review the drafts, record why you are sending them, and approve the pack. Every request goes out through the usual channel and is logged against its hop."
            footer={(
                <>
                    <span>{!canSend ? 'You may not send requests on this case.' : 'Sent on your name; replies land on each hop.'}</span>
                    <button type="button" className="btn primary pill-btn" disabled={!ok} title={!rationale.trim() ? 'A rationale is required' : ''} onClick={() => onSend(rationale.trim())}>
                        <Icon name="send" size={12} /> Approve and send {n} request{n === 1 ? '' : 's'}
                    </button>
                </>
            )}>
            {!drafts.length && <div className="mt-empty-small">No drafts came back with the pack; the {n} ready request{n === 1 ? '' : 's'} will go out with the stored draft{n === 1 ? '' : 's'}.</div>}
            <div className="mt-pack-list">
                {drafts.map((d, i) => {
                    const id = d.hopId || i;
                    return (
                        <div key={id} className="mt-pack-draft">
                            <div className="mt-pack-top">
                                <b>{d.counterparty_name || 'Counterparty'}</b>
                                <span className="mt-badge">{d.channel || 'email'}</span>
                                {d.hopId && <span className="mt-badge mono">{d.hopId}</span>}
                                {d.hopId && onOpenHop && <button type="button" className="mt-link" onClick={() => onOpenHop(d.hopId, 'request')}>open hop</button>}
                            </div>
                            <div className="mt-pack-subject">{d.subject || <span className="muted">(no subject)</span>}</div>
                            <details className="mt-pack-body">
                                <summary>Body</summary>
                                <textarea className="mt-input" rows={7} value={bodies[id] !== undefined ? bodies[id] : d.body || ''} onChange={e => setBodies(b => ({ ...b, [id]: e.target.value }))} />
                            </details>
                        </div>
                    );
                })}
            </div>
            <div className="muted mt-pack-note">Edits to individual drafts are not sent with the pack in this version: to change a draft, open the hop and send it from there.</div>
            <div className="mt-form" style={{ marginTop: 12 }}>
                <label>Rationale <span className="muted">(required; recorded with every request in this pack)</span>
                    <textarea className="mt-input" rows={3} placeholder="Why these requests go out together now" value={rationale} onChange={e => setRationale(e.target.value)} />
                </label>
            </div>
        </SideDrawer>
    );
}
