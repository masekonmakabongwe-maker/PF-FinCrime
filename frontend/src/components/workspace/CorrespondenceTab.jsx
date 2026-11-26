import Icon from '../Icon.jsx';
import {
    caseState, sendCounterpartyDraft, setCounterpartyDraft, setSapsDraft, updateCounterpartyDraft, updateSapsDraft,
} from '../../store/caseStore.js';
import { isAgentFinished } from '../../lib/caseSelectors.js';
import { generateCounterpartyDraft, generateSapsDraft, getCaseCounterparties, getSapsSuitability } from '../../lib/correspondence.js';

const INPUT_STYLE = { width: '100%', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 10px', marginBottom: '10px' };
const confirmRegenerate = () => window.confirm('Replace your edits with a freshly generated draft?');

function CardHead({ icon, title, sub, status, statusCls }) {
    return (
        <div className="cc-head">
            <div className="cc-ico"><Icon name={icon} size={14} /></div>
            <div><div className="cc-title">{title}</div><div className="cc-sub">{sub}</div></div>
            {status && <span className={`cc-status ${statusCls}`}>{status}</span>}
        </div>
    );
}

// Only offered when Obligation Check genuinely flagged the voluntary SAPS
// complaint as a human decision.
function SapsDraftCard({ p }) {
    const draft = caseState(p.id).sapsDraft;
    if (!draft) {
        return (
            <div className="corr-card">
                <CardHead icon="filetext" title="SAPS Voluntary Criminal Complaint" sub="Obligation Check flagged this as a human decision" status="Not drafted" statusCls="pending" />
                <div style={{ padding: '12px 0' }}>
                    <p style={{ fontSize: '12.5px', color: 'var(--text-2)', margin: '0 0 10px' }}>Obligation Check determined this case needs a human decision on a voluntary SAPS complaint. A draft can be prepared from the case&apos;s real data for a human to review and edit before it&apos;s used.</p>
                    <button className="btn primary pill-btn" id="genSapsDraftBtn" onClick={() => setSapsDraft(p, generateSapsDraft(p))}>Draft SAPS complaint email</button>
                </div>
            </div>
        );
    }
    return (
        <div className="corr-card">
            <CardHead icon="filetext" title="SAPS Voluntary Criminal Complaint" sub="Draft — not sent, edit freely before use" status="Draft" statusCls="done" />
            <div style={{ padding: '12px 0' }}>
                <label className="gr-label" htmlFor="sapsSubjectInput">Subject</label>
                <input type="text" id="sapsSubjectInput" className="case-search-input" style={INPUT_STYLE} value={draft.subject} onChange={e => updateSapsDraft(p, { subject: e.target.value })} />
                <label className="gr-label" htmlFor="sapsBodyInput">Body</label>
                <textarea id="sapsBodyInput" className="gr-textarea" rows={12} style={{ width: '100%' }} value={draft.body} onChange={e => updateSapsDraft(p, { body: e.target.value })} />
                <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
                    <button className="btn ghost pill-btn" id="regenSapsDraftBtn" onClick={() => confirmRegenerate() && setSapsDraft(p, generateSapsDraft(p))}>Regenerate from case data</button>
                </div>
            </div>
        </div>
    );
}

// Generate / edit / send / regenerate, independently per counterparty.
function CounterpartyDraftCard({ p, counterparty }) {
    const name = counterparty.name;
    const draft = caseState(p.id).counterpartyDrafts[name];
    const generate = () => setCounterpartyDraft(p, name, generateCounterpartyDraft(p, counterparty));

    if (!draft) {
        return (
            <div className="corr-card">
                <CardHead icon="send" title={name} sub={counterparty.type || 'Counterparty'} status="Not drafted" statusCls="pending" />
                <div style={{ padding: '12px 0' }}>
                    <button className="btn primary pill-btn" onClick={generate}>Draft email</button>
                </div>
            </div>
        );
    }

    const sent = draft.status === 'sent';
    return (
        <div className="corr-card">
            <CardHead icon="send" title={name} sub={`${counterparty.type || 'Counterparty'}${sent ? ' · Sent' : ' · Draft — edit freely before sending'}`} status={sent ? 'Sent' : 'Draft'} statusCls={sent ? 'done' : 'pending'} />
            <div style={{ padding: '12px 0' }}>
                <label className="gr-label">Subject</label>
                <input type="text" className="case-search-input cp-subject-input" style={INPUT_STYLE} value={draft.subject} disabled={sent} onChange={e => updateCounterpartyDraft(p, name, { subject: e.target.value })} />
                <label className="gr-label">Body</label>
                <textarea className="gr-textarea cp-body-input" rows={10} style={{ width: '100%' }} value={draft.body} disabled={sent} onChange={e => updateCounterpartyDraft(p, name, { body: e.target.value })} />
                <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
                    {!sent && (
                        <>
                            <button className="btn primary pill-btn" onClick={() => sendCounterpartyDraft(p, name)}>Send email</button>
                            <button className="btn ghost pill-btn" onClick={() => confirmRegenerate() && generate()}>Regenerate</button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}

export default function CorrespondenceTab({ p }) {
    // Counterparties are known as soon as Funds Trace has run. Recall &
    // Repatriation's applicability decides which kind of email each one gets.
    const ftDone = isAgentFinished(p, 'fundsTrace');
    const counterparties = ftDone ? getCaseCounterparties(p) : [];
    const showSaps = getSapsSuitability(p);

    if (!ftDone && !showSaps) {
        return (
            <div className="corr-empty"><b>No counterparty correspondence yet</b>This becomes available once Funds Trace has run and identified who the disputed value actually moved to. If this case turns out to be merchant-only with a clean scheme route, or is recognised as the customer&apos;s own spend, some or all of this tab may stay empty — that&apos;s expected, not a gap.</div>
        );
    }

    return (
        <div className="corr-grid">
            {showSaps && <SapsDraftCard p={p} />}
            {counterparties.map(cp => <CounterpartyDraftCard key={cp.name} p={p} counterparty={cp} />)}
            {ftDone && !counterparties.length && (
                <div className="corr-card">
                    <CardHead icon="trace" title="No counterparties identified" sub="Funds Trace" />
                    <div className="report-empty" style={{ padding: '16px 0' }}>Funds Trace has run but did not identify any named counterparties for this case.</div>
                </div>
            )}
        </div>
    );
}
