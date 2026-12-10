/* Card Fraud Management Suite inside the product shell.
   Same components, store and workflow as the suite's own App (FraudApp.jsx), with the
   suite's top bar, sidebar and footer replaced by the product shell. Navigation is the
   route: /fraud/home, /fraud/cases, /fraud/case, /fraud/live, /fraud/obligations, /fraud/intel, /fraud/settings.
   The signed-in user comes from the platform session. Suite internals are unchanged. */
import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import ToastStack from '../../components/ToastStack.jsx';
import DashboardPage from '../../components/DashboardPage.jsx';
import CasesPage from '../../components/CasesPage.jsx';
import LivePage from '../../components/LivePage.jsx';
import SettingsPage from '../../components/SettingsPage.jsx';
import ObligationsCentre from '../../pages/fraud/ObligationsCentre.jsx';   // platform feature F3
import IntelligencePage from '../../pages/fraud/IntelligencePage.jsx';     // platform feature F4
import CaseWorkspace from '../../components/workspace/CaseWorkspace.jsx';
import ThreadDrawer from '../../components/ThreadDrawer.jsx';
import AgentModal from '../../components/modals/AgentModal.jsx';
import GateReasonModal from '../../components/modals/GateReasonModal.jsx';
import RerunConfirmModal from '../../components/modals/RerunConfirmModal.jsx';
import { clearVisibleCases, findPersona, handleGate, rerunAgent, rerunEntireCase, setVisibleCases } from '../../store/caseStore.js';
import { api } from '../../auth/api.js';
import { useSession } from '../../auth/SessionProvider.jsx';
import { showToast } from '../../store/toastStore.js';

const ROUTE_TO_PAGE = { home: 'dashboard', cases: 'cases', case: 'detail', live: 'live', obligations: 'obligations', intel: 'intel', settings: 'settings' };
const PAGE_TO_ROUTE = { dashboard: 'home', cases: 'cases', detail: 'case', live: 'live', obligations: 'obligations', intel: 'intel', settings: 'settings' };

export default function FraudSuite({ user }) {
    const { page: routePage } = useParams();
    const nav = useNavigate();
    const page = ROUTE_TO_PAGE[routePage] || 'dashboard';
    const [visit, setVisit] = useState(0);
    const [caseId, setCaseId] = useState(null);
    const [workspaceTab, setWorkspaceTab] = useState('agents');
    const [threadOpen, setThreadOpen] = useState(false);
    const [agentModal, setAgentModal] = useState(null);
    const [pendingGate, setPendingGate] = useState(null);
    const [pendingRerun, setPendingRerun] = useState(null);   // { caseId, agentKey? }: waits for the person to confirm
    const [blocked, setBlocked] = useState(null);             // F14: why this person may not open the case (it is someone else's)
    const [viewOnly, setViewOnly] = useState(null);           // F14: they worked on it, someone else handles it now: read only
    const [checkedFor, setCheckedFor] = useState(null);       // the case whose access check has answered

    useEffect(() => { setVisit(v => v + 1); }, [page]);

    // The case list comes from the platform, scoped to the signed-in user's bank,
    // suite and role. Nothing is shown until it has loaded.
    const { clientId, membership } = useSession();
    const handlerOnly = membership?.role === 'case_handler';    // F14: only case handlers can be refused a case
    useEffect(() => {
        let alive = true;
        clearVisibleCases();
        api('/api/cases?suite=fraud&include=state')
            .then(data => { if (alive) setVisibleCases(data.cases); })
            .catch(e => { if (alive) { setVisibleCases([]); showToast(`Could not load cases: ${e.message}`, 'flag', 'flag'); } });
        return () => { alive = false; clearVisibleCases(); };
    }, [clientId]);

    const navigate = useCallback(next => { nav(`/fraud/${PAGE_TO_ROUTE[next] || 'home'}`); }, [nav]);
    // `tab` lets a page land the workspace on one of its tabs (the Obligations centre opens 'obligations')
    const openCase = useCallback((id, tab) => {
        setCaseId(id);
        setWorkspaceTab(tab || 'agents');
        setThreadOpen(false);
        nav(`/fraud/case?id=${encodeURIComponent(id)}`);   // opening a case that has not started starts it (CaseWorkspace, autoStartCase)
    }, [nav]);

    // /fraud/case?id=CASE-… opens that case directly (links, reload, bookmarks)
    const qs = new URLSearchParams(useLocation().search);
    const linkedId = qs.get('id'), linkedTab = qs.get('tab');
    useEffect(() => { if (routePage === 'case' && linkedId && (linkedId !== caseId || linkedTab)) { setCaseId(linkedId); setWorkspaceTab(linkedTab || 'agents'); } }, [routePage, linkedId, linkedTab]); // eslint-disable-line react-hooks/exhaustive-deps

    // A case handler may open only their own cases; the server says who handles any other one.
    useEffect(() => {
        setBlocked(null); setViewOnly(null);
        if (!caseId || !handlerOnly) return undefined;
        let alive = true;
        api(`/api/cases/${encodeURIComponent(caseId)}`)
            .then(r => { if (alive && r?.allowed?.view_only) setViewOnly(r.allowed.handled_by || 'someone else'); })
            .catch(e => { if (alive && /handled by/i.test(e.message || '')) setBlocked(e.message); })
            .finally(() => { if (alive) setCheckedFor(caseId); });
        return () => { alive = false; };
    }, [caseId, handlerOnly]);

    const closeModals = useCallback(() => { setAgentModal(null); setPendingGate(null); setPendingRerun(null); }, []);
    const confirmRerun = () => {
        const { caseId: id, agentKey } = pendingRerun;
        const p = findPersona(id);
        setPendingRerun(null);
        if (!p) return;
        if (agentKey) rerunAgent(p, agentKey); else rerunEntireCase(p);
    };
    const confirmGate = reason => {
        const { caseId: id, screenIdx, action } = pendingGate;
        setPendingGate(null);
        handleGate(findPersona(id), screenIdx, action, reason, user);
    };

    return (
        <div className="suite-host">
            <main className={`main${page === 'detail' ? ' no-scroll' : ''}`}>
                <DashboardPage active={page === 'dashboard'} user={user} visit={visit} onNavigate={navigate} onOpenCase={openCase} />
                <CasesPage active={page === 'cases'} onOpenCase={openCase} />
                <section className={`page${page === 'detail' ? ' active' : ''}`} id="page-detail">
                    {caseId && handlerOnly && checkedFor !== caseId ? (
                        <div className="pf-page"><div className="muted sm" style={{ padding: 24 }}>Checking access to this case…</div></div>
                    ) : caseId && blocked ? (
                        <div className="pf-page"><div className="card noacc"><div className="bd"><h1>Not your case</h1><p className="muted">{blocked}</p><div className="row" style={{ justifyContent: 'center', marginTop: 14 }}><button className="pbtn pri" onClick={() => navigate('cases')}>Go to my case queue</button></div></div></div></div>
                    ) : caseId ? (<>
                        {viewOnly && <div className="callout gold" style={{ margin: '10px 16px 0' }}><b>Read only.</b> You worked on this case; {viewOnly} handles it now. You can read everything, but only {viewOnly} or a senior case handler can change it.</div>}
                        <CaseWorkspace caseId={caseId} user={user} tab={workspaceTab} onTabChange={setWorkspaceTab} onBack={() => navigate('cases')}
                            onOpenThread={() => setThreadOpen(true)} onOpenAgent={agentKey => setAgentModal({ caseId, agentKey })}
                            onOpenGate={(screenIdx, action) => setPendingGate({ caseId, screenIdx, action })}
                            onRerun={agentKey => setPendingRerun({ caseId, agentKey: agentKey || null })} />
                    </>) : (
                        <div className="pf-page"><div className="card noacc"><div className="bd"><h1>No active case</h1><p className="muted">Open a case from the case queue. It stays here while you work on it.</p><div className="row" style={{ justifyContent: 'center', marginTop: 14 }}><button className="pbtn pri" onClick={() => navigate('cases')}>Go to the case queue</button></div></div></div></div>
                    )}
                </section>
                <LivePage active={page === 'live'} onOpenCase={openCase} />
                <ObligationsCentre active={page === 'obligations'} onOpenCase={openCase} />
                <IntelligencePage active={page === 'intel'} onOpenCase={openCase} />
                <SettingsPage active={page === 'settings'} />
            </main>
            <div className={`scrim${threadOpen ? ' open' : ''}`} id="scrim" onClick={() => setThreadOpen(false)}></div>
            <ThreadDrawer open={threadOpen} caseId={caseId} onClose={() => setThreadOpen(false)} />
            <div className={`mscrim${agentModal || pendingGate || pendingRerun ? ' open' : ''}`} id="mscrim" onClick={closeModals}></div>
            <AgentModal target={agentModal} onClose={closeModals} />
            <GateReasonModal pending={pendingGate} onCancel={closeModals} onConfirm={confirmGate} />
            <RerunConfirmModal pending={pendingRerun} onCancel={closeModals} onConfirm={confirmRerun} />
            <ToastStack />
        </div>
    );
}
