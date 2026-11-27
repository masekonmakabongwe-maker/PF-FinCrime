// Pure functions: agent-output parsing, card summaries, and the report bodies
// (returned as HTML strings, shown via <RichHtml> and reused for print/export).
// The nine case agents are presented in plain English by ./agentPlain.js; this
// file keeps the shared clock helpers and the Document Generator report.
import { recoverJson, summariseAgent, renderAgentReport, renderPlainText, plain } from './agentPlain.js';
import { formatMoney } from './fmt.js';

function formatDuration(seconds) {
    if (!seconds || seconds <= 0) return '0s';
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    if (m > 0) {
        return `${m}m ${s}s`;
    }
    return `${s}s`;
}

function formatLiveClock(seconds) {
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = (seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
}

// Wall-clock timestamp, e.g. "20 Aug, 22:58" - used next to agents and human
// gate decisions so it's clear WHEN something happened, not just how long it took.
function formatWallClock(isoString) {
    if (!isoString) return '';
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '';
    const datePart = d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
    const timePart = d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${datePart}, ${timePart}`;
}

// South African date/time convention (DD Mon YYYY, 24h time) - used for
// incident-timeline entries, which can span multiple days so need the full
// date, unlike formatWallClock's shorter "just now-ish" style.
function formatSATimestamp(isoString) {
    if (!isoString) return '';
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '';
    const datePart = d.toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' });
    const timePart = d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${datePart} ${timePart}`;
}

/* ============================================================
   UN-TRUNCATED OUTPUT FORMATTER
   ============================================================ */
function parseAgentJson(rawText) {
    if (!rawText) return null;
    let obj = rawText;
    if (typeof rawText === 'string') {
        try { obj = JSON.parse(rawText); } catch (e) { return recoverJson(rawText); }   // an answer inside an error message is still an answer
    }
    if (obj && obj.output) {
        if (typeof obj.output === 'string') {
            try { obj = JSON.parse(obj.output); } catch (e) { obj = obj.output; }
        } else {
            obj = obj.output;
        }
    }
    return obj;
}

function formatAgentData(agentKey, data) {
    if (!data) return { finding: 'No data', desc: 'No output available.', tone: 'clean', reasoning: [], fullText: '', urgencyLevel: null };

    let finding = 'Completed Analysis';
    let desc = '';
    let tone = 'clean';
    let reasoning = [];
    let fullText = '';
    let urgencyLevel = null;

    if (typeof data === 'string') {
        fullText = data;
        const parsed = parseAgentJson(data);
        if (parsed && typeof parsed === 'object') {
            data = parsed;
        } else {
            return {
                finding: 'Analysis complete',
                desc: plain(data.length > 400 ? `${data.slice(0, 400).replace(/\s+\S*$/, '')}\u2026` : data),
                tone: 'clean',
                reasoning: [],
                fullText: data,
                urgencyLevel: null
            };
        }
    } else {
        fullText = JSON.stringify(data, null, 2);
    }

    // The nine case agents: finding, summary and key facts in plain English.
    const summary = summariseAgent(agentKey, data);
    if (summary) return { ...summary, fullText };

    const getProp = (o, ...keys) => {
        if (!o) return undefined;
        for (const k of keys) {
            if (o[k] !== undefined) return o[k];
        }
        return undefined;
    };

    if (agentKey === 'caseIntake') {
        // provisionalHypothesis, reportedTotal and reportedCount live nested under
        // reportedEvent in the real API payload, not at the top level - compute
        // reportedEvent first so these lookups check the right place.
        const reportedEvent = getProp(data, 'reportedEvent', 'reported Event') || {};
        const provHyp = getProp(reportedEvent, 'provisionalHypothesis', 'provisional Hypothesis') || getProp(data, 'provisionalHypothesis', 'provisional Hypothesis');
        const rec = getProp(data, 'recommendation') || {};
        finding = provHyp || (rec.action ? String(rec.action).replace(/-/g, ' ') : null) || 'Case record structured';

        let parts = [];
        if (data.status) parts.push(`Status: ${data.status}`);
        const reportedTotal = getProp(reportedEvent, 'reportedTotal', 'reported Total') || getProp(data, 'reportedTotal', 'reported Total');
        if (reportedTotal && reportedTotal.amount) {
            parts.push(`Reported Amount: ${formatMoney(reportedTotal.amount, reportedTotal.currency)}`);
        }
        const reportedCount = getProp(reportedEvent, 'reportedCount', 'reported Count') || getProp(data, 'reportedCount', 'reported Count');
        if (reportedCount) parts.push(`Disputed Items: ${reportedCount}`);

        desc = parts.join(' · ');
        const custPos = getProp(reportedEvent, 'customerPosition', 'customer Position');
        if (custPos) {
            desc += `<br/><br/><b>Customer Statement:</b> ${custPos}`;
        }

        const materialGaps = getProp(data, 'materialGaps', 'material Gaps');
        if (materialGaps && Array.isArray(materialGaps)) {
            reasoning = materialGaps;
        } else if (rec.reason) {
            reasoning = [rec.reason];
        }

        const urgency = getProp(data, 'urgency') || {};
        if (urgency.level === 'high') tone = 'flag';
        // Vulnerability flag or a blocked/gated status outranks urgency for tone.
        const vulnerability = getProp(data, 'vulnerability') || {};
        if (vulnerability.flagged) tone = 'flag';
        if (typeof data.status === 'string' && /block|fail|error/i.test(data.status)) tone = 'block';
        // Normalise to the four SLA tiers the Cases table understands. The live
        // payload only ever returns high/medium/low; "critical" is reserved for
        // vulnerability-flagged cases, which warrant the tightest SLA regardless
        // of what the agent itself reported.
        if (vulnerability.flagged) urgencyLevel = 'Critical';
        else if (urgency.level === 'high') urgencyLevel = 'High';
        else if (urgency.level === 'medium') urgencyLevel = 'Medium';
        else if (urgency.level === 'low') urgencyLevel = 'Low';
        else urgencyLevel = 'Medium'; // agent completed but didn't state a level - don't leave the SLA clock unset
    }
    else if (agentKey === 'recognitionCheck') {
        const res = getProp(data, 'recognitionResult', 'recognition Result') || 'Processed';
        const humanReviewLabels = { 'human-review-required': 'Human Review Required', 'blocked-insufficient-evidence': 'Blocked — Insufficient Evidence' };
        finding = res === 'no-match' ? 'Not Recognised — Fraud Route'
            : res === 'match' ? 'Recognised Subscription'
            : (humanReviewLabels[res] || humanReviewLabels[data.status] || (res && res !== 'Processed' ? res.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Recognition Completed'));

        const conf = getProp(data, 'confidence') || {};
        const rec = getProp(data, 'recommendation') || {};
        desc = conf.basis || rec.reason || 'Statement history checked against active mandates.';
        if (res === 'no-match') tone = 'flag';
        else if (res === 'match') tone = 'clean';
        else tone = 'flag'; // human-review-required, blocked-insufficient-evidence, or anything else uncertain
        if (typeof data.status === 'string' && /block|fail|error/i.test(data.status)) tone = 'block';

        // Real field name is "checks", not "merchantChecks" - check both to be safe.
        const merchantChecks = getProp(data, 'checks', 'merchantChecks', 'merchant Checks');
        const materialGaps = getProp(data, 'materialGaps', 'material Gaps');
        if (merchantChecks && Array.isArray(merchantChecks)) {
            reasoning = merchantChecks.map(m => `<b>${m.transactionRef || m.subject || m.merchant || 'Item'}:</b> ${m.reason || 'Check completed'}`);
        } else if (materialGaps && Array.isArray(materialGaps)) {
            reasoning = materialGaps;
        }
    }
    else {
        const materialGaps = getProp(data, 'materialGaps', 'material Gaps');

        // Every agent from Transaction Classification onward returns this same
        // "gated" envelope when an upstream human decision hasn't been recorded
        // yet: applicability: 'not-applicable' + a top-level reason (a DIFFERENT
        // field from recommendation.reason, which is usually null in this state -
        // that mismatch is what produced the generic "Analysis Completed" /
        // "processed the transaction..." boilerplate here before). Handle it
        // first, before falling through to the generic recommendation-based path.
        if (data.applicability === 'not-applicable') {
            finding = 'Not Yet Applicable';
            desc = data.reason || 'This agent has not yet run its normal analysis - an upstream human decision is still pending.';
            tone = 'flag';
            if (materialGaps && Array.isArray(materialGaps)) reasoning = materialGaps;
        } else {
            const provHyp = getProp(data, 'provisionalHypothesis', 'provisional Hypothesis');
            const rec = getProp(data, 'recommendation') || {};
            finding = provHyp || data.finding || (rec.action ? String(rec.action).replace(/-/g, ' ') : null) || 'Analysis Completed';

            let descParts = [];
            if (rec.reason) descParts.push(rec.reason);
            else if (data.reason) descParts.push(data.reason); // top-level reason, when recommendation.reason is empty
            const custPos = getProp(data, 'customerPosition', 'customer Position');
            if (custPos) descParts.push(custPos);
            if (data.desc) descParts.push(data.desc);

            desc = descParts.join(' ') || 'The agent processed the transaction and returned full analytical findings.';

            if (materialGaps && Array.isArray(materialGaps)) {
                reasoning = materialGaps;
            }
            if (data.status === 'failed' || data.error) tone = 'block';
        }
    }

    return { finding, desc, tone, reasoning, fullText, urgencyLevel };
}

/* ============================================================
   DYNAMIC MULTI-AGENT REPORT DISPATCHER
   Routes parsed payload to dedicated renderer per unique schema
   ============================================================ */
function renderRichAgentReport(data, fallbackAgentKey) {
    if (!data) return '<div class="panel-empty">No output available.</div>';

    let obj = data;
    if (typeof data === 'string') {
        try {
            const parsed = JSON.parse(data);
            obj = parsed && parsed.output ? (typeof parsed.output === 'string' ? JSON.parse(parsed.output) : parsed.output) : parsed;
        } catch (e) {
            obj = recoverJson(data);                           // an answer wrapped in an error message
            if (!obj) return renderPlainText(data);            // the agent answered in prose: show it as prose
        }
    }
    if (!obj || typeof obj !== 'object') return renderPlainText(String(data));

    const agentType = (obj.agent || fallbackAgentKey || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (agentType === 'documentgenerator') {
        return obj.applicability === 'not-applicable' ? renderAgentReport(fallbackAgentKey, obj) : renderDocumentGeneratorReport(obj);
    }
    // Every other agent, including one this build has never seen, is shown in plain English.
    return renderAgentReport(fallbackAgentKey, obj);
}

function gP(o, ...keys) {
    if (!o || typeof o !== 'object') return undefined;
    for (const k of keys) {
        if (o[k] !== undefined) return o[k];
    }
    return undefined;
}

function humanizeKey(key) {
    return key
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\b\w/g, c => c.toUpperCase());
}

function formatLeafValue(val) {
    if (val === null || val === undefined || val === '') return '—';
    if (typeof val === 'boolean') return val ? 'Yes' : 'No';
    if (typeof val === 'number') return val.toLocaleString('en-ZA');
    return String(val);
}

// Used when a raw value is being pulled out to serve as a section header
// (see renderJsonAsProse below). If it already reads as prose (has spaces),
// leave it alone - only code-identifier-shaped values ("caseRef") get the
// camelCase/kebab/snake -> "Title Case" treatment.
function humanizeValue(val) {
    const str = String(val);
    if (/\s/.test(str)) return str;
    return humanizeKey(str);
}

// Recursively turns an arbitrary JSON object into readable, hierarchical
// prose - section headers from key names, bullet lists for simple arrays,
// repeated cards for arrays of objects, nested subsections for nested
// objects. Used wherever an agent's real output doesn't match a bespoke
// renderer's expected fields, so the fallback is never raw JSON syntax,
// regardless of what shape a given agent's live response actually turns
// out to have.
function renderJsonAsProse(obj, depth) {
    depth = depth || 0;
    if (obj === null || obj === undefined) return '';
    if (typeof obj !== 'object') return `<p style="font-size:12.5px;margin:0 0 6px;">${formatLeafValue(obj)}</p>`;

    if (Array.isArray(obj)) {
        if (obj.length === 0) return '<p style="color:var(--text-3);font-style:italic;font-size:12px;">None recorded.</p>';
        const allPrimitive = obj.every(v => v === null || typeof v !== 'object');
        if (allPrimitive) {
            return `<ul style="margin:4px 0 12px;padding-left:20px;">${obj.map(v => `<li style="font-size:12.5px;margin-bottom:3px;color:var(--text-2);">${formatLeafValue(v)}</li>`).join('')}</ul>`;
        }
        return obj.map((item) => {
            // Prefer a real label drawn from the object's own content over a
            // meaningless "Item N" counter - most structured records name
            // themselves one way or another.
            const labelKey = ['title', 'name', 'label', 'field', 'id', 'ref', 'type'].find(k => item && item[k] && typeof item[k] !== 'object');
            const header = labelKey ? humanizeValue(item[labelKey]) : null;
            const rest = labelKey ? Object.fromEntries(Object.entries(item).filter(([k]) => k !== labelKey)) : item;
            return `
            <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:10px 12px;margin-bottom:8px;">
                ${header ? `<div style="font-size:11.5px;font-weight:800;color:var(--purple-700);margin-bottom:4px;">${header}</div>` : ''}
                ${renderJsonAsProse(rest, depth + 1)}
            </div>`;
        }).join('');
    }

    const entries = Object.entries(obj).filter(([, v]) => v !== null && v !== undefined && v !== '');
    if (entries.length === 0) return '<p style="color:var(--text-3);font-style:italic;font-size:12px;">No further detail recorded.</p>';

    return entries.map(([key, val]) => {
        const label = humanizeKey(key);
        if (typeof val === 'object') {
            return `
                <div style="margin-bottom:${depth === 0 ? 14 : 10}px;">
                    <div style="font-size:${depth === 0 ? '13px' : '12px'};font-weight:800;color:var(--text);margin-bottom:4px;">${label}</div>
                    ${renderJsonAsProse(val, depth + 1)}
                </div>`;
        }
        return `<p style="font-size:12.5px;margin:0 0 6px;color:var(--text-2);"><b style="color:var(--text);">${label}:</b> ${formatLeafValue(val)}</p>`;
    }).join('');
}

// Document Generator - verified against a real completed response (24 Aug,
// FNB-53042). Each document gets its own real title/template name as the
// section header, not a generic counter; each binding renders as a plain
// Field: Value row using the real field name, not another "Item N".
// Finds a binding's value by field name, tolerant of exact camelCase vs the
// humanized display label, since bindings are stored as {field, value} pairs
// in an array rather than a flat object. Treats "UNKNOWN" the same as
// missing, since that's the agent's own way of saying a field wasn't
// resolved - never worth quoting as if it were real content.
function findBindingValue(doc, ...fieldCandidates) {
    if (!doc || !Array.isArray(doc.bindings)) return null;
    const normalize = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const candidate of fieldCandidates) {
        const target = normalize(candidate);
        const match = doc.bindings.find(b => normalize(b.field || '') === target);
        if (match && match.value != null && match.value !== 'UNKNOWN' && match.value !== '') return match.value;
    }
    return null;
}

// Real bindings like "Transaction Schedule" pack several transactions into
// one semicolon/pipe-delimited string, e.g.
// "AUTH-51204-01 | TECHZONE ONLINE | ZAR 12,400.00 | 2026-08-12T20:14:00+02:00 | ARN ...".
// Splits that back into structured rows for a proper bullet list instead of
// showing the raw delimited string.
function parsePipeSchedule(str) {
    if (!str) return [];
    return String(str).split(';').map(s => s.trim()).filter(Boolean)
        .map(item => item.split('|').map(x => x.trim()).filter(Boolean));
}

function renderDocumentGeneratorReport(obj) {
    const documents = gP(obj, 'documents') || [];
    const summary = gP(obj, 'summary') || {};
    const caseRef = gP(obj, 'caseRef', 'case Ref');
    const customerRef = gP(obj, 'customerRef', 'customer Ref');

    const statusMeta = (status) => {
        const map = {
            'ready-for-human-review': { cls: 'b-medium', label: 'Ready for human review', group: 'ready' },
            'blocked': { cls: 'b-high', label: 'Blocked', group: 'blocked' },
            'approved-confirmed': { cls: 'b-low', label: 'Approved & confirmed', group: 'produced' },
            'completed': { cls: 'b-low', label: 'Completed', group: 'produced' },
        };
        return map[status] || { cls: 'b-neutral', label: status ? String(status).replace(/-/g, ' ') : 'Unknown', group: 'other' };
    };

    const blockedDocs = documents.filter(d => statusMeta(d.status).group === 'blocked');
    const readyDocs = documents.filter(d => statusMeta(d.status).group === 'ready');

    // The two documents that actually carry the incident narrative: whichever
    // one has the SAPS-style incident sentences, and the internal case file
    // (or whichever document has the customer/containment detail) - these
    // vary by which document types a given persona's case produced, so both
    // are found defensively rather than assumed to always exist.
    const incidentDoc = documents.find(d => findBindingValue(d, 'incidentOpeningSentence', 'Incident Opening Sentence'));
    const caseFileDoc = documents.find(d => (d.template && d.template.id === 'DT-09'))
        || documents.find(d => findBindingValue(d, 'customerDescriptor', 'Customer Descriptor'));

    // ---- Build the Incident Summary paragraph from real bindings only -
    // any sentence whose source field is missing is simply left out, rather
    // than showing a gap or invented text. ----
    let incidentParts = [];
    const reportDate = findBindingValue(incidentDoc, 'customerReportDate', 'Customer Report Date') || findBindingValue(caseFileDoc, 'customerReportDate', 'Customer Report Date');
    const customerDescriptor = findBindingValue(caseFileDoc, 'customerDescriptor', 'Customer Descriptor');
    const disputedTotal = findBindingValue(caseFileDoc, 'disputedTotal', 'Disputed Total') || findBindingValue(incidentDoc, 'disputedTotal', 'Disputed Total');
    const txSchedule = parsePipeSchedule(findBindingValue(incidentDoc, 'transactionSchedule', 'Transaction Schedule') || findBindingValue(caseFileDoc, 'disputedItemSchedule', 'Disputed Item Schedule'));

    if (reportDate || customerDescriptor || disputedTotal) {
        const dateStr = reportDate ? formatSATimestamp(reportDate).split(' ').slice(0, 3).join(' ').replace(/\s\d{2}:\d{2}$/, '') : '';
        // customerDescriptor often packs several semicolon-separated facts
        // ("Sipho Ndlovu; card ending 7314; verified contact +27 *** 4412") -
        // the opening sentence only needs the name and card, not the contact
        // number, so it reads as a clean introduction rather than a data dump.
        const shortDescriptor = customerDescriptor ? customerDescriptor.split(';').slice(0, 2).map(s => s.trim()).join(', ') : '';
        incidentParts.push(`${dateStr ? `On ${dateStr}, the` : 'The'} customer${shortDescriptor ? ` (${shortDescriptor})` : ''} reported ${txSchedule.length ? `${txSchedule.length} unauthorised` : ''} transaction${txSchedule.length === 1 ? '' : 's'}${disputedTotal ? ` totaling ${disputedTotal}` : ''}.`);
    }
    const openingSentence = findBindingValue(incidentDoc, 'incidentOpeningSentence', 'Incident Opening Sentence');
    if (openingSentence) incidentParts.push(openingSentence);
    const methodSentence = findBindingValue(incidentDoc, 'incidentMethodSentences', 'Incident Method Sentences');
    if (methodSentence) incidentParts.push(methodSentence);
    const containment = findBindingValue(caseFileDoc, 'containmentActions', 'Containment Actions');
    if (containment) incidentParts.push(`Containment: ${containment}.`);

    const onwardMovement = findBindingValue(incidentDoc, 'onwardMovementSentence', 'Onward Movement Sentence');
    const refundRec = findBindingValue(caseFileDoc, 'provisionalRefundRecommendation', 'Provisional Refund Recommendation');
    const recoverableAmount = findBindingValue(caseFileDoc, 'recoverableAmount', 'Recoverable Amount');
    let closingParts = [];
    if (onwardMovement) closingParts.push(onwardMovement);
    if (refundRec) closingParts.push(`The recommended action is to ${String(refundRec).replace(/-/g, ' ')}${recoverableAmount ? ` of ${recoverableAmount}` : ''}, pending human approval.`);

    // ---- Recommendations & Next Steps now carries what the two removed
    // sections used to show separately - which documents are ready, which
    // are blocked and specifically why, attributed to each document by
    // name rather than a flat bullet list. Built from the same real data
    // (blockReasons, document titles, counts), just as case-specific prose
    // instead of a checklist. ----
    const readyTitles = readyDocs.map(d => d.title || gP(d, 'documentRef', 'document Ref')).filter(Boolean);
    const otherCount = documents.length - readyDocs.length - blockedDocs.length;
    const blockedSentences = blockedDocs.map(doc => {
        const title = doc.title || gP(doc, 'documentRef', 'document Ref') || 'One document';
        const reasons = gP(doc, 'blockReasons', 'block Reasons') || [];
        // First reason only, for a tight one-line-per-document summary -
        // the full list was the removed Material Gaps section; anyone who
        // needs every reason verbatim still has it via "View entire output".
        const primaryReason = reasons[0] ? reasons[0].replace(/\.$/, '').replace(/^./, c => c.toLowerCase()) : 'a mandatory field is unresolved';
        return `${title} is blocked because ${primaryReason}.`;
    });

    // ---- Next steps: the case's own human gate, if the response included
    // one at the top level - otherwise a generic closing line rather than
    // inventing a gate name that isn't actually in the data ----
    const humanGate = gP(obj, 'humanGate') || {};

    let nextStepsParts = [];
    // Every document has to be accounted for here, not just ready+blocked -
    // an earlier version of this sentence silently dropped documents that
    // were already produced/confirmed upstream, which reads like they'd
    // vanished when checked against a real 6-document case.
    nextStepsParts.push(`Of the ${summary.documentCount != null ? summary.documentCount : documents.length} document${documents.length === 1 ? '' : 's'} generated for this case, ${readyDocs.length} ${readyDocs.length === 1 ? 'is' : 'are'} ready for human review and ${blockedDocs.length} remain${blockedDocs.length === 1 ? 's' : ''} blocked${otherCount > 0 ? `, with the remaining ${otherCount} already produced and confirmed upstream` : ''}.`);
    if (blockedSentences.length) nextStepsParts.push(blockedSentences.join(' '));
    if (readyTitles.length) nextStepsParts.push(`${readyTitles.length === 1 ? readyTitles[0] : `${readyTitles.slice(0, -1).join(', ')} and ${readyTitles[readyTitles.length - 1]}`} require${readyTitles.length === 1 ? 's' : ''} only human sign-off before use.`);
    if (humanGate.gateId) nextStepsParts.push(`The file is currently stationed at the human gate (\`${humanGate.gateId}\`)${humanGate.requiredRole ? `, awaiting review by a ${String(humanGate.requiredRole).replace(/-/g, ' ')}` : ''}.`);

    return `
    <div class="agent-report-wrap" style="line-height:1.6;font-size:13px;">
        <div style="border-bottom:2px solid var(--border-soft);padding-bottom:10px;margin-bottom:16px;">
            <div style="font-size:16px;font-weight:800;color:var(--purple-800);">📑 Document Generator</div>
        </div>

        <div class="dg-section-label">Case Overview</div>
        <p style="margin:0 0 4px;">Case Reference: <b>${caseRef || '—'}</b></p>
        <p style="margin:0 0 16px;">Customer Reference: <b>${customerRef || '—'}</b></p>
        <p style="margin:0 0 16px;">Status: <b>${obj.status || 'Completed'}</b></p>

        ${incidentParts.length ? `
        <div class="dg-section-label">Incident Summary</div>
        <p>${incidentParts.join(' ')}</p>
        ${txSchedule.length ? `
        <p style="margin-bottom:4px;">The disputed transaction${txSchedule.length === 1 ? ' is' : 's are'}:</p>
        <ul style="margin:0 0 10px;padding-left:20px;">
            ${txSchedule.map(row => `<li>${row.slice(0, 3).join(' — ')}</li>`).join('')}
        </ul>` : ''}
        ${closingParts.length ? `<p style="margin-bottom:16px;">${closingParts.join(' ')}</p>` : ''}
        ` : ''}

        <div class="dg-section-label">Recommendations &amp; Next Steps</div>
        <p>${nextStepsParts.join(' ')}</p>
    </div>`;
}

export { formatDuration, formatLiveClock, formatWallClock, formatSATimestamp, parseAgentJson, formatAgentData, renderRichAgentReport, gP };
