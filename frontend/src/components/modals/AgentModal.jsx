import Icon from '../Icon.jsx';
import RichHtml from '../RichHtml.jsx';
import { AGENTS } from '../../data/constants.js';
import { useCaseStore, findPersona } from '../../store/caseStore.js';
import { formatDuration, formatWallClock, renderRichAgentReport } from '../../lib/agentReports.js';

/** An agent's full reply for a case, with the evidence files it used. */
export default function AgentModal({ target, onClose }) {
    useCaseStore();
    const p = target ? findPersona(target.caseId) : null;
    const meta = target ? AGENTS[target.agentKey] : null;
    const data = p && meta ? p.a[target.agentKey] : null;

    return (
        <div className={`modal${data ? ' open' : ''}`} id="agentModal">
            <div className="modal-head">
                <div className="mh-ico" id="amIco">{meta && <Icon name={meta.icon} size={18} />}</div>
                <div className="mh-txt">
                    <div className="mh1" id="amName">{meta ? meta.label : '—'}</div>
                    <div className="mh2" id="amSub">{data ? `${p.customer} · ${p.id} · ${meta.tier === 'reasoning' ? 'Reasoning tier' : 'Standard tier'}` : '—'}</div>
                    <div className="mh3" id="amTime">
                        {data && data.elapsedSeconds ? (
                            <><Icon name="timer" size={11} /> Digital Expert Response Time: {formatDuration(data.elapsedSeconds)}{data.completedAt ? ` · Completed ${formatWallClock(data.completedAt)}` : ''}</>
                        ) : null}
                    </div>
                </div>
                <button className="modal-close" id="amClose" onClick={onClose}>✕</button>
            </div>
            <div className="modal-body" id="amBody">
                {data && (
                    <>
                        <RichHtml html={renderRichAgentReport(data.rawText || data.fullText || data, target.agentKey)} />
                        {data.filesUsed && data.filesUsed.length > 0 && (
                            <div className="am-files-footer">
                                <div className="am-files-label"><Icon name="filetext" size={12} /> Evidence files used</div>
                                <div className="am-files-list">{data.filesUsed.join(', ')}</div>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}
