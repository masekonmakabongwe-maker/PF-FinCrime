/* Users & access (mock: admin users table + edit-access drawer), on the real API. */
import { useCallback, useEffect, useState } from 'react';
import Ic from '../../shell/icons.jsx';
import { Crumb, Dchip, chip } from '../../shell/Shell.jsx';
import { api } from '../../auth/api.js';
import { useSession } from '../../auth/SessionProvider.jsx';
import { ROLE_TITLE } from '../../shell/modules.js';
import { fmtDate } from '../../lib/fmt.js';

const ROLES = ['case_handler', 'senior_case_handler', 'client_admin'];
const SUITE_NAME = { fraud: 'Card Fraud Management', cdd: 'Customer Due Diligence' };
const ini = n => (n || '?').split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(x => x[0].toUpperCase()).join('');

function Drawer({ user, bankSuites, onClose, onSaved, canEdit }) {
    const [role, setRole] = useState(user.role || 'case_handler');
    const [suites, setSuites] = useState(user.suites || [bankSuites[0]]);
    const [limit, setLimit] = useState(user.case_run_limit ?? '');
    const [err, setErr] = useState('');
    const [busy, setBusy] = useState(false);
    const toggle = k => setSuites(v => v.includes(k) ? v.filter(x => x !== k) : [...v, k]);
    const save = async () => {
        setBusy(true); setErr('');
        try { await api(`/api/admin/users/${user.user_id}/grant`, { method: 'POST', body: { role, suites, case_run_limit: limit === '' ? null : Number(limit) } }); onSaved(); }
        catch (e) { setErr(e.message); } finally { setBusy(false); }
    };
    const lands = suites.includes('fraud') ? 'Card Fraud Management' : suites.includes('cdd') ? 'Customer Due Diligence' : '—';
    return (
        <>
            <div className="pf-scrim on" onClick={onClose}></div>
            <aside className="pf-drawer on">
                <div className="dh"><span className="av">{ini(user.display_name || user.email)}</span><div style={{ flex: 1, minWidth: 0 }}><div className="b">{user.display_name || user.email}</div><div className="xs muted">{user.email}</div></div><button className="iconbtn" onClick={onClose} title="Close"><Ic name="x" /></button></div>
                <div className="db">
                    <div className="eyebrow" style={{ margin: '0 0 6px' }}>Role</div>
                    {ROLES.map(r => <label key={r} className={`radio${role === r ? ' on' : ''}`} style={role === r ? { borderColor: 'var(--brand)', background: 'var(--brand-soft)' } : {}}><input type="radio" name="role" checked={role === r} onChange={() => setRole(r)} /><div><b className="sm">{ROLE_TITLE[r]}</b><div className="xs muted">{r === 'case_handler' ? 'Works cases in their suites. Approves gates 1, 2, 3, 5 and gate 4 up to the handler limit.' : r === 'senior_case_handler' ? 'Everything a handler can, plus escalations, gate 4 up to the senior limit and gate 6 sign-off.' : 'Everything a senior can, plus users, bank policy and gate 4 at any value.'}</div></div></label>)}
                    <div className="eyebrow" style={{ margin: '16px 0 6px' }}>Suites</div>
                    {['fraud', 'cdd'].map(k => {
                        const on = bankSuites.includes(k);
                        return <div key={k} className="acrow" style={on ? {} : { opacity: .5 }}><label className="tg"><input type="checkbox" disabled={!on} checked={suites.includes(k)} onChange={() => toggle(k)} /><span></span></label><div style={{ flex: 1 }}><div className="b sm">{SUITE_NAME[k]}</div><div className="xs muted">{on ? (k === 'fraud' ? 'Card fraud cases · governed decisioning' : 'KYC refresh · EDD · SAR') : 'Not subscribed by this bank'}</div></div></div>;
                    })}
                    <div className="eyebrow" style={{ margin: '16px 0 6px' }}>Case-run allowance</div>
                    <label className="field" style={{ marginTop: 0 }}><span>Case runs (empty = unlimited)</span><input type="number" min="0" value={limit} onChange={e => setLimit(e.target.value)} placeholder="unlimited" /></label>
                    <div className="xs muted" style={{ marginTop: 4 }}>One case run = one case started (a case starts when it is first opened). Gate decisions, re-runs of a single digital expert and reading cost nothing.</div>
                    {err && <div className="lerr" style={{ marginTop: 12 }}>{err}</div>}
                    <div className="callout brand sm" style={{ marginTop: 16 }}><b className="t">After sign-in, {(user.display_name || user.email).split(' ')[0]} will land on</b><span>{role === 'client_admin' ? 'Command centre' : lands}</span></div>
                </div>
                <div className="df row" style={{ justifyContent: 'flex-end' }}><button className="pbtn" onClick={onClose}>Cancel</button>{canEdit && <button className="pbtn pri" disabled={busy || !suites.length} onClick={save}>Save changes</button>}</div>
            </aside>
        </>
    );
}

function InviteModal({ bankSuites, onClose, onSaved }) {
    const [f, setF] = useState({ email: '', display_name: '', password: '', role: 'case_handler', suites: [bankSuites[0]], case_run_limit: '' });
    const [err, setErr] = useState('');
    const [busy, setBusy] = useState(false);
    const toggle = k => setF(v => ({ ...v, suites: v.suites.includes(k) ? v.suites.filter(x => x !== k) : [...v.suites, k] }));
    const save = async () => {
        setBusy(true); setErr('');
        try { await api('/api/admin/users/invite', { method: 'POST', body: { ...f, case_run_limit: f.case_run_limit === '' ? null : Number(f.case_run_limit) } }); onSaved(); }
        catch (e) { setErr(e.message); } finally { setBusy(false); }
    };
    const ok = /\S+@\S+/.test(f.email) && f.password.length >= 8 && f.suites.length > 0;
    return (
        <>
            <div className="pf-scrim on" onClick={onClose}></div>
            <div className="pf-modal on">
                <div className="mh"><div className="eyebrow">Admin console</div><h3 style={{ margin: '4px 0 0' }}>Invite a user</h3></div>
                <div className="mb">
                    <label className="field"><span>Full name</span><input value={f.display_name} onChange={e => setF({ ...f, display_name: e.target.value })} placeholder="e.g. Lwazi Mthethwa" /></label>
                    <label className="field"><span>Work email</span><input type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} placeholder="name@bank.example" /></label>
                    <label className="field"><span>Temporary password (8+ characters)</span><input type="text" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} /></label>
                    <div className="grid g2" style={{ gap: 10 }}>
                        <label className="field"><span>Role</span><select value={f.role} onChange={e => setF({ ...f, role: e.target.value })}>{ROLES.map(r => <option key={r} value={r}>{ROLE_TITLE[r]}</option>)}</select></label>
                        <label className="field"><span>Case runs (empty = unlimited)</span><input type="number" min="0" value={f.case_run_limit} onChange={e => setF({ ...f, case_run_limit: e.target.value })} /></label>
                    </div>
                    <div className="field"><span>Suites</span><div className="row">{bankSuites.map(k => <label key={k} className="radio" style={{ marginTop: 0 }}><input type="checkbox" checked={f.suites.includes(k)} onChange={() => toggle(k)} /><b className="sm">{SUITE_NAME[k]}</b></label>)}</div></div>
                    {err && <div className="lerr" style={{ marginTop: 10 }}>{err}</div>}
                    <div className="xs muted" style={{ marginTop: 10 }}>The person is created with this temporary password (valid 7 days, must be changed at first sign-in) and access is granted at once. They can also sign in with Google on the same email once Google is configured.</div>
                </div>
                <div className="mf"><button className="pbtn" onClick={onClose}>Cancel</button><button className="pbtn pri" disabled={!ok || busy} onClick={save}>{busy ? 'Creating…' : 'Create and grant'}</button></div>
            </div>
        </>
    );
}

export default function UsersPage() {
    const s = useSession();
    const [d, setD] = useState(null);
    const [err, setErr] = useState('');
    const [filter, setFilter] = useState('all');
    const [q, setQ] = useState('');
    const [edit, setEdit] = useState(null);
    const [invite, setInvite] = useState(false);
    const bankSuites = s.membership?.client.suites || [];
    const canEdit = s.membership?.role === 'client_admin';
    const load = useCallback(async () => { try { setD(await api('/api/admin/users')); setErr(''); } catch (e) { setErr(e.message); } }, []);
    useEffect(() => { if (s.clientId) load(); }, [load, s.clientId]);
    const disable = async u => { if (!window.confirm(`Disable ${u.display_name}'s access to this bank?`)) return; try { await api(`/api/admin/users/${u.user_id}/disable`, { method: 'POST' }); load(); } catch (e) { setErr(e.message); } };
    const resetPw = async u => { const pw = window.prompt(`New temporary password for ${u.display_name} (8+ characters). They must change it at the next sign-in.`); if (!pw) return; try { await api(`/api/admin/users/${u.user_id}/reset-password`, { method: 'POST', body: { password: pw } }); window.alert(`Done. Give ${u.display_name} the password you typed.`); } catch (e) { setErr(e.message); } };
    const reset = async u => { try { await api(`/api/admin/users/${u.user_id}/limit`, { method: 'POST', body: { case_run_limit: u.case_run_limit, reset: true } }); load(); } catch (e) { setErr(e.message); } };
    const members = (d?.members || []).filter(u => (filter === 'all' || (filter === 'pending' ? false : (u.suites || []).includes(filter))) && (!q || `${u.display_name} ${u.email}`.toLowerCase().includes(q.toLowerCase())));
    const pending = d?.pending || [];
    const lands = u => u.role === 'client_admin' ? 'Command centre' : (u.suites || []).includes('fraud') ? 'Card Fraud Management' : (u.suites || []).includes('cdd') ? 'Customer Due Diligence' : '—';
    return (
        <div className="pf-page">
            <div className="ph"><div><Crumb root="Admin console" rootTo="/admin/home" t="Users & access" /><h1>Users & access</h1><div className="sub">Each user gets a role and the suites they may open. The role decides what they can approve; the suites decide where they land.</div></div>
                {canEdit && <div className="acts"><button className="pbtn pri" onClick={() => setInvite(true)}><Ic name="users" size={14} />Invite user</button></div>}</div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            {pending.length > 0 && (
                <div className="card" style={{ marginBottom: 14 }}><div className="hd"><h3>Waiting for access</h3>{chip(String(pending.length), 'amber')}</div>
                    {pending.map(u => <div key={u.user_id} className="signal"><span className="av" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}>{ini(u.display_name || u.email)}</span><div style={{ flex: 1, minWidth: 0 }}><div className="b">{u.display_name || u.email}</div><div className="xs muted">{u.email} · signed in {fmtDate(u.created_at)}</div></div>{canEdit && <button className="pbtn sm pri" onClick={() => setEdit(u)}>Grant access</button>}</div>)}
                </div>
            )}
            <div className="card">
                <div className="row wrap" style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', justifyContent: 'space-between' }}>
                    <div className="fpills">{[['all', 'All'], ['fraud', 'Fraud'], ['cdd', 'CDD']].map(f => <button key={f[0]} className={filter === f[0] ? 'on' : ''} onClick={() => setFilter(f[0])}>{f[1]}<span className="c">{f[0] === 'all' ? (d?.members || []).length : (d?.members || []).filter(u => (u.suites || []).includes(f[0])).length}</span></button>)}</div>
                    <div className="search" style={{ maxWidth: 260 }}><Ic name="search" size={14} sw={2} /><input placeholder="Name or email" value={q} onChange={e => setQ(e.target.value)} /></div>
                </div>
                <div className="tscroll"><table className="tbl"><thead><tr><th>User</th><th>Role</th><th style={{ minWidth: 200 }}>Suites</th><th>Lands on</th><th>Case runs</th><th>Status</th><th>Approved</th><th></th></tr></thead><tbody>
                    {members.map(u => (
                        <tr key={u.user_id}>
                            <td><div className="row" style={{ gap: 10 }}><span className="av s" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}>{ini(u.display_name)}</span><div style={{ minWidth: 0 }}><div className="b nowrap">{u.display_name}</div><div className="xs muted nowrap">{u.email}</div></div></div></td>
                            <td>{chip(ROLE_TITLE[u.role] || u.role, 'brand')}</td>
                            <td><div className="row wrap" style={{ gap: 4 }}>{(u.suites || []).map(x => chip(SUITE_NAME[x] || x, x === 'fraud' ? 'brand' : 'blue'))}</div></td>
                            <td className="sm nowrap">{lands(u)}</td>
                            <td className="mono xs">{u.case_run_limit == null ? '∞' : `${u.case_runs_used} / ${u.case_run_limit}`}</td>
                            <td><Dchip t={u.status} c={u.status === 'active' ? 'green' : ''} /></td>
                            <td className="sm muted nowrap">{u.approved_by_name ? `${u.approved_by_name} · ${fmtDate(u.approved_at)}` : '—'}</td>
                            <td><div className="row" style={{ gap: 4 }}><button className="pbtn sm" onClick={() => setEdit(u)}>{canEdit ? 'Edit access' : 'View'}</button>{canEdit && u.case_run_limit != null && <button className="pbtn sm ghost" onClick={() => reset(u)}>Reset runs</button>}{canEdit && <button className="pbtn sm ghost" onClick={() => resetPw(u)}>Reset password</button>}{canEdit && u.status === 'active' && u.user_id !== s.user.id && <button className="pbtn sm warn" onClick={() => disable(u)}>Disable</button>}</div></td>
                        </tr>
                    ))}
                    {d && members.length === 0 && <tr><td colSpan={8} className="muted" style={{ textAlign: 'center', padding: 24 }}>No users match</td></tr>}
                </tbody></table></div>
            </div>
            {invite && <InviteModal bankSuites={bankSuites} onClose={() => setInvite(false)} onSaved={() => { setInvite(false); load(); }} />}
            {edit && <Drawer user={edit} bankSuites={bankSuites} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); s.refresh(); }} />}
        </div>
    );
}
