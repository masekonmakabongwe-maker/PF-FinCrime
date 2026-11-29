/* Admin console > Email: is email working, what came in, and where it goes.

   Reads  GET /api/admin/mail, GET /api/admin/counterparties
   Writes POST /api/admin/mail/test, /api/admin/mail/poll, /api/admin/mail/messages/{id}/assign|ignore,
          PUT /api/admin/counterparties/{id}
   Server settings (SMTP, IMAP, webhook) live in backend/.env; this page shows them and tests them. */
import { useCallback, useEffect, useState } from 'react';
import { Crumb, Dchip, chip } from '../../shell/Shell.jsx';
import { api } from '../../auth/api.js';

const when = v => (v ? new Date(v).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const STATUS = { ingested: ['On the case', 'green'], unmatched: ['Needs a case', 'amber'], ignored: ['Set aside', ''] };

export default function EmailPage() {
    const [d, setD] = useState(null);
    const [cps, setCps] = useState(null);
    const [err, setErr] = useState('');
    const [note, setNote] = useState('');
    const [testTo, setTestTo] = useState('');
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState(null);
    const [assign, setAssign] = useState({ case_reference: '', hop_id: '' });

    const load = useCallback(async () => {
        try { const [m, c] = await Promise.all([api('/api/admin/mail'), api('/api/admin/counterparties')]); setD(m); setCps(c.counterparties); setErr(''); }
        catch (e) { setErr(e.message); }
    }, []);
    useEffect(() => { load(); }, [load]);

    const run = async (fn, ok) => { setBusy(true); setNote(''); try { const r = await fn(); setNote(typeof ok === 'function' ? ok(r) : ok); await load(); } catch (e) { setNote(e.message); } finally { setBusy(false); } };
    const out = d?.outbound, inb = d?.inbound, st = d?.stats;
    const outOn = out?.mode === 'smtp';
    const inOn = inb && inb.modes && inb.modes[0] !== 'off';

    return (
        <div className="pf-page">
            <div className="ph"><div><Crumb root="Admin console" rootTo="/admin/home" t="Email" /><h1>Email</h1>
                <div className="sub">Recovery requests go out by email and the counterparties&apos; replies come back to the right case on their own. This page shows whether that is working.</div></div>
                <div className="acts"><button className="pbtn" onClick={load} disabled={busy}>Refresh</button></div></div>
            {err && <div className="callout red" style={{ marginBottom: 12 }}>{err}</div>}
            {note && <div className="callout" style={{ marginBottom: 12 }}>{note}</div>}

            <div className="grid g2" style={{ marginBottom: 14 }}>
                <div className="card"><div className="hd"><h3>Sending requests</h3><Dchip t={!d ? '…' : outOn ? 'Working' : 'Not set up'} c={outOn ? 'green' : 'amber'} /></div>
                    <div className="bd">{!d ? '…' : outOn ? (
                        <dl className="kv"><dt>Mail server</dt><dd>{out.host}:{out.port} ({out.security})</dd><dt>Sent from</dt><dd>{out.from}</dd><dt>Replies go to</dt><dd>{out.reply_to}</dd>
                            {out.sandbox_to && <><dt>Safety net</dt><dd>Every email goes to <b>{out.sandbox_to}</b> instead of the counterparty</dd></>}
                            <dt>Last 30 days</dt><dd>{st.delivered} emailed · {st.failed} failed{st.recorded ? ` · ${st.recorded} recorded only` : ''}</dd></dl>
                    ) : <div className="muted sm">Requests are recorded on the case but not emailed. Set SMTP_HOST, SMTP_USER, SMTP_PASSWORD and SMTP_FROM in backend/.env (any provider: Resend, Postmark, Amazon SES, Gmail, Outlook) and restart the server.</div>}
                        {d?.can_edit && <div className="row" style={{ gap: 6, marginTop: 12 }}>
                            <input className="mt-input" style={{ flex: 1, margin: 0 }} placeholder="your email address" value={testTo} onChange={e => setTestTo(e.target.value)} />
                            <button className="pbtn pri" disabled={busy || !testTo.trim()} onClick={() => run(() => api('/api/admin/mail/test', { method: 'POST', body: { to: testTo.trim() } }),
                                r => (r.delivered ? `Test email sent to ${r.to}. Reply to it to test the way back.` : r.mode === 'recorded' ? 'Email is not set up, so nothing was sent.' : `The mail server refused it: ${r.error}`))}>Send a test email</button>
                        </div>}
                    </div></div>
                <div className="card"><div className="hd"><h3>Receiving replies</h3><Dchip t={!d ? '…' : inOn ? (inb.last_error ? 'Error' : 'Working') : 'Not set up'} c={inOn && !inb?.last_error ? 'green' : inb?.last_error ? 'red' : 'amber'} /></div>
                    <div className="bd">{!d ? '…' : inOn ? (
                        <dl className="kv">
                            {inb.imap && <><dt>Mailbox</dt><dd>{inb.imap.user} on {inb.imap.host}, folder {inb.imap.folder}, checked every {inb.imap.poll_seconds} s</dd><dt>Last check</dt><dd>{when(inb.last_poll_at)}{inb.last_poll_result && !inb.last_error ? ` · ${inb.last_poll_result.received || 0} new` : ''}</dd></>}
                            {inb.webhook && <><dt>Provider webhook</dt><dd><span className="mono">POST {inb.webhook.path}</span>{inb.webhook.secret_set ? ' (token set)' : ' · INBOUND_WEBHOOK_SECRET is missing'}</dd></>}
                            {inb.last_error && <><dt>Error</dt><dd style={{ color: 'var(--red)' }}>{inb.last_error}</dd></>}
                            <dt>Received</dt><dd>{st.ingested} on cases · {st.unmatched} waiting for a case</dd></dl>
                    ) : <div className="muted sm">Replies are not read from a mailbox: they can only be uploaded on the case by hand. Set INBOX_MODE=imap with the mailbox login (or webhook, for providers that forward received mail) in backend/.env.</div>}
                        {inb?.imap && <button className="pbtn" style={{ marginTop: 12 }} disabled={busy} onClick={() => run(() => api('/api/admin/mail/poll', { method: 'POST' }), r => (r.error ? `Could not read the mailbox: ${r.error}` : `Checked the mailbox: ${r.received || 0} new, ${r.ingested || 0} attached to cases, ${r.unmatched || 0} need a case.`))}>Check the mailbox now</button>}
                    </div></div>
            </div>

            <div className="card" style={{ marginBottom: 14 }}><div className="hd"><h3>Received email</h3><div className="r"><span className="muted xs">Each reply is matched to its request by the reply header, the [case/hop] tag in the subject, or the case reference. A person still confirms what it says on the case.</span></div></div>
                {!d ? <div className="empty">Loading…</div> : !d.messages.length ? <div className="empty">No email received yet.</div> : (
                    <table className="tbl"><thead><tr><th>Received</th><th>From</th><th>Subject</th><th>Where it went</th><th>Status</th></tr></thead><tbody>
                        {d.messages.map(m => (
                            <tr key={m.id} className={`click${open === m.id ? ' sel' : ''}`} onClick={() => { setOpen(open === m.id ? null : m.id); setAssign({ case_reference: '', hop_id: '' }); }}>
                                <td className="nowrap">{when(m.received_at)}<div className="muted xs">{m.source}</div></td>
                                <td>{m.sender_name || m.sender}<div className="muted xs mono">{m.sender}</div></td>
                                <td style={{ maxWidth: 380 }}>{m.subject}{open === m.id && <pre style={{ whiteSpace: 'pre-wrap', fontSize: 11.5, background: 'var(--surface-2)', padding: 8, borderRadius: 6, marginTop: 6 }}>{m.body}</pre>}</td>
                                <td>{m.case_reference ? <><span className="mono">{m.case_reference}</span> · {m.hop_id}{m.update_status ? <div className="muted xs">reply {m.update_status}</div> : null}</> : <span className="muted xs">{m.reason}</span>}</td>
                                <td>{chip(STATUS[m.status]?.[0] || m.status, STATUS[m.status]?.[1] || '')}
                                    {open === m.id && m.status === 'unmatched' && d.can_edit && (
                                        <div onClick={e => e.stopPropagation()} style={{ marginTop: 8, display: 'grid', gap: 6, minWidth: 220 }}>
                                            <input className="mt-input" style={{ margin: 0 }} placeholder="Case, e.g. CASE-PQR-51890" value={assign.case_reference} onChange={e => setAssign(a => ({ ...a, case_reference: e.target.value }))} />
                                            <input className="mt-input" style={{ margin: 0 }} placeholder="Hop, e.g. H-A" value={assign.hop_id} onChange={e => setAssign(a => ({ ...a, hop_id: e.target.value }))} />
                                            <div className="row" style={{ gap: 6 }}>
                                                <button className="pbtn sm pri" disabled={busy || !assign.case_reference || !assign.hop_id} onClick={() => run(() => api(`/api/admin/mail/messages/${m.id}/assign`, { method: 'POST', body: assign }), r => `Attached to ${r.case_reference} · ${r.hop_id}. Confirm it on the case.`)}>Attach to case</button>
                                                <button className="pbtn sm" disabled={busy} onClick={() => run(() => api(`/api/admin/mail/messages/${m.id}/ignore`, { method: 'POST', body: { reason: 'Not a counterparty reply' } }), 'Set aside.')}>Not a reply</button>
                                            </div>
                                        </div>)}
                                </td>
                            </tr>))}
                    </tbody></table>)}
            </div>

            <div className="card"><div className="hd"><h3>Counterparty desks</h3><div className="r"><span className="muted xs">Where each request is emailed, and which sender domains count as that desk. A reply from any other address is quarantined until a person checks it.</span></div></div>
                {!cps ? <div className="empty">Loading…</div> : (
                    <table className="tbl"><thead><tr><th>Desk</th><th>Requests are emailed to</th><th>Trusted sender domains</th><th>Usual reply time</th><th></th></tr></thead><tbody>
                        {cps.map(c => <DeskRow key={c.id} c={c} canEdit={d?.can_edit} onSaved={load} />)}
                    </tbody></table>)}
            </div>
        </div>
    );
}

function DeskRow({ c, canEdit, onSaved }) {
    const [edit, setEdit] = useState(false);
    const [v, setV] = useState({ contact_email: c.contact_email || '', domains: (c.verified_domains || []).join(', '), hours: c.typical_reply_hours ?? '' });
    const [err, setErr] = useState('');
    const save = async () => {
        try {
            await api(`/api/admin/counterparties/${c.id}`, { method: 'PUT', body: { contact_email: v.contact_email.trim(), verified_domains: v.domains.split(/[,\s]+/).filter(Boolean), typical_reply_hours: v.hours === '' ? undefined : Number(v.hours) } });
            setEdit(false); setErr(''); onSaved();
        } catch (e) { setErr(e.message); }
    };
    if (!edit) return (
        <tr><td><b>{c.name}</b><div className="muted xs">{c.rail || c.type}</div></td><td className="mono">{c.contact_email || <span className="muted">none</span>}</td>
            <td className="mono">{(c.verified_domains || []).join(', ') || <span className="muted">none</span>}</td><td>{c.typical_reply_hours != null ? `${Number(c.typical_reply_hours)} h` : '—'}</td>
            <td>{canEdit && <button className="pbtn sm" onClick={() => setEdit(true)}>Edit</button>}</td></tr>);
    return (
        <tr className="sel"><td><b>{c.name}</b>{err && <div style={{ color: 'var(--red)', fontSize: 11.5 }}>{err}</div>}</td>
            <td><input className="mt-input" style={{ margin: 0 }} value={v.contact_email} onChange={e => setV(x => ({ ...x, contact_email: e.target.value }))} /></td>
            <td><input className="mt-input" style={{ margin: 0 }} value={v.domains} placeholder="cpb-a.co.za, cpb-a.com" onChange={e => setV(x => ({ ...x, domains: e.target.value }))} /></td>
            <td><input className="mt-input" style={{ margin: 0, width: 70 }} value={v.hours} onChange={e => setV(x => ({ ...x, hours: e.target.value }))} /></td>
            <td className="nowrap"><button className="pbtn sm pri" onClick={save}>Save</button> <button className="pbtn sm" onClick={() => setEdit(false)}>Cancel</button></td></tr>);
}
