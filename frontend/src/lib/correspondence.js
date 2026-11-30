// Draft builders for the Correspondence tab. Every draft is only a starting
// point built from real agent output: a human edits and sends it.
import { caseState } from '../store/caseStore.js';
import { parseAgentJson, gP } from './agentReports.js';
import { formatMoney } from './fmt.js';
import { getLiveCaseInfo, isGenuinelyDone } from './caseSelectors.js';

function parsedOutput(p, agentKey) {
    const entry = p.a[agentKey];
    return entry && entry.rawText ? parseAgentJson(entry.rawText) : null;
}

// Whether Obligation Check has genuinely determined that a human needs to
// decide on a voluntary SAPS complaint.
export function getSapsSuitability(p) {
    if (!caseState(p.id) || !isGenuinelyDone(p, 'obligationCheck') || !p.a.obligationCheck.rawText) return false;
    const parsed = parseAgentJson(p.a.obligationCheck.rawText);
    const vcc = parsed && gP(parsed, 'voluntaryCriminalComplaint');
    return !!(vcc && vcc.humanDecisionRequired === true);
}

export function generateSapsDraft(p) {
    const info = getLiveCaseInfo(p);
    const parsed = parsedOutput(p, 'obligationCheck');
    const vcc = (parsed && gP(parsed, 'voluntaryCriminalComplaint')) || {};
    const caseRef = (parsed && gP(parsed, 'caseRef', 'case Ref')) || p.id;

    const subject = `Voluntary Criminal Complaint — Case ${caseRef} — ${p.customer}`;
    const body = `To: South African Police Service (SAPS) — Cyber/Commercial Crimes Unit
Case Reference: ${caseRef}
Customer: ${p.customer}
Disputed Amount: ${info.amount}

I am writing on behalf of FNB to voluntarily report the above matter for evidence preservation purposes.

${vcc.reason || 'A voluntary complaint may be operationally useful for evidence preservation and to obtain a case number should any later recovery process require one.'}

This complaint is submitted voluntarily. No statutory reporting duty has been identified as applying to this case. A case number is requested for our records.

Regards,
[Investigator name]
FNB Fraud Operations`;

    return { subject, body };
}

// Real counterparties come from Funds Trace's own `counterparties` field ([{ name, type }]).
export function getCaseCounterparties(p) {
    const parsed = parsedOutput(p, 'fundsTrace');
    if (!parsed) return [];
    return gP(parsed, 'counterparties') || [];
}

// If Recall & Repatriation is applicable (a counterparty bank/CASP needs to be
// chased), the counterparty gets a funds-recall request built from its
// reasoning. Otherwise recovery is owned by the scheme chargeback route, and
// the counterparty gets an acquirer/merchant fraud notification built from
// Chargeback Preparation's filing data.
export function generateCounterpartyDraft(p, counterparty) {
    const info = getLiveCaseInfo(p);
    const cbParsed = parsedOutput(p, 'chargebackPreparation');
    const rarParsed = parsedOutput(p, 'recallRepatriation');

    const caseRef = (cbParsed && gP(cbParsed, 'caseRef', 'case Ref')) || (rarParsed && gP(rarParsed, 'caseRef', 'case Ref')) || p.id;
    const rarApplicable = rarParsed && rarParsed.applicability && rarParsed.applicability !== 'not-applicable';

    if (rarApplicable) {
        const rec = gP(rarParsed, 'recommendation') || {};
        const subject = `Funds Recall Request — ${counterparty.name} — Case ${caseRef}`;
        const body = `To: ${counterparty.name}${counterparty.type ? ` (${counterparty.type})` : ''} — Fraud/Compliance Desk
Case Reference: ${caseRef}
Disputed Amount: ${info.amount}

We are writing to request your urgent assistance in recalling funds connected to a confirmed fraud case linked to your institution.

${rec.reason || 'Please treat this as a formal request for assistance in restricting and returning the funds identified above.'}

Please confirm receipt of this request and advise on the current status and any hold placed on the funds at your earliest opportunity.

Regards,
FNB Fraud Operations`;
        return { subject, body };
    }

    const chargebacks = (cbParsed && gP(cbParsed, 'chargebacks')) || [];
    const match = chargebacks.find(c => String(c.merchant || '').toUpperCase() === String(counterparty.name).toUpperCase());
    const subject = `Fraud Notification — ${counterparty.name} — Case ${caseRef}`;
    const body = `To: ${counterparty.name}${counterparty.type ? ` (${counterparty.type})` : ''} — Fraud/Chargeback Desk
Case Reference: ${caseRef}
Disputed Amount: ${match ? formatMoney(match.amount, match.currency || (p && p.currency)) : info.amount}
${match ? `Reference: ${match.chargebackRef || ''}` : ''}
${match ? `Scheme Condition: ${match.scheme || ''} ${match.condition || ''}`.trim() : ''}
${match && match.filingDeadline ? `Filing Deadline: ${match.filingDeadline}` : ''}

We are formally notifying you of a confirmed card-not-present fraud dispute involving a transaction processed through your merchant account. A chargeback has been prepared under the scheme condition referenced above and will be filed within the applicable window.

Please preserve all relevant transaction and delivery records pending the chargeback outcome, and direct any queries to this case reference.

Regards,
FNB Fraud Operations`;
    return { subject, body };
}
