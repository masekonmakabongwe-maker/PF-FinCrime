/* Modules & bank settings: the bank's suites and its policy (clients.settings.policy). */
import { useEffect, useState } from 'react';
import { Crumb, Dchip } from '../../shell/Shell.jsx';
import Ic from '../../shell/icons.jsx';
import { api } from '../../auth/api.js';
import { useSession } from '../../auth/SessionProvider.jsx';

const SUITES = [['fraud', 'Card Fraud Management', 'Card fraud · governed decisioning', 'fraud'], ['cdd', 'Customer Due Diligence', 'KYC refresh · EDD · SAR', 'cdd']];
const LOCKED = ['Adverse Media', 'Transaction Monitoring', 'Sanctions Screening', 'Regulatory Reporting'];
const FIELDS = [['handler_limit', 'Case handler gate-4 limit', 'number'], ['senior_limit', 'Senior case handler gate-4 limit', 'number'], ['provisional_credit_days', 'Provisional credit', 'text'], ['resolution_days', 'Resolution deadline', 'text'], ['regulator', 'Regulator', 'text'], ['escalation_body', 'Escalation body', 'text'], ['framework', 'Framework / rules', 'text']];

export default function ModulesPage() {
    const s = useSession();
    const [c, setC] = useState(null);
    const [policy, setPolicy] = useState({});
    const [msg, setMsg] = useState('');
    const [err, setErr] = useState('');
    const canEdit = s.membership?.role === 'client_admin';
    useEffect(() => { if (!s.clientId) return; api('/api/admin/client').then(x => { setC(x); setPolicy(x.settings?.policy || {}); }).catch(e => setErr(e.message)); }, [s.clientId]);
    const save = async () => {
        setErr(''); setMsg('');
        try { const p = { ...policy }; ['handler_limit', 'senior_limit'].forEach(k => { if (p[k] !== '' && p[k] != null) p[k] = Number(p[k]); }); await api('/api/admin/client', { method: 'PUT', body: { policy: p } }); setMsg('Saved. New limits apply to the next decision.'); s.refresh(); }
        catch (e) { setErr(e.message); }
    };
    const seats = {};
    return (
        <div className="pf-page">
            <div className="ph"><div><Crumb root="Admin console" rootTo="/admin/home" t="Modules & bank settings" /><h1>{c?.name || 'Modules & bank settings'}</h1><div className="sub">What this bank has subscribed to, and the policy every decision is checked against.</div></div></div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            <div className="grid g3" style={{ marginBottom: 14 }}>
                {SUITES.map(m => { const on = (c?.suites || []).includes(m[0]); return (
                    <div key={m[0]} className="card" style={on ? {} : { opacity: .62 }}><div className="bd"><div className="row" style={{ justifyContent: 'space-between' }}><b style={{ fontSize: 15 }}>{m[1]}</b><Dchip t={on ? 'Subscribed' : 'Not subscribed'} c={on ? 'green' : ''} /></div><div className="muted sm">{m[2]}</div>
                        <div className="sm muted" style={{ marginTop: 14 }}>{on ? 'Grant it per user on the Users page.' : 'Hidden from all users until subscribed. Ask Intellect.'}</div></div></div>
                ); })}
                {LOCKED.map(n => <div key={n} className="card" style={{ opacity: .5 }}><div className="bd"><div className="row" style={{ justifyContent: 'space-between' }}><b style={{ fontSize: 15 }}>{n}</b><Dchip t="Not available" /></div><div className="muted sm">Planned on PF FinCrime</div></div></div>)}
            </div>
            {c && (
                <div className="card"><div className="hd"><h3>Bank record</h3></div><div className="bd"><dl className="kv"><dt>Name</dt><dd>{c.name}</dd><dt>Slug</dt><dd className="mono">{c.slug}</dd><dt>Country</dt><dd>{c.country_code}</dd><dt>Currency</dt><dd>{c.currency}</dd><dt>Active</dt><dd>{c.is_active ? 'Yes' : 'No'}</dd></dl></div></div>
            )}
            <div className="card" style={{ marginTop: 14 }}><div className="hd"><h3>Policy</h3><span className="muted xs">clients.settings.policy</span></div><div className="bd">
                <p className="muted sm" style={{ margin: '0 0 8px' }}>The gate-4 limits decide which refunds a case handler and a senior may approve on their own; above them the case escalates. The rest is reference text the agents and letters use.</p>
                <div className="grid g2">{FIELDS.map(f => <label key={f[0]} className="field"><span>{f[1]}</span><input type={f[2]} value={policy[f[0]] ?? ''} readOnly={!canEdit} onChange={e => setPolicy(p => ({ ...p, [f[0]]: e.target.value }))} /></label>)}</div>
                {err && <div className="lerr" style={{ marginTop: 10 }}>{err}</div>}
                {msg && <div className="callout green" style={{ marginTop: 10 }}>{msg}</div>}
                {canEdit && <div className="row" style={{ marginTop: 14 }}><button className="pbtn pri" onClick={save}><Ic name="check" size={14} />Save policy</button></div>}
            </div></div>
        </div>
    );
}
