/* Admin console overview (mock: admin home) on real numbers. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Ic from '../../shell/icons.jsx';
import { Kpi, chip } from '../../shell/Shell.jsx';
import { api } from '../../auth/api.js';
import { useSession } from '../../auth/SessionProvider.jsx';
import { ROLE_TITLE } from '../../shell/modules.js';

export default function AdminHome() {
    const s = useSession();
    const [d, setD] = useState(null);
    const [err, setErr] = useState('');
    useEffect(() => { if (!s.clientId) return; api('/api/overview/admin').then(setD).catch(e => setErr(e.message)); }, [s.clientId]);
    const bank = d?.client;
    return (
        <div className="pf-page">
            <div className="ph"><div><div className="eyebrow">{bank?.name || 'Admin console'}</div><h1>Admin console</h1><div className="sub">Who can sign in, which suites they get, and where they land. Sign-in is once, at platform level; access decides the rest.</div></div>
                <div className="acts"><Link className="pbtn pri" to="/admin/users">Manage users <Ic name="arrow" size={12} /></Link></div></div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            <div className="callout gold" style={{ marginBottom: 14, display: 'flex', gap: 10, alignItems: 'center' }}><Ic name="lock" size={16} /><span><b>Nobody picks their own role.</b> A client administrator invites people by email with a role and suites; they sign in with Google or a password they choose. Platform administrators never approve gates.</span></div>
            <div className="grid g5" style={{ marginBottom: 14 }}>
                <Kpi l="Members" v={d ? d.users.members : '…'} d={`${d?.users.active ?? 0} active · ${d?.users.disabled ?? 0} disabled`} />
                <Kpi l="Invited, not signed in" v={d ? d.pending : '…'} d={d?.pending ? 'Resend from the Users page' : 'None open'} cls={d?.pending ? 'down' : ''} />
                <Kpi l="Fraud seats" v={d ? d.users.fraud_seats : '…'} d="members with the fraud suite" />
                <Kpi l="CDD seats" v={d ? d.users.cdd_seats : '…'} d="members with the cdd suite" />
                <Kpi l="Suites subscribed" v={bank ? bank.suites.length : '…'} d={bank ? bank.suites.join(', ') : ''} />
            </div>
            <div className="grid g2">
                <div className="card"><div className="hd"><h3>Members by role</h3></div><div className="bd stack">
                    {['client_admin', 'senior_case_handler', 'case_handler'].map(r => <div key={r} className="row" style={{ justifyContent: 'space-between' }}><span className="sm">{ROLE_TITLE[r]}</span><span className="row" style={{ gap: 8 }}><div className="bar" style={{ width: 110 }}><i style={{ width: `${Math.min(100, (d?.by_role?.[r] || 0) * 25)}%` }}></i></div><b className="num sm" style={{ width: 18, textAlign: 'right' }}>{d?.by_role?.[r] || 0}</b></span></div>)}
                    <div className="xs muted">Case handlers work their suites; seniors take escalations and sign gate 6; client administrators also manage users and the bank policy.</div>
                </div></div>
                <div className="card"><div className="hd"><h3>Bank policy in force</h3><div className="r"><Link className="pbtn sm" to="/admin/modules">Edit</Link></div></div><div className="bd stack sm">
                    {bank && [['Regulator', bank.policy?.regulator], ['Framework', bank.policy?.framework], ['Handler gate-4 limit', bank.policy?.handler_limit != null ? `${bank.currency.trim()} ${Number(bank.policy.handler_limit).toLocaleString()}` : '—'], ['Senior gate-4 limit', bank.policy?.senior_limit != null ? `${bank.currency.trim()} ${Number(bank.policy.senior_limit).toLocaleString()}` : '—'], ['Resolution', bank.policy?.resolution_days]].map(x => <div key={x[0]} className="row" style={{ justifyContent: 'space-between', gap: 8 }}><span className="muted">{x[0]}</span><b style={{ textAlign: 'right' }}>{x[1] ?? '—'}</b></div>)}
                    {bank && <div>{bank.suites.map(x => chip(x, x === 'fraud' ? 'brand' : 'blue'))}</div>}
                </div></div>
            </div>
            <AdminActivity />
        </div>
    );
}

// Security fix F12: who changed what in the admin console (newest first, from admin_audit).
const ACTIONS = [
    [/\/users\/invite$/, 'Invited a user'], [/\/resend-invite$/, 'Resent an invite'], [/\/grant$/, 'Changed role or suites'],
    [/\/limit$/, 'Changed case-run limit'], [/\/reset-password$/, 'Reset a password'], [/\/(disable|enable)$/, 'Changed access'],
    [/policy-documents\/banks$/, 'Added a bank (policies)'], [/policy-documents$/, 'Uploaded a policy document'], [/policy-documents\/[^/]+\/status$/, 'Changed policy status'],
    [/policy-documents\/[^/]+\/delete$/, 'Deleted a policy document'], [/policy-documents\/.+\/(rules|templates)/, 'Edited policy rules'], [/^\/api\/platform\//, 'Platform change'],
];
function actionName(path) { const hit = ACTIONS.find(([re]) => re.test(path)); return hit ? hit[1] : path.replace(/^\/api\//, ''); }

function AdminActivity() {
    const s = useSession();
    const [rows, setRows] = useState(null);
    const [err, setErr] = useState('');
    useEffect(() => { api('/api/admin/audit?limit=50').then(r => setRows(r.rows)).catch(e => setErr(e.message)); }, [s.clientId]);
    return (
        <div className="card" style={{ marginTop: 14 }}><div className="hd"><h3>Admin activity</h3><div className="r xs muted">Every change made in the admin console is recorded and cannot be edited or deleted.</div></div>
            <div className="bd">
                {err && <div className="callout red">{err}</div>}
                {rows && !rows.length && <div className="muted sm">No admin changes recorded yet.</div>}
                {rows && rows.length > 0 && <div className="tscroll"><table className="tbl"><thead><tr><th>When</th><th>Who</th><th>What</th>{rows.some(r => r.bank) && <th>Bank</th>}<th>Details</th></tr></thead><tbody>
                    {rows.map(r => <tr key={r.id}><td className="sm" style={{ whiteSpace: 'nowrap' }}>{new Date(r.at).toLocaleString()}</td><td className="sm">{r.email || '—'}</td><td className="sm"><b>{actionName(r.path)}</b></td>
                        {rows.some(x => x.bank) && <td className="sm">{r.bank || '—'}</td>}
                        <td className="xs muted" style={{ maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={JSON.stringify(r.detail || r.query || '')}>{r.detail ? JSON.stringify(r.detail) : (r.query || '')}</td></tr>)}
                </tbody></table></div>}
            </div></div>
    );
}
