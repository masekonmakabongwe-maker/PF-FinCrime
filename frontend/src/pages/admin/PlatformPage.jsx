/* Banks & regions (platform administrator): every bank, create one, browse read-only. */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Ic from '../../shell/icons.jsx';
import { Crumb, Dchip, chip } from '../../shell/Shell.jsx';
import { api } from '../../auth/api.js';
import { useSession } from '../../auth/SessionProvider.jsx';

const EMPTY = { slug: '', name: '', country_code: '', currency: '', suites: ['fraud'], first_admin_email: '', handler_limit: '', senior_limit: '' };
const REGION = { GB: 'United Kingdom', IN: 'India', ZA: 'South Africa' };

export default function PlatformPage() {
    const s = useSession();
    const nav = useNavigate();
    const [clients, setClients] = useState([]);
    const [form, setForm] = useState(EMPTY);
    const [open, setOpen] = useState(false);
    const [err, setErr] = useState('');
    const [note, setNote] = useState('');
    const load = useCallback(async () => { try { setClients(await api('/api/platform/clients')); setErr(''); } catch (e) { setErr(e.message); } }, []);
    useEffect(() => { load(); }, [load]);
    const create = async () => {
        setErr(''); setNote('');
        try {
            const r = await api('/api/platform/clients', { method: 'POST', body: { slug: form.slug, name: form.name, country_code: form.country_code, currency: form.currency, suites: form.suites, first_admin_email: form.first_admin_email || null, policy: { handler_limit: Number(form.handler_limit || 0), senior_limit: Number(form.senior_limit || 0) } } });
            setNote(r.first_admin ? (r.first_admin.granted ? `Created. ${r.first_admin.email} is the client administrator.` : r.first_admin.note) : 'Created.');
            setForm(EMPTY); setOpen(false); load();
        } catch (e) { setErr(e.message); }
    };
    const browse = async c => { await s.chooseClient(c.id); nav('/home'); };
    const ok = form.slug && form.name && form.country_code.length === 2 && form.currency.length === 3 && form.suites.length;
    return (
        <div className="pf-page">
            <div className="ph"><div><Crumb root="Admin console" rootTo="/admin/home" t="Banks & regions" /><h1>Banks & regions</h1><div className="sub">Every bank on PF FinCrime with its jurisdiction, suites and limits. Platform administrators create banks and name the first administrator; they never approve gates.</div></div>
                <div className="acts"><button className="pbtn pri" onClick={() => setOpen(true)}><Ic name="globe" size={14} />Add bank</button></div></div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            {note && <div className="callout green" style={{ marginBottom: 14 }}>{note}</div>}
            <div className="card"><div className="tscroll"><table className="tbl"><thead><tr><th>Bank</th><th>Region</th><th>Suites</th><th>Members</th><th>Cases</th><th>Gate-4 limits (handler / senior)</th><th>Status</th><th></th></tr></thead><tbody>
                {clients.map(c => <tr key={c.id}><td><b>{c.name}</b><div className="muted xs mono">{c.slug}</div></td><td className="sm">{REGION[c.country_code] || c.country_code} · {c.currency}</td><td>{(c.suites || []).map(x => chip(x, x === 'fraud' ? 'brand' : 'blue'))}</td><td className="num">{c.members}</td><td className="num">{c.cases}</td><td className="mono xs">{c.policy?.handler_limit ?? '—'} / {c.policy?.senior_limit ?? '—'}</td><td><Dchip t={c.is_active ? 'Live' : 'Inactive'} c={c.is_active ? 'green' : ''} /></td><td><button className="pbtn sm" onClick={() => browse(c)}>Browse read-only</button></td></tr>)}
            </tbody></table></div></div>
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
                            <label className="field"><span>First administrator email</span><input type="email" value={form.first_admin_email} onChange={e => setForm({ ...form, first_admin_email: e.target.value })} placeholder="head@bank.example" /></label>
                            <div className="xs muted" style={{ marginTop: 8 }}>If that person has signed in already they become client administrator at once; otherwise grant it on the Users page after their first sign-in.</div>
                        </div>
                        <div className="mf"><button className="pbtn" onClick={() => setOpen(false)}>Cancel</button><button className="pbtn pri" disabled={!ok} onClick={create}>Create bank</button></div>
                    </div>
                </>
            )}
        </div>
    );
}
