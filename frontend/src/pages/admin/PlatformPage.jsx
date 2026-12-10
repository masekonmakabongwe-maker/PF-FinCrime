/* Banks & regions (platform administrator): every bank, create one, browse read-only. */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Ic from '../../shell/icons.jsx';
import { Crumb, Dchip, chip } from '../../shell/Shell.jsx';
import { api } from '../../auth/api.js';
import { useSession } from '../../auth/SessionProvider.jsx';
import { InviteOutcome } from './UsersPage.jsx';

const EMPTY = { slug: '', name: '', country_code: '', currency: '', suites: ['fraud'], first_admin_email: '', first_admin_name: '', handler_limit: '', senior_limit: '', case_run_limit: '' };
const REGION = { GB: 'United Kingdom', IN: 'India', ZA: 'South Africa' };

export default function PlatformPage() {
    const s = useSession();
    const nav = useNavigate();
    const [clients, setClients] = useState([]);
    const [form, setForm] = useState(EMPTY);
    const [open, setOpen] = useState(false);
    const [err, setErr] = useState('');
    const [note, setNote] = useState('');
    const [limitFor, setLimitFor] = useState(null);     // { c, value, apply, reset }: the bank whose people are managed
    const [members, setMembers] = useState(null);       // that bank's people, each with their own limit (edit holds the input)
    const load = useCallback(async () => { try { setClients(await api('/api/platform/clients')); setErr(''); } catch (e) { setErr(e.message); } }, []);
    useEffect(() => { load(); }, [load]);
    const create = async () => {
        setErr(''); setNote('');
        try {
            const r = await api('/api/platform/clients', { method: 'POST', body: { slug: form.slug, name: form.name, country_code: form.country_code, currency: form.currency, suites: form.suites, first_admin_email: form.first_admin_email || null, first_admin_name: form.first_admin_name || null, policy: { handler_limit: Number(form.handler_limit || 0), senior_limit: Number(form.senior_limit || 0) }, case_run_limit: form.case_run_limit === '' ? null : Number(form.case_run_limit) } });
            setNote(r.first_admin ? { text: `Created. ${r.first_admin.email} is the client administrator.`, invite: r.first_admin.invite, email: r.first_admin.email } : 'Created.');
            setForm(EMPTY); setOpen(false); load();
        } catch (e) { setErr(e.message); }
    };
    const browse = async c => { await s.chooseClient(c.id); nav('/home'); };
    const manage = async c => {
        setLimitFor({ c, value: c.case_run_limit == null ? '' : String(c.case_run_limit), apply: true, reset: false }); setMembers(null);
        try { setMembers((await api(`/api/platform/clients/${c.id}/members`)).map(m => ({ ...m, edit: m.case_run_limit == null ? '' : String(m.case_run_limit) }))); } catch (e) { setErr(e.message); }
    };
    const saveMember = async (m, reset) => {
        setErr('');
        try {
            const r = await api(`/api/platform/memberships/${m.membership_id}/case-run-limit`, { method: 'POST', body: { case_run_limit: m.edit === '' ? null : Number(m.edit), reset_used: !!reset } });
            setMembers(ms => ms.map(x => x.membership_id === m.membership_id ? { ...x, case_run_limit: r.case_run_limit, case_runs_used: r.case_runs_used, edit: r.case_run_limit == null ? '' : String(r.case_run_limit), saved: true } : x));
            load();
        } catch (e) { setErr(e.message); }
    };
    const saveLimit = async () => {
        const L = limitFor; setErr(''); setNote('');
        try {
            const r = await api(`/api/platform/clients/${L.c.id}/case-run-limit`, { method: 'POST', body: { case_run_limit: L.value === '' ? null : Number(L.value), apply_to_members: L.apply, reset_used: L.apply && L.reset } });
            setNote(`${L.c.name}: ${r.case_run_limit == null ? 'unlimited case runs' : `${r.case_run_limit} case runs per user`}${L.apply ? ` · set for ${r.members_updated} member${r.members_updated === 1 ? '' : 's'}${r.reset_used ? ', counts started again from 0' : ''}` : ' · for new members only'}.`);
            setLimitFor(null); setMembers(null); load();
        } catch (e) { setErr(e.message); }
    };
    const ok = form.slug && form.name && form.country_code.length === 2 && form.currency.length === 3 && form.suites.length;
    return (
        <div className="pf-page">
            <div className="ph"><div><Crumb root="Admin console" rootTo="/admin/home" t="Banks & regions" /><h1>Banks & regions</h1><div className="sub">Every bank on PF FinCrime with its jurisdiction, suites and limits. Platform administrators create banks and name the first administrator; they never approve gates.</div></div>
                <div className="acts"><button className="pbtn pri" onClick={() => setOpen(true)}><Ic name="globe" size={14} />Add bank</button></div></div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            {note && (typeof note === 'string' ? <div className="callout green" style={{ marginBottom: 14 }}>{note}</div> : <div className="stack sm" style={{ marginBottom: 14 }}><div className="callout green">{note.text}</div><InviteOutcome r={note.invite} email={note.email} /></div>)}
            <div className="card"><div className="tscroll"><table className="tbl"><thead><tr><th>Bank</th><th>Region</th><th>Suites</th><th>Members</th><th>Cases</th><th>Gate-4 limits (handler / senior)</th><th>Case runs (per person)</th><th>Status</th><th></th></tr></thead><tbody>
                {clients.map(c => <tr key={c.id}><td><b>{c.name}</b><div className="muted xs mono">{c.slug}</div></td><td className="sm">{REGION[c.country_code] || c.country_code} · {c.currency}</td><td>{(c.suites || []).map(x => chip(x, x === 'fraud' ? 'brand' : 'blue'))}</td><td className="num">{c.members}</td><td className="num">{c.cases}</td><td className="mono xs">{c.policy?.handler_limit ?? '—'} / {c.policy?.senior_limit ?? '—'}</td><td className="sm" style={{ whiteSpace: 'nowrap' }}><b>{c.limit_variants > 1 ? 'Varies' : (c.case_run_limit == null ? 'Unlimited' : `${c.case_run_limit} each`)}</b> <span className="muted xs">· {c.case_runs_used} used</span> <button className="pbtn sm" onClick={() => manage(c)}>Manage</button></td><td><Dchip t={c.is_active ? 'Live' : 'Inactive'} c={c.is_active ? 'green' : ''} /></td><td><button className="pbtn sm" onClick={() => browse(c)}>Browse read-only</button></td></tr>)}
            </tbody></table></div></div>
            {limitFor && (
                <>
                    <div className="pf-scrim on" onClick={() => { setLimitFor(null); setMembers(null); }}></div>
                    <div className="pf-modal on" style={{ maxWidth: 760 }}>
                        <div className="mh"><div className="eyebrow">{limitFor.c.name}</div><h3 style={{ margin: '4px 0 0' }}>Case runs per person</h3></div>
                        <div className="mb">
                            <div className="xs muted" style={{ marginBottom: 8 }}>How many cases each person may start. Empty = unlimited. “Reset” starts their count again from 0.</div>
                            {!members ? <div className="muted sm">Loading…</div> : !members.length ? <div className="muted sm">Nobody at this bank yet.</div> : (
                                <div className="tscroll"><table className="tbl"><thead><tr><th>Person</th><th>Role</th><th>Used</th><th>Limit</th><th></th></tr></thead><tbody>
                                    {members.map(m => <tr key={m.membership_id}><td className="sm"><b>{m.display_name || m.email}</b><div className="muted xs">{m.email}</div></td><td className="sm">{m.role.replace(/_/g, ' ')}</td><td className="num">{m.case_runs_used}</td>
                                        <td><input type="number" min="0" style={{ width: 90 }} value={m.edit} placeholder="Unlimited" onChange={e => { const v = e.target.value; setMembers(ms => ms.map(x => x.membership_id === m.membership_id ? { ...x, edit: v, saved: false } : x)); }} /></td>
                                        <td style={{ whiteSpace: 'nowrap' }}><button className="pbtn sm pri" disabled={m.edit !== '' && !(Number(m.edit) >= 0)} onClick={() => saveMember(m, false)}>Save</button> <button className="pbtn sm" onClick={() => saveMember(m, true)}>Reset</button>{m.saved && <span className="xs muted"> saved</span>}</td></tr>)}
                                </tbody></table></div>)}
                            <div className="card" style={{ marginTop: 14 }}><div className="bd stack sm">
                                <b className="sm">Same number for everyone</b>
                                <label className="field"><span>Case runs per person at this bank; new people get it too (empty = unlimited)</span><input type="number" min="0" value={limitFor.value} onChange={e => setLimitFor({ ...limitFor, value: e.target.value })} placeholder="Unlimited" /></label>
                                <label className="radio"><input type="checkbox" checked={limitFor.apply} onChange={e => setLimitFor({ ...limitFor, apply: e.target.checked })} /><span className="sm">Also set it on everyone above now (otherwise only for people added later)</span></label>
                                {limitFor.apply && <label className="radio"><input type="checkbox" checked={limitFor.reset} onChange={e => setLimitFor({ ...limitFor, reset: e.target.checked })} /><span className="sm">Start everyone’s count again from 0</span></label>}
                                <div><button className="pbtn sm" disabled={limitFor.value !== '' && !(Number(limitFor.value) >= 0)} onClick={saveLimit}>Apply to the bank</button></div>
                            </div></div>
                        </div>
                        <div className="mf"><button className="pbtn" onClick={() => { setLimitFor(null); setMembers(null); }}>Close</button></div>
                    </div>
                </>
            )}
            {open && (
                <>
                    <div className="pf-scrim on" onClick={() => setOpen(false)}></div>
                    <div className="pf-modal on">
                        <div className="mh"><div className="eyebrow">Platform</div><h3 style={{ margin: '4px 0 0' }}>Add a bank</h3></div>
                        <div className="mb">
                            <div className="grid g2" style={{ gap: 10 }}><label className="field"><span>Slug</span><input value={form.slug} onChange={e => setForm({ ...form, slug: e.target.value })} placeholder="demo-ke" /></label><label className="field"><span>Name</span><input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Demo Bank Kenya" /></label></div>
                            <div className="grid g2" style={{ gap: 10 }}><label className="field"><span>Country (ISO-2)</span><input maxLength="2" value={form.country_code} onChange={e => setForm({ ...form, country_code: e.target.value.toUpperCase() })} placeholder="KE" /></label><label className="field"><span>Currency (ISO-3)</span><input maxLength="3" value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value.toUpperCase() })} placeholder="KES" /></label></div>
                            <div className="field"><span>Suites</span><div className="row">{['fraud', 'cdd'].map(k => <label key={k} className="radio" style={{ marginTop: 0 }}><input type="checkbox" checked={form.suites.includes(k)} onChange={() => setForm(f => ({ ...f, suites: f.suites.includes(k) ? f.suites.filter(x => x !== k) : [...f.suites, k] }))} /><b className="sm">{k === 'fraud' ? 'Card Fraud Management' : 'Customer Due Diligence'}</b></label>)}</div></div>
                            <div className="grid g2" style={{ gap: 10 }}><label className="field"><span>Handler gate-4 limit</span><input type="number" value={form.handler_limit} onChange={e => setForm({ ...form, handler_limit: e.target.value })} /></label><label className="field"><span>Senior gate-4 limit</span><input type="number" value={form.senior_limit} onChange={e => setForm({ ...form, senior_limit: e.target.value })} /></label></div>
                            <label className="field"><span>Case runs per person (empty = unlimited)</span><input type="number" min="0" value={form.case_run_limit} onChange={e => setForm({ ...form, case_run_limit: e.target.value })} placeholder="Unlimited" /></label>
                            <label className="field"><span>First administrator name</span><input value={form.first_admin_name} onChange={e => setForm({ ...form, first_admin_name: e.target.value })} placeholder="e.g. Asha Rao" /></label><label className="field"><span>First administrator email (gets an invitation)</span><input type="email" value={form.first_admin_email} onChange={e => setForm({ ...form, first_admin_email: e.target.value })} placeholder="head@bank.example" /></label>
                            <div className="xs muted" style={{ marginTop: 8 }}>If that person has signed in already they become client administrator at once; otherwise grant it on the Users page after their first sign-in.</div>
                        </div>
                        <div className="mf"><button className="pbtn" onClick={() => setOpen(false)}>Cancel</button><button className="pbtn pri" disabled={!ok} onClick={create}>Create bank</button></div>
                    </div>
                </>
            )}
        </div>
    );
}
