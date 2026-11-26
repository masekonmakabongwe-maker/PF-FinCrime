// Read-only derivations over the case store: status labels, counts, SLA,
// and facts lifted from live agent output. Nothing here mutates state.
import { SCREENS } from '../data/constants.js';
import { caseState, visiblePersonas, visibleFiller } from '../store/caseStore.js';
import { parseAgentJson, gP } from './agentReports.js';
import { formatMoney } from './fmt.js';

export const FILTERS = ['All', 'Not started', 'In progress', 'Awaiting gate', 'Needs decision', 'Done'];

export const REGULATORY_CLOCKS = [
    { label: 'Suspicious transaction report', hours: 15 * 24 },
    { label: 'Cyber offence report', hours: 72 },
    { label: 'Material cyber incident', hours: 24 },
    { label: 'Internal dispute resolution', hours: 20 * 24 },
];

// Response-time targets by urgency tier (Medium/Low are 3 / 5 business days).
const SLA_HOURS = { Critical: 4, High: 24, Medium: 72, Low: 120 };

export function toneColor(tone) {
    return tone === 'clean' ? 'var(--green-700)' : tone === 'block' ? 'var(--red-700)' : 'var(--amber-700)';
}
export function agentToneClass(tone) {
    return tone === 'clean' ? 'tone-clean' : tone === 'block' ? 'tone-block' : 'tone-flag';
}
export function gateActionLabel(action) {
    return action === 'approve' ? 'Approved' : action === 'override' ? 'Overridden' : action === 'escalate' ? 'Escalated' : action;
}

export function agentRunState(p, agentKey) {
    return caseState(p.id).agentStatus[agentKey] || 'pending';
}
export function isAgentFinished(p, agentKey) {
    const st = agentRunState(p, agentKey);
    return st === 'done' || st === 'blocked';
}

// True only when the agent really completed - a timed-out or unreachable
// agent is also marked 'done' (so the pipeline can proceed), and isFallback
// is what tells the two apart.
export function isGenuinelyDone(p, agentKey) {
    const s = caseState(p.id);
    return s.agentStatus[agentKey] === 'done' && !!p.a[agentKey] && p.a[agentKey].isFallback !== true;
}

export function isCaseRunning(p) {
    const s = caseState(p.id);
    return !s.closed && !s.escalated && Object.keys(s.agentStatus).length > 0;
}

export function caseStatusLabel(p) {
    const s = caseState(p.id);
    if (s.closed) return 'Done';
    if (s.escalated) return 'Needs decision';
    if (Object.keys(s.agentStatus).length === 0) return 'Not started';
    // Agents on the current screen still running = in progress; all finished
    // and waiting on a human = awaiting gate.
    const scr = SCREENS[s.screenIdx];
    const ran = scr ? scr.agents.filter(ak => s.agentStatus[ak]) : [];   // agents without a run are not part of this stage's run
    const allCurrentDone = ran.length > 0 && ran.every(ak => s.agentStatus[ak] === 'done' || s.agentStatus[ak] === 'blocked');
    return allCurrentDone ? 'Awaiting gate' : 'In progress';
}

export function caseCounts() {
    const PERSONAS = visiblePersonas(), FILLER = visibleFiller();
    let notStarted = 0, inProgress = 0, awaitingGate = 0, needsDecision = 0, resolved = 0;
    PERSONAS.forEach(p => {
        const label = caseStatusLabel(p);
        if (label === 'Done') resolved++;
        else if (label === 'Needs decision') needsDecision++;
        else if (label === 'Not started') notStarted++;
        else if (label === 'In progress') inProgress++;
        else awaitingGate++;
    });
    // Filler cases never run, so they are always "not started".
    notStarted += FILLER.length;
    return { total: PERSONAS.length + FILLER.length, notStarted, inProgress, awaitingGate, needsDecision, resolved };
}

// The last agent that actually completed for this case, walking the
// screen/agent order backwards.
export function lastAgentFinding(p) {
    const s = caseState(p.id);
    for (let i = SCREENS.length - 1; i >= 0; i--) {
        const agents = SCREENS[i].agents;
        for (let j = agents.length - 1; j >= 0; j--) {
            const ak = agents[j];
            if (s.agentStatus[ak] === 'done' && p.a[ak] && p.a[ak].finding) return p.a[ak].finding;
        }
    }
    return null;
}

// Countdown starts when Case Intake completes, never before.
export function slaInfo(p) {
    const s = caseState(p.id);
    if (!s.slaStartedAt || !s.urgencyLevel || s.closed) return null;   // a closed case has no running clock
    const targetHours = SLA_HOURS[s.urgencyLevel] || SLA_HOURS.Medium;
    const deadline = s.slaStartedAt + targetHours * 3600 * 1000;
    const remainingMs = deadline - Date.now();
    return { level: s.urgencyLevel, deadline, remainingMs, overdue: remainingMs <= 0 };
}
export function formatSlaCountdown(remainingMs) {
    const abs = Math.abs(remainingMs);
    const h = Math.floor(abs / 3600000);
    const m = Math.floor((abs % 3600000) / 60000);
    const label = h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${m}m`;
    return remainingMs <= 0 ? `Overdue ${label}` : label;
}
export function slaToneSuffix(sla) {
    return sla.overdue ? 'overdue' : sla.remainingMs < 3600000 ? 'warn' : 'ok';
}

// true/false once Case Intake has genuinely confirmed vulnerability either
// way, or null while that's still unknown.
export function getLiveVulnerability(p) {
    if (!isGenuinelyDone(p, 'caseIntake') || !p.a.caseIntake.rawText) return null;
    const parsed = parseAgentJson(p.a.caseIntake.rawText);
    if (!parsed || !parsed.vulnerability) return null;
    return !!parsed.vulnerability.flagged;
}

// Disputed amount / channel / product from the live Case Intake response.
// Shows a plain placeholder until an agent has genuinely said so.
export function getLiveCaseInfo(p) {
    const info = { amount: '—', channel: '—', product: '—', live: false };
    if (!isGenuinelyDone(p, 'caseIntake') || !p.a.caseIntake.rawText) return info;

    const parsed = parseAgentJson(p.a.caseIntake.rawText);
    if (!parsed) return info;

    const reportedEvent = gP(parsed, 'reportedEvent', 'reported Event') || {};
    const reportedTotal = gP(reportedEvent, 'reportedTotal', 'reported Total') || {};
    const customer = gP(parsed, 'customer') || {};

    if (reportedTotal.amount != null) {
        info.amount = formatMoney(reportedTotal.amount, reportedTotal.currency || p.currency);   // the case's own currency, not always rand
        info.live = true;
    }
    const liveChannel = gP(reportedEvent, 'channel') || gP(parsed, 'channel') || gP(customer, 'channel');
    if (liveChannel) { info.channel = liveChannel; info.live = true; }

    const liveProduct = gP(customer, 'product') || gP(customer, 'accountProduct', 'account Product') || gP(parsed, 'product');
    if (liveProduct) { info.product = liveProduct; info.live = true; }

    return info;
}

export function progressRing(p) {
    const s = caseState(p.id);
    // Only the genuinely-closed deflection path uses the shorter 2-screen scale.
    const denom = (s.closed && p.recognised) ? 2 : SCREENS.length;
    const num = Math.min(s.screenIdx + (s.closed ? 1 : 0), denom);
    return { num, denom, frac: Math.min(num / denom, 1) };
}
