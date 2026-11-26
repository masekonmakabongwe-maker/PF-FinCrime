/* F3 Obligations tab: what this case owes. Reads
   GET /api/cases/{ref}/obligations; the response is cached per case
   (caseCache, kind 'obligations') so the tab paints at once and refreshes in
   the background. No polling.

   Layout (V3), top to bottom:
   1. Summary strip: a one-sentence headline worked out from the data, four
      tiles (needs your decision, statutory filings owed, documents signed,
      next deadline) and a muted "checked by" line.
   2. "What this case owes": a row per owed or verify instrument (name +
      basis, status pill, deadline with a time-used bar, owner, one action).
      A verify instrument carries a short note of what must be verified and
      its action pair (SAPS-VOL: "Customer will lay a charge" / "Not needed").
   3. "Documents": every document of the case in a table (title + source,
      status, tipping-off, signer, deadline, missing, Open/Review). The
      wrapper scrolls sideways; the button column is sticky on wide screens.
   4. "Not owed (N), and why": collapsed by default; three meanings of not
      owed (law not in force, safeguard met, in force but not triggered).
   5. Gate 6 panel when the case waits at stage 6: a checklist and the
      Approve / Override / Escalate buttons (via onOpenGate(5, action)).
   Before stage 6 (provisional) the tab keeps the plain clock list.
   Clicking a row's button opens DocumentDrawer. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Icon from '../Icon.jsx';
import DocumentDrawer, { PILL, StatusPill, countdownOf, fmtDue, fmtFull, fmtWhen, ownerLabel } from './DocumentDrawer.jsx';
import { api } from '../../auth/api.js';
import { dbCaseReference } from '../../suites/fraud/caseRefs.js';
import { getCached, setCached } from '../../lib/caseCache.js';
import '../../styles/obligations.css';

/* The basis line under an instrument name, by instrument code. Anything
   unknown falls back to a "within N days/hours" phrase from the reason. */
const BASIS = {
    'FIC-S29': '15 business days', 'CYBER-S54': '72 hours from awareness', 'JS2-2024': '24 hours', 'NFO': 'Day 7–10 after claim', 'POPIA-S71': 'on request',
    'SAPS-VOL': 'voluntary · no fixed deadline', 'I4C-1930': '24 hours', 'RBI-REPORT': '3 working days', 'CUSTOMER-RES': '90 days', 'IDR': '20 business days',
};
const SHORT_NAME = {
    'FIC-S29': 'FIC Act s29 · suspicious transaction report', 'CYBER-S54': 'Cybercrimes Act s54 · reporting duty', 'JS2-2024': 'Joint Standard 2 · cyber incident notification',
    'NFO': 'NFO rules · complaint handling', 'POPIA-S71': 'POPIA s71 · automated decision', 'SAPS-VOL': 'SAPS · voluntary criminal complaint',
};
/** What a document is, by template: the source line under its title. */
const SOURCE = {
    'DT-14': 'Visa scheme · chargeback filing', 'DT-15': 'Visa scheme · chargeback filing', 'DT-09': 'Bank policy · case record', 'DT-11': 'NFO / complaints · customer letter',
    'DT-02': 'SAPS · voluntary complaint', 'DT-05': 'FIC Act s29 · statutory filing', 'DT-07': 'Interbank recall',
};
/** What must be verified before a verify instrument goes ahead, and the words on its action pair. */
const VERIFY = {
    'SAPS-VOL': { hint: 'Confirm the customer wants to lay a charge with SAPS', go: 'Customer will lay a charge', no: 'Not needed' },
};
const VERIFY_GENERIC = { hint: 'Confirm whether this step applies before the document goes out', go: 'Go ahead', no: 'Do not proceed' };
function verifyOf(code) { return VERIFY[code] || VERIFY_GENERIC; }

function basisOf(o) {
    if (o.code && BASIS[o.code]) return BASIS[o.code];
    const m = String(o.reason || o.basis || '').match(/within\s+(\d+\s+(?:business\s+|working\s+|calendar\s+)?(?:days?|hours?)[^.;,]*)/i);
    return m ? m[1].trim() : 'no fixed deadline';
}
function isVerify(o) { return !!o && (o.owed === 'verify' || o.status === 'verify'); }
function isOwedRow(o) { return o.owed === 'yes' || o.owed === 'verify' || o.status === 'open' || o.status === 'verify' || o.status === 'done'; }
function isSigned(d) { return d.status === 'approved' || d.status === 'sent'; }

/** The gate-06 checklist from an obligations response: the same counts the tab shows. */
export function gateSixSummary(data) {
    const obligations = data && Array.isArray(data.obligations) ? data.obligations : [];
    const documents = data && Array.isArray(data.documents) ? data.documents : [];
    const docById = new Map(documents.map(d => [String(d.id), d]));
    const used = new Set();
    const owed = obligations.filter(isOwedRow).map(o => {
        let doc = o.document_id !== undefined && o.document_id !== null ? docById.get(String(o.document_id)) || null : null;
        if (!doc && o.code) doc = documents.find(d => d.instrument_code === o.code && !used.has(String(d.id))) || null;
        if (doc) used.add(String(doc.id));
        return { o, doc };
    });
    const verifyRows = owed.filter(({ o }) => isVerify(o) && o.status !== 'done' && o.status !== 'open');
    const verifyDocIds = new Set(verifyRows.map(({ doc }) => (doc ? String(doc.id) : null)).filter(Boolean));
    const decisions = verifyRows.length + documents.filter(d => d.status === 'blocked' && !verifyDocIds.has(String(d.id))).length;
    return { statutory: obligations.filter(o => o.owed === 'yes' && o.status === 'open').length, signed: documents.filter(isSigned).length, total: documents.length, decisions, provisional: data ? data.provisional === true : true };
}

/** The three meanings of "not owed", as a label and a pill colour. */
function notOwedKind(o) {
    if (o.status === 'not_in_force') return { label: 'Law not in force', cls: 'grey' };
    const r = String(o.reason || '').toLowerCase();
    if (o.code === 'POPIA-S71' || /human gate|safeguard/.test(r)) return { label: 'Safeguard met', cls: 'green' };
    return { label: 'In force · not triggered', cls: 'grey' };
}

/** The tipping-off column: { label, cls } from the document's checks and audience. */
function tippingOf(d) {
    const c = d.checks && typeof d.checks === 'object' ? d.checks : null;
    const t = c && c.tipping_off && typeof c.tipping_off === 'object' ? c.tipping_off : null;
    if (!t) return { label: 'Not checked', cls: 'muted' };
    const matches = Array.isArray(t.matches) ? t.matches.length : 0;
    if (matches > 0 || t.ok === false) return { label: 'Blocked', cls: 'bad', title: matches ? `${matches} phrase${matches === 1 ? '' : 's'} refer to a report to the authorities` : undefined };
    if (d.audience === 'internal') return { label: 'Not applicable (internal)', cls: 'muted' };
    if (d.audience === 'authority') return { label: 'Not applicable (authority)', cls: 'muted' };
    if (t.applies === false) return { label: 'Not applicable', cls: 'muted' };
    if (t.ok) return { label: 'Passed', cls: 'ok', title: t.checked_at ? `Checked ${fmtFull(t.checked_at)}` : undefined };
    return { label: 'Not checked', cls: 'muted' };
}

/** "due in 3 business days" / "due today" / "overdue by 2 business days" from a countdown object. */
function dueIn(countdown, deadlineAt) {
    const cd = countdownOf(countdown, deadlineAt);
    if (!cd) return null;
    if (cd.cls === 'overdue') return cd.text.charAt(0).toLowerCase() + cd.text.slice(1);
    if (cd.text === 'Due today') return 'due today';
    const m = cd.text.match(/^(.+) left$/);
    return m ? `due in ${m[1]}` : cd.text.toLowerCase();
}

/** Elapsed share of the window from the report to the deadline, 0..1; null when it cannot be drawn. */
function elapsedShare(reportedAt, deadlineAt) {
    const a = Date.parse(reportedAt || ''); const b = Date.parse(deadlineAt || '');
    if (Number.isNaN(a) || Number.isNaN(b) || b <= a) return null;
    return Math.min(1, Math.max(0, (Date.now() - a) / (b - a)));
}

function Deadline({ deadlineAt, countdown, reportedAt, tz, muted }) {
    if (!deadlineAt) return <div className="ob-dl"><span className="ob-muted">no fixed deadline</span></div>;
    const cd = countdownOf(countdown, deadlineAt);
    const share = elapsedShare(reportedAt, deadlineAt);
    const overdue = cd && cd.cls === 'overdue';
    return (
        <div className={`ob-dl${muted ? ' muted' : ''}`} title={`Deadline ${fmtFull(deadlineAt, tz)}${tz ? ` (${tz})` : ''}`}>
            <div className="mono ob-dl-date">{fmtDue(deadlineAt, tz)}</div>
            {cd && <div className={`ob-dl-left${overdue ? ' overdue' : cd.cls === 'soon' ? ' soon' : ''}`}>{cd.text}</div>}
            {share !== null && <div className="ob-bar" aria-hidden="true"><span className={overdue ? 'overdue' : ''} style={{ width: `${Math.round((overdue ? 1 : share) * 100)}%` }} /></div>}
        </div>
    );
}

function pillFor(o, doc) {
    if (doc && PILL[doc.status]) return PILL[doc.status];
    if (doc && doc.status) return { label: String(doc.status).replace(/_/g, ' '), cls: 'grey' };
    if (isVerify(o)) return { label: 'Decision needed', cls: 'purple' };
    if (o && o.status === 'done') return { label: 'Done', cls: 'green' };
    return { label: 'Not started', cls: 'grey' };
}
function buttonFor(o, doc) {
    if (!doc) return null;
    if (doc.status === 'sent' || doc.status === 'approved') return { label: 'Open', tab: 'draft' };
    if (doc.status === 'blocked') return { label: 'Decide', tab: 'review', action: 'decide' };
    return { label: 'Review draft', tab: 'draft' };
}

/** The one action (or action pair) of a document that waits for a decision. */
function DecisionActions({ code, doc, open, size }) {
    if (!doc) return <span className="ob-muted">No document linked</span>;
    const v = VERIFY[code];
    const cls = `btn pill-btn${size === 'sm' ? ' ob-btn-sm' : ''}`;
    if (!v) return <button type="button" className={`${cls} primary`} onClick={() => open(doc, 'review', 'decide')}>Decide</button>;
    return (
        <span className="ob-pair">
            <button type="button" className={`${cls} primary`} onClick={() => open(doc, 'review', 'decide')}>{v.go}</button>
            <button type="button" className={cls} onClick={() => open(doc, 'review', 'withdraw')}>{v.no}</button>
        </span>
    );
}

function Row({ name, basis, sub, subCls, pill, deadlineAt, countdown, reportedAt, tz, owner, actions, muted }) {
    return (
        <div className={`ob-row${muted ? ' muted' : ''}`}>
            <div className="ob-row-n">
                <div className="ob-row-name">{name}</div>
                <div className="ob-muted ob-row-basis">{basis}</div>
                {sub && <div className={`ob-row-sub${subCls ? ` ${subCls}` : ''}`} title={typeof sub === 'string' ? sub : undefined}>{sub}</div>}
            </div>
            <div className="ob-row-s"><StatusPill label={pill.label} cls={pill.cls} /></div>
            <Deadline deadlineAt={deadlineAt} countdown={countdown} reportedAt={reportedAt} tz={tz} muted={muted} />
            <div className="ob-row-o">{owner}</div>
            <div className="ob-row-b">{actions}</div>
        </div>
    );
}

function Tile({ label, value, sub, cls, title }) {
    return (
        <div className={`ob-tile${cls ? ` ${cls}` : ''}`} title={title}>
            <div className="l">{label}</div>
            <div className="v">{value}{sub ? <span className="s"> {sub}</span> : null}</div>
        </div>
    );
}

function Chevron({ open }) {
    return <svg className={`ob-chev${open ? ' open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18" /></svg>;
}

function Mark({ ok }) { return <span className={`ob-mark ${ok ? 'ok' : 'warn'}`}>{ok ? <Icon name="check" size={11} /> : '!'}</span>; }

/**
 * props: caseId; initialDocumentId (opens that document's drawer at once);
 * onOpenGate(screenIdx, action) and allowed (caseState(id).allowed) from the
 * workspace, used only by the gate 6 panel.
 */
export default function ObligationsTab({ caseId, initialDocumentId, onOpenGate, allowed, onGoToDecision}) {
    const ref = dbCaseReference(caseId);
    const [data, setData] = useState(() => getCached(ref, 'obligations') || null);
    const [err, setErr] = useState(null);
    const [openDoc, setOpenDoc] = useState(() => (initialDocumentId ? { id: initialDocumentId, tab: 'draft' } : null));
    const [showNotOwed, setShowNotOwed] = useState(false);

    const load = useCallback(async () => {
        if (!ref) return;
        try {
            const fresh = await api(`/api/cases/${encodeURIComponent(ref)}/obligations`);
            setCached(ref, 'obligations', fresh);
            setData(fresh); setErr(null);
        } catch (e) { setErr(e.message); }
    }, [ref]);
    useEffect(() => { setData(getCached(ref, 'obligations') || null); setErr(null); setOpenDoc(initialDocumentId ? { id: initialDocumentId, tab: 'draft' } : null); load(); }, [ref, load, initialDocumentId]);

    const obligations = useMemo(() => (data && Array.isArray(data.obligations) ? data.obligations : []), [data]);
    const documents = useMemo(() => (data && Array.isArray(data.documents) ? data.documents : []), [data]);
    const clocks = useMemo(() => (data && Array.isArray(data.clocks) ? data.clocks : []), [data]);
    const docById = useMemo(() => new Map(documents.map(d => [String(d.id), d])), [documents]);
    const closeDrawer = useCallback(() => setOpenDoc(null), []);

    if (!ref) return <div className="ob"><div className="ob-empty">This case has no record in the platform database yet, so it has no obligations.</div></div>;
    if (err && !data) return <div className="ob"><div className="ob-empty">Could not load the obligations: {err}<div style={{ marginTop: 10 }}><button className="pbtn" onClick={load}>Try again</button></div></div></div>;
    if (!data) return <div className="ob"><div className="ob-empty">Loading obligations…</div></div>;

    const restriction = data.restriction && typeof data.restriction === 'object' ? data.restriction : null;
    const apiAllowed = data.allowed && typeof data.allowed === 'object' ? data.allowed : {};
    const provisional = data.provisional === true;
    const kase = data.case && typeof data.case === 'object' ? data.case : {};
    const tz = kase.tz || undefined;
    const reportedAt = kase.reported_at || null;
    const checkedAt = data.now || null;

    // owed / verify instruments, each with its document (by id, else by instrument code)
    const used = new Set();
    const owed = obligations.filter(isOwedRow).map(o => {
        let doc = o.document_id !== undefined && o.document_id !== null ? docById.get(String(o.document_id)) || null : null;
        if (!doc && o.code) doc = documents.find(d => d.instrument_code === o.code && !used.has(String(d.id))) || null;
        if (doc) used.add(String(doc.id));
        return { o, doc };
    });
    const notOwed = obligations.filter(o => !isOwedRow(o));
    const selected = openDoc ? docById.get(String(openDoc.id)) || null : null;
    const obligationOf = doc => (doc ? obligations.find(x => String(x.document_id) === String(doc.id)) || obligations.find(x => x.code === doc.instrument_code) || null : null);
    const instrumentNameOf = doc => { const o = obligationOf(doc); return o ? (SHORT_NAME[o.code] || o.name || o.code) : null; };
    const sourceOf = doc => SOURCE[doc.template_id] || instrumentNameOf(doc) || SHORT_NAME[doc.instrument_code] || doc.instrument_code || (doc.audience ? `${doc.audience.charAt(0).toUpperCase()}${doc.audience.slice(1)} document` : 'Document');
    const open = (doc, tab, action) => setOpenDoc({ id: doc.id, tab: tab || 'draft', action: action || null });

    // the summary: decisions, statutory filings, signatures, the nearest deadline
    const verifyRows = owed.filter(({ o }) => isVerify(o) && o.status !== 'done' && o.status !== 'open');
    const verifyDocIds = new Set(verifyRows.map(({ doc }) => (doc ? String(doc.id) : null)).filter(Boolean));
    const blockedDocs = documents.filter(d => d.status === 'blocked');
    const decisions = verifyRows.length + blockedDocs.filter(d => !verifyDocIds.has(String(d.id))).length;
    const statutory = obligations.filter(o => o.owed === 'yes' && o.status === 'open');
    const signed = documents.filter(isSigned).length;
    const total = documents.length;
    const candidates = [
        ...statutory.filter(o => o.deadline_at).map(o => ({ at: o.deadline_at, countdown: o.countdown, what: SHORT_NAME[o.code] || o.name || o.code })),
        ...documents.filter(d => d.deadline_at && d.status !== 'sent' && d.status !== 'rejected').map(d => ({ at: d.deadline_at, countdown: d.countdown || d.deadline, what: d.title || d.template_name || 'Document' })),
    ].filter(c => !Number.isNaN(Date.parse(c.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const next = candidates[0] || null;
    const nextCd = next ? countdownOf(next.countdown, next.at) : null;
    const nearestStatutory = statutory.filter(o => o.deadline_at).sort((a, b) => Date.parse(a.deadline_at) - Date.parse(b.deadline_at))[0] || null;
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    let headline;
    if (statutory.length) {
        const when = nearestStatutory ? dueIn(nearestStatutory.countdown, nearestStatutory.deadline_at) : null;
        headline = `${plural(statutory.length, 'statutory filing')} ${statutory.length === 1 ? 'is' : 'are'} owed${when ? `; the nearest is ${when}` : ''}.`;
    } else {
        headline = `No statutory filing is owed on this case. ${decisions ? `${plural(decisions, 'voluntary step')} need${decisions === 1 ? 's' : ''} your check` : 'Nothing needs your decision'}; ${signed} of ${total} document${total === 1 ? '' : 's'} signed.`;
    }
    const overdueStatutory = statutory.some(o => { const c = countdownOf(o.countdown, o.deadline_at); return c && c.cls === 'overdue'; });

    // gate 6
    const atGate6 = !provisional && Number(kase.stage) === 6 && kase.stage_status === 'awaiting_gate';
    const gates = allowed && allowed.gates;
    const mayDecide = !!(gates && (gates[6] || gates['6']));
    const mayEscalate = allowed && allowed.escalate !== undefined ? !!allowed.escalate : true;
    const gate = act => { if (onOpenGate) onOpenGate(5, act); };

    return (
        <div className="ob">
            {!provisional && (
                <section className="ob-summary">
                    <div className="ob-headline">{headline}</div>
                    <div className="ob-tiles ob-tiles-4">
                        <Tile label="Needs your decision" value={decisions} cls={decisions ? 'bad' : 'ok'} title="Verify instruments without a decision, plus blocked documents" />
                        <Tile label="Statutory filings owed" value={statutory.length} cls={overdueStatutory ? 'bad' : statutory.length ? 'warn' : 'ok'} title="Instruments the law requires, still open" />
                        <Tile label="Documents" value={`${signed} of ${total}`} sub="signed" cls={total && signed === total ? 'ok' : ''} title="Signed = approved or sent" />
                        <Tile label="Next deadline" value={next ? fmtDue(next.at, tz) : '—'} sub={nextCd ? nextCd.text : next ? null : 'none open'} cls={nextCd ? (nextCd.cls === 'overdue' ? 'bad' : nextCd.cls === 'soon' ? 'warn' : 'meta') : ''} title={next ? `${next.what} · ${fmtFull(next.at, tz)}${tz ? ` (${tz})` : ''}` : 'No open deadline across obligations and unsent documents'} />
                    </div>
                    <div className="ob-muted ob-checked">Checked by Obligation Check from the case facts · clocks on a business-day calendar{checkedAt ? ` · checked ${fmtWhen(checkedAt, tz)}` : ''}</div>
                </section>
            )}

            <section className="ob-card-main">
                {restriction && restriction.tipping_off && (
                    <div className="ob-banner"><Icon name="alert" size={15} /><div><b>Tipping-off restriction.</b> Customer communications must not mention any report to the authorities.{restriction.reason ? <span className="ob-muted"> {restriction.reason}</span> : null}</div></div>
                )}
                <header className="ob-card-h">
                    <h3>What this case owes</h3>
                    <div className="ob-muted ob-card-sub">{provisional ? 'Obligation Check runs at stage 6 · statutory clocks counted from the report' : 'Worked out by Obligation Check from the case facts · clocks on a business-day calendar'}</div>
                    {err && <div className="ob-inline-err">Last refresh failed: {err}</div>}
                </header>

                <div className="ob-rows">
                    {provisional && clocks.map((c, i) => (
                        <Row key={c.code || i} name={SHORT_NAME[c.code] || c.name || c.code} basis={basisOf(c)} pill={{ label: 'Pending assessment', cls: 'grey' }}
                            deadlineAt={c.deadline_at} countdown={c.countdown} reportedAt={reportedAt} tz={tz} owner={<span className="ob-muted">—</span>} actions={null} />
                    ))}
                    {provisional && !clocks.length && <div className="ob-empty-small">No clocks are configured for this region yet.</div>}

                    {!provisional && owed.map(({ o, doc }, i) => {
                        const verify = isVerify(o) && o.status !== 'done' && o.status !== 'open';
                        const b = buttonFor(o, doc);
                        const actions = verify
                            ? <DecisionActions code={o.code} doc={doc} open={open} />
                            : b && <button type="button" className={`btn pill-btn${b.label === 'Open' ? '' : ' primary'}`} onClick={() => open(doc, b.tab, b.action)}>{b.label}</button>;
                        return (
                            <Row key={o.id || o.code || i} name={SHORT_NAME[o.code] || o.name || o.code} basis={basisOf(o)} pill={pillFor(o, doc)}
                                sub={verify ? verifyOf(o.code).hint : null} subCls="verify"
                                deadlineAt={doc && doc.deadline_at ? doc.deadline_at : o.deadline_at} countdown={doc && doc.deadline_at ? (doc.countdown || doc.deadline) : (o.countdown || o.deadline)}
                                reportedAt={reportedAt} tz={tz} owner={ownerLabel((doc && doc.signer_role) || o.signer_role)} actions={actions} />
                        );
                    })}
                    {!provisional && !owed.length && <div className="ob-empty-small">No instruments apply to this case.</div>}
                </div>

                {!provisional && (
                    <div className="ob-docs">
                        <div className="ob-docs-h">Documents <span className="ob-muted">({signed} of {total} signed)</span></div>
                        {!total && <div className="ob-empty-small">No documents have been drafted for this case.</div>}
                        {total > 0 && (
                            <div className="ob-doc-wrap">
                                <table className="ob-table ob-doc-table">
                                    <thead>
                                        <tr><th className="c-doc">Document</th><th className="c-status">Status</th><th className="c-tip">Tipping-off</th><th className="c-signer">Signer</th><th className="c-dl">Deadline</th><th className="c-miss">Missing</th><th className="c-act" aria-label="Action" /></tr>
                                    </thead>
                                    <tbody>
                                        {documents.map(d => {
                                            const b = buttonFor(null, d);
                                            const t = tippingOf(d);
                                            const pill = pillFor(null, d);
                                            const blocks = Array.isArray(d.block_reasons) ? d.block_reasons.map(x => (typeof x === 'string' ? x : JSON.stringify(x))) : [];
                                            const o = obligationOf(d);
                                            const miss = Number(d.missing_count !== undefined ? d.missing_count : Array.isArray(d.missing_fields) ? d.missing_fields.length : 0) || 0;
                                            return (
                                                <tr key={d.id} className={d.status === 'blocked' ? 'blocked' : ''}>
                                                    <td className="c-doc">
                                                        <div className="ob-td-title">{d.title || d.template_name || 'Document'}</div>
                                                        <div className="ob-muted ob-td-src">{sourceOf(d)}{d.document_ref ? <span className="mono"> · {d.document_ref}</span> : null}</div>
                                                        {d.status === 'blocked' && blocks.length > 0 && <div className="ob-row-sub blocked" title={blocks.join('; ')}>Blocked: {blocks.join('; ')}</div>}
                                                    </td>
                                                    <td className="c-status"><StatusPill label={pill.label} cls={pill.cls} /></td>
                                                    <td className="c-tip"><span className={`ob-tip ${t.cls}`} title={t.title}>{t.label}</span></td>
                                                    <td className="c-signer">{ownerLabel(d.signer_role)}</td>
                                                    <td className="c-dl"><Deadline deadlineAt={d.deadline_at} countdown={d.countdown || d.deadline} reportedAt={reportedAt} tz={tz} muted={d.status === 'sent'} /></td>
                                                    <td className="c-miss"><span className={`ob-missing${miss ? ' bad' : ''}`} title={miss && Array.isArray(d.missing_fields) ? d.missing_fields.join(', ') : undefined}>{miss}</span></td>
                                                    <td className="c-act">
                                                        {d.status === 'blocked'
                                                            ? <DecisionActions code={o ? o.code : d.instrument_code} doc={d} open={open} size="sm" />
                                                            : b && <button type="button" className={`btn pill-btn ob-btn-sm${b.label === 'Open' ? '' : ' primary'}`} onClick={() => open(d, b.tab, b.action)}>{b.label}</button>}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}

                {!provisional && notOwed.length > 0 && (
                    <div className="ob-notowed">
                        <button type="button" className="ob-notowed-h" aria-expanded={showNotOwed} onClick={() => setShowNotOwed(s => !s)}>
                            <Chevron open={showNotOwed} /> Not owed ({notOwed.length}), and why
                        </button>
                        {showNotOwed && notOwed.map((o, i) => {
                            const k = notOwedKind(o);
                            return (
                                <div key={o.id || o.code || i} className="ob-no-row">
                                    <div className="ob-row-n"><div className="ob-row-name">{SHORT_NAME[o.code] || o.name || o.code}</div><div className="ob-muted ob-row-basis">{ownerLabel(o.signer_role)}</div></div>
                                    <div className="ob-no-why" title={o.reason || ''}>{o.reason || '—'}</div>
                                    <div className="ob-no-pill"><span className={`ob-pill ${k.cls}`}><span className="dot" />{k.label}</span></div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </section>

            {atGate6 && (
                <div className="mz-human open" style={{ marginTop: 14 }}><Icon name="user" size={14} /><b>Gate 06 is waiting for a decision</b>
                    <span>Close the case on Agent work by stage, where the checklist and the decision are.</span>
                    {onGoToDecision && <span className="acts"><button type="button" className="mz-btn sm" onClick={onGoToDecision}>Go to the decision</button></span>}
                </div>
            )}

            {openDoc && <DocumentDrawer key={String(openDoc.id)} caseRef={ref} documentId={openDoc.id} summary={selected} caseAllowed={apiAllowed} initialTab={openDoc.tab} initialAction={openDoc.action || null} instrumentName={instrumentNameOf(selected)} tz={tz} onClose={closeDrawer} onChanged={load} />}
        </div>
    );
}
