import { useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import { FILLER_PAGE_SIZE } from '../data/constants.js';
import { SCREENS } from '../data/constants.js';
import { useCaseStore, caseState, visiblePersonas, visibleFiller, casesLoaded } from '../store/caseStore.js';
import { useTick } from '../hooks/useTick.js';
import {
    FILTERS, caseCounts, caseStatusLabel, formatSlaCountdown, isGenuinelyDone, lastAgentFinding, slaInfo, slaToneSuffix,
} from '../lib/caseSelectors.js';

const Pending = () => <span className="sla-pending">—</span>;

function PersonaRow({ p, onOpen }) {
    const s = caseState(p.id);
    const started = Object.keys(s.agentStatus).length > 0;
    const screenLabel = s.closed && p.recognised ? '2 of 2 (Deflected)'
        : s.closed ? `${SCREENS.length} of ${SCREENS.length}`
        : started || s.stage > 0 ? `${s.screenIdx + 1} of 6` : '0 of 6';

    // Urgency only shows once Case Intake has genuinely completed.
    const showUrgency = isGenuinelyDone(p, 'caseIntake') && s.urgencyLevel;
    const urgencyCls = s.urgencyLevel === 'Critical' ? 'b-crit' : s.urgencyLevel === 'High' ? 'b-high' : s.urgencyLevel === 'Medium' ? 'b-medium' : 'b-low';
    const sla = slaInfo(p);
    const decided = s.gates.map((g, i) => (g ? { g, who: s.gateApprover[i] } : null)).filter(Boolean);

    return (
        <tr className="rowlink" onClick={onOpen}>
            <td><div className="cust-name">{p.customer}</div><div className="cust-ref">{p.id}{p.tag && p.tag !== '—' ? ` · ${p.tag}` : ''}</div></td>
            <td>{showUrgency ? <span className={`badge ${urgencyCls}`}>{s.urgencyLevel}</span> : <Pending />}</td>
            <td>{sla ? <span className={`sla-badge sla-${slaToneSuffix(sla)}`}>{formatSlaCountdown(sla.remainingMs)}</span> : caseState(p.id).closed ? <span className="sla-badge sla-ok" title="The case is closed; no clock is running">Closed</span> : <Pending />}</td>
            <td><span className="badge b-neutral">{caseStatusLabel(p)}</span></td>
            <td>{screenLabel}</td>
            {/* stays empty until the case has finished, then shows the last agent that completed */}
            <td>{s.closed ? (lastAgentFinding(p) || '—') : <Pending />}</td>
            <td>
                {decided.length
                    ? <><span className={`badge ${decided.some(d => d.g === 'escalate') ? 'b-high' : 'b-low'}`}>{decided.length} decided</span> <span className="human-who">{decided[decided.length - 1].who || ''}</span></>
                    : '—'}
            </td>
        </tr>
    );
}

function FillerRow({ f, onOpen }) {
    return (
        <tr className="rowlink filler" onClick={onOpen}>
            <td><div className="cust-name">{f.name}</div><div className="cust-ref">{f.ref}</div></td>
            <td><Pending /></td>
            <td><Pending /></td>
            <td><span className="badge b-neutral">Not started</span></td>
            <td>0 of 6</td>
            <td><Pending /></td>
            <td>—</td>
        </tr>
    );
}

export default function CasesPage({ active, onOpenCase }) {
    useCaseStore();
    useTick(60000, active); // keeps the SLA column ticking while on screen
    const [filter, setFilter] = useState('All');
    const [search, setSearch] = useState('');
    const [sortAlpha, setSortAlpha] = useState(false);
    const [fillerPage, setFillerPage] = useState(0);
    const PERSONAS = visiblePersonas(), FILLER = visibleFiller();

    const c = caseCounts();
    const counts = { All: c.total, 'Not started': c.notStarted, 'In progress': c.inProgress, 'Awaiting gate': c.awaitingGate, 'Needs decision': c.needsDecision, Done: c.resolved };
    // "Needs decision" only appears once something genuinely needs one. If it
    // was the active filter and its count dropped to zero, fall back to "All".
    const visibleFilters = FILTERS.filter(f => f !== 'Needs decision' || counts[f] > 0);
    const activeFilter = visibleFilters.includes(filter) ? filter : 'All';
    useEffect(() => { if (filter !== activeFilter) setFilter(activeFilter); }, [filter, activeFilter]);

    const term = search.trim().toLowerCase();
    let rows = PERSONAS.filter(p => activeFilter === 'All' || caseStatusLabel(p) === activeFilter);
    if (term) rows = rows.filter(p => p.customer.toLowerCase().includes(term) || p.id.toLowerCase().includes(term) || (p.tag || '').toLowerCase() === term);
    if (sortAlpha) rows = [...rows].sort((a, b) => a.customer.localeCompare(b.customer));

    // Filler cases are always "Not started", so only those two filters show them.
    // Sorting and searching apply to the full list, not just the current page.
    const showFiller = activeFilter === 'All' || activeFilter === 'Not started';
    const fillerSource = sortAlpha ? [...FILLER].sort((a, b) => a.name.localeCompare(b.name)) : FILLER;
    const fillerMatches = term ? fillerSource.filter(f => f.name.toLowerCase().includes(term) || f.ref.toLowerCase().includes(term)) : [];
    const fillerRows = !showFiller ? []
        : term ? fillerMatches
        : fillerSource.slice(fillerPage * FILLER_PAGE_SIZE, (fillerPage + 1) * FILLER_PAGE_SIZE);

    const totalFillerPages = Math.max(1, Math.ceil(FILLER.length / FILLER_PAGE_SIZE));
    const rangeStart = fillerPage * FILLER_PAGE_SIZE + 1;
    const rangeEnd = Math.min((fillerPage + 1) * FILLER_PAGE_SIZE, FILLER.length);

    return (
        <section className={`page${active ? ' active' : ''}`} id="page-cases">
            <div className="page-head"><div><div className="page-title">Cases</div><div className="page-sub">Card fraud queue — synthetic demonstration data</div></div></div>
            <div className="cases-toolbar">
                <div className="filterbar" id="filterbar">
                    {visibleFilters.map(f => (
                        <button key={f} className={`fpill ${f === activeFilter ? 'active' : ''}`} onClick={() => setFilter(f)}>
                            {f} <span className="n">{counts[f]}</span>
                        </button>
                    ))}
                </div>
                <div className="cases-toolbar-right">
                    <button
                        className={`btn ghost pill-btn${sortAlpha ? ' active' : ''}`}
                        id="caseSortBtn"
                        title="Sort alphabetically"
                        onClick={() => { setSortAlpha(v => !v); setFillerPage(0); }}
                    >
                        A–Z
                    </button>
                    <div className="case-search-wrap">
                        <span className="case-search-ico">🔍</span>
                        <input
                            type="text"
                            id="caseSearchInput"
                            className="case-search-input"
                            placeholder="Search cases by name or reference…"
                            autoComplete="off"
                            value={search}
                            onChange={e => { setSearch(e.target.value); setFillerPage(0); }}
                        />
                    </div>
                </div>
            </div>
            <div className="tablecard">
                <table>
                    <thead><tr><th>Customer</th><th>Urgency</th><th>SLA</th><th>Progress</th><th>Screen</th><th>Digital Expert Recommendation</th><th>Final Human decision</th></tr></thead>
                    <tbody id="casesTbody">
                        {rows.map(p => <PersonaRow key={p.id} p={p} onOpen={() => onOpenCase(p.id)} />)}
                        {fillerRows.map(f => <FillerRow key={f.ref} f={f} onOpen={() => onOpenCase(f.ref)} />)}
                        {!rows.length && !fillerRows.length && (
                            <tr><td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 28 }}>
                                {casesLoaded() ? 'No cases for your bank in this queue.' : 'Loading the cases of your bank\u2026'}
                            </td></tr>
                        )}
                    </tbody>
                </table>
            </div>
            <div className="filler-pagination" id="fillerPagination">
                {!FILLER.length ? null : !showFiller ? (
                    <span className="fp-range">Dummy cases are always &quot;Not started&quot;, so none match the &quot;{activeFilter}&quot; filter.</span>
                ) : term ? (
                    <span className="fp-range">{fillerMatches.length} queued case{fillerMatches.length === 1 ? '' : 's'} match &quot;{search.trim()}&quot;</span>
                ) : (
                    <>
                        <span className="fp-range">Showing {rangeStart}–{rangeEnd} of {FILLER.length} additional queued cases</span>
                        <div className="fp-controls">
                            <button className="btn ghost pill-btn" id="fpPrev" disabled={fillerPage === 0} onClick={() => setFillerPage(n => Math.max(0, n - 1))}><Icon name="arrowLeft" size={13} /> Prev</button>
                            <span className="fp-page">Page {fillerPage + 1} of {totalFillerPages}</span>
                            <button className="btn ghost pill-btn" id="fpNext" disabled={fillerPage >= totalFillerPages - 1} onClick={() => setFillerPage(n => Math.min(totalFillerPages - 1, n + 1))}>Next <Icon name="arrowRight" size={13} /></button>
                        </div>
                    </>
                )}
            </div>
        </section>
    );
}
