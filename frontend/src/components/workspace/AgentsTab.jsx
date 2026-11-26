/* Agents tab: what the agents did, stage by stage (layout of the reference build in code/maseko-code).
   Every stage is on one page: a progress strip, then one section per stage with its agents' cards
   and the human decision that closes it. All data, gate rules and actions are the live ones. */
import { useEffect, useState } from 'react';
import { api } from '../../auth/api.js';
import { getCached, setCached } from '../../lib/caseCache.js';
import { gateSixSummary } from './ObligationsTab.jsx';
import Icon from '../Icon.jsx';
import RichHtml from '../RichHtml.jsx';
import { AGENTS, GATE_MIN_RANK, SCREENS } from '../../data/constants.js';
import { caseState, isRestoring, rerunAgent, setActiveStageTab, takeCase } from '../../store/caseStore.js';
import { formatDuration, formatLiveClock, formatWallClock } from '../../lib/agentReports.js';
import { gateActionLabel } from '../../lib/caseSelectors.js';

/** approved | escalated | open (waiting for a person) | running | locked | skipped */
export function stageState(p, idx) {
    const s = caseState(p.id);
    if (!s) return 'locked';
    const scr = SCREENS[idx];
    // Only the agents that have a run count: with live agents a stage can run fewer than the full set
    // (stage 6 has no live Document Generator yet), and the backend decides when the gate opens.
    const ran = scr.agents.filter(ak => s.agentStatus[ak]);
    const agentsDone = (ran.length > 0 && ran.every(ak => s.agentStatus[ak] === 'done' || s.agentStatus[ak] === 'blocked')) || (idx === 1 && p.recognised);
    if (s.escalated && s.escalatedAt === idx) return 'escalated';
    if (s.gates[idx] && agentsDone) return 'approved';
    if (s.closed) return idx <= s.screenIdx && agentsDone ? 'approved' : 'skipped';
    if (idx !== s.screenIdx) return 'locked';
    const started = scr.agents.some(ak => s.agentStatus[ak]);
    if (scr.agents.some(ak => s.agentStatus[ak] === 'running') || s.stageStatus === 'running' || (started && !agentsDone)) return 'running';
    if (started && agentsDone && !s.stopped) return 'open';
    return 'locked';
}

export const STAGE_LABEL = { approved: 'Decided', escalated: 'Escalated', open: 'Waiting for your decision', running: 'Agents working', locked: 'Not reached', skipped: 'Did not run' };

function LiveTimer({ startTime }) {
    const [, tick] = useState(0);
    useEffect(() => { const id = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(id); }, []);
    return <>{formatLiveClock(startTime ? Math.max(0, Math.floor((Date.now() - startTime) / 1000)) : 0)}</>;
}

const TONE = { clean: 'green', flag: 'amber', block: 'red' };

function AgentCard({ p, agentKey, onOpenAgent, onDownloadDocuments }) {
    const meta = AGENTS[agentKey];
    const data = p.a[agentKey] || {};
    const s = caseState(p.id);
    const st = s.agentStatus[agentKey] || 'pending';
    const restoring = st === 'pending' && isRestoring(s);
    // Agents of a stage run one at a time: a queued agent waits for the one listed before it.
    const scr = SCREENS.find(x => x.agents.includes(agentKey));
    const before = scr ? scr.agents.slice(0, scr.agents.indexOf(agentKey)).filter(ak => s.agentStatus[ak] === 'running' || s.agentStatus[ak] === 'queued').pop() : null;
    const waitingOn = before && AGENTS[before] ? AGENTS[before].label : 'the agent before it';
    const finished = st === 'done' || st === 'blocked';
    const isDocGen = agentKey === 'documentGenerator';
    const tone = st === 'blocked' ? 'red' : (TONE[data.tone] || 'green');
    const open = () => { if (!finished) return; if (isDocGen) onDownloadDocuments(); else onOpenAgent(agentKey); };
    return (
        <div className={`mz-ag${finished ? ' clickable' : ''}`} data-agent={agentKey} data-status={st} onClick={open}>
            <div className="mz-ag-h">
                <span className="mz-ag-ic">{st === 'running' ? <span className="mz-spin" /> : <Icon name={meta.icon} size={14} />}</span>
                <div style={{ flex: 1, minWidth: 0 }}><div className="nm">{meta.label}</div><div className="ds">{meta.desc}</div></div>
                {st === 'pending' && <span className="mz-chip">{restoring ? 'Restoring' : 'Pending'}</span>}
                {st === 'queued' && <span className="mz-chip">Queued</span>}
                {st === 'running' && <span className="mz-chip blue"><span className="d" />Running · <LiveTimer startTime={data.startTime} /></span>}
                {finished && <span className={`mz-chip ${tone}`}><span className="d" />{st === 'blocked' ? 'Gate closed' : isDocGen ? 'Ready' : tone === 'green' ? 'Done' : 'Flagged'}</span>}
            </div>
            {st === 'pending' && <div className="mz-wait">{restoring ? 'Rebuilding this agent’s result…' : 'Waiting on the stage before it.'}</div>}
            {st === 'queued' && <div className="mz-wait">Waiting for {waitingOn} to finish. Its timer starts when it starts.</div>}
            {st === 'running' && <div className="mz-thinking"><span className="mz-spin" />{isDocGen ? 'Generating the document package…' : 'Reading the evidence and reasoning…'}</div>}
            {finished && (
                <>
                    <div className="mz-row"><div className="k">Found</div><div className={`v find ${tone}`}>{isDocGen && st === 'done' ? 'Document package ready' : data.finding}</div></div>
                    <div className="mz-row"><div className="k">Summary</div>{isDocGen && st === 'done'
                        ? <div className="v">The case filings and written determination are drafted and ready to download.</div>
                        : <RichHtml className="v" html={data.desc} />}</div>
                    {!isDocGen && Array.isArray(data.facts) && data.facts.length > 0 && (
                        <dl className="mz-kf" aria-label="Key facts">
                            {data.facts.map(f => <div className={`f${String(f.v).length > 20 ? ' wide' : ''}`} key={f.k}><dt>{f.k}</dt><dd>{f.v}</dd></div>)}
                        </dl>
                    )}
                    <div className="mz-ag-f" onClick={e => e.stopPropagation()}>
                        <span>{meta.tier === 'reasoning' ? 'Reasoning tier' : 'Standard tier'}{data.elapsedSeconds ? ` · ran in ${formatDuration(data.elapsedSeconds)}` : ''}{data.completedAt ? ` · ${formatWallClock(data.completedAt)}` : ''}</span>
                        <span style={{ display: 'inline-flex', gap: 12 }}>
                            {isDocGen
                                ? <button className="mz-link" onClick={onDownloadDocuments}><Icon name="download" size={12} />Download PDF</button>
                                : <button className="mz-link" onClick={() => onOpenAgent(agentKey)}><Icon name="search" size={12} />View full output</button>}
                            <button className="mz-link" title="Rerun this agent" onClick={() => rerunAgent(p, agentKey)}><Icon name="refresh" size={12} />Rerun</button>
                        </span>
                    </div>
                </>
            )}
        </div>
    );
}

/* The human decision that closes a stage: recorded, waiting (with the live permission rules), escalated, or not yet. */
function HumanDecision({ p, idx, state, user, onOpenGate }) {
    const s = caseState(p.id);
    const scr = SCREENS[idx];
    if (state === 'approved') {
        return (
            <div className="mz-human approved"><Icon name="check" size={14} /><b>Human decision</b>
                <span>{gateActionLabel(s.gates[idx]) || 'Decided'} by {s.gateApprover[idx] || 'Unknown'}{s.gateDecidedAt[idx] ? ` · ${formatWallClock(s.gateDecidedAt[idx])}` : ''}</span>
                {s.gateReason[idx] && <span className="why">“{s.gateReason[idx]}”</span>}
            </div>
        );
    }
    if (state === 'escalated') {
        return (
            <div className="mz-human escalated"><Icon name="alert" size={14} /><b>Escalated</b>
                <span>{s.escalatedTo ? `With ${s.escalatedTo}.` : 'Waiting for a senior case handler to take it.'}</span>
                {s.allowed && s.allowed.take && <span className="acts"><button className="mz-btn sm" disabled={!!s.busy} onClick={() => takeCase(p)}>Take over and decide</button></span>}
            </div>
        );
    }
    if (state === 'open') {
        const recognition = idx === 1 && p.recognised;
        const here = s.activeStageTab === idx;
        return (
            <div className="mz-human open"><Icon name="user" size={14} /><b>Human decision</b>
                <span>{recognition ? 'Recognised as the customer\u2019s own: approving closes the case as deflected.' : `Waiting for you · ${scr.gateRole}${scr.gateAuthority ? ` · ${scr.gateAuthority.toLowerCase()}` : ''}`}</span>
                <span className="acts">{here ? <span className="mz-hint">Decide in the panel on the right →</span> : <button className="mz-btn sm" onClick={() => setActiveStageTab(p, idx)}>Review &amp; decide</button>}</span>
            </div>
        );
    }
    if (state === 'running') return <div className="mz-human"><Icon name="user" size={14} /><b>Human decision</b><span>Opens when the agents finish.</span></div>;
    if (state === 'skipped') return <div className="mz-human"><Icon name="user" size={14} /><b>Human decision</b><span>This stage did not run for this case.</span></div>;
    return <div className="mz-human"><Icon name="clock" size={14} /><b>Human decision</b><span>{s.stopped ? 'The case is stopped. Rerun it to continue.' : 'Locked until the stage before it is decided.'}</span></div>;
}

const STATE_CHIP = {
    approved: s => <span className="mz-chip green"><span className="d" />{s}</span>,
    escalated: () => <span className="mz-chip red"><span className="d" />Escalated</span>,
    open: () => <span className="mz-chip gold"><span className="d" />Waiting for a decision</span>,
    running: () => <span className="mz-chip blue"><span className="d" />Agents running</span>,
    locked: () => <span className="mz-chip">Not reached</span>,
    skipped: () => <span className="mz-chip">Did not run</span>,
};

export default function AgentsTab({ p, user, onOpenAgent, onOpenGate, onDownloadDocuments }) {
    const s = caseState(p.id);
    const states = SCREENS.map((_, i) => stageState(p, i));
    const decided = states.filter(x => x === 'approved').length;
    const ran = Object.keys(s.agentStatus || {}).filter(ak => s.agentStatus[ak] === 'done' || s.agentStatus[ak] === 'blocked').length;
    const jump = i => { setActiveStageTab(p, i); const el = document.getElementById(`mz-st-${i + 1}`); if (el) { el.open = true; el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } };
    return (
        <div className="mz-journey">
            <div className="mz-jhead"><div style={{ flex: 1, minWidth: 240 }}><div className="t">What the agents did, stage by stage</div>
                <div className="s">Each stage runs one or two agents, and each says what it found. A person decides before the stage closes.</div></div></div>
            <div className="mz-prog">
                {SCREENS.map((scr, i) => <a key={scr.id} className={states[i]} title={STAGE_LABEL[states[i]]} onClick={() => jump(i)}><span>0{scr.n}</span>{scr.title}</a>)}
            </div>
            <div className="mz-count-line">{decided} of 6 stages decided · {ran} agent{ran === 1 ? '' : 's'} have run on this case</div>
            {SCREENS.map((scr, i) => {
                const state = states[i];
                const deflected = i === 1 && p.recognised && (s.screenIdx >= 1 || s.closed);
                return (
                    <details key={scr.id} className={`mz-st ${state}${s.activeStageTab === i ? ' sel' : ''}`} id={`mz-st-${scr.n}`} open={state !== 'locked' && state !== 'skipped'}>
                        <summary onClick={() => setActiveStageTab(p, i)}>
                            <span className="jn">0{scr.n}</span>
                            <div className="stt" style={{ flex: 1, minWidth: 0 }}><b>{deflected ? 'Recognition Review' : scr.title}</b><small>{deflected ? 'Proceed as fraud, or show the customer' : scr.sub}</small></div>
                            {STATE_CHIP[state](gateActionLabel(s.gates[i]) || 'Decided')}
                            <span className="jcar"><Icon name="arrowRight" size={13} /></span>
                        </summary>
                        <div className="mz-jbody">
                            {deflected ? (
                                <div className="mz-callout green"><b>Case deflected: recognised as the customer&apos;s own</b>{(p.a.recognitionCheck && p.a.recognitionCheck.finding) || 'The disputed items are the customer’s own spend.'} Stages 03 to 06 do not run for a deflected case.</div>
                            ) : (
                                <div className="mz-agents">{scr.agents.map(ak => <AgentCard key={ak} p={p} agentKey={ak} onOpenAgent={onOpenAgent} onDownloadDocuments={onDownloadDocuments} />)}</div>
                            )}
                            <HumanDecision p={p} idx={i} state={state} user={user} onOpenGate={onOpenGate} />
                        </div>
                    </details>
                );
            })}
        </div>
    );
}


/* ---------------------------------------------------------------- the decision panel (right side) */
const STATE_HEAD = { approved: 'done', escalated: 'esc', open: '', running: 'run', locked: 'lock', skipped: 'lock' };

function Mark({ ok }) { return <span className={`mz-mark ${ok ? 'ok' : 'warn'}`}>{ok ? <Icon name="check" size={11} /> : '!'}</span>; }

export function DecisionPanel({ p, user, onOpenGate }) {
    const s = caseState(p.id);
    const idx = s.activeStageTab !== undefined && s.activeStageTab !== null ? s.activeStageTab : s.screenIdx;
    const scr = SCREENS[idx];
    const state = stageState(p, idx);
    const deflected = idx === 1 && p.recognised;
    const findings = scr.agents.filter(ak => s.agentStatus[ak] === 'done' || s.agentStatus[ak] === 'blocked');
    const [ob, setOb] = useState(() => getCached(p.id, 'obligations') || null);
    useEffect(() => {
        if (idx !== 5) return undefined;
        let alive = true;
        const c = getCached(p.id, 'obligations'); if (c) setOb(c);
        api(`/api/cases/${encodeURIComponent(p.id)}/obligations`).then(d => { setCached(p.id, 'obligations', d); if (alive) setOb(d); }).catch(() => {});
        return () => { alive = false; };
    }, [p.id, idx, s.stage, s.stageStatus]);
    const six = idx === 5 && ob ? gateSixSummary(ob) : null;

    const allowedGates = s.allowed && s.allowed.gates;
    const mayApprove = allowedGates ? !!allowedGates[idx + 1] : !!(user && user.rank >= GATE_MIN_RANK[idx]);
    const mayEscalate = s.allowed && s.allowed.escalate !== undefined ? !!s.allowed.escalate : true;
    const busy = !!s.busy;
    const tone = { clean: 'green', flag: 'amber', block: 'red' };

    return (
        <div className="mz-gate" data-state={state}>
            <div className={`mz-gate-h ${STATE_HEAD[state]}`}>
                <div className="row1"><span className="eyebrow">Gate 0{scr.n} · {scr.gateRole}</span>{STATE_CHIP[state](gateActionLabel(s.gates[idx]) || 'Decided')}</div>
                <div className="ttl">{deflected ? 'Recognition review' : scr.title}</div>
                <div className="sub">{deflected ? 'Proceed as fraud, or show the customer' : scr.sub} · agents: {scr.agents.map(ak => AGENTS[ak].label).join(', ')}</div>
            </div>
            <div className="mz-gate-b">
                {(state === 'approved' || state === 'escalated') && (
                    <div className={`mz-callout ${state === 'approved' ? 'green' : 'red'}`}>
                        <b>{gateActionLabel(s.gates[idx]) || 'Escalated'}{s.gateDecidedAt[idx] ? ` ${formatWallClock(s.gateDecidedAt[idx])}` : ''} by {s.gateApprover[idx] || s.escalatedTo || 'Unknown'}</b>
                        {s.gateReason[idx] ? `“${s.gateReason[idx]}”` : state === 'escalated' ? (s.escalatedTo ? `With ${s.escalatedTo}.` : 'Waiting for a senior case handler to take it.') : 'No reason recorded.'}
                    </div>
                )}
                {state === 'running' && <div className="mz-callout blue"><b>Agents are still working</b>The decision opens as soon as every agent on this stage has finished.</div>}
                {state === 'locked' && <div className="mz-callout">{s.stopped ? 'The case is stopped. Rerun it to continue.' : Object.keys(s.agentStatus || {}).length === 0 ? 'The agents have not started on this case yet. Press Start case.' : `Locked until gate 0${idx} is decided.`}</div>}
                {state === 'skipped' && <div className="mz-callout">This stage did not run for this case.</div>}
                {deflected && state !== 'locked' && <div className="mz-callout green" style={{ marginTop: 10 }}><b>Recognised as the customer&apos;s own</b>Approving here closes the case as deflected. Stages 03 to 06 do not run.</div>}

                {six && !six.provisional && (state === 'open' || state === 'escalated') && (
                    <>
                        <div className="mz-eyebrow">Before you close the case</div>
                        <ul className="mz-check">
                            <li><Mark ok={!six.statutory} /> Statutory filings owed: {six.statutory} open</li>
                            <li><Mark ok={six.total === 0 || six.signed === six.total} /> Documents signed: {six.signed} of {six.total}</li>
                            <li><Mark ok={!six.decisions} /> Decisions pending: {six.decisions}</li>
                        </ul>
                        <div className="mz-note">Approving closes the case; unsigned documents stay open in the Obligations centre.</div>
                    </>
                )}

                {findings.length > 0 && !deflected && (
                    <>
                        <div className="mz-eyebrow">{state === 'open' ? 'Recommendation' : 'What the agents found'}</div>
                        {findings.map(ak => {
                            const d = p.a[ak] || {};
                            const t = s.agentStatus[ak] === 'blocked' ? 'red' : (tone[d.tone] || 'green');
                            return (
                                <div key={ak} className="mz-route">
                                    <div className="rtop"><b>{AGENTS[ak].label}</b><span className={`mz-chip ${t}`}>{s.agentStatus[ak] === 'blocked' ? 'Gate closed' : t === 'green' ? 'Clear' : 'Flagged'}</span></div>
                                    <div className="rtxt">{ak === 'documentGenerator' ? 'Document package ready to download.' : d.finding}</div>
                                </div>
                            );
                        })}
                    </>
                )}
                {state === 'open' && (
                    <>
                        {scr.gateAuthority && <div className="mz-note">{scr.gateAuthority}.</div>}
                        {!mayApprove && <div className="mz-callout amber" style={{ marginTop: 10 }}><b>Needs {GATE_MIN_RANK[idx] >= 3 ? 'a senior case handler or the client administrator' : scr.gateRole}</b>You are signed in as {user ? user.name : 'someone else'}. You can escalate it.</div>}
                        <div className="mz-callout gold" style={{ marginTop: 10 }}><b>A person decides</b>Agents recommend. Your name, the time and your reason are recorded against this decision.</div>
                    </>
                )}
            </div>
            {state === 'escalated' && s.allowed && s.allowed.take && (
                <div className="mz-gate-f"><button className="mz-btn pri" disabled={busy} onClick={() => takeCase(p)}>Take over and decide</button></div>
            )}
            {state === 'open' && (
                <div className="mz-gate-f">
                    <button className="mz-btn ok" disabled={busy || !mayApprove} title={mayApprove ? '' : 'Your role or authority cannot approve this gate'} onClick={() => onOpenGate(idx, 'approve')}><Icon name="check" size={13} />{idx === 5 ? 'Approve and close case' : 'Approve'}</button>
                    <button className="mz-btn" disabled={busy || !mayApprove} onClick={() => onOpenGate(idx, 'override')}>Override…</button>
                    <button className="mz-btn warn" disabled={busy || !mayEscalate} onClick={() => onOpenGate(idx, 'escalate')}>Escalate</button>
                </div>
            )}
        </div>
    );
}
