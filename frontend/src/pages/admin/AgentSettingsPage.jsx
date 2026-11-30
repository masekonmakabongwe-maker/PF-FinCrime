/* Agent settings: which agents are running, a button to put a bank's demo cases back to
   the state before any digital expert ran (for the next demo), and per case "Delete runs": every
   digital expert run of that one case and what the runs produced are removed, and the case starts
   again from the first stage for the handlers and the client. */
import { useCallback, useEffect, useState } from 'react';
import { Crumb, Dchip } from '../../shell/Shell.jsx';
import Ic from '../../shell/icons.jsx';
import { api } from '../../auth/api.js';
import '../../styles/agent-settings.css';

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
                <div className="mh"><div className="eyebrow">Digital expert settings</div><h3 style={{ margin: '4px 0 0' }}>Reset {all ? 'every region' : target.name}?</h3></div>
                <div className="mb">
                    <p style={{ margin: 0 }}>{target.demo_cases} demo {target.demo_cases === 1 ? 'case goes' : 'cases go'} back to <b>not started</b>.</p>
                    <ul className="muted sm" style={{ margin: '8px 0 0', paddingLeft: 18, lineHeight: 1.6 }}>
                        <li>Removed: every digital expert output, the gate decisions, requests and replies on the money trail, generated documents, obligations and customer messages for those cases.</li>
                        <li>Kept: the cases themselves, the bank’s own records, your users and policies{target.history_cases ? `, and the ${target.history_cases} history cases` : ''}.</li>
                        <li>This cannot be undone. Case runs already spent are not given back.</li>
                    </ul>
                    {err && <div className="lerr" style={{ marginTop: 10 }}>{err}</div>}
                </div>
                <div className="mf"><button className="pbtn" onClick={onClose}>Cancel</button><button className="pbtn pri" style={{ background: 'var(--red)', borderColor: 'var(--red)' }} disabled={busy} onClick={go}>{busy ? 'Resetting…' : 'Reset digital expert outputs'}</button></div>
            </div>
        </>
    );
}

const when = v => (v ? new Date(v).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–');

/* One row per case with what agent_runs holds for it. */
function RunTable({ rows, onDelete }) {
    return (
        <table className="tbl as-tbl">
            <thead><tr><th>Case</th><th>Stage</th><th className="num">Digital expert runs</th><th>Outcome</th><th className="num">Digital experts</th><th>Last run</th>{onDelete && <th></th>}</tr></thead>
            <tbody>{rows.map(c => (
                <tr key={c.id}>
                    <td className="mono" style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{c.reference}</td>
                    <td className="sm">{stageText(c)}</td>
                    <td className="num">{c.runs || <span className="muted">0</span>}</td>
                    <td>{c.runs ? <div className="as-out">{c.succeeded > 0 && <Dchip t={`${c.succeeded} succeeded`} c="green" />}{c.failed > 0 && <Dchip t={`${c.failed} failed`} c="red" />}{c.running > 0 && <Dchip t={`${c.running} running`} c="amber" />}</div> : <span className="muted sm">Not run</span>}</td>
                    <td className="num">{c.agents || <span className="muted">–</span>}</td>
                    <td className="muted sm" style={{ whiteSpace: 'nowrap' }}>{when(c.last_run)}</td>
                    {onDelete && <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}><button className="pbtn sm ghost" style={{ color: 'var(--red)' }} disabled={!c.runs && !c.stage} title={!c.runs && !c.stage ? 'Not run yet: nothing to delete' : 'Delete every digital expert run of this case and start it again'} onClick={() => onDelete(c)}>Delete runs</button></td>}
                </tr>
            ))}</tbody>
        </table>
    );
}

function CaseResetModal({ c, bank, onClose, onDone }) {
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const go = async () => {
        setBusy(true); setErr('');
        try { onDone(await api('/api/admin/agent-settings/reset-case', { method: 'POST', body: { case_id: c.id, confirm: true } })); }
        catch (e) { setErr(e.message); setBusy(false); }
    };
    return (
        <>
            <div className="pf-scrim on" onClick={onClose}></div>
            <div className="pf-modal on">
                <div className="mh"><div className="eyebrow">{bank.name} · Digital expert settings</div><h3 style={{ margin: '4px 0 0' }}>Delete the runs of <span className="mono">{c.reference}</span>?</h3></div>
                <div className="mb">
                    <p style={{ margin: 0 }}>The case goes back to <b>not started</b>. Handlers and the client see it as a new case and start again from stage 1.</p>
                    <ul className="muted sm" style={{ margin: '8px 0 0', paddingLeft: 18, lineHeight: 1.6 }}>
                        <li>Removed: {c.runs ? <b>{c.runs} digital expert {c.runs === 1 ? 'run' : 'runs'}</b> : 'the digital expert runs'} of this case (live and mock), its gate decisions, money-trail requests and replies, generated documents, obligations and customer messages.</li>
                        <li>Kept: the case itself and the bank’s own records for it.</li>
                        <li>This cannot be undone.</li>
                    </ul>
                    {err && <div className="lerr" style={{ marginTop: 10 }}>{err}</div>}
                </div>
                <div className="mf"><button className="pbtn" onClick={onClose}>Cancel</button><button className="pbtn pri" style={{ background: 'var(--red)', borderColor: 'var(--red)' }} disabled={busy} onClick={go}>{busy ? 'Deleting…' : 'Delete runs'}</button></div>
            </div>
        </>
    );
}

export default function AgentSettingsPage() {
    const [data, setData] = useState(null);
    const [target, setTarget] = useState(null);
    const [one, setOne] = useState(null);           // { c, bank }: the case whose runs are being deleted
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
                <div><Crumb root="Admin console" rootTo="/admin/home" t="Digital expert settings" /><h1>Digital expert settings</h1>
                    <div className="sub">Which digital experts run a case, a reset for the demo cases between demos, and “Delete runs” to start one case again from the first stage.</div></div>
                {data?.can_reset && banks.length > 1 && <div className="acts"><button className="pbtn" disabled={!totals.started} onClick={() => setTarget({ name: 'every region', ...totals })}>Reset every region</button></div>}
            </div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            {msg && <div className="callout green" style={{ marginBottom: 14 }}>{msg}</div>}
            {data && (
                <div className="card" style={{ marginBottom: 14 }}><div className="hd"><h3>Digital experts</h3><Dchip t={data.mode === 'live' ? 'Live' : 'Mock'} c={data.mode === 'live' ? 'green' : 'amber'} /></div><div className="bd">
                    <p className="sm" style={{ margin: 0 }}>{data.mode === 'live'
                        ? 'Cases are run by the live Purple Fabric digital experts. Each digital expert gets the case reference, and the region and bank of the person signed in.'
                        : 'Cases replay stored digital expert outputs (mock mode). Set AGENT_MODE=live in the backend settings to call the Purple Fabric digital experts.'}</p>
                </div></div>
            )}
            <div className="as-banks">
                {banks.map(b => (
                    <div className="card" key={b.client_id}>
                        <div className="hd"><h3>{b.name}</h3>{b.region && <Dchip t={b.region} />}
                            <div className="as-sum"><span><b>{b.demo_cases}</b> demo cases</span><span><b>{b.started}</b> started</span><span><b>{b.agent_runs}</b> digital expert runs</span>{b.history_cases > 0 && <span><b>{b.history_cases}</b> history (kept)</span>}</div>
                            {data.can_reset && <button className="pbtn sm" style={{ marginLeft: 'auto' }} disabled={!b.started && !b.agent_runs} title={!b.started && !b.agent_runs ? 'Nothing to reset: no case has been run' : 'Every demo case of this bank back to not started'} onClick={() => setTarget(b)}><Ic name="rec" size={14} />Reset all demo cases</button>}
                        </div>
                        <div className="bd" style={{ overflowX: 'auto' }}>
                            {b.cases.length === 0 ? <div className="muted sm">This bank has no demo cases.</div> : <RunTable rows={b.cases} onDelete={data.can_reset ? c => { setMsg(''); setOne({ c, bank: b }); } : null} />}
                            {b.history?.length > 0 && (
                                <details className="as-hist">
                                    <summary>History cases ({b.history.length}) · kept for Intelligence and the recovery curves, cannot be reset</summary>
                                    <RunTable rows={b.history} />
                                </details>
                            )}
                        </div>
                    </div>
                ))}
            </div>
            {one && <CaseResetModal c={one.c} bank={one.bank} onClose={() => setOne(null)} onDone={res => { setOne(null); setMsg(`${res.reference} is back to not started: ${res.agent_runs} digital expert ${res.agent_runs === 1 ? 'run' : 'runs'} deleted.`); load(); }} />}
            {target && <ResetModal target={target} onClose={() => setTarget(null)} onDone={done} />}
        </div>
    );
}
