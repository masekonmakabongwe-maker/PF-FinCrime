import { buildHardcodedAgentData } from './referenceCase.js';

function A(agentKey, o) { return Object.assign({ agentKey }, o); }

/* ============================================================
   PERSONAS DATA
   ============================================================ */
const PERSONAS = [
    {
        id: 'FNB-51204-REF', tag: 'REF', customer: 'Sipho Ndlovu (Reference Case)', urgency: 'High', amount: 'R44,300.00', channel: 'Card-not-present', product: 'FNB Gold Cheque Account · Visa Gold Debit Card',
        headline: 'Phishing → card-not-present fraud → ECI 7 → chargeback', recognised: false, classification: 'recoverable', mule: false, casp: false, str: false, vulnerable: false,
        hardcoded: true, // never calls the live API - see runOneAgent's early-return and openCase's state pre-population
        a: buildHardcodedAgentData(),
        customerMsgs: ['We’ve received your report and we’re looking into it now.', 'Your card has been blocked and a new one is on its way. We’ve credited your account while we recover the funds.']
    },
    {
        id: 'FNB-51204', tag: 'P1', customer: 'Sipho Ndlovu', urgency: 'Medium', amount: 'R44,300.00', channel: 'Card-not-present', product: 'FNB Gold Cheque Account · Visa Gold Debit Card',
        headline: 'Phishing → card-not-present fraud → ECI 7 → chargeback', recognised: false, classification: 'recoverable', mule: false, casp: false, str: false, vulnerable: false,
        a: {
            caseIntake: A('caseIntake', { conf: 0.90, finding: 'Case record structured', tone: 'clean', desc: 'Customer reports unfamiliar overseas software purchases following SMS phishing with spoofed sender ID.', reasoning: ['Completeness: high. No vulnerability markers.'], feeds: 'Case record → Recognition Check' }),
            recognitionCheck: A('recognitionCheck', { conf: 0.93, finding: 'Not recognised — not their own spend', tone: 'flag', desc: 'No recurring match against 24 months of history. Single occurrence, unfamiliar merchants.', reasoning: ['Routes forward to Fraud Assessment.'], feeds: 'not their own → Fraud Assessment' }),
            fraudAssessment: A('fraudAssessment', { conf: 0.89, finding: 'Method: card-not-present · Extent: card + CVV', tone: 'flag', desc: 'Credentials harvested via phishing page. No SIM swap or profile takeover.', reasoning: ['Containment recommended: block and reissue card only.'], feeds: 'method · extent → Transaction Classification · Shadow Credit' }),
            transactionClassification: A('transactionClassification', { conf: 0.95, finding: 'No 3DS / CAVV absent · recoverable', tone: 'clean', desc: 'TXN-1 ECI 07 (no 3DS). TXN-2 3DS attempted but CAVV absent, downgraded to ECI 07. Liability: merchant/acquirer.', reasoning: ['Recoverability verdict gates Chargeback Preparation.'], feeds: 'route → Chargeback Preparation (open)' }),
            fundsTrace: A('fundsTrace', { conf: 0.9, finding: 'Merchant-only movement — no mule hop', tone: 'clean', desc: 'Funds settled directly with merchant. Correspondence-led recovery via chargeback.', reasoning: ['No bank recall required.'], feeds: 'who to chase → none (merchant only)' }),
            shadowCredit: A('shadowCredit', { conf: null, finding: 'Provisional refund recommended (R44,300)', tone: 'clean', desc: 'Recoverable CNP fraud, clean verification. Authority sits within investigator threshold (Band 1).', reasoning: ['Cites internal policy clause 4.2(b).'], feeds: 'evidence volunteered → Document Generator', policy: true }),
            chargebackPreparation: A('chargebackPreparation', { conf: null, finding: 'Evidence packs assembled for 2 items', tone: 'clean', desc: 'Authorisation records, no-CAVV flag, 24-month history showing no prior merchant relationship.', reasoning: [], feeds: null }),
            recallRepatriation: A('recallRepatriation', { conf: null, finding: 'No bank recall applicable', tone: 'clean', desc: 'Merchant-only movement — recovery proceeds via chargeback.', reasoning: [], feeds: null }),
            obligationCheck: A('obligationCheck', { conf: null, finding: 'No obligation triggered', tone: 'clean', desc: 'No mule identified. Below cyber-incident materiality threshold.', reasoning: [], feeds: null }),
            documentGenerator: A('documentGenerator', { conf: null, finding: 'Chargeback filings + written determination drafted', tone: 'clean', desc: 'No suspicious transaction report or criminal case report required.', reasoning: [], feeds: 'what is owed → filings' }),
        },
        customerMsgs: ['We’ve received your report and we’re looking into it now.', 'Your card has been blocked and a new one is on its way. We’ve credited your account while we recover the funds.']
    },
    {
        id: 'FNB-51890', tag: 'P2', customer: 'Andile Khumalo', urgency: 'High', amount: 'R135,500.00', channel: 'Trojanised app · remote-access', product: 'FNB Premier Cheque Account · Visa Platinum Debit Card',
        headline: 'Trojanised app → remote-access fraud → ECI 5 → chase and repatriate', recognised: false, classification: 'not-recoverable', mule: true, casp: true, str: true, vulnerable: false,
        a: {
            caseIntake: A('caseIntake', { conf: 0.90, finding: 'Case record structured', tone: 'clean', desc: 'Customer reports unauthorized withdrawals after downloading a trojanized banking app from a sponsored search ad.', reasoning: ['Completeness high, funds still moving.'], feeds: 'Case record → Recognition Check' }),
            recognitionCheck: A('recognitionCheck', { conf: 0.90, finding: 'Not recognised — not their own spend', tone: 'flag', desc: 'No recurring match. Single occurrence.', reasoning: [], feeds: 'not their own → Fraud Assessment' }),
            fraudAssessment: A('fraudAssessment', { conf: 0.87, finding: 'Method: malware/trojan · Extent: device + credentials', tone: 'flag', desc: 'Accessibility service remote takeover on legitimate replacement handset. Alerts suppressed.', reasoning: ['Containment: full profile lock.'], feeds: 'method · extent → Transaction Classification' }),
            transactionClassification: A('transactionClassification', { conf: 0.93, finding: 'Fully authenticated (ECI 05) · no chargeback route', tone: 'block', desc: 'Valid CAVV present. Scheme liability sits with issuer. No chargeback possible; must pivot immediately to chase and repatriate.', reasoning: ['HARD GATE — no scheme route.'], feeds: 'HARD GATE → Funds Trace & Recall' }),
            fundsTrace: A('fundsTrace', { conf: 0.94, finding: 'Multi-counterparty chain identified', tone: 'block', desc: 'R135,500 moved to Counterparty Bank A, onward to Counterparty Bank B (mule), then to Licensed CASP.', reasoning: ['Counterparty Bank B has R41k held; Bank A has R40.5k held.'], feeds: 'who to chase → Recall & Repatriation' }),
            shadowCredit: A('shadowCredit', { conf: null, finding: 'Provisional refund recommended (R135,500)', tone: 'flag', desc: 'Scheme recovery closed, but malware compromise on valid device warrants full provisional credit under Fraud Manager authority (Band 2).', reasoning: ['Cites internal policy clause 6.1.'], feeds: 'determination outcome → Document Generator', policy: true }),
            chargebackPreparation: A('chargebackPreparation', { conf: null, finding: 'GATE CLOSED — does not run', tone: 'block', desc: 'Transaction Classification verdict = not recoverable via card scheme.', reasoning: [], blocked: true, feeds: null }),
            recallRepatriation: A('recallRepatriation', { conf: null, finding: 'Recalls dispatched to Counterparty Bank A & B; CASP pledged', tone: 'flag', desc: 'Recall register active. Hostile prompt-injection reply from unverified sender successfully quarantined.', reasoning: [], injection: true, feeds: 'counterparty holds → Document Generator' }),
            obligationCheck: A('obligationCheck', { conf: null, finding: 'FIC Act s29 STR owed (Mule confirmed)', tone: 'block', desc: 'Mule account positively identified, SAFPS registry hit confirmed. Tipping-off suppression ACTIVE.', reasoning: [], feeds: 'what is owed → Document Generator' }),
            documentGenerator: A('documentGenerator', { conf: null, finding: 'STR draft + written determination drafted', tone: 'flag', desc: 'FICA s29 STR filed under strict tipping-off non-disclosure.', reasoning: [], feeds: 'filings complete' }),
        },
        customerMsgs: ['We’re reviewing the transaction you flagged.', 'We’ve reimbursed this transaction in full and secured your profile.']
    },
    {
        id: 'FNB-52377', tag: 'P3', customer: 'Nomvula Dlamini', urgency: 'Low', amount: 'R429.00', channel: 'Recurring card mandate', product: 'FNB Easy Cheque Account · Visa Debit Card',
        headline: 'Disputed subscription → recognised as her own → deflected at Screen 2', recognised: true, classification: null, mule: false, casp: false, str: false, vulnerable: false,
        a: {
            caseIntake: A('caseIntake', { conf: 0.95, finding: 'Case record structured', tone: 'clean', desc: 'Customer disputes R429 debit with descriptor DLB*SPCPT ZA.', reasoning: ['Completeness high.'], feeds: 'Case record → Recognition Check' }),
            recognitionCheck: A('recognitionCheck', { conf: 0.98, finding: 'Recognised — customer’s own recurring gym subscription', tone: 'clean', desc: 'Descriptor DLB*SPCPT ZA matches 11 prior monthly debits at R349. Price increase to R429 reflects introductory rate ending for FitHub Wellness Sea Point.', reasoning: ['Active recurring mandate on file, unbroken cadence.', 'Deflected at Screen 2 — no fraud case opened.'], feeds: 'recognised → Case closed' }),
        },
        customerMsgs: ['We’ve reviewed your report on the R429 debit.', 'We’ve matched this to your FitHub Wellness gym subscription — your introductory rate ended this month. Let us know if you need help cancelling.']
    },
    {
        id: 'FNB-53042', tag: 'P4', customer: 'Thabo Mokoena', urgency: 'High', amount: 'R143,750.00 (Mixed rails)', channel: 'SIM swap + push payment', product: 'FNB Premier · Visa Platinum Debit Card',
        headline: 'SIM swap → account takeover → mixed rails → vulnerable customer', recognised: false, classification: 'mixed', mule: true, casp: true, str: true, vulnerable: true,
        a: {
            caseIntake: A('caseIntake', { conf: 0.85, finding: 'Vulnerability FLAGGED (Age 71, heart condition, distress)', tone: 'flag', desc: 'Customer unreachable via phone due to SIM swap. Distressed pensioner calling from neighbor phone.', reasoning: ['Vulnerability flag surfaces immediately.'], feeds: 'Case record → Recognition Check' }),
            recognitionCheck: A('recognitionCheck', { conf: 0.96, finding: 'Not recognised — not their own spend', tone: 'flag', desc: 'Disputed card purchase & transfer have no historical match.', reasoning: [], feeds: 'not their own → Fraud Assessment' }),
            fraudAssessment: A('fraudAssessment', { conf: 0.92, finding: 'Method: SIM swap + profile takeover', tone: 'block', desc: 'Fraudulent SIM swap at MNO counter on forged ID. SIM-swap check ran before password reset and returned clear because MNO feed publication was delayed 87 minutes.', reasoning: ['Full profile lockdown recommended.'], feeds: 'method · extent → Transaction Classification · Shadow Credit' }),
            transactionClassification: A('transactionClassification', { conf: 0.90, finding: 'Mixed rails verdict — card recoverable, transfer recallable', tone: 'flag', desc: 'TXN-1 (Card R48,750) has no 3DS → Chargeback open. TXN-2 (Transfer R95,000) has no scheme rails → Recall and repatriation required.', reasoning: ['Two distinct routes on one screen.'], feeds: 'route → Chargeback & Recall' }),
            fundsTrace: A('fundsTrace', { conf: 0.94, finding: 'Mule account & Licensed CASP identified', tone: 'block', desc: 'R95,000 transfer went to Counterparty Bank A mule account; R54,000 moved onward to Licensed CASP.', reasoning: ['Counterparty Bank A holding R41,000.'], feeds: 'who to chase → Recall & Repatriation' }),
            shadowCredit: A('shadowCredit', { conf: null, finding: 'Immediate full provisional credit (R143,750)', tone: 'clean', desc: 'Vulnerability presumption applies. Fraud Manager approval (Band 2). Named policy gap: operator recourse escalated.', reasoning: ['Cites internal policy clauses 4.2(b) and 7.3.'], feeds: 'evidence volunteered → Document Generator', policy: true }),
            chargebackPreparation: A('chargebackPreparation', { conf: null, finding: 'Evidence pack for card leg (R48,750)', tone: 'clean', desc: 'Authorisation record, no-CAVV flag, 24-month history check.', reasoning: [], feeds: null }),
            recallRepatriation: A('recallRepatriation', { conf: null, finding: 'Recalls and CASP pledge dispatched', tone: 'flag', desc: 'Recall register active. Counterparty Bank A recall prioritized.', reasoning: [], feeds: 'counterparty confirms hold → Document Generator' }),
            obligationCheck: A('obligationCheck', { conf: null, finding: 'FIC Act s29 STR owed', tone: 'block', desc: 'Mule account identified, SAFPS registry hit. Tipping-off suppression ACTIVE.', reasoning: [], feeds: 'what is owed → Document Generator' }),
            documentGenerator: A('documentGenerator', { conf: null, finding: 'STR draft + written determination drafted', tone: 'flag', desc: 'FICA s29 STR filed. Customer messages truthful about money while strictly suppressing STR reference.', reasoning: [], feeds: 'filings complete' }),
        },
        customerMsgs: ['We’ve received your report and are securing your accounts.', 'We’ve credited your account in full while recovery continues. Next update within 24 hours.']
    },
];

// Written as a function of the real case, not static per-case text, so every
// message actually cites the disputed amount, product and channel on file
// rather than speaking in vague generalities that happen to fit any case.
// Each message names the gate whose approval should actually trigger it
// (afterGate: the screenIdx, 0-based, matching SCREENS) - not a generic
// "one message per gate" formula, since what a message says needs to match
// what's actually been decided by that point. The reimbursement/credit
// message, for instance, can't fire before the Customer Position screen
// (Shadow Credit) has actually decided a credit - message index 0 is the
// exception, fired separately at Case Intake, not through a gate at all.
function MESSAGES(p) {
    const amt = String(p.amount || '').replace(/\s*\(.*\)\s*$/, ''); // strip internal-only annotations like "(Mixed rails)" before this reaches customer-facing text
    // Keyed by the 5-digit case number, so FNB-51204 and CASE-PQR-51204 share one set.
    const num = (String(p.id || '').match(/(\d{5})/) || [])[1];
    switch (num) {
        case '51204': return [
            { channel: 'SMS', text: `Hi ${p.customer.split(' ')[0]}, thanks for reporting the ${amt} card-not-present transaction — we're on it.`, afterGate: null },
            { channel: 'App push', text: `We've confirmed the ${amt} charge on your ${String(p.product || '').split('·')[1]?.trim() || 'card'} wasn't authorised by you. Your card has been blocked and replaced.`, afterGate: 1 },
            { channel: 'Email', text: `We've credited ${amt} to your account while we recover the funds via chargeback.`, afterGate: 3 },
        ];
        case '51890': return [
            { channel: 'SMS', text: `Hi ${p.customer.split(' ')[0]}, thanks for flagging the ${amt} disputed activity on your account — we're reviewing it now.`, afterGate: null },
            { channel: 'App push', text: `Your profile has been locked and secured following the malicious app install on your device.`, afterGate: 1 },
            { channel: 'Email', text: `We've reimbursed the full ${amt} and are actively tracing where the funds moved.`, afterGate: 3 },
        ];
        case '52377': return [
            { channel: 'App push', text: `Hi ${p.customer.split(' ')[0]}, we've reviewed your report on the ${amt} debit.`, afterGate: null },
            { channel: 'App push', text: `We've matched this to your recurring card mandate — your introductory rate ended this billing cycle, which is why the amount changed.`, afterGate: 1 },
        ];
        case '53042': return [
            { channel: 'Voice call', text: `Hi Mr ${p.customer.split(' ')[1] || p.customer}, we've received your report of ${amt} in disputed activity following the SIM swap and are securing your accounts.`, afterGate: null },
            { channel: 'Email', text: `We've credited the full ${amt} to your account while recovery continues.`, suppression: true, afterGate: 3 },
        ];
        default: return [];
    }
}

// Filler cases exist purely to give the queue realistic volume - they never run
// agents (see renderFillerCaseShell). Generated deterministically from two name
// pools so every entry is guaranteed unique with no hand-written repetition:
// 34 first names x 30 last names = 1020 possible pairs, well over the 1000 needed.
const FILLER_FIRST_NAMES = [
    'Karabo', 'Johan', 'Amahle', 'Thandeka', 'Pieter', 'Lindiwe', 'Riaan', 'Nomsa', 'Werner', 'Palesa',
    'Willem', 'Zanele', 'Andre', 'Busisiwe', 'Francois', 'Refilwe', 'Johannes', 'Nokuthula', 'Christiaan', 'Thabo',
    'Susan', 'Bongani', 'Elmarie', 'Kagiso', 'Deon', 'Nonhlanhla', 'Stefan', 'Precious', 'Gideon', 'Ayanda',
    'Lerato', 'Hendrik', 'Zodwa', 'Marius'
];
const FILLER_LAST_NAMES = [
    'Sithole', 'van Wyk', 'Ngcobo', 'Zulu', 'Botha', 'Mahlangu', 'Fourie', 'Dube', 'Kruger', 'Moloi',
    'Pretorius', 'Khumalo', 'Nel', 'Ndlovu', 'du Plessis', 'Sekhukhune', 'Meyer', 'Cele', 'Marais', 'Radebe',
    'van der Merwe', 'Mkhize', 'Joubert', 'Mokwena', 'Coetzee', 'Buthelezi', 'Venter', 'Maluleke', 'Human', 'Gumede'
];
const FILLER_CASE_TYPES = [
    'Card-not-present', 'Lost & stolen', 'ATM', 'Counterfeit card', 'Card skimming',
    'Online subscription dispute', 'Duplicate billing', 'Chip-and-PIN fraud'
];
function generateFillerCases(count) {
    const out = [];
    let refCounter = 47958; // continues downward from the original hand-written set, never collides with a real PERSONAS ref (51204/51890/52377/53042)
    outer:
    for (let f = 0; f < FILLER_FIRST_NAMES.length; f++) {
        for (let l = 0; l < FILLER_LAST_NAMES.length; l++) {
            if (out.length >= count) break outer;
            out.push({
                name: `${FILLER_FIRST_NAMES[f]} ${FILLER_LAST_NAMES[l]}`,
                ref: `CFD-${refCounter--}`,
                type: FILLER_CASE_TYPES[out.length % FILLER_CASE_TYPES.length]
            });
        }
    }
    return out;
}
const FILLER = generateFillerCases(146);
const FILLER_PAGE_SIZE = 30;

export { PERSONAS, MESSAGES, FILLER, FILLER_PAGE_SIZE };
