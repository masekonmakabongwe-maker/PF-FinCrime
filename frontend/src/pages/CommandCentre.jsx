/* Command centre: the cross-suite landing page for client administrators and
   platform administrators (mock: platform home). Real numbers from /api/overview. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Ic from '../shell/icons.jsx';
import { Dchip, Kpi, chip } from '../shell/Shell.jsx';
import { api } from '../auth/api.js';
import { useSession } from '../auth/SessionProvider.jsx';
import { fmtMoney } from '../lib/fmt.js';

const SUITE = {
    fraud: { name: 'Card Fraud Management', sub: 'Card fraud · governed decisioning', icon: 'fraud', home: '/fraud/home', foot: '11 digital experts · 6 human gates · recovery, obligations, network intelligence' },
    cdd: { name: 'Customer Due Diligence', sub: 'KYC refresh · EDD · SAR drafting', icon: 'cdd', home: '/cdd/home', foot: '14 digital experts · 6 stages · voice outreach, case file, SAR writer' },
};

export default function CommandCentre() {
    const s = useSession();
    const [d, setD] = useState(null);
    const [err, setErr] = useState('');
    const [alerts, setAlerts] = useState(null);
    useEffect(() => { if (!s.clientId) return; api('/api/overview/dashboard').then(setD).catch(e => setErr(e.message)); }, [s.clientId]);
    const [ob, setOb] = useState(null);
    useEffect(() => { if (!s.clientId) return; api('/api/intel/alerts').then(a => setAlerts(a.alerts)).catch(() => setAlerts([])); }, [s.clientId]);
    useEffect(() => { if (!s.clientId) return; api('/api/obligations').then(setOb).catch(() => setOb(null)); }, [s.clientId]);
    const bank = s.membership?.client;
    const bankSuites = bank?.suites || s.permissions?.suites || [];
    const today = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    if (s.platformAdmin && !s.clientId) {
        return (
            <div className="pf-page">
                <div className="eyebrow">{today} · PF FinCrime</div>
                <div className="ph"><div><h1>Financial crime command centre</h1><div className="sub">Choose a bank to see its command centre. Platform administrators browse every bank read-only.</div></div><div className="acts"><Link className="pbtn pri" to="/admin/platform">Banks & regions <Ic name="arrow" size={12} /></Link></div></div>
            </div>
        );
    }
    const su = d?.suites || {};
    const open = Object.values(su).reduce((a, x) => a + Number(x.open || 0), 0);
    const waiting = Object.values(su).reduce((a, x) => a + Number(x.escalated || 0) + Number(x.awaiting_gate || 0), 0);
    return (
        <div className="pf-page">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 12 }}>
                <div className="eyebrow">{today} · PF FinCrime</div>
                <div className="regsel" title="Bank"><Ic name="globe" size={15} /><span className="muted xs">Bank</span><b style={{ fontSize: 12.5, padding: '3px 4px' }}>{bank ? `${bank.name} · ${bank.country_code} · ${bank.currency}` : 'Browsing read-only'}</b></div>
            </div>
            <div className="ph"><div><h1>Financial crime command centre</h1>
                <div className="sub">One workspace for fraud and customer due diligence. Each suite keeps its own case flow; digital experts, governance, filings and the copilot are shared.</div></div>
                <div className="acts"><Link className="pbtn" to="/agents"><Ic name="agents" size={14} />Digital expert registry</Link>{bankSuites[0] && <Link className="pbtn pri" to={SUITE[bankSuites[0]].home}>Open my work <Ic name="arrow" size={12} /></Link>}</div></div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            <div className="grid g5" style={{ marginBottom: 14 }}>
                <Kpi l="Open cases · all suites" v={d ? open : '…'} d={Object.keys(su).map(k => `${su[k].open} ${k}`).join(' · ') || 'no cases yet'} />
                <Kpi l="Waiting on a human decision" v={d ? waiting : '…'} d={`escalated ${Object.values(su).reduce((a, x) => a + Number(x.escalated || 0), 0)}`} />
                <Kpi l="Digital expert runs today" v={d ? d.agent_runs.today : '…'} d={`${d?.agent_runs.total ?? 0} in total · ${d?.agent_runs.failed ?? 0} failed`} cls="up" />
                <Kpi l="Decisions recorded" v={d ? d.decisions.total : '…'} d={`${d?.decisions.today ?? 0} today`} />
                <Kpi l="Human override rate" v={d ? (d.decisions.total ? Math.round(d.decisions.overrides / d.decisions.total * 100) + '%' : '—') : '…'} d="overrides ÷ decisions" cls="up" />
            </div>
            <div className="grid g2" style={{ marginBottom: 14 }}>
                {['fraud', 'cdd'].map(k => {
                    const m = SUITE[k], x = su[k], on = bankSuites.includes(k), mine = (s.membership?.suites || s.permissions?.suites || []).includes(k);
                    if (!on) return (
                        <div key={k} className="card modcard" style={{ opacity: .6 }}>
                            <div className="mtop"><div className="mico" style={{ background: 'var(--surface-3)', color: 'var(--muted)' }}><Ic name={m.icon} size={20} /></div><div style={{ flex: 1 }}><div className="row"><b style={{ fontSize: 15 }}>{m.name}</b><Dchip t="Not subscribed" /></div><div className="muted sm">{bank?.name}</div></div></div>
                            <div className="bd muted sm" style={{ borderTop: '1px solid var(--border)', flex: 1, display: 'grid', placeItems: 'center', textAlign: 'center', padding: '36px 20px' }}>This suite is not part of the bank&apos;s subscription.</div>
                        </div>
                    );
                    const recent = (d?.recent || []).filter(c => c.suite === k).slice(0, 3);
                    return (
                        <div key={k} className="card modcard">
                            <div className="mtop"><div className="mico"><Ic name={m.icon} size={20} /></div><div style={{ flex: 1, minWidth: 0 }}><div className="row"><b style={{ fontSize: 15 }}>{m.name}</b>{chip('Suite', 'brand')}</div><div className="muted sm">{m.sub} · {bank?.name} · {bank?.currency}</div></div>{mine && <Link className="pbtn sm pri" to={m.home}>Open <Ic name="arrow" size={12} /></Link>}</div>
                            <div className="mkpis">{[['Cases', x?.total ?? 0], ['Open', x?.open ?? 0], ['Escalated', x?.escalated ?? 0], ['Closed', x?.closed ?? 0]].map(z => <div key={z[0]}><div className="l">{z[0]}</div><div className="v num">{z[1]}</div></div>)}</div>
                            <div style={{ flex: 1 }}>
                                {recent.length === 0 && <div className="empty">No open cases in this suite.</div>}
                                {recent.map(c => (
                                    <Link key={c.id} className="row" to={k === 'fraud' ? `/fraud/case` : '/cdd/home'} style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)', gap: 10, color: 'inherit' }}>
                                        <span style={{ width: 8, height: 8, borderRadius: '50%', flex: 'none', background: c.urgency === 'high' || c.vulnerability_flag ? 'var(--red)' : c.stage_status === 'escalated' ? 'var(--amber)' : 'var(--muted)' }}></span>
                                        <div style={{ flex: 1, minWidth: 0 }}><div className="b sm">{c.reference} · {fmtMoney(c.disputed_total, c.currency)}</div><div className="muted xs">{c.summary || `${c.status} · stage ${c.stage ?? 0} · ${c.stage_status || 'idle'}`}</div></div>
                                        <Ic name="arrow" size={12} />
                                    </Link>
                                ))}
                            </div>
                            <div className="xs muted" style={{ padding: '10px 16px' }}>{m.foot}</div>
                        </div>
                    );
                })}
            </div>
            {alerts && alerts.length > 0 && (
                <div className="card" style={{ marginBottom: 14, borderColor: '#FCA5A5' }}><div className="hd"><h3>Syndicates over threshold</h3><Dchip t={`${alerts.length} active`} c="red" /><div className="r"><Link className="pbtn sm" to="/fraud/intel">Open Intelligence <Ic name="arrow" size={11} /></Link></div></div>
                    <div className="bd" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
                        {alerts.slice(0, 3).map(a => (
                            <div key={a.id} className="signal" style={{ alignItems: 'flex-start' }}>
                                <div style={{ flex: 1, minWidth: 0 }}><div className="b sm">{a.name}</div><div className="muted xs">{a.n_cases} cases · {a.victims} customers · {fmtMoney(a.value, a.currency)}{a.n_open ? ` · ${a.n_open} open, ${fmtMoney(a.in_play, a.currency)} in play` : ''}</div>
                                    <Link className="pbtn sm" style={{ marginTop: 8 }} to={`/fraud/intel?party=${encodeURIComponent(a.id)}`}>See syndicate <Ic name="arrow" size={11} /></Link></div>
                            </div>))}
                    </div></div>
            )}
            <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.35fr) minmax(0,1fr)' }}>
                <div className="card"><div className="hd"><h3>Regulatory filings</h3><div className="r">{ob && <Link className="pbtn sm" to="/fraud/obligations">Obligations centre <Ic name="arrow" size={11} /></Link>}</div></div>
                    {!ob || !ob.kpis ? <div className="empty">Filings appear here when a case reaches its obligations stage. None yet.</div> : (
                        <div className="bd" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
                            {[['Overdue', ob.kpis.overdue, 'var(--red)'], ['Due today', ob.kpis.due_today, 'var(--amber)'], ['Awaiting review', ob.kpis.awaiting_review, 'var(--brand)'], ['Sent', ob.kpis.sent, 'var(--green)']].map(([l, v, c]) => (
                                <div key={l} style={{ borderLeft: `3px solid ${c}`, paddingLeft: 10 }}><div className="num" style={{ fontSize: 20, fontWeight: 700 }}>{v ?? 0}</div><div className="muted xs">{l}</div></div>))}
                        </div>)}</div>
                <div className="card"><div className="hd"><h3>Shared platform services</h3></div>
                    <div className="bd" style={{ padding: 0 }}>
                        {[['agents', 'Digital expert runtime', 'Purple Fabric digital experts, traces, retries, versions', 'From both'], ['gov', 'Governance overlay', 'Every digital expert call and decision logged with inputs, output, approver', 'From Fraud'], ['admin', 'Human-in-the-loop gates', 'Approve · Override · Escalate, authority by value', 'From both'], ['cdd', 'Voice outreach', 'Scoped customer calls with tipping-off and vulnerability guards', 'From CDD']].map(x => (
                            <div key={x[1]} className="signal"><div style={{ width: 30, height: 30, borderRadius: 8, background: 'var(--brand-soft)', color: 'var(--brand)', display: 'grid', placeItems: 'center', flex: 'none' }}><Ic name={x[0]} size={15} /></div><div style={{ flex: 1, minWidth: 0 }}><div className="b">{x[1]}</div><div className="muted sm">{x[2]}</div></div>{chip(x[3], 'line')}</div>
                        ))}
                    </div></div>
            </div>
        </div>
    );
}
