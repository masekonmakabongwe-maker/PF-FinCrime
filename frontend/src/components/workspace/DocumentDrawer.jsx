/* F3 Obligations: one document in the shared side drawer. Reads
   GET /api/documents/{id} (body, facts, bindings, versions, comments, events,
   checks, allowed) and posts edits, comments and review actions. The small
   shared pieces (chips, countdown, signer-role mapping, date formatting)
   live here so the tab and the Obligations centre page can reuse them
   without a cycle.

   Layout (V2): header with title, "<instrument> · due <date> · <N left>" and
   a History link; the letter on the left with facts, missing details and
   tipping-off phrases marked inline; Checks and Comments on the right; the
   review actions in the sticky footer. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import SideDrawer from './SideDrawer.jsx';
import { api } from '../../auth/api.js';
import { showToast } from '../../store/toastStore.js';
import { getSourceRecord, invalidateCase, setSourceRecord } from '../../lib/caseCache.js';
import { annotateHtml, changedWords, diffHtml, renderMarkdown, wordDiff } from '../../lib/markdown.js';
import RichHtml from '../RichHtml.jsx';
import { safeHtml } from '../../lib/safeHtml.js';
import { renderRecord } from '../../lib/agentPlain.js';
import '../../styles/obligations.css';

/* ---------- shared pieces ---------- */
export const ROLE_LABEL = {
    case_handler: 'Case handler', senior_case_handler: 'Senior case handler', client_admin: 'Client admin', platform_admin: 'Platform admin',
    'fraud-investigator': 'Fraud investigator', 'fraud-manager': 'Fraud manager', 'aml-compliance-officer': 'AML compliance officer', 'accountable-person': 'Accountable person',
};
// Suite roles → platform signer roles; platform roles pass through.
const SIGNER_OF_ROLE = {
    'fraud-investigator': 'case_handler', 'fraud-manager': 'senior_case_handler', 'aml-compliance-officer': 'senior_case_handler', 'accountable-person': 'client_admin',
    case_handler: 'case_handler', senior_case_handler: 'senior_case_handler', client_admin: 'client_admin', platform_admin: 'client_admin',
};
export function signerRoleFor(role) { return role ? SIGNER_OF_ROLE[role] || null : null; }
export function roleLabel(r) { return r ? ROLE_LABEL[r] || String(r).replace(/[_-]+/g, ' ') : '—'; }
/** The owner of an instrument as the bank names the role (signer role → readable owner). */
const OWNER_LABEL = { senior_case_handler: 'AML compliance officer', case_handler: 'Case handler', client_admin: 'Accountable person', platform_admin: 'Accountable person' };
export function ownerLabel(signerRole) { return signerRole ? OWNER_LABEL[signerRole] || roleLabel(signerRole) : '—'; }

function fmt(iso, opts, tz) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    if (tz) { try { return d.toLocaleString([], { ...opts, timeZone: tz }); } catch { /* unknown zone: fall through to the browser zone */ } }
    return d.toLocaleString([], opts);
}
/** "26 Nov 08:40" — pass the bank's zone (case.tz) to show the deadline as the bank reads it. */
export function fmtWhen(iso, tz) { return fmt(iso, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }, tz); }
export function fmtFull(iso, tz) { return fmt(iso, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }, tz); }
/** A deadline as a list shows it: "26 Nov 08:40", with the year only when it is not the current year. */
export function fmtDue(iso, tz) {
    const d = new Date(iso || '');
    const sameYear = !Number.isNaN(d.getTime()) && d.getFullYear() === new Date().getFullYear();
    return sameYear ? fmtWhen(iso, tz) : fmtFull(iso, tz);
}
const num = v => { const n = Number(v); return v === null || v === undefined || v === '' || Number.isNaN(n) ? null : n; };

/** Deadline → { text, cls, days } from the API's countdown object (business days, hours, overdue, label). */
export function countdownOf(deadline, deadlineAt) {
    const d = deadline && typeof deadline === 'object' ? deadline : null;
    const days = d ? num(d.business_days_left) : null;
    const hours = d ? num(d.calendar_hours_left) : null;
    const overdue = !!(d && d.overdue) || (days !== null && days < 0) || (days === null && hours !== null && hours < 0);
    if (overdue) return { text: days !== null && days !== 0 ? `Overdue by ${Math.abs(days)} business day${Math.abs(days) === 1 ? '' : 's'}` : 'Overdue', cls: 'overdue', days };
    if (days !== null) return { text: days === 0 ? 'Due today' : `${days} business day${days === 1 ? '' : 's'} left`, cls: days <= 3 ? 'soon' : 'ok', days };
    if (hours !== null) return { text: hours < 48 ? `${Math.round(hours)} h left` : `${Math.round(hours / 24)} d left`, cls: hours <= 72 ? 'soon' : 'ok', days };
    if (d && d.label) return { text: d.label, cls: 'ok', days };
    if (deadlineAt) return { text: `Due ${fmtWhen(deadlineAt)}`, cls: 'ok', days };
    return null;
}
export function Countdown({ deadline, deadlineAt }) {
    const c = countdownOf(deadline, deadlineAt);
    if (!c) return <span className="ob-muted">—</span>;
    return <span className={`ob-count ${c.cls}`} title={deadlineAt ? `Deadline ${fmtFull(deadlineAt)}` : undefined}>{c.cls === 'overdue' && <Icon name="alert" size={11} />}{c.text}</span>;
}

export const DOC_STATUS = {
    draft: { label: 'Draft', cls: 'grey' }, in_review: { label: 'In review', cls: 'blue' }, approved: { label: 'Approved', cls: 'green' },
    returned: { label: 'Returned', cls: 'amber' }, rejected: { label: 'Rejected', cls: 'red' }, sent: { label: 'Sent', cls: 'purple' }, blocked: { label: 'Blocked', cls: 'red' },
};
export function DocStatusChip({ status }) {
    const s = DOC_STATUS[status] || { label: status ? String(status).replace(/_/g, ' ') : 'Unknown', cls: 'grey' };
    return <span className={`ob-chip ${s.cls}`}>{s.label}</span>;
}
const AUDIENCE = { customer: { label: 'Customer', cls: 'amber' }, authority: { label: 'Authority', cls: 'purple' }, internal: { label: 'Internal', cls: 'grey' }, counterparty: { label: 'Counterparty', cls: 'blue' } };
export function AudienceChip({ audience }) {
    if (!audience) return null;
    const a = AUDIENCE[audience] || { label: String(audience), cls: 'grey' };
    return <span className={`ob-chip ${a.cls}`}>{a.label}</span>;
}
const OWED = { yes: { label: 'Owed', cls: 'green' }, no: { label: 'Not owed', cls: 'grey' }, verify: { label: 'Verify first', cls: 'amber' } };
export function OwedChip({ owed, status }) {
    if (status === 'not_in_force') return <span className="ob-chip grey">Not in force</span>;
    const o = OWED[owed] || (status === 'verify' ? OWED.verify : status === 'not_owed' ? OWED.no : null);
    if (!o) return null;
    return <span className={`ob-chip ${o.cls}`}>{o.label}</span>;
}

/** Status pill with a dot, as the V2 mock draws it: { label, cls } for a document status. */
export const PILL = {
    draft: { label: 'Draft needs review', cls: 'amber' }, in_review: { label: 'In review', cls: 'amber' }, returned: { label: 'Returned · redraft needed', cls: 'amber' },
    rejected: { label: 'Rejected · redraft needed', cls: 'red' }, blocked: { label: 'Blocked · decision needed', cls: 'red' },
    approved: { label: 'Approved · ready to send', cls: 'green' }, sent: { label: 'Sent', cls: 'green' },
};
export function StatusPill({ label, cls }) { return <span className={`ob-pill ${cls || 'grey'}`}><span className="dot" />{label}</span>; }

/** The tipping-off matches, whichever way the API nests them (checks.matches or checks.tipping_off.matches). */
export function matchesOf(checks) {
    const c = checks && typeof checks === 'object' ? checks : null;
    const inner = c && c.tipping_off && typeof c.tipping_off === 'object' ? c.tipping_off : null;
    const m = c && Array.isArray(c.matches) ? c.matches : inner && Array.isArray(inner.matches) ? inner.matches : [];
    return m.map(x => (typeof x === 'string' ? { phrase: x, snippet: null } : { phrase: x && (x.phrase || x.term || x.match || x.text) || '', snippet: x && (x.snippet || x.context || x.excerpt) || null }));
}
export function checksFailOf(checks) {
    const c = checks && typeof checks === 'object' ? checks : null;
    if (!c) return false;
    const inner = c.tipping_off && typeof c.tipping_off === 'object' ? c.tipping_off : null;
    return c.ok === false || (inner && inner.ok === false) || matchesOf(c).length > 0;
}

function errText(e) {
    const d = e && e.data && e.data.detail;
    if (Array.isArray(d)) return d.map(x => (typeof x === 'string' ? x : x && (x.phrase || x.msg || x.message) ? `${x.phrase || x.msg || x.message}` : JSON.stringify(x))).join('; ');
    if (d && typeof d === 'object') return d.message || d.msg || d.reason || JSON.stringify(d);
    return (e && e.message) || 'Failed';
}

/* ---------- the letter: facts, missing details and tipping-off phrases marked inline ---------- */
function splitValue(v) {
    const s = String(v === null || v === undefined ? '' : v).trim();
    if (!s) return [];
    const parts = [s];
    if (/;\s|\s\|\s/.test(s)) parts.push(...s.split(/;\s+|\s+\|\s+/).map(x => x.trim()).filter(x => x.length >= 3));
    return parts;
}
/** What to highlight: binding values (and their segments) plus the record ids of the facts. */
function factTargets(facts, bindings) {
    const out = [];
    const factFor = field => facts.find(f => f && f.placeholder === field) || facts.find(f => f && String(f.placeholder || '').toLowerCase() === String(field).toLowerCase());
    for (const b of bindings) {
        if (!b || !b.field) continue;
        const f = factFor(b.field);
        const label = f && f.recordId ? String(f.recordId) : String(b.field).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
        for (const text of splitValue(b.value)) out.push({ text, label, key: f ? f.placeholder : b.field });
    }
    for (const f of facts) {
        if (f && f.recordId && String(f.recordId).length >= 3) out.push({ text: String(f.recordId), label: String(f.recordId), key: f.placeholder });
    }
    return out;
}

function LetterView({ body, facts, bindings, missing, phrases, onFact, onCount }) {
    const { html, factHits } = useMemo(() => {
        const base = renderMarkdown(body || '', { missing });
        return annotateHtml(base, { facts: factTargets(facts, bindings), missing, phrases });
    }, [body, facts, bindings, missing, phrases]);
    useEffect(() => { if (onCount) onCount(factHits); }, [factHits, onCount]);
    const onClick = useCallback(ev => {
        const el = ev.target && ev.target.closest ? ev.target.closest('.md-fact') : null;
        if (el && el.dataset && el.dataset.fact !== undefined) { ev.preventDefault(); onFact(el.dataset.fact); }
    }, [onFact]);
    if (!body) return <div className="ob-empty-small">This document has no body yet.</div>;
    return <div className="ob-md" onClick={onClick} dangerouslySetInnerHTML={{ __html: safeHtml(html) }} />;
}

/* ---------- a source record, shown in a small modal over the drawer ---------- */
function RecordModal({ fact, record, loading, onClose }) {
    useEffect(() => {
        const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [onClose]);
    return (
        <div className="ob-modal-scrim" onClick={onClose}>
            <div className="ob-modal" role="dialog" aria-modal="true" aria-label="Source record" onClick={e => e.stopPropagation()}>
                <div className="ob-modal-h">
                    <div><div className="ob-modal-t">{fact.placeholder}</div><div className="ob-muted mono">{fact.sourceTable ? `${fact.sourceTable}/${fact.recordId}` : 'no source record'}</div></div>
                    <button className="sd-close" aria-label="Close" onClick={onClose}>✕</button>
                </div>
                {loading && record === undefined && <div className="sd-muted">Loading record…</div>}
                {record && record.error && <div className="sd-err">Could not load the record: {record.error}</div>}
                {record !== undefined && !(record && record.error) && <RichHtml html={renderRecord(record)} />}
            </div>
        </div>
    );
}

function CheckItem({ ok, children }) {
    return <li className={`ob-ck ${ok ? 'ok' : 'bad'}`}><span className="ob-ck-i">{ok ? <Icon name="check" size={11} /> : '!'}</span><span>{children}</span></li>;
}

/**
 * props: caseRef (for the source-record endpoint and cache invalidation),
 * documentId, summary (the row from the case list, shown while the full
 * document loads), caseAllowed (fallback permissions), onClose, onChanged
 * (called after every successful action so the owner reloads its list),
 * initialTab ('review' focuses the decision note), initialAction ('decide' |
 * 'withdraw': opens the note prompt for that decision on a blocked
 * document), instrumentName and tz (for the subtitle).
 */
const NOTE_PLACEHOLDER = {
    reject: 'Why this draft is rejected (required)', return: 'What needs to change (required)',
    decide: 'Why we are going ahead, e.g. what the customer confirmed (required)', withdraw: 'Why this step is not needed (required)',
};
const ACTION_DONE = { submit: 'Submitted for review', approve: 'Approved', return: 'Returned for changes', reject: 'Rejected', send: 'Sent', decide: 'Decision recorded: going ahead', withdraw: 'Withdrawn: not proceeding' };
/** The words on the decide / withdraw pair, by instrument. */
const DECISION_WORDS = { 'SAPS-VOL': { go: 'Customer will lay a charge', no: 'Not needed' } };
const DECISION_GENERIC = { go: 'Go ahead', no: 'Do not proceed' };

export default function DocumentDrawer({ caseRef, documentId, summary, caseAllowed, onClose, onChanged, initialTab, initialAction, instrumentName, tz }) {
    const [doc, setDoc] = useState(null);
    const [err, setErr] = useState(null);
    const [editing, setEditing] = useState(false);
    const [text, setText] = useState('');
    const [note, setNote] = useState('');
    const [noteFor, setNoteFor] = useState(null);           // 'return' | 'reject' | 'decide' | 'withdraw' | null: which action is asking for a note
    const [reviewNote, setReviewNote] = useState('');
    const [comment, setComment] = useState('');
    const [busy, setBusy] = useState(false);
    const [fact, setFact] = useState(null);
    const [records, setRecords] = useState({});
    const [loadingRec, setLoadingRec] = useState(false);
    const [showDiff, setShowDiff] = useState(false);
    const [history, setHistory] = useState(false);
    const [factHits, setFactHits] = useState(0);
    const alive = useRef(true);
    const noteRef = useRef(null);
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

    const load = useCallback(async () => {
        if (!documentId) return null;
        try {
            const d = await api(`/api/documents/${encodeURIComponent(documentId)}`);
            if (!alive.current) return d;
            setDoc(d); setErr(null);
            return d;
        } catch (e) { if (alive.current) setErr(e.message); return null; }
    }, [documentId]);
    const summaryRef = useRef(summary);                     // the list row at the time the drawer opens: seeds the first note prompt only
    summaryRef.current = summary;
    useEffect(() => {
        setDoc(null); setErr(null); setEditing(false); setFact(null); setRecords({}); setShowDiff(false); setHistory(false);
        // a blocked document asks for a decision; an in-review one for a return note
        const blocked = !!(summaryRef.current && summaryRef.current.status === 'blocked');
        setNoteFor(initialAction === 'decide' || initialAction === 'withdraw' ? initialAction : initialTab === 'review' ? (blocked ? 'decide' : 'return') : null);
        load();
    }, [documentId, initialTab, initialAction, load]);
    useEffect(() => { if (noteFor && noteRef.current) noteRef.current.focus(); }, [noteFor]);

    const d = doc || summary || {};
    const allowed = (doc && doc.allowed) || caseAllowed || {};
    const checks = d.checks && typeof d.checks === 'object' ? d.checks : null;
    const matches = useMemo(() => matchesOf(checks), [checks]);
    const checksFail = checksFailOf(checks);
    const facts = useMemo(() => (Array.isArray(d.facts) ? d.facts : []), [d.facts]);
    const bindings = useMemo(() => (Array.isArray(d.bindings) ? d.bindings : []), [d.bindings]);
    const missing = useMemo(() => (Array.isArray(d.missing_fields) ? d.missing_fields.map(String) : []), [d.missing_fields]);
    const phrases = useMemo(() => Array.from(new Set(matches.map(m => m.phrase).filter(Boolean))), [matches]);
    const blocks = Array.isArray(d.block_reasons) ? d.block_reasons.map(b => (typeof b === 'string' ? b : JSON.stringify(b))) : [];
    const comments = Array.isArray(d.comments) ? d.comments : [];
    const versions = useMemo(() => (Array.isArray(d.versions) ? d.versions.slice().sort((a, b) => Number(a.version || 0) - Number(b.version || 0)) : []), [d.versions]);
    const events = useMemo(() => (Array.isArray(d.events) ? d.events.slice().sort((a, b) => Date.parse(a.at || 0) - Date.parse(b.at || 0)) : []), [d.events]);
    const status = d.status || 'draft';
    const pill = PILL[status] || { label: String(status).replace(/_/g, ' '), cls: 'grey' };

    // word changes since the first draft (needs the first version's text; the list may carry only lengths)
    const first = versions.length ? versions[0] : null;
    const firstBody = first ? (first.body ?? first.content ?? first.text ?? null) : null;
    const diff = useMemo(() => (firstBody !== null && d.body !== undefined ? wordDiff(firstBody, d.body || '') : null), [firstBody, d.body]);
    const unchanged = Number(d.version || 1) <= 1 || (firstBody !== null && firstBody === d.body);
    const changed = diff ? changedWords(diff) : 0;

    const after = useCallback(async okMsg => {
        if (okMsg) showToast(okMsg, 'success', 'check');
        invalidateCase(caseRef);
        await load();
        if (onChanged) onChanged();
    }, [caseRef, load, onChanged]);

    const run = useCallback(async (fn, okMsg) => {
        setBusy(true);
        try { const res = await fn(); await after(okMsg); return res || true; } catch (e) {
            if (e.status === 422) showToast(`Blocked by the tipping-off check: ${errText(e)}`, 'flag', 'flag');
            else if (e.status === 403) showToast(`Not allowed: ${errText(e)}${e.data && e.data.required_role ? ` (needs ${roleLabel(e.data.required_role)})` : ''}`, 'flag', 'flag');
            else showToast(`Failed: ${errText(e)}`, 'flag', 'flag');
            // the server's answer may carry fresh check results: show them
            if (e.status === 422) load();
            return false;
        } finally { if (alive.current) setBusy(false); }
    }, [after, load]);

    const startEdit = () => { setText(d.body || ''); setNote(''); setShowDiff(false); setEditing(true); };
    const save = () => {
        if (!text.trim()) { showToast('The draft cannot be empty.', 'flag', 'flag'); return; }
        run(() => api(`/api/documents/${encodeURIComponent(documentId)}`, { method: 'PUT', body: { body: text, note: note.trim() || undefined } }), 'Version saved').then(ok => { if (ok) setEditing(false); });
    };
    const addComment = () => {
        if (!comment.trim()) return;
        run(() => api(`/api/documents/${encodeURIComponent(documentId)}/comments`, { method: 'POST', body: { body: comment.trim() } }), 'Comment added').then(ok => { if (ok) setComment(''); });
    };
    const review = (action, label) => {
        const needsNote = action === 'return' || action === 'reject' || action === 'decide' || action === 'withdraw';
        if (needsNote && reviewNote.trim().length < 3) { setNoteFor(action); showToast(`A note is required to ${action === 'decide' ? 'record the decision' : action === 'withdraw' ? 'withdraw the document' : `${action} the document`}.`, 'flag', 'flag'); return; }
        run(() => api(`/api/documents/${encodeURIComponent(documentId)}/review`, { method: 'POST', body: { action, note: reviewNote.trim() || undefined } }), label || ACTION_DONE[action]).then(ok => { if (ok) { setReviewNote(''); setNoteFor(null); } });
    };
    /** Click on a button that needs a note: open its prompt first, send on the second click. */
    const noted = action => () => (noteFor === action && reviewNote.trim().length >= 3 ? review(action) : setNoteFor(action));

    const openFact = useCallback(name => {
        const f = facts.find(x => x && (x.placeholder === name || String(x.placeholder || '').replace(/^\{\{|\}\}$/g, '').trim() === name)) || { placeholder: name };
        setFact(f);
        if (!f.sourceTable || !f.recordId || !caseRef) return;
        const key = `${f.sourceTable}/${f.recordId}`;
        if (records[key] !== undefined) return;
        const cached = getSourceRecord(caseRef, f.sourceTable, f.recordId);
        if (cached !== undefined) { setRecords(m => ({ ...m, [key]: cached })); return; }
        setLoadingRec(true);
        api(`/api/cases/${encodeURIComponent(caseRef)}/sources/${encodeURIComponent(f.sourceTable)}/${encodeURIComponent(f.recordId)}`)
            .then(r => { const rec = r && r.record !== undefined ? r.record : r; setSourceRecord(caseRef, f.sourceTable, f.recordId, rec); if (alive.current) setRecords(m => ({ ...m, [key]: rec })); })
            .catch(ex => { if (alive.current) setRecords(m => ({ ...m, [key]: { error: ex.message } })); })
            .finally(() => { if (alive.current) setLoadingRec(false); });
    }, [facts, records, caseRef]);
    const closeFact = useCallback(() => setFact(null), []);

    const bindingOf = name => { const b = bindings.find(x => x && x.field === name); return b ? b.value : undefined; };
    const factRecord = fact && fact.sourceTable && fact.recordId ? records[`${fact.sourceTable}/${fact.recordId}`] : (fact ? { note: 'This fact has no source record attached.', value: bindingOf(fact.placeholder) } : undefined);

    const cd = countdownOf(d.countdown || d.deadline, d.deadline_at);
    const subtitle = [instrumentName || d.instrument_code || (d.audience ? `${AUDIENCE[d.audience] ? AUDIENCE[d.audience].label : d.audience} document` : null), d.deadline_at ? `due ${fmtWhen(d.deadline_at, tz)}` : null, cd && status !== 'sent' ? cd.text :status === 'sent' && d.sent_at ? `sent ${fmtWhen(d.sent_at, tz)}` : null].filter(Boolean).join(' · ');

    const signer = allowed.is_signer !== undefined ? !!allowed.is_signer : !!allowed.approve;
    const can = { edit: !!allowed.edit, comment: !!allowed.comment, approve: !!allowed.approve, send: !!allowed.send, submit: allowed.submit !== undefined ? !!allowed.submit : !!allowed.edit, return: allowed.return !== undefined ? !!allowed.return : !!allowed.approve, reject: allowed.reject !== undefined ? !!allowed.reject : !!allowed.approve, decide: allowed.decide !== undefined ? !!allowed.decide : signer };
    const required = allowed.required_role;
    const editable = status === 'draft' || status === 'returned' || status === 'in_review';
    const approveBlocked = checksFail || missing.length > 0;
    const lacksRole = (status === 'in_review' && !can.return && !can.reject && !can.approve && !allowed.is_signer) || (status === 'approved' && !can.send && !allowed.is_signer) || (status === 'blocked' && !can.decide);
    const words = DECISION_WORDS[d.instrument_code] || DECISION_GENERIC;

    const footer = (
        <div className="ob-foot">
            {noteFor && (
                <div className="ob-foot-note">
                    <input ref={noteRef} className="mt-input" placeholder={NOTE_PLACEHOLDER[noteFor] || 'Note (required)'} value={reviewNote} onChange={e => setReviewNote(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && reviewNote.trim().length >= 3) review(noteFor); }} />
                    <button className="btn pill-btn" disabled={busy} onClick={() => { setNoteFor(null); setReviewNote(''); }}>Cancel</button>
                </div>
            )}
            <div className="ob-foot-row">
                {status === 'sent' && <span className="ob-muted">Sent{d.sent_at ? ` ${fmtFull(d.sent_at, tz)}` : ''}{d.approved_by_name ? ` · approved by ${d.approved_by_name}` : ''}. Nothing more to do.</span>}
                {status === 'rejected' && <span className="ob-muted">Rejected: edit the draft to start again.</span>}
                {status === 'blocked' && !lacksRole && <span className="ob-muted">{blocks.length ? `Blocked: ${blocks.join('; ')}. ` : 'Blocked. '}Your decision, with a note, goes on the record.</span>}
                {lacksRole && <span className="ob-required">Needs {roleLabel(required || d.signer_role)} to {status === 'approved' ? 'send' : status === 'blocked' ? 'decide' : 'approve'}</span>}
                <span className="ob-foot-btns">
                    {status === 'blocked' && !lacksRole && (
                        <>
                            <button className={`btn primary pill-btn${noteFor === 'decide' ? ' on' : ''}`} disabled={busy || !can.decide} onClick={noted('decide')}>{words.go}</button>
                            <button className={`btn pill-btn${noteFor === 'withdraw' ? ' on' : ''}`} disabled={busy || !can.decide} onClick={noted('withdraw')}>{words.no}</button>
                        </>
                    )}
                    {(status === 'draft' || status === 'returned') && <button className="btn primary pill-btn" disabled={busy || !can.submit} title={!can.submit ? `Not allowed for your role${required ? ` (needs ${roleLabel(required)})` : ''}` : ''} onClick={() => review('submit', 'Submitted for review')}>Submit for review</button>}
                    {status === 'in_review' && !lacksRole && (
                        <>
                            {approveBlocked && <span className="ob-muted ob-foot-why">Resolve the checks to approve.</span>}
                            <button className="btn primary pill-btn" disabled={busy || !can.approve || approveBlocked} title={approveBlocked ? 'Resolve the checks to approve.' : ''} onClick={() => review('approve', 'Approved')}>Approve</button>
                            <button className={`btn pill-btn${noteFor === 'return' ? ' on' : ''}`} disabled={busy || !can.return} onClick={noted('return')}>Return for changes</button>
                            <button className={`btn pill-btn ob-btn-danger${noteFor === 'reject' ? ' on' : ''}`} disabled={busy || !can.reject} onClick={noted('reject')}>Reject</button>
                        </>
                    )}
                    {status === 'approved' && !lacksRole && <button className="btn primary pill-btn" disabled={busy || !can.send || blocks.length > 0} title={blocks.length ? blocks.join('; ') : ''} onClick={() => review('send', 'Sent')}>Send</button>}
                </span>
            </div>
        </div>
    );

    const chips = (
        <button type="button" className="ob-hist-link" aria-expanded={history} onClick={() => setHistory(h => !h)}>
            <Icon name="clock" size={11} /> History ({versions.length} version{versions.length === 1 ? '' : 's'} · {events.length} event{events.length === 1 ? '' : 's'})
        </button>
    );

    return (
        <SideDrawer open onClose={onClose} label="Document" wide chips={chips} title={d.title || d.template_name || 'Document'} subtitle={subtitle || undefined} footer={footer}>
            <div className="ob-dd">
                {err && !doc && <div className="ob-inline-err">Could not load the document: {err} <button className="mt-link" onClick={load}>Try again</button></div>}
                {!doc && !err && <div className="sd-muted" style={{ marginBottom: 8 }}>Loading the full document…</div>}

                {history && (
                    <div className="ob-history">
                        <div className="ob-history-h">History</div>
                        {!versions.length && !events.length && <div className="ob-muted" style={{ fontSize: 12 }}>Nothing recorded yet.</div>}
                        <ul className="ob-events">
                            {versions.map((v, i) => (
                                <li key={`v${i}`}>
                                    <span className="mono ob-muted when">{fmtWhen(v.created_at, tz)}</span>
                                    <span className="who"><b>{v.edited_by_name || '—'}</b></span>
                                    <span className="ob-chip grey">v{v.version}</span>
                                    {v.note && <span className="note">{v.note}</span>}
                                </li>
                            ))}
                            {events.map((e, i) => (
                                <li key={`e${i}`}>
                                    <span className="mono ob-muted when">{fmtWhen(e.at, tz)}</span>
                                    <span className="who"><b>{e.by_name || 'System'}</b>{e.role ? <span className="ob-muted"> · {roleLabel(e.role)}</span> : null}</span>
                                    <span className="ob-chip grey">{String(e.action || '').replace(/_/g, ' ')}</span>
                                    {e.note && <span className="note">{e.note}</span>}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                <div className="ob-dd-cols">
                    <section className="ob-letter">
                        <div className="ob-letter-bar">
                            <StatusPill label={pill.label} cls={pill.cls} />
                            <span className="ob-muted ob-letter-ch">
                                {editing ? 'Editing the draft' : unchanged ? 'Same as the first draft' : diff ? `${changed} word change${changed === 1 ? '' : 's'} since the draft` : `Version ${d.version} · edited ${Math.max(versions.length - 1, Number(d.version || 1) - 1)} time${Math.max(versions.length - 1, Number(d.version || 1) - 1) === 1 ? '' : 's'} since the draft`}
                            </span>
                            {!editing && diff && !unchanged && <button type="button" className={`ob-toggle-btn${showDiff ? ' on' : ''}`} aria-pressed={showDiff} onClick={() => setShowDiff(s => !s)}>{showDiff ? 'Hide changes' : 'Show changes'}</button>}
                            {!editing && editable && <button className="sd-btn" disabled={!can.edit || busy} title={!can.edit ? `You may not edit this document${required ? ` (needs ${roleLabel(required)})` : ''}` : ''} onClick={startEdit}><Icon name="filetext" size={12} /> Edit</button>}
                        </div>
                        {editing ? (
                            <div className="ob-form">
                                <textarea className="mt-input ob-editor" rows={18} value={text} onChange={e => setText(e.target.value)} spellCheck />
                                <input className="mt-input" placeholder="Version note (what changed and why)" value={note} onChange={e => setNote(e.target.value)} />
                                <div className="mt-form-foot">
                                    <button className="mt-link" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
                                    <button className="btn primary pill-btn" disabled={busy} onClick={save}>Save version</button>
                                </div>
                            </div>
                        ) : showDiff && diff ? (
                            <div className="ob-md ob-diff" dangerouslySetInnerHTML={{ __html: safeHtml(diffHtml(diff)) }} />
                        ) : (
                            <LetterView body={d.body} facts={facts} bindings={bindings} missing={missing} phrases={phrases} onFact={openFact} onCount={setFactHits} />
                        )}
                        {!editing && missing.length > 0 && <div className="ob-letter-missing">Still missing: {missing.map((m, i) => <span key={i} className="md-missing">[{m}]</span>)}</div>}
                        {!editing && (
                            <div className="ob-letter-cap">
                                <span className="md-fact">Blue facts</span> come from the case record; click one to see its source. <span className="md-missing">Orange brackets</span> are details still missing. <span className="md-tip">Red underlines</span> are references to a report to the authorities and must be removed before approval.
                            </div>
                        )}
                    </section>

                    <aside className="ob-side">
                        <div className="ob-side-h">Checks</div>
                        <ul className="ob-checks">
                            <CheckItem ok={missing.length === 0}>{missing.length ? <>{missing.length} missing detail{missing.length === 1 ? '' : 's'}: {missing.map((m, i) => <span key={i} className="md-missing">[{m}]</span>)}</> : 'No missing details'}</CheckItem>
                            <CheckItem ok={!checksFail}>{checksFail ? <>Tipping-off risk. Remove any mention of a report to the authorities{phrases.length ? <>: {phrases.map((p, i) => <span key={i}>{i ? ', ' : ''}<b>“{p}”</b></span>)}</> : null}</> : 'No references to authority reports'}</CheckItem>
                            <CheckItem ok>{factHits || facts.length} fact{(factHits || facts.length) === 1 ? '' : 's'} linked to source</CheckItem>
                            {status === 'blocked' && blocks.map((b, i) => <CheckItem key={i} ok={false}>Blocked: {b}</CheckItem>)}
                            {status !== 'blocked' && blocks.map((b, i) => <CheckItem key={i} ok={false}>{b}</CheckItem>)}
                        </ul>

                        <div className="ob-side-h">Comments</div>
                        <div className="ob-comments">
                            {!comments.length && <div className="ob-muted" style={{ fontSize: 12 }}>No comments yet.</div>}
                            {comments.map((c, i) => (
                                <div key={c.id || i} className="ob-comment">
                                    <div className="ob-comment-h"><b>{c.author_name || 'Someone'}</b><span className="ob-muted mono">{fmtWhen(c.created_at, tz)}</span></div>
                                    <div className="ob-comment-b">{c.body}</div>
                                </div>
                            ))}
                            <div className="ob-form" style={{ marginTop: 8 }}>
                                <textarea className="mt-input" rows={3} placeholder={can.comment ? 'Add a comment' : 'You may not comment on this document'} disabled={!can.comment || busy} value={comment} onChange={e => setComment(e.target.value)} />
                                <div className="mt-form-foot"><button className="btn pill-btn" disabled={busy || !can.comment || !comment.trim()} onClick={addComment}><Icon name="send" size={12} /> Add comment</button></div>
                            </div>
                        </div>
                    </aside>
                </div>
            </div>

            {fact && <RecordModal fact={fact} record={factRecord} loading={loadingRec} onClose={closeFact} />}
        </SideDrawer>
    );
}
