/* Customer thread: every message to and from the customer on this case, by email.
   Reads GET /api/cases/{ref}/messages (drafts appear as the case reaches milestones);
   edits, sends and writes new messages through the same route. Refreshes every 10 s
   while open, so a customer's email reply shows up on its own. */
import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { api } from '../auth/api.js';
import { getCached, setCached } from '../lib/caseCache.js';
import { showToast } from '../store/toastStore.js';

const when = v => (v ? new Date(v).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const TRIGGER = { acknowledgement: 'Report received', investigating: 'Investigating', recognised: 'Outcome', 'provisional-credit': 'Provisional credit', manual: 'Written by hand', reply: 'Customer reply' };

function Delivery({ m }) {
    if (m.status === 'failed') return <div className="msg-status bad">Not delivered: {m.delivery_error || 'the mail server refused it'}. Edit or send again.</div>;
    if (m.delivery_mode === 'recorded') return <div className="msg-status warn">Recorded, not emailed (email is not set up) · {when(m.sent_at)}</div>;
    if (m.delivery_mode === 'historical record') return <div className="msg-status">Sent {when(m.sent_at)} (historical record)</div>;
    return <div className="msg-status">Emailed {when(m.sent_at)} to <span className="mono">{m.to}</span>{m.sent_by_name ? ` · by ${m.sent_by_name}` : ''}</div>;
}

function Outgoing({ m, busy, onSave, onSend }) {
    const [text, setText] = useState(m.body);
    useEffect(() => { setText(m.body); }, [m.id, m.body]);
    const editable = m.status === 'draft' || m.status === 'failed';
    const blocked = m.checks && m.checks.tipping_off && m.checks.tipping_off.ok === false;
    return (
        <div className={`msg-group${editable ? ' msg-draft' : ''}`}>
            <div className="msg-meta-top"><span className="mchan"><Icon name="msg" size={11} /> Email</span> · {TRIGGER[m.trigger] || m.trigger}{editable && <> · <span className="draft-badge">{m.status === 'failed' ? 'Not delivered' : 'Draft, not sent'}</span></>}</div>
            {m.subject && <div className="msg-subject">{m.subject}</div>}
            {editable ? <textarea className="msg-draft-edit" rows={8} value={text} onChange={e => setText(e.target.value)} /> : <div className="msg-bubble">{m.body}</div>}
            {blocked && <div className="msg-status bad">Blocked by the tipping-off check: {m.checks.tipping_off.matches.map(x => x.phrase).join(', ')}. Remove it and send again.</div>}
            {editable ? (
                <div className="msg-draft-actions">
                    <span className="msg-draft-hint">Nothing reaches the customer until you send it.</span>
                    {text !== m.body && <button className="btn ghost pill-btn" disabled={busy} onClick={() => onSave(m, text)}>Save</button>}
                    <button className="btn primary pill-btn" disabled={busy || !text.trim()} onClick={() => onSend(m, text)}><Icon name="send" size={12} /> {busy ? 'Sending…' : 'Send email'}</button>
                </div>
            ) : <Delivery m={m} />}
        </div>
    );
}

function Incoming({ m }) {
    return (
        <div className="msg-group msg-in">
            <div className="msg-meta-top"><span className="mchan"><Icon name="msg" size={11} /> Email from {m.from_name || m.from}</span> · {when(m.received_at)}{!m.read && <> · <span className="draft-badge">New</span></>}</div>
            <div className="msg-bubble in">{m.body}</div>
        </div>
    );
}

export default function ThreadDrawer({ open, caseId, onClose }) {
    const [data, setData] = useState(() => (caseId ? getCached(caseId, 'messages') : null) || null);
    const [busy, setBusy] = useState(null);           // id of the message being saved or sent ('compose' for a new one)
    const [compose, setCompose] = useState('');
    const bodyRef = useRef(null);

    const load = useCallback(async () => {
        if (!caseId) return;
        try { const d = await api(`/api/cases/${encodeURIComponent(caseId)}/messages`); setCached(caseId, 'messages', d); setData(d); }
        catch (e) { setData(x => x || { messages: [], error: e.message }); }
    }, [caseId]);
    useEffect(() => { setData((caseId && getCached(caseId, 'messages')) || null); }, [caseId]);
    useEffect(() => {
        if (!open || !caseId) return undefined;
        load();
        api(`/api/cases/${encodeURIComponent(caseId)}/messages/read`, { method: 'POST' }).catch(() => {});
        const t = setInterval(load, 10000);
        return () => clearInterval(t);
    }, [open, caseId, load]);
    const n = data?.messages?.length || 0;
    useEffect(() => { if (open && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight; }, [open, n, caseId]);

    const act = async (key, fn, ok) => { setBusy(key); try { await fn(); if (ok) showToast(ok, 'msg', 'msg'); await load(); } catch (e) { showToast(e.message, 'flag', 'flag'); await load(); } finally { setBusy(null); } };
    const ref = encodeURIComponent(caseId || '');
    const save = (m, text) => act(m.id, () => api(`/api/cases/${ref}/messages/${m.id}`, { method: 'PUT', body: { body: text } }), 'Draft saved');
    const send = (m, text) => act(m.id, async () => {
        if (text !== m.body) await api(`/api/cases/${ref}/messages/${m.id}`, { method: 'PUT', body: { body: text } });
        const r = await api(`/api/cases/${ref}/messages/${m.id}/send`, { method: 'POST' });
        if (r.status === 'failed') throw new Error(`Not delivered: ${r.delivery_error || 'the mail server refused it'}`);
    }, 'Email sent to the customer');
    const write = () => act('compose', async () => { await api(`/api/cases/${ref}/messages`, { method: 'POST', body: { body: compose } }); setCompose(''); }, 'Draft added: review it, then send');

    return (
        <aside className={`thread-drawer${open ? ' open' : ''}`} id="threadDrawer">
            <div className="thread-head">
                <div className="thread-head-ico" id="threadHeadIco"><Icon name="msg" size={18} /></div>
                <div className="thread-head-txt">
                    <div className="th1" id="threadCustomerName">{data?.customer?.name ? `${data.customer.name} · customer thread` : 'Customer thread'}</div>
                    <div className="th2" id="threadCaseRef">{caseId || '—'}{data?.customer?.email ? ` · ${data.customer.email}` : ''}</div>
                </div>
                <button className="thread-close" id="closeThreadBtn" onClick={onClose}>✕</button>
            </div>
            {data?.route && <div className="thread-route">{data.route}</div>}
            <div className="thread-body" id="threadBody" ref={bodyRef}>
                {!data ? <div className="thread-empty">Loading…</div>
                    : n === 0 ? <div className="thread-empty">No messages yet. The first draft appears when Case Intake has run; a person reviews and sends every message.</div>
                        : data.messages.map(m => (m.direction === 'in' ? <Incoming key={m.id} m={m} /> : <Outgoing key={m.id} m={m} busy={busy === m.id} onSave={save} onSend={send} />))}
            </div>
            <div className="thread-foot">
                <textarea className="msg-draft-edit" rows={3} placeholder="Write to the customer…" value={compose} onChange={e => setCompose(e.target.value)} />
                <div className="msg-draft-actions"><span className="msg-draft-hint">Saved as a draft first. The customer&apos;s email replies appear here.</span>
                    <button className="btn primary pill-btn" disabled={busy === 'compose' || !compose.trim()} onClick={write}>Add draft</button></div>
            </div>
        </aside>
    );
}
