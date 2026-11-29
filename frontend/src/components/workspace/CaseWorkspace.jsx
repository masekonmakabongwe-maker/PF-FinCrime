import { useEffect, useState } from 'react';
import LinkedFlag from './LinkedFlag.jsx';
import { getCached, prefetchCase, setCached } from '../../lib/caseCache.js';
import { api } from '../../auth/api.js';
import Icon from '../Icon.jsx';
import AgentsTab, { stageState } from './AgentsTab.jsx';
import '../../styles/workspace-mz.css';
import TimelineTab from './TimelineTab.jsx';          // platform feature F1 (reads the database)
import MoneyTrailTab from './MoneyTrailTab.jsx';      // platform feature F2 (reads the database)
import ObligationsTab from './ObligationsTab.jsx';    // platform feature F3 (reads the database)
import CommunicationTab from './CommunicationTab.jsx';  // every email on the case
import { downloadGeneratedDocumentsPdf } from './caseExports.jsx';
import { SCREENS } from '../../data/constants.js';
import { useCaseStore, caseState, findFiller, findPersona, isRestoring, autoStartCase, setActiveStageTab, startCaseIfNew, stopCase } from '../../store/caseStore.js';
import { useTick } from '../../hooks/useTick.js';
import { formatWallClock } from '../../lib/agentReports.js';
import {
    formatSlaCountdown, getLiveCaseInfo, getLiveVulnerability, isGenuinelyDone, slaInfo,
} from '../../lib/caseSelectors.js';

const TABS = [
    { id: 'agents', label: 'Decision gate', panelId: 'wbScroll' },
    { id: 'timeline', label: 'Forensic timeline', panelId: 'wbTimelinePanel' },
    { id: 'money', label: 'Money trail', panelId: 'wbMoneyPanel' },
    { id: 'obligations', label: 'Obligations', panelId: 'wbObligationsPanel' },
    { id: 'communication', label: 'Communication', panelId: 'wbCommunicationPanel' },
];

// Drafts waiting to be sent plus customer replies not yet read, from the server thread.
function ThreadBadge({ caseId }) {
    const [n, setN] = useState(() => { const c = getCached(caseId, 'messages'); return c ? (c.drafts || 0) + (c.unread || 0) : 0; });
    useEffect(() => {
        let alive = true;
        const tick = () => api(`/api/cases/${encodeURIComponent(caseId)}/messages`).then(d => { setCached(caseId, 'messages', d); if (alive) setN((d.drafts || 0) + (d.unread || 0)); }).catch(() => {});
        if (caseId) { tick(); }
        const t = setInterval(tick, 30000);
        return () => { alive = false; clearInterval(t); };
    }, [caseId]);
    return <span className={`tb-badge${n ? ' has-drafts' : ''}`} id="threadBadge" title={`${n} to review`}>{n}</span>;
}

function HeaderPills({ p }) {
    const s = caseState(p.id);
    const urgency = isGenuinelyDone(p, 'caseIntake') && s.urgencyLevel ? s.urgencyLevel : null;
    return (
        <div className="mz-pills" id="dPills">
            {p.archetype && <span className="mz-pill solid">{p.archetype}</span>}
            {urgency ? <span className={`mz-pill ${urgency.toLowerCase() === 'high' || urgency.toLowerCase() === 'critical' ? 'red' : urgency.toLowerCase() === 'medium' ? 'amber' : 'green'}`}>{urgency} urgency</span> : <span className="mz-pill">Urgency after Case Intake</span>}
            {getLiveVulnerability(p) === true && <span className="mz-pill red">Vulnerable customer</span>}
            <LinkedFlag caseRef={p.id} />
        </div>
    );
}

function RunStrip({ p }) {
    const s = caseState(p.id);
    const scr = SCREENS[s.screenIdx];
    if (s.closed) return <div className="mz-run green" id="dStatusBanner"><Icon name="check" size={14} /><b>Closed.</b><span>{p.recognised ? 'Deflected: recognised as the customer’s own.' : 'Every stage decided.'}</span></div>;
    if (s.escalated) { const e = SCREENS[s.escalatedAt]; return <div className="mz-run red" id="dStatusBanner"><Icon name="alert" size={14} /><b>Escalated at stage 0{e.n} · {e.title}.</b><span>Waiting for a senior decision; no digital expert moves it on.</span></div>; }
    if (s.stopped) return <div className="mz-run red" id="dStatusBanner"><Icon name="alert" size={14} /><b>Stopped at stage 0{scr.n} · {scr.title}.</b><span>Rerun the case to start again.</span></div>;
    if (isRestoring(s)) return <div className="mz-run" id="dStatusBanner"><span className="mz-spin" /><b>Restoring stage {s.stage}.</b><span>The digital expert results are being rebuilt.</span></div>;
    if (!s.stage || Object.keys(s.agentStatus).length === 0) {
        const limited = s.allowed && s.allowed.start === false && s.allowed.start_blocked_by === 'case_run_limit';
        return <div className="mz-run" id="dStatusBanner"><Icon name="clock" size={14} /><b>Not started.</b><span>{s.busy === 'Start case' ? 'Starting Case Intake…' : limited ? 'Case-run limit reached: ask your client admin.' : s.allowed && s.allowed.start === true ? 'The case starts by itself when you open it. If it has not, press Start case.' : 'You have read-only access to this case.'}</span></div>;
    }
    const anyRunning = Object.values(s.agentStatus).some(st => st === 'running' || st === 'queued');
    if (!anyRunning && s.stageStatus === 'awaiting_gate') return <div className="mz-run open" id="dStatusBanner"><Icon name="user" size={14} /><b>Stage 0{scr.n} · {scr.title}</b><span>waiting for your decision · {scr.sub}</span></div>;
    return <div className="mz-run" id="dStatusBanner"><span className="mz-spin" /><b>Stage 0{scr.n} · {scr.title}</b><span>digital experts working · {scr.sub}</span></div>;
}

const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();

/**
 * Single-case workspace. A real case shows the agent pipeline and its tabs;
 * a filler case (queue volume only) shows a read-only placeholder.
 */
export default function CaseWorkspace({ caseId, user, tab, onTabChange, onBack, onOpenThread, onOpenAgent, onOpenGate, onRerun }) {
    useEffect(() => { if (caseId) prefetchCase(caseId, api); }, [caseId]);   // every tab's data once, in parallel
    useCaseStore();
    useTick(60000, !!caseId); // keeps the SLA pill current
    const p = caseId ? findPersona(caseId) : null;
    const filler = caseId && !p ? findFiller(caseId) : null;
    const s = p ? caseState(p.id) : null;
    const activeTab = p && TABS.some(t => t.id === tab) ? tab : 'agents';
    // Opening a case starts it: Case Intake begins as soon as the case is on screen.
    const notStarted = !!(s && !s.closed && (s.stage || 0) === 0 && Object.keys(s.agentStatus).length === 0);
    useEffect(() => { if (p && notStarted) autoStartCase(p.id); }, [p && p.id, notStarted]);   // eslint-disable-line react-hooks/exhaustive-deps

    const rerun = () => onRerun();   // the whole case; the suite asks for confirmation first (RerunConfirmModal)

    // Case Intake's figures once it has run; the case row's until then.
    const live = p ? getLiveCaseInfo(p) : null;
    const info = p
        ? { amount: live.amount !== '—' ? live.amount : (p.amount || '—'), channel: live.channel !== '—' ? live.channel : (p.channel || '—') }
        : { amount: 'Not yet reported', channel: '—' };

    let tabBody = null;
    if (filler) tabBody = <div className="filler-empty">No digital expert activity for this case.</div>;
    else if (p && activeTab === 'agents') tabBody = <AgentsTab p={p} user={user} onOpenAgent={onOpenAgent} onOpenGate={onOpenGate} onRerun={onRerun} onDownloadDocuments={() => downloadGeneratedDocumentsPdf(p)} />;
    else if (p && activeTab === 'timeline') tabBody = <TimelineTab caseId={p.id} />;
    else if (p && activeTab === 'money') tabBody = <MoneyTrailTab caseId={p.id} stage={s ? s.stage : 0} />;
    else if (p && activeTab === 'communication') tabBody = <CommunicationTab caseId={p.id} onOpenMoneyTrail={() => onTabChange('money')} onOpenThread={onOpenThread} />;
    else if (p && activeTab === 'obligations') tabBody = <ObligationsTab caseId={p.id} onGoToDecision={() => { setActiveStageTab(p, 5); onTabChange('agents'); }} />;

    return (
        <div className={`workspace mzws${caseId ? ' active' : ''}`} id="workspace">
            <div className="ws-body">
                <div className="wb">
                    <div className="mz-head">
                        <div className="mz-l1">
                            <a href="#" id="backToCasesBtn" onClick={e => { e.preventDefault(); onBack(); }}>← Case queue</a><span>/</span>
                            <span className="mono" id="dCaseRef">{caseId || '—'}</span>
                            {p && p.a.caseIntake && p.a.caseIntake.completedAt && <span>· Intake completed {formatWallClock(p.a.caseIntake.completedAt)}</span>}
                        </div>
                        <div className="mz-l2">
                            <div className="mz-av">{initials(p ? p.customer : filler ? filler.name : '')}</div>
                            <div className="mz-name" style={{ minWidth: 0 }}>
                                <h1 id="dCustomer">{p ? p.customer : filler ? filler.name : '—'}</h1>
                                {p && <HeaderPills p={p} />}
                            </div>
                            <div className="mz-acts">
                                <button className="mz-btn" id="openThreadBtn" disabled={!p} onClick={onOpenThread}><Icon name="msg" size={13} />Customer thread <ThreadBadge key={caseId} caseId={caseId} /></button>
                                {s && !s.closed && (s.stage || 0) === 0 && Object.keys(s.agentStatus).length === 0 && (
                                    <button className="mz-btn pri" id="startCaseBtn" disabled={!!s.busy || (s.allowed && s.allowed.start === false)}
                                        title={s.allowed && s.allowed.start === false ? (s.allowed.start_blocked_by === 'case_run_limit' ? `Case-run limit reached (${s.allowed.case_run_limit} used): ask your client admin` : 'Read-only access') : 'Run stage 01 (spends one case run)'}
                                        onClick={() => startCaseIfNew(p.id)}>▶ Start case</button>
                                )}
                                <button className="mz-btn" id="rerunCaseBtn" title="Rerun every digital expert for this case from the start" disabled={!p || !!(s && s.busy) || !(s && ((s.stage || 0) > 0 || Object.keys(s.agentStatus).length > 0))} onClick={rerun}><Icon name="refresh" size={13} />Rerun case</button>
                                <button className="mz-btn warn" id="stopCaseBtn" title="Stop the digital experts that are running now" disabled={!p || s.stopped || s.closed || !!s.busy || !(s && (Object.values(s.agentStatus || {}).includes('running') || s.stageStatus === 'running'))} onClick={() => stopCase(p)}>{s && s.stopped ? 'Stopped' : 'Stop case'}</button>
                            </div>
                        </div>
                        {p && (() => {
                            const sla = slaInfo(p);
                            const states = SCREENS.map((_, i) => stageState(p, i));
                            const decided = states.filter(x => x === 'approved').length;
                            const region = p.tag && p.tag !== '—' ? (p.region ? `${p.tag} · ${p.region}` : p.tag) : '—';
                            return (
                                <>
                                    <div className="mz-facts" id="dInfoBox">
                                        <div><div className="l">Disputed amount</div><div className="v">{info.amount}</div></div>
                                        <div><div className="l">Channel</div><div className="v" title={info.channel}>{String(info.channel).replace(/-/g, ' ')}</div></div>
                                        <div><div className="l">Region</div><div className="v">{region}</div></div>
                                        <div><div className="l">Human decisions</div><div className="v">{decided} of 6</div></div>
                                        <div><div className="l">SLA</div><div className={`v ${sla ? (sla.overdue ? 'red' : sla.remainingMs < 4 * 3600000 ? 'amber' : 'green') : ''}`}>{sla ? formatSlaCountdown(sla.remainingMs) : s.closed ? 'Closed' : 'Starts at intake'}</div></div>
                                    </div>
                                    <RunStrip p={p} />
                                </>
                            );
                        })()}
                        <div className="mz-tabs">
                            {TABS.map(t => <button key={t.id} className={activeTab === t.id ? 'on' : ''} onClick={() => p && onTabChange(t.id)}>{t.label}</button>)}
                        </div>
                    </div>
                    <div className="mz-body">
                        <div className="mz-main">
                            {TABS.map(t => (
                                <div key={t.id} className="wb-scroll" id={t.panelId} style={{ display: activeTab === t.id ? 'block' : 'none' }}>
                                    {activeTab === t.id && tabBody}
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
