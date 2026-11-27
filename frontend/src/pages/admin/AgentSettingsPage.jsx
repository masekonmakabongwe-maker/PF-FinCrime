/* Agent settings: which agents are running, and one button to put a bank's demo cases
   back to the state before any agent ran (for the next demo). */
import { useCallback, useEffect, useState } from 'react';
import { Crumb, Dchip } from '../../shell/Shell.jsx';
import Ic from '../../shell/icons.jsx';
import { api } from '../../auth/api.js';

const STAGE = ['Not started', 'Case Summary', 'Fraud Assessment', 'Recovery Assessment', 'Customer Position', 'Recovery Actions', 'Obligations & Closure'];
const stageText = c => (c.stage > 0 ? `Stage ${c.stage}: ${STAGE[c.stage] || ''}${c.stage_status === 'closed' ? ' (closed)' : ''}` : 'Not started');

function ResetModal({ target, onClose, onDone }) {
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const all = !target.client_id;
    const go = async () => {
        setBusy(true); setErr('');
        try { onDone(await api('/api/admin/agent-settings/reset', { method: 'POST', body: { client_id: target.client_id || null, confirm: true } })); }
        catch (e) { setErr(e.message); setBusy(false); }
    };
    return (
        <>
            <div className="pf-scrim on" onClick={onClose}></div>
            <div className="pf-modal on">
                <div className="mh"><div className="eyebrow">Agent settings</div><h3 style={{ margin: '4px 0 0' }}>Reset {all ? 'every region' : target.name}?</h3></div>
                <div className="mb">
                    <p style={{ margin: 0 }}>{target.demo_cases} demo {target.demo_cases === 1 ? 'case goes' : 'cases go'} back to <b>not started</b>.</p>
                    <ul className="muted sm" style={{ margin: '8px 0 0', paddingLeft: 18, lineHeight: 1.6 }}>
                        <li>Removed: every agent output, the gate decisions, requests and replies on the money trail, generated documents, obligations and customer messages for those cases.</li>
                        <li>Kept: the cases themselves, the bank’s own records, your users and policies{target.history_cases ? `, and the ${target.history_cases} history cases` : ''}.</li>
                        <li>This cannot be undone. Case runs already spent are not given back.</li>
                    </ul>
                    {err && <div className="lerr" style={{ marginTop: 10 }}>{err}</div>}
                </div>
                <div className="mf"><button className="pbtn" onClick={onClose}>Cancel</button><button className="pbtn pri" style={{ background: 'var(--red)', borderColor: 'var(--red)' }} disabled={busy} onClick={go}>{busy ? 'Resetting…' : 'Reset agent outputs'}</button></div>
            </div>
        </>
    );
}

export default function AgentSettingsPage() {
    const [data, setData] = useState(null);
    const [target, setTarget] = useState(null);
    const [msg, setMsg] = useState('');
    const [err, setErr] = useState('');
    const load = useCallback(() => api('/api/admin/agent-settings').then(setData).catch(e => setErr(e.message)), []);
    useEffect(() => { load(); }, [load]);
    const banks = data?.banks || [];
    const totals = banks.reduce((t, b) => ({ demo_cases: t.demo_cases + b.demo_cases, started: t.started + b.started, history_cases: t.history_cases + b.history_cases }), { demo_cases: 0, started: 0, history_cases: 0 });
    const done = res => { setTarget(null); setMsg(`${res.cases} ${res.cases === 1 ? 'case is' : 'cases are'} back to not started${res.reset.length > 1 ? ` across ${res.reset.length} banks` : res.reset[0] ? ` at ${res.reset[0].name}` : ''}.`); load(); };

    return (
        <div className="pf-page">
            <div className="ph">
                <div><Crumb root="Admin console" rootTo="/admin/home" t="Agent settings" /><h1>Agent settings</h1>
                    <div className="sub">Which agents run a case, and a reset for the demo cases between demos.</div></div>
                {data?.can_reset && banks.length > 1 && <div className="acts"><button className="pbtn" disabled={!totals.started} onClick={() => setTarget({ name: 'every region', ...totals })}>Reset every region</button></div>}
            </div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            {msg && <div className="callout green" style={{ marginBottom: 14 }}>{msg}</div>}
            {data && (
                <div className="card" style={{ marginBottom: 14 }}><div className="hd"><h3>Agents</h3><Dchip t={data.mode === 'live' ? 'Live' : 'Mock'} c={data.mode === 'live' ? 'green' : 'amber'} /></div><div className="bd">
                    <p className="sm" style={{ margin: 0 }}>{data.mode === 'live'
                        ? 'Cases are run by the live Purple Fabric agents. Each agent gets the case reference, and the region and bank of the person signed in.'
                        : 'Cases replay stored agent outputs (mock mode). Set AGENT_MODE=live in the backend settings to call the Purple Fabric agents.'}</p>
                </div></div>
            )}
            <div className="grid g3">
                {banks.map(b => (
                    <div className="card" key={b.client_id}><div className="hd"><h3>{b.name}</h3>{b.region && <Dchip t={b.region} />}</div><div className="bd">
                        <dl className="kv"><dt>Demo cases</dt><dd>{b.demo_cases}</dd><dt>Already run</dt><dd>{b.started}</dd><dt>Agent outputs stored</dt><dd>{b.agent_runs}</dd>{b.history_cases > 0 && <><dt>History cases (kept)</dt><dd>{b.history_cases}</dd></>}</dl>
                        {b.cases.length > 0 && <table className="tbl" style={{ marginTop: 10 }}><tbody>{b.cases.map(c => <tr key={c.reference}><td className="mono" style={{ whiteSpace: 'nowrap' }}>{c.reference}</td><td className="muted sm">{stageText(c)}</td></tr>)}</tbody></table>}
                        {b.demo_cases === 0 && <div className="muted sm" style={{ marginTop: 8 }}>This bank has no demo cases.</div>}
                        {data.can_reset && <div className="row" style={{ marginTop: 14 }}>
                            <button className="pbtn pri" disabled={!b.started && !b.agent_runs} onClick={() => setTarget(b)}><Ic name="rec" size={14} />Reset agent outputs</button>
                            {!b.started && !b.agent_runs && b.demo_cases > 0 && <span className="muted xs">Nothing to reset: no case has been run.</span>}
                        </div>}
                    </div></div>
                ))}
            </div>
            {target && <ResetModal target={target} onClose={() => setTarget(null)} onDone={done} />}
        </div>
    );
}
