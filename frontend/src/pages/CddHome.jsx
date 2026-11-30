/* Customer Due Diligence inside the product shell: the bank's CDD cases from the
   platform API and the door into the CDD workbench (its own app under /cdd/). */
import { useEffect, useState } from 'react';
import Ic from '../shell/icons.jsx';
import { Dchip, Kpi } from '../shell/Shell.jsx';
import { api } from '../auth/api.js';
import { useSession } from '../auth/SessionProvider.jsx';
import { fmtDate } from '../lib/fmt.js';

export default function CddHome() {
    const s = useSession();
    const [d, setD] = useState(null);
    const [err, setErr] = useState('');
    useEffect(() => { if (!s.clientId) return; api('/api/cases?suite=cdd').then(setD).catch(e => setErr(e.message)); }, [s.clientId]);
    const rows = d?.cases || [];
    const today = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    return (
        <div className="pf-page">
            <div className="ph"><div><div className="eyebrow">CDD · {today}</div><h1>Good day, {s.user?.display_name?.split(' ')[0]}</h1><div className="sub">{rows.length} customer reviews on this bank. The review workbench (digital experts, voice call, case file, SAR) opens as its own app.</div></div>
                <div className="acts"><a className="pbtn pri" href="/cdd-app/"><Ic name="cdd" size={14} />Open CDD workbench <Ic name="arrow" size={12} /></a></div></div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            <div className="grid g4" style={{ marginBottom: 14 }}>
                <Kpi l="Reviews" v={d ? rows.length : '…'} d="this bank" />
                <Kpi l="Open" v={d ? rows.filter(r => r.status === 'open').length : '…'} d="" />
                <Kpi l="Escalated" v={d ? rows.filter(r => r.stage_status === 'escalated').length : '…'} d="" />
                <Kpi l="Closed" v={d ? rows.filter(r => r.status === 'closed').length : '…'} d="" cls="up" />
            </div>
            <div className="card"><div className="hd"><h3>Reviews</h3></div>
                {d && rows.length === 0 && <div className="empty">No CDD reviews recorded for this bank yet.</div>}
                {rows.length > 0 && <div className="tscroll"><table className="tbl"><thead><tr><th>Reference</th><th>Status</th><th>Stage</th><th>Assigned</th><th>Opened</th></tr></thead><tbody>
                    {rows.map(r => <tr key={r.id}><td className="mono">{r.reference}</td><td><Dchip t={r.status} c={r.status === 'open' ? 'brand' : 'green'} /></td><td className="sm">{r.stage ?? 0} · {r.stage_status || 'idle'}</td><td className="sm">{r.assigned_to_name || '—'}</td><td className="sm muted">{fmtDate(r.opened_at)}</td></tr>)}
                </tbody></table></div>}
            </div>
        </div>
    );
}
