/* Governance and audit: controls in force and every recorded decision of the bank. */
import { useEffect, useState } from 'react';
import { Crumb, Dchip, Kpi, chip } from '../shell/Shell.jsx';
import Ic from '../shell/icons.jsx';
import { api } from '../auth/api.js';
import { useSession } from '../auth/SessionProvider.jsx';
import { fmtDate } from '../lib/fmt.js';

const CONTROLS = [
    ['No solely-automated decision with substantial effect', 'Digital experts recommend, a person confirms. Applies to fraud gates and CDD dispositions.'],
    ['Authority by value', 'Gate 4 above the bank’s handler and senior limits needs a higher role; the server enforces it (deps/auth.py can()).'],
    ['Gate 6 sign-off', 'Closure is signed by a senior case handler or the client administrator.'],
    ['Suite and role gate on every request', 'A user only reaches the suites on their membership; every API call checks it again.'],
    ['Case-run allowance', 'Each membership has a case-run limit counted in the database; the Start button and the API refuse beyond it.'],
];

export default function Governance() {
    const s = useSession();
    const [d, setD] = useState(null);
    const [err, setErr] = useState('');
    useEffect(() => { if (!s.clientId) return; api('/api/overview/decisions').then(setD).catch(e => setErr(e.message)); }, [s.clientId]);
    const rows = d?.decisions || [];
    const overrides = rows.filter(r => /override/i.test(r.decision_type || '')).length;
    return (
        <div className="pf-page">
            <div className="ph"><div><Crumb root="Command centre" rootTo="/home" t="Governance & audit" /><h1>Governance & audit</h1><div className="sub">One governance overlay for every suite: decision records, human gates, model risk and data protection.</div></div>
                <div className="acts"><button className="pbtn"><Ic name="download" size={14} />Export audit pack</button></div></div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            <div className="grid g4" style={{ marginBottom: 14 }}>
                <Kpi l="Decision records" v={d ? rows.length : '…'} d="this bank, latest 100" />
                <Kpi l="Overrides" v={d ? overrides : '…'} d={rows.length ? `${Math.round(overrides / rows.length * 100)}% of decisions` : ''} />
                <Kpi l="Solely-automated decisions" v="0" d="by design" cls="up" />
                <Kpi l="Controls in force" v={CONTROLS.length} d="enforced by the platform" />
            </div>
            <div className="grid g2">
                <div className="card"><div className="hd"><h3>Controls in force</h3></div><div className="bd stack">
                    {CONTROLS.map(c => <div key={c[0]} className="row" style={{ alignItems: 'flex-start', gap: 10 }}><span style={{ color: 'var(--green)', marginTop: 2 }}><Ic name="check" size={15} sw={2.2} /></span><div><div className="b">{c[0]}</div><div className="muted sm">{c[1]}</div></div></div>)}
                </div></div>
                <div className="card"><div className="hd"><h3>Recent decision records</h3></div>
                    {rows.length === 0 ? <div className="empty">No decisions recorded yet. They appear as soon as a case handler approves, overrides or escalates a gate.</div> : (
                        <div className="tscroll"><table className="tbl"><thead><tr><th>Time</th><th>Suite</th><th>Decision</th><th>By</th><th>Type</th></tr></thead><tbody>
                            {rows.map(r => <tr key={r.id}><td className="mono xs">{fmtDate(r.decided_at)}</td><td>{chip(r.suite === 'fraud' ? 'Fraud' : 'CDD', r.suite === 'fraud' ? 'brand' : 'blue')}</td><td className="sm">{r.screen_key} · {r.reference}</td><td className="sm">{r.decided_by_name} <span className="muted xs">{r.decided_role}</span></td><td>{/override/i.test(r.decision_type) ? <Dchip t="Overridden" c="amber" /> : <Dchip t={r.decision_type} c="green" />}</td></tr>)}
                        </tbody></table></div>
                    )}
                </div>
            </div>
        </div>
    );
}
