/* ============================================================
   CASE STORE - mirrors the database view of every case the signed-in user
   may see, and sends every action to the platform API.

   The store no longer runs agents. The backend pipeline does
   (GET /api/cases?suite=fraud&include=state gives the latest run per agent
   and every decision). Components subscribe with useCaseStore() and
   re-render whenever an action or a refresh calls emit().

   Held per case:
     - persona (findPersona): what the case list and workspace read
       (customer, amount, channel, flags, p.a[agentKey] agent results)
     - caseState(id): stage/gate progress, agent statuses, permissions, plus
       the in-browser customer-message and correspondence drafts
   ============================================================ */
import { useSyncExternalStore } from 'react';
import { MESSAGES } from '../data/personas.js';
import { SCREENS } from '../data/constants.js';
import { formatAgentData, parseAgentJson } from '../lib/agentReports.js';
import { formatMoney } from '../lib/fmt.js';
import { api } from '../auth/api.js';
import { showToast } from './toastStore.js';
import { invalidateCase } from '../lib/caseCache.js';

const LIST_URL = '/api/cases?suite=fraud&include=state';
const POLL_FAST_MS = 3000;
const POLL_SLOW_MS = 30000;

// Database agent keys (kebab) <-> suite keys (camel). See the pipeline contract, section 1.
const AGENT_KEYS = {
    'case-intake': 'caseIntake',
    'recognition-check': 'recognitionCheck',
    'fraud-assessment': 'fraudAssessment',
    'transaction-classification': 'transactionClassification',
    'funds-trace': 'fundsTrace',
    'shadow-credit': 'shadowCredit',
    'chargeback-preparation': 'chargebackPreparation',
    'recall-and-repatriation': 'recallRepatriation',
    'obligation-check': 'obligationCheck',
    'document-generator': 'documentGenerator',
    'message-composer': 'messageComposer',
};
const CAMEL_TO_DB = Object.fromEntries(Object.entries(AGENT_KEYS).map(([k, v]) => [v, k]));
export const SCREEN_KEYS = [
    'gate-1-confirm-intake',
    'gate-2-confirm-fraud-assessment',
    'gate-3-confirm-recovery-routes',
    'gate-4-customer-position',
    'gate-5-send-recovery-actions',
    'gate-6-confirm-obligations-and-documents',
];
const PIPELINE_AGENTS = SCREENS.flatMap(s => s.agents);

const state = {};
let version = 0;
const listeners = new Set();

function emit() {
    version++;
    listeners.forEach(l => l());
}
function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Subscribes the calling component to every store change. */
export function useCaseStore() {
    return useSyncExternalStore(subscribe, () => version);
}

export function freshState() {
    return {
        screenIdx: 0,
        activeStageTab: 0,
        stage: 0,
        stageStatus: 'idle',
        status: 'open',
        gates: [null, null, null, null, null, null],
        gateApprover: [null, null, null, null, null, null],
        gateDecidedAt: [null, null, null, null, null, null],
        gateReason: [null, null, null, null, null, null],
        closed: false,
        escalated: false,
        escalatedAt: null,
        escalatedTo: null,
        escalation: [null, null, null, null, null, null],
        stopped: false,
        agentStatus: {},
        artefacts: {},
        allowed: null,
        caseRunsLeft: null,
        messages: [],
        urgencyLevel: null,
        slaStartedAt: null,
        sapsDraft: null, // { subject, body } once generated - keeps the human's edits
        counterpartyDrafts: {}, // keyed by counterparty name - { subject, body, status: 'draft' | 'sent' }
        busy: null, // name of the action in flight, so buttons can disable themselves
    };
}

/* ---------------- helpers ---------------- */

export { formatMoney };   // the shared money format (lib/fmt.js): the symbol follows the case's currency

function regionTag(row) {
    const code = row.region_code || row.country_code || '';
    const parts = String(code).trim().split(/[-_/ ]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1].toUpperCase() : '—';
}

function humanise(s) {
    if (!s) return '';
    const t = String(s).replace(/[-_]+/g, ' ').trim();
    return t.charAt(0).toUpperCase() + t.slice(1);
}

function secondsBetween(a, b) {
    const t0 = a ? Date.parse(a) : NaN;
    const t1 = b ? Date.parse(b) : NaN;
    if (Number.isNaN(t0) || Number.isNaN(t1)) return null;
    return Math.max(0, Math.round((t1 - t0) / 1000));
}

function parseOutput(run) {
    let out = run.output;
    if (typeof out === 'string') { try { out = JSON.parse(out); } catch { /* keep as text */ } }
    if (out && typeof out === 'object' && out.output && typeof out.output === 'object') out = out.output;
    return out;
}

function emptyAgentEntry(ak) {
    return { agentKey: ak, conf: null, reasoning: [], feeds: null };
}

// One run row -> what the agent card, modal and exports read for that agent.
function agentEntryFromRun(ak, run) {
    const entry = emptyAgentEntry(ak);
    const st = run.status;
    const output = parseOutput(run);
    const rawText = output && typeof output === 'object' ? JSON.stringify(output) : (run.output_text || (output ? String(output) : ''));
    entry.runId = run.id;
    entry.attempt = run.attempt;
    entry.runStatus = st;
    entry.startTime = run.started_at ? Date.parse(run.started_at) : Date.now();
    entry.completedAt = run.ended_at || null;
    entry.elapsedSeconds = secondsBetween(run.started_at, run.ended_at) || 0;
    entry.isFallback = st === 'failed' || st === 'cancelled';
    entry.filesUsed = Array.from(new Set((Array.isArray(run.citations) ? run.citations : [])
        .map(c => (c && (c.source || c.location)) ? `${c.source || ''}/${c.location || ''}` : null).filter(Boolean)));
    entry.blocked = !!(output && typeof output === 'object' && output.blocked);

    if (st === 'queued' || st === 'running') return entry;

    if (st === 'failed' || st === 'cancelled') {
        entry.finding = st === 'failed' ? 'Agent failed' : /^not run/i.test(run.error || '') ? 'Not run' : 'Stopped by user';
        entry.desc = run.error || (st === 'failed' ? 'The agent did not return a result. Rerun it to try again.' : 'This case was stopped while this agent was running. Rerun the case to start again.');
        entry.tone = 'block';
        entry.rawText = rawText;
        entry.fullText = rawText;
        if (ak === 'caseIntake') entry.urgencyLevel = 'Medium';
        return entry;
    }

    const formatted = formatAgentData(ak, output || run.output_text || null);
    entry.finding = formatted.finding;
    entry.desc = formatted.desc;
    entry.tone = formatted.tone;
    entry.reasoning = formatted.reasoning || [];
    entry.facts = formatted.facts || [];
    entry.rawText = rawText;
    entry.fullText = rawText;
    if (ak === 'caseIntake') entry.urgencyLevel = formatted.urgencyLevel || 'Medium';
    if (entry.blocked) { entry.finding = entry.finding || 'Gate closed'; entry.tone = 'block'; }
    return entry;
}

const outputOf = (p, ak) => {
    const e = p.a[ak];
    if (!e || !e.rawText) return null;
    return parseAgentJson(e.rawText);       // also reads an answer that arrived inside an error message
};

function deriveClassification(out) {
    if (!out) return null;
    const sum = out.summary || {};
    if (typeof sum.recoverableItemCount === 'number' || typeof sum.notRecoverableItemCount === 'number') {   // live agent shape
        const yes = sum.recoverableItemCount || 0, no = sum.notRecoverableItemCount || 0;
        if (yes && no) return 'mixed';
        if (yes) return 'recoverable';
        if (no) return 'not-recoverable';
    }
    const route = (out.summary && (out.summary.route || out.summary.overallRoute || out.summary.verdict))
        || out.route || out.overallRoute || out.verdict || (out.recommendation && out.recommendation.action) || '';
    const r = String(route).toLowerCase();
    if (!r) return null;
    if (r.includes('mixed') || r.includes('split')) return 'mixed';
    if (r.includes('not-recoverable') || r.includes('not recoverable') || r.includes('non-recoverable') || r.includes('no-chargeback') || r.includes('unrecoverable')) return 'not-recoverable';
    if (r.includes('recoverable') || r.includes('chargeback')) return 'recoverable';
    return null;
}

function hopTypes(out) {
    const hops = out && typeof out === 'object' ? (Array.isArray(out.hops) ? out.hops : Array.isArray(out.register) ? out.register : []) : [];
    return hops.map(h => String((h && (h.toType || h.to_type || h.counterpartyType || h.type)) || '').toLowerCase());
}

function strOwed(out) {
    if (!out) return false;
    const list = Array.isArray(out.instruments) ? out.instruments : Array.isArray(out.obligations) ? out.obligations : [];
    return list.some(i => {
        if (!i || typeof i !== 'object') return false;
        const owed = i.owed === true || i.required === true || String(i.status || '').toLowerCase() === 'owed';
        const name = `${i.instrument || ''} ${i.id || ''} ${i.name || ''} ${i.key || ''} ${i.type || ''}`.toLowerCase();
        return owed && (/\bstr\b/.test(name) || name.includes('suspicious'));
    });
}

function derivePersonaFlags(p) {
    const rc = outputOf(p, 'recognitionCheck');
    p.recognised = !!(rc && (rc.earlyExit === true || rc.recognitionResult === 'match'));
    p.classification = deriveClassification(outputOf(p, 'transactionClassification'));
    const types = hopTypes(outputOf(p, 'fundsTrace'));
    p.mule = types.includes('mule');
    p.casp = types.includes('casp');
    p.str = strOwed(outputOf(p, 'obligationCheck'));
    const ci = outputOf(p, 'caseIntake');
    p.vulnerable = !!(ci && ci.vulnerability && ci.vulnerability.flagged);
}

/* ---------------- building a persona from a case row ---------------- */

function buildPersona(row, existing) {
    const p = existing || { a: {} };
    p.id = row.reference;
    p.caseId = row.id;
    p.customer = row.customer_name || (row.details && row.details.customer && row.details.customer.name) || row.reference;
    p.tag = regionTag(row);
    p.region = row.region_code || null;
    p.amount = formatMoney(row.disputed_total, row.currency);
    p.currency = row.currency || null;
    p.disputedTotal = row.disputed_total;
    p.channel = row.channel || '—';
    p.headline = row.summary || '';
    p.product = '—';
    p.urgency = humanise(row.urgency) || 'Medium';
    p.personaId = row.persona_id || null;
    p.archetype = row.archetype || null;
    p.row = row;

    const runs = Array.isArray(row.runs) ? row.runs : [];
    const latest = {};
    runs.forEach(r => {
        const ak = AGENT_KEYS[r.agent_key] || r.agent_key;
        if (!ak) return;
        const prev = latest[ak];
        if (!prev || Date.parse(r.started_at || 0) >= Date.parse(prev.started_at || 0)) latest[ak] = r;
    });
    const a = {};
    PIPELINE_AGENTS.forEach(ak => { a[ak] = latest[ak] ? agentEntryFromRun(ak, latest[ak]) : emptyAgentEntry(ak); });
    Object.keys(latest).forEach(ak => { if (!a[ak]) a[ak] = agentEntryFromRun(ak, latest[ak]); });
    p.a = a;
    p.latestRuns = latest;
    derivePersonaFlags(p);
    return p;
}

function applyRowToState(p, row) {
    const id = p.id;
    const s = state[id] || (state[id] = freshState());
    const prevGates = s.gates.slice();
    const prevIntakeDone = s.agentStatus.caseIntake === 'done';
    const firstLoad = s.loaded !== true;

    s.stage = row.stage || 0;
    s.stageStatus = row.stage_status || 'idle';
    s.status = row.status || 'open';
    s.screenIdx = Math.max((row.stage || 0) - 1, 0);
    if (s.lastScreenIdx !== s.screenIdx) { s.activeStageTab = s.screenIdx; s.lastScreenIdx = s.screenIdx; }

    const gates = [null, null, null, null, null, null];
    const approver = [null, null, null, null, null, null];
    const decidedAt = [null, null, null, null, null, null];
    const reason = [null, null, null, null, null, null];
    // Who escalated a stage and who took it over. These are steps on the way to a decision, not the decision:
    // a stage counts as decided only once it is approved or overridden. (Treating "taken over" as decided is what
    // left an escalated case stuck with no Approve button.)
    const escalation = [null, null, null, null, null, null];
    const name = d => { const who = d.decided_by_name || 'Unknown'; return d.decided_role ? `${who} (${humanise(d.decided_role)})` : who; };
    const rows = (Array.isArray(row.decisions) ? row.decisions : []).slice().sort((x, y) => Date.parse(x.decided_at || 0) - Date.parse(y.decided_at || 0));
    rows.forEach(d => {
        const i = SCREEN_KEYS.indexOf(d.screen_key);
        if (i < 0) return;
        if (d.decision_type === 'escalate') { escalation[i] = { by: name(d), at: d.decided_at || null, reason: d.rationale || null, takenBy: null, takenAt: null }; return; }
        if (d.decision_type === 'take_escalation') { if (escalation[i]) { escalation[i].takenBy = name(d); escalation[i].takenAt = d.decided_at || null; } return; }
        if (d.decision_type !== 'approve_screen' && d.decision_type !== 'override_screen') return;
        gates[i] = d.decision_type === 'approve_screen' ? 'approve' : 'override';
        approver[i] = name(d);
        decidedAt[i] = d.decided_at || null;
        reason[i] = d.rationale || null;
    });
    const at = Math.max((row.stage || 0) - 1, 0);
    if ((row.stage_status || '') === 'escalated' && escalation[at] && !gates[at]) {      // still waiting for a senior: show who escalated and why
        gates[at] = 'escalate'; approver[at] = escalation[at].by; decidedAt[at] = escalation[at].at; reason[at] = escalation[at].reason;
    }
    s.escalation = escalation;
    s.gates = gates; s.gateApprover = approver; s.gateDecidedAt = decidedAt; s.gateReason = reason;

    s.closed = s.status === 'decided' || s.status === 'closed';
    s.escalated = s.stageStatus === 'escalated';
    s.escalatedAt = s.escalated ? s.screenIdx : null;
    s.escalatedTo = row.escalated_to_name || row.escalated_to || null;
    s.stopped = s.stageStatus === 'stopped';

    const agentStatus = {};
    Object.keys(p.latestRuns || {}).forEach(ak => {
        const r = p.latestRuns[ak];
        if (r.status === 'queued') agentStatus[ak] = 'queued';            // waiting for the agent before it: no timer yet
        else if (r.status === 'running') agentStatus[ak] = 'running';
        else if (r.status === 'succeeded') agentStatus[ak] = p.a[ak] && p.a[ak].blocked ? 'blocked' : 'done';
        else agentStatus[ak] = 'done';
    });
    s.agentStatus = agentStatus;
    s.allowed = row.allowed || null;

    const intake = p.a.caseIntake;
    if (agentStatus.caseIntake === 'done' && intake && !intake.isFallback) {
        s.urgencyLevel = intake.urgencyLevel || 'Medium';
        s.slaStartedAt = intake.completedAt ? Date.parse(intake.completedAt) : (s.slaStartedAt || Date.now());
    } else {
        s.urgencyLevel = null;
        s.slaStartedAt = null;
    }

    if (s.closed) releaseArtefacts(p);

    // Customer-message drafts are still composed in the browser: the first one
    // when Case Intake completes, the others when a gate is decided. On the
    // first load of a case we catch up quietly; later transitions announce.
    s.loaded = true;
    return s;
}

/* ---------------- visible scope ----------------
   Which cases the signed-in user may see. Filled from GET /api/cases (the
   platform filters by the user's bank, suite and role). Empty until the list
   has loaded, so no bank ever sees another bank's cases. */
const scope = { personas: [], loaded: false, active: false };
let pollTimer = null;
let refreshing = false;

function anyRunning() {
    return scope.personas.some(p => Object.values(state[p.id]?.agentStatus || {}).some(st => st === 'running' || st === 'queued'));
}

// A case past stage 0 whose agent rows have not arrived yet: the workspace
// shows "Restoring" and the list is polled quickly until the rows appear.
export function isRestoring(s) {
    return !!s && (s.stage || 0) > 0 && !s.closed && Object.keys(s.agentStatus || {}).length === 0;
}
function anyRestoring() {
    return scope.personas.some(p => isRestoring(state[p.id]));
}

function schedulePoll() {
    clearTimeout(pollTimer);
    pollTimer = null;
    if (!scope.active) return;
    pollTimer = setTimeout(refreshCases, anyRunning() || anyRestoring() ? POLL_FAST_MS : POLL_SLOW_MS);
}

/** Reloads the list from the API and reschedules the poll. */
export async function refreshCases({ silent = true } = {}) {
    if (!scope.active) return;
    if (refreshing) return;
    refreshing = true;
    try {
        const data = await api(LIST_URL);
        if (scope.active) applyCases(data && data.cases ? data.cases : []);
    } catch (e) {
        if (!silent) showToast(`Could not refresh cases: ${e.message}`, 'flag', 'flag');
    } finally {
        refreshing = false;
        schedulePoll();
    }
}

function applyCases(dbCases) {
    const byId = new Map(scope.personas.map(p => [p.id, p]));
    const personas = (dbCases || []).filter(c => c && c.reference).map(row => {
        const p = buildPersona(row, byId.get(row.reference));
        applyRowToState(p, row);
        return p;
    });
    scope.personas = personas;
    scope.loaded = true;
    emit();
}

/** Give the store the cases the API returned for the active bank. Starts polling. */
export function setVisibleCases(dbCases) {
    scope.active = true;
    applyCases(dbCases);
    // A list fetched without include=state has no runs: fetch the full state now.
    const needsState = (dbCases || []).some(c => c && !Array.isArray(c.runs));
    if (needsState) refreshCases();
    else schedulePoll();
}
export function clearVisibleCases() {
    scope.active = false;
    clearTimeout(pollTimer);
    pollTimer = null;
    scope.personas = [];
    scope.loaded = false;
    emit();
}
export function visiblePersonas() { return scope.personas; }
// Every database case is a real case now, so there are no queue-only placeholders.
export function visibleFiller() { return []; }
export function casesLoaded() { return scope.loaded; }

/* ---------------- read access ---------------- */

export function caseState(id) { return state[id]; }
export function findPersona(id) { return scope.personas.find(p => p.id === id); }
export function findFiller() { return undefined; }
export function dbAgentKey(camelKey) { return CAMEL_TO_DB[camelKey] || camelKey; }

/* ---------------- customer messages ---------------- */

function pushMessage(p, triggerIndex, quiet) {
    const templates = MESSAGES(p);
    if (!templates || triggerIndex >= templates.length) return;
    const s = state[p.id];
    if (!s || s.messages.some(m => m.trigger === triggerIndex + 1)) return; // already drafted
    const tmpl = templates[triggerIndex];
    const t = new Date();
    // Drafted, not sent - a human has to review and explicitly send every
    // message (see sendDraftMessage). Nothing here notifies the customer.
    s.messages.push({ text: tmpl.text, channel: tmpl.channel, suppression: !!tmpl.suppression, time: t.toTimeString().slice(0, 5), trigger: triggerIndex + 1, status: 'draft', draftedAt: t.toISOString(), sentAt: null });
    if (!quiet) showToast(`New customer message drafted (${tmpl.channel}) - awaiting review`, 'msg', 'msg');
}

// Fires every message whose afterGate matches the screen whose gate was just
// decided - a screen can trigger more than one message, or none at all.
function pushMessagesForGate(p, screenIdx, quiet) {
    const templates = MESSAGES(p);
    if (!templates) return;
    templates.forEach((tmpl, i) => {
        if (tmpl.afterGate === screenIdx) pushMessage(p, i, quiet);
    });
}

export function updateDraftMessage(p, msgIndex, text) {
    const msg = state[p.id].messages[msgIndex];
    if (!msg || msg.status !== 'draft') return;
    msg.text = text;
    emit();
}

// The only point a customer is genuinely notified. Whatever text is in the
// draft at this moment (including any human edits) is what goes out.
export function sendDraftMessage(p, msgIndex) {
    const msg = state[p.id].messages[msgIndex];
    if (!msg || msg.status !== 'draft') return;
    if (!msg.text || !msg.text.trim()) { showToast('Message is empty - add some text before sending.', 'flag', 'flag'); return; }
    msg.status = 'sent';
    msg.sentAt = new Date().toISOString();
    emit();
    showToast(`Customer notified via ${msg.channel}`, 'msg', 'msg');
}

/* ---------------- pipeline actions (all go to the API) ---------------- */

function setBusy(id, what) {
    if (state[id]) { state[id].busy = what; emit(); }
}

async function callCase(p, path, body, label) {
    const id = p.id;
    setBusy(id, label);
    try {
        const res = await api(`/api/cases/${encodeURIComponent(id)}${path}`, { method: 'POST', body });
        return res;
    } catch (e) {
        showToast(`${label} failed: ${e.message}`, 'flag', 'flag');
        throw e;
    } finally {
        invalidateCase(id); // the timeline and money trail read models have changed
        setBusy(id, null);
        refreshCases();
    }
}

// Cases this session has already tried to start on opening: a start that failed is not retried on
// every refresh (the Start case button stays for that).
const autoStartTried = new Set();

/** Opening a case that has not started yet starts it at once: no Start case click. One try per case per session. */
export function autoStartCase(id) {
    const s = state[id];
    if (!id || !s || autoStartTried.has(id)) return;
    if (s.closed || s.busy || (s.stage || 0) > 0 || Object.keys(s.agentStatus).length > 0) return;
    if (!s.allowed || s.allowed.start !== true) return;        // read-only access or case-run limit reached
    autoStartTried.add(id);
    startCaseIfNew(id);
}

/** Starts the pipeline the first time a case is opened (spends one case run). */
export async function startCaseIfNew(id) {
    const p = findPersona(id);
    if (!p) return;
    const s = state[id];
    if (!s || s.busy) return;
    if ((s.stage || 0) > 0 || Object.keys(s.agentStatus).length > 0) return;
    if (s.allowed && s.allowed.start === false) return;
    try {
        const res = await callCase(p, '/start', undefined, 'Start case');
        if (res && res.case_runs_left !== undefined) s.caseRunsLeft = res.case_runs_left;
        showToast(`${p.customer}'s case started - running Case Intake`, 'msg', 'msg');
    } catch { /* toast already shown */ }
}

// Re-runs a single agent that has already completed (one more attempt in the database).
export async function rerunAgent(p, ak) {
    const s = state[p.id];
    if (!s || s.agentStatus[ak] === 'running' || s.agentStatus[ak] === 'queued') return; // already in flight
    s.agentStatus[ak] = 'running';
    if (p.a[ak]) { p.a[ak].startTime = Date.now(); }
    emit();
    try {
        await callCase(p, `/rerun/${dbAgentKey(ak)}`, undefined, 'Rerun agent');
    } catch {
        s.agentStatus[ak] = p.a[ak] && p.a[ak].runStatus ? (p.a[ak].blocked ? 'blocked' : 'done') : undefined;
        if (!s.agentStatus[ak]) delete s.agentStatus[ak];
        emit();
    }
}

// Cancels the running stage on the server; queued/running rows become cancelled.
export async function stopCase(p) {
    const s = state[p.id];
    if (!s || s.stopped) return;
    try {
        await callCase(p, '/stop', undefined, 'Stop case');
        s.stopped = true;
        emit();
        showToast(`${p.customer}'s case stopped`, 'warn', 'alert');
    } catch { /* toast already shown */ }
}

// Full reset: clears every run and decision on the server, then starts again
// from Case Intake. Callers confirm first.
export async function rerunEntireCase(p) {
    const keep = state[p.id] || freshState();
    try {
        await callCase(p, '/reset', undefined, 'Reset case');
        invalidateCase(p.id);                              // drop every cached tab of the old run (money trail, obligations, timeline, messages)
        const s = freshState();
        s.sapsDraft = null;
        s.counterpartyDrafts = {};
        s.activeStageTab = 0;
        state[p.id] = s;
        emit();
        await callCase(p, '/start', undefined, 'Start case');
        invalidateCase(p.id);
        showToast(`${p.customer}'s case reset - rerunning from Case Intake`, 'msg', 'msg');
    } catch {
        if (!state[p.id]) state[p.id] = keep;
    }
}

/** A senior takes an escalated case. */
export async function takeCase(p) {
    try {
        await callCase(p, '/take', undefined, 'Take case');
        showToast(`You now hold ${p.customer}'s case. Decide the gate to move it on.`, 'success', 'check');
    } catch { /* toast already shown */ }
}

/* ---------------- human gates ---------------- */

export function setActiveStageTab(p, stageIdx) {
    state[p.id].activeStageTab = stageIdx;
    emit();
}

function releaseArtefacts(p) {
    const s = state[p.id];
    if (!s) return;
    const defs = [
        { id: 'chargeback', ok: p.classification !== 'not-recoverable' },
        { id: 'recall', ok: p.mule },
        { id: 'hold', ok: p.casp },
        { id: 'str', ok: p.str },
        { id: 'criminal', ok: p.mule },
        { id: 'determination', ok: true },
    ];
    defs.forEach(d => { if (d.ok) s.artefacts[d.id] = 'released'; });
}

/** Records a human decision at a gate; the server moves the case on. */
export async function handleGate(p, screenIdx, action, reason, user, extra) {
    const s = state[p.id];
    if (!s) return;
    const screenKey = SCREEN_KEYS[screenIdx];
    const body = { screen_key: screenKey, action, rationale: reason || '' };
    if (extra && extra.decided_refund !== undefined) body.decided_refund = extra.decided_refund;
    const gateLabel = SCREENS[screenIdx] ? SCREENS[screenIdx].title : `Gate ${screenIdx + 1}`;

    // Optimistic record so the gate card answers immediately; the refresh
    // replaces it with the database row.
    s.gates[screenIdx] = action;
    s.gateApprover[screenIdx] = user ? `${user.name} (${user.title})` : null;
    s.gateDecidedAt[screenIdx] = new Date().toISOString();
    s.gateReason[screenIdx] = reason || null;
    emit();

    try {
        await callCase(p, '/gate', body, 'Gate decision');
        if (action === 'approve') showToast(`${gateLabel} approved`, 'success', 'check');
        else if (action === 'override') showToast(`${gateLabel} overridden`, 'warn', 'alert');
        else showToast(`${gateLabel} escalated for senior review`, 'warn', 'alert');
        if (screenIdx < SCREENS.length - 1 && action !== 'escalate' && !(screenIdx === 0 && p.recognised)) {
            s.activeStageTab = screenIdx + 1;
            s.lastScreenIdx = screenIdx + 1;
        }
        emit();
    } catch {
        s.gates[screenIdx] = null;
        s.gateApprover[screenIdx] = null;
        s.gateDecidedAt[screenIdx] = null;
        s.gateReason[screenIdx] = null;
        emit();
    }
}

/* ---------------- correspondence drafts ---------------- */

export function setSapsDraft(p, draft) {
    state[p.id].sapsDraft = draft;
    emit();
}
export function updateSapsDraft(p, patch) {
    const s = state[p.id];
    if (!s.sapsDraft) return;
    Object.assign(s.sapsDraft, patch);
    emit();
}
export function setCounterpartyDraft(p, name, draft) {
    state[p.id].counterpartyDrafts[name] = { ...draft, status: 'draft' };
    emit();
}
export function updateCounterpartyDraft(p, name, patch) {
    const draft = state[p.id].counterpartyDrafts[name];
    if (!draft) return;
    Object.assign(draft, patch);
    emit();
}
export function sendCounterpartyDraft(p, name) {
    const draft = state[p.id].counterpartyDrafts[name];
    if (!draft) return;
    if (!draft.body || !draft.body.trim()) { showToast('Email body is empty - add some text before sending.', 'flag', 'flag'); return; }
    draft.status = 'sent';
    emit();
    showToast(`Email sent to ${name}`, 'msg', 'msg');
}
