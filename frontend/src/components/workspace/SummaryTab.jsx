import Icon from '../Icon.jsx';
import RichHtml from '../RichHtml.jsx';
import { AGENTS, SCREENS } from '../../data/constants.js';
import { caseState } from '../../store/caseStore.js';
import { formatWallClock } from '../../lib/agentReports.js';
import { agentToneClass, gateActionLabel, isAgentFinished } from '../../lib/caseSelectors.js';

function Entry({ human, icon, title, time, finding, tone, children }) {
    return (
        <div className={`summary-entry${human ? ' human' : ''}`}>
            <div className={`summary-entry-icon ${human ? 'human' : 'agent'}`}><Icon name={icon} size={14} /></div>
            <div className="summary-entry-body">
                <div className="summary-entry-head">
                    <span className="summary-entry-title">{title}</span>
                    <span className="summary-entry-time">{time ? formatWallClock(time) : ''}</span>
                </div>
                <div className={`summary-entry-finding ${agentToneClass(tone)}`}>{finding}</div>
                {children}
            </div>
        </div>
    );
}

/**
 * Plain-language record of the case for handover / audit reading: each
 * agent's finding, followed by the human decision made at that screen's gate.
 */
export default function SummaryTab({ p }) {
    const s = caseState(p.id);
    if (Object.keys(s.agentStatus).length === 0) {
        return <div className="corr-empty"><b>No summary yet</b>This builds up as agents complete and gates are decided - nothing has run for this case yet.</div>;
    }

    const entries = [];
    SCREENS.forEach((scr, screenIdx) => {
        scr.agents.forEach(ak => {
            if (!isAgentFinished(p, ak)) return;
            const data = p.a[ak];
            entries.push(
                <Entry key={ak} icon={AGENTS[ak].icon} title={AGENTS[ak].label} time={data.completedAt} finding={data.finding || ''} tone={data.tone}>
                    <RichHtml className="summary-entry-desc" html={data.desc || ''} />
                </Entry>,
            );
        });
        const action = s.gates[screenIdx];
        if (action) {
            entries.push(
                <Entry key={`gate-${screenIdx}`} human icon="check" title={`Human decision — ${scr.title} (Gate ${screenIdx + 1})`} time={s.gateDecidedAt[screenIdx]} finding={gateActionLabel(action)} tone={action === 'escalate' || action === 'override' ? 'flag' : 'clean'}>
                    <div className="summary-entry-desc">
                        Decided by {s.gateApprover[screenIdx] || 'Unknown approver'}.
                        {s.gateReason[screenIdx] && <> <span className="summary-entry-reason">&quot;{s.gateReason[screenIdx]}&quot;</span></>}
                    </div>
                </Entry>,
            );
        }
    });

    if (!entries.length) {
        return <div className="corr-empty"><b>No summary yet</b>This builds up as agents complete and gates are decided.</div>;
    }
    return <div className="summary-timeline">{entries}</div>;
}
