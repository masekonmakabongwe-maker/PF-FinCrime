import Icon from '../Icon.jsx';
import { AGENTS, SCREENS } from '../../data/constants.js';
import { caseState } from '../../store/caseStore.js';
import { formatWallClock } from '../../lib/agentReports.js';
import {
    formatSlaCountdown, getLiveCaseInfo, getLiveVulnerability, isAgentFinished, isGenuinelyDone, slaInfo, toneColor,
} from '../../lib/caseSelectors.js';

const CLASSIFICATION_LABELS = { recoverable: 'Recoverable (CNP)', 'not-recoverable': 'Chase & Repatriate', mixed: 'Mixed rails / Sim Swap' };

/**
 * Structured case-file summary: identity block, case overview, agent findings
 * and decision summary - all from live case/agent/gate state. Rendered on the
 * Case Actions tab and, with forExport, to static markup for the PDF and Word
 * exports, so what is downloaded matches what is on screen.
 */
export default function CaseFile({ p, forExport = false, onDownloadPdf, onDownloadDocx }) {
    const s = caseState(p.id);
    const agentKeys = Object.keys(p.a);
    const doneAgents = agentKeys.filter(ak => isAgentFinished(p, ak)).length;
    const statusPill = s.closed ? 'Closed' : s.escalated ? 'Escalated' : doneAgents === 0 ? 'Awaiting agents…' : 'In progress';
    const statusCls = s.closed ? 'clean' : s.escalated ? 'block' : 'flag';

    const intakeDone = isGenuinelyDone(p, 'caseIntake');
    const sla = slaInfo(p);
    const liveInfo = getLiveCaseInfo(p);

    // Only ever what Case Intake genuinely confirmed.
    const liveVulnerable = getLiveVulnerability(p);
    const vulnerableLabel = liveVulnerable === true ? 'Vulnerable customer' : liveVulnerable === false ? 'Not vulnerable' : 'Unknown — pending Case Intake';

    // A real classification only once the case has actually reached that point.
    const currentBucket = s.closed && p.recognised ? 'Recognised — deflected'
        : isGenuinelyDone(p, 'transactionClassification') ? (CLASSIFICATION_LABELS[p.classification] || 'Pending')
        : 'Pending';
    const triggerText = intakeDone && p.a.caseIntake.finding ? p.a.caseIntake.finding : 'Pending — awaiting Case Intake';

    const decidedGates = SCREENS
        .map((scr, i) => (s.gates[i] ? { i, scr, action: s.gates[i], approver: s.gateApprover[i], reason: s.gateReason[i], decidedAt: s.gateDecidedAt[i] } : null))
        .filter(Boolean);

    return (
        <>
            <div className="case-file-header">
                <div className="cf-header-top">
                    <div>
                        <div className="cf-title">Card Fraud Case File</div>
                        <div className="cf-meta">{p.id} · {p.customer} — {doneAgents}/{agentKeys.length} agents complete <span className="cf-dot"></span></div>
                    </div>
                    <div className="cf-actions">
                        {!forExport && (
                            <>
                                <button className="btn ghost pill-btn" id="reportDownloadPdf" onClick={onDownloadPdf}><Icon name="download" size={13} /> PDF</button>
                                <button className="btn ghost pill-btn" id="reportDownloadDocx" onClick={onDownloadDocx}><Icon name="download" size={13} /> DOCX</button>
                            </>
                        )}
                        <span className={`cf-status-pill ${statusCls}`}>{statusPill}</span>
                    </div>
                </div>

                <div className="cf-header-divider"></div>
                <div className="cf-section-label" style={{ marginTop: 0 }}>Customer &amp; Case Identity</div>
                <div className="cf-grid">
                    <div><div className="cf-label">Full name</div><div className="cf-value">{p.customer}</div><div className="cf-subvalue">{p.id}</div></div>
                    <div><div className="cf-label">Tag · Channel</div><div className="cf-value">{p.tag} · {liveInfo.channel}</div></div>
                    <div><div className="cf-label">Product</div><div className="cf-value">{liveInfo.product}</div></div>
                    <div><div className="cf-label">Disputed amount</div><div className="cf-value">{liveInfo.amount}</div></div>
                    <div><div className="cf-label">Urgency</div><div className="cf-value">{intakeDone && s.urgencyLevel ? s.urgencyLevel : '—'}</div></div>
                    <div><div className="cf-label">SLA</div><div className="cf-value">{sla ? formatSlaCountdown(sla.remainingMs) : '—'}</div></div>
                </div>
            </div>

            <div className="case-overview-card">
                <div className="cf-section-label" style={{ marginTop: 0 }}>Case Overview</div>
                <div className="cf-grid">
                    <div className="cf-span2"><div className="cf-label">Trigger</div><div className="cf-value">{triggerText}</div></div>
                    <div><div className="cf-label">Current classification</div><div className="cf-value">{currentBucket}</div></div>
                    <div><div className="cf-label">Vulnerability</div><div className="cf-value">{vulnerableLabel}</div></div>
                </div>
            </div>

            <div className="case-overview-card">
                <div className="cf-section-label" style={{ marginTop: 0 }}>Agent Findings</div>
                <div className="cf-findings">
                    {SCREENS.flatMap(scr => scr.agents).map(ak => {
                        const data = p.a[ak] || {};
                        const done = isAgentFinished(p, ak);
                        return (
                            <div key={ak} className="cf-finding-row">
                                <span className="kv-dot" style={{ background: done ? toneColor(data.tone) : '#D7D2E8' }}></span>
                                <span className="cf-finding-label">{AGENTS[ak].label}</span>
                                <span className="cf-finding-text">{done ? (data.finding || '—') : 'Not yet run'}</span>
                            </div>
                        );
                    })}
                </div>
            </div>

            <div className="case-overview-card">
                <div className="cf-section-label" style={{ marginTop: 0 }}>Decision Summary</div>
                {decidedGates.length ? (
                    <div className="cf-decisions">
                        {decidedGates.map(g => (
                            <div key={g.i} className="cf-decision-row">
                                <div className="cf-decision-head">
                                    <span className={`badge ${g.action === 'escalate' ? 'b-high' : g.action === 'override' ? 'b-medium' : 'b-low'}`}>{g.action === 'approve' ? 'Approved' : g.action === 'override' ? 'Overridden' : 'Escalated'}</span>
                                    <span className="cf-finding-label">{g.scr.title} (Gate {g.i + 1})</span>
                                    <span className="cf-decision-time">{g.decidedAt ? formatWallClock(g.decidedAt) : ''}</span>
                                </div>
                                <div className="cf-decision-meta">Decided by {g.approver || 'Unknown approver'}{g.reason ? ` — "${g.reason}"` : ''}</div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="report-empty"><b>No decision yet</b>Progress the case through its gates in the Agents tab to record a decision here.</div>
                )}
            </div>
        </>
    );
}
