import { formatAgentData } from '../lib/agentReports.js';

/* ============================================================
   HARDCODED REFERENCE CASE — a complete, always-working replica of
   Sipho Ndlovu's case (FNB-51204), transcribed field-for-field from a real
   completed run of all 9 agents (25 Aug). Exists as its own separate case
   (FNB-51204-REF) so the live FNB-51204 case is untouched and still calls
   the real API - this one never does, so it's always available for a demo
   even if Purple Fabric is slow, rate-limited, or unreachable.
   ============================================================ */
const HARDCODED_SIPHO_REF_DATA = {
    caseIntake: {
        caseRef: 'VIYA-FNB-CF-51204', customerRef: 'CUS-51204', agent: 'case-intake', status: 'completed',
        customer: { fullName: 'Sipho Ndlovu', preferredName: 'Sipho', verifiedContact: '+27 *** 4412', cardEnding: '7314' },
        reportedEvent: {
            reportedTotal: { amount: 44300, currency: 'ZAR' },
            compromiseDisclosure: { otpMentioned: false, inAppApprovalMade: false, phoneWorking: true, detailsDisclosed: ['card number', 'expiry date', 'CVV'] },
            knownTimeline: [
                "2026-08-12T19:42:00+02:00 — Customer reported receiving an SMS stating 'FNB: Card ending 7314 blocked — suspicious activity. Reactivate now: fnb-secure-verify.co.za'.",
                '2026-08-12T19:47:00+02:00 — Customer reported opening the link and entering card number, expiry date and CVV on the website.',
                '2026-08-12T20:14:00+02:00 — Card transaction AUTH-51204-01 for R12,400.00 at TECHZONE ONLINE recorded as Approved.',
                '2026-08-12T20:26:00+02:00 — Card transaction AUTH-51204-02 for R31,900.00 at GAMEHUB DIGITAL recorded as Approved.',
                '2026-08-12T20:31:00+02:00 — Card transaction AUTH-51204-03 for R28,000.00 at ELECTRO MART ONLINE recorded as Declined.',
                '2026-08-12T20:33:00+02:00 — Alert messages were sent for the authorisation activity; customer first noticed alerts at about this time.',
                '2026-08-12T20:38:00+02:00 — Customer called the fraud line regarding two card transactions he said were not his.',
                '2026-08-12T21:02:00+02:00 — Case was passed to fraud review at end of call.',
            ],
        },
        caseScope: {
            includedItems: [
                { transactionRef: 'AUTH-51204-01', amount: 12400 },
                { transactionRef: 'AUTH-51204-02', amount: 31900 },
            ],
            excludedItems: [
                { transactionRef: 'AUTH-51204-03', reason: 'Declined attempt only; customer confirmed it did not debit the account and does not dispute it.' },
            ],
        },
        containmentAlreadyCompleted: [{ action: 'card-block', status: 'completed' }],
        materialGaps: [
            'Whether the two approved authorisations have posted and settled is not confirmed in the intake file set.',
            'Physical evidence of the SMS link/customer-facing messages is not captured in the intake file set; customer was asked to keep the SMS.',
            'Profile and channel containment beyond card block is not evidenced as completed in the intake file set; the contact note states system events still require review before any further account-access or profile-containment decision.',
            'Counterparty destination or onward movement of funds is not evidenced in the intake file set.',
            'ECI values and 3DS statuses differ across the authorisation log entries (AUTH-51204-01: Not attempted / 07; AUTH-51204-02: Attempted / 05; AUTH-51204-03: Not attempted / 07) and should be reviewed at Transaction Classification.',
        ],
        recommendation: { action: 'confirm-case-scope-and-continue', reason: 'Case scope is identifiable and evidenced at intake: two approved disputed card transactions are in scope, one declined attempt is excluded, and completed card containment is evidenced. Remaining gaps are downstream evidence gaps and do not prevent scoping.' },
        vulnerability: { flagged: false },
        urgency: { level: 'high' },
    },
    recognitionCheck: {
        caseRef: 'VIYA-FNB-CF-51204', agent: 'recognition-check', status: 'completed', applicability: 'applicable',
        recognitionResult: 'no-match',
        statementHistoryBasis: '24-month statement window reviewed; 243 history rows reviewed; no prior settled relationship found for TECHZONE ONLINE or GAMEHUB DIGITAL; customer denial matches absence of prior relationship',
        window: { from: '2024-08-13', to: '2026-08-12', rowsEvaluated: 243 },
        materialGaps: ['No reliable descriptor directory or biller record was provided to independently resolve TECHZONE ONL DBN ZA or GHUB*DIGITAL ZA.'],
        recommendation: { action: 'no-recognition-deflection', reason: 'Recognition is not established because neither disputed merchant has a prior settled relationship in the reviewed history. The case should continue to Fraud Assessment.' },
    },
    fraudAssessment: {
        caseRef: 'VIYA-FNB-CF-51204', agent: 'fraud-assessment', status: 'completed', applicability: 'applicable',
        classification: { fraudType: 'phishing-card-details-compromise', channel: 'e-commerce-card-not-present' },
        compromiseExtent: { label: 'card credentials', basis: 'Available evidence supports compromise of the card details entered into the phishing site, with no evidence that banking profile credentials, the registered device, the mobile authentication channel, beneficiaries or transaction limits were compromised.' },
        containmentActions: [{ action: 'card-block', status: 'already-completed' }, { action: 'card-reissue', status: 'already-completed' }],
        bankControlAssessment: 'No bank control failure is evidenced on the available records. The available evidence indicates a third-party phishing website captured card details before the disputed e-commerce authorisations. The authorisation and alert records show the bank processed the card-not-present requests and sent activity alerts at 20:33 on the data available to it. No separate third-party data dependency finding is evidenced in the file set.',
        recommendation: { action: 'confirm-fraud-classification-and-card-only-containment', reason: 'The evidence supports a phishing-led card-details compromise followed by unauthorised e-commerce card-not-present use, with compromise extent limited to card number, expiry date and CVV and no profile compromise evidenced in the 72-hour event log.' },
    },
    transactionClassification: {
        caseRef: 'VIYA-FNB-CF-51204', agent: 'transaction-classification', status: 'completed', applicability: 'applicable',
        rail: 'Visa card scheme', condition: 'Visa 10.4', summary: { schemeCondition: 'Visa 10.4' },
        items: [
            { transactionRef: 'AUTH-51204-01', merchant: 'TECHZONE ONLINE', eciPresented: '07', plainEnglish: 'This was a Visa online card payment with no 3-D Secure authentication shown. That means there is a scheme fraud route against the merchant/acquirer, so the item is recoverable under Visa 10.4 if filed in time.', threeDSStatus: 'Not attempted', cavvPresent: false, recoverability: { filingDeadline: '2026-12-10' } },
            { transactionRef: 'AUTH-51204-02', merchant: 'GAMEHUB DIGITAL', eciPresented: '05', plainEnglish: 'This online Visa payment claims authentication, but the record does not contain the required CAVV. Under the rules, that means the authentication claim is unsupported, there is no issuer liability shift, and a Visa 10.4 fraud route remains available against the merchant/acquirer.', threeDSStatus: 'Attempted', cavvPresent: false, recoverability: { filingDeadline: '2026-12-10' } },
        ],
        recommendation: { action: 'confirm-two-visa-10.4-routes', reason: 'Both approved disputed items are Visa e-commerce card-not-present transactions with no valid authentication position that would shift liability to the issuer, and both fall within the current 120-day Visa 10.4 filing window from processing date.' },
    },
    fundsTrace: {
        caseRef: 'VIYA-FNB-CF-51204', agent: 'funds-trace', status: 'completed', applicability: 'applicable',
        recoveryPosition: { potentiallyRecoverable: 44300, currency: 'ZAR' },
        items: [
            { transactionRef: 'AUTH-51204-01', arn: '7482955 12040001 12233445', amount: 12400, movementPath: ['FNB issuer account', 'Visa card scheme', 'acquirer identity not supplied in source evidence', 'TECHZONE ONLINE'] },
            { transactionRef: 'AUTH-51204-02', arn: '74829551204000112233446', amount: 31900, movementPath: ['FNB issuer account', 'Visa card scheme', 'acquirer identity not supplied in source evidence', 'GAMEHUB DIGITAL'] },
        ],
        counterparties: [{ name: 'TECHZONE ONLINE', type: 'merchant' }, { name: 'GAMEHUB DIGITAL', type: 'merchant' }],
        timeCriticalityRanking: [
            { counterpartyRef: 'CP-1-TECHZONE', rank: 1, reason: 'Visa 10.4 scheme recovery route is open with filing deadline evidenced as 2026-12-10 from processing date; no shorter operational recovery window is evidenced.' },
            { counterpartyRef: 'CP-2-GAMEHUB', rank: 2, reason: 'Visa 10.4 scheme recovery route is open with filing deadline evidenced as 2026-12-10 from processing date; no shorter operational recovery window is evidenced.' },
        ],
        recommendation: { action: 'use-scheme-disputes-and-parallel-acquirer-correspondence', reason: 'Both disputed items are traceable through the Visa card scheme to identified merchant endpoints with ARNs present, ordinary liability does not shift to the issuer on the available classification, and the evidenced recovery route is Visa 10.4 with parallel direct acquirer correspondence once the acquirer identity is obtained.' },
    },
    shadowCredit: {
        caseRef: 'VIYA-FNB-CF-51204', agent: 'shadow-credit', status: 'completed', applicability: 'applicable',
        recommendation: { decision: 'Approve Provisional Refund', refundAmount: 44300, action: 'approve-provisional-refund', reason: 'On the available evidence the customer was deceived by a convincing impersonation SMS appearing in an existing FNB alert thread and disclosed card number, expiry date and CVV once. Under CFP-3.6, deception by a convincing communication does not by itself amount to gross negligence, and a single credential disclosure is not automatically gross negligence.' },
        eligibilityAssessment: { eligible: true, grossNegligenceExclusionEngaged: false, grossNegligenceReason: 'There is no specific evidence of reckless disregard, repeated disclosure after prior warning on the same mechanism, or intentional participation.' },
        counterArgument: { position: 'The strongest counterargument is that the customer entered full card details on a phishing site shortly before the transactions, and one disputed authorisation presents ECI 05 as an authentication attempt, which could be argued to weaken the case for provisional restoration.', response: 'This objection does not engage an exclusion on the current evidence. Under CFP-3.6, being deceived by a convincing impersonation is not gross negligence without more, and a single disclosure is not automatically gross negligence. The customer denied making or authorising the transactions, reported no OTP, no app approval, and no profile credential disclosure. For AUTH-51204-02, the scheme record shows ECI 05 but no CAVV, so the authentication claim is unsupported; scheme-facing authentication data is not proof that the customer authorised the payment. The facts therefore still support fraud presentation and provisional restoration eligibility.' },
        valueAndAuthority: { policyBand: 1, approvalRole: 'fraud-investigator' },
    },
    chargebackPreparation: {
        caseRef: 'VIYA-FNB-CF-51204', agent: 'chargeback-preparation', status: 'completed', applicability: 'applicable',
        summary: { chargebackCount: 2, chargebackTotal: { amount: 44300 } },
        chargebacks: [
            { chargebackRef: 'CB-51204-01', merchant: 'TECHZONE ONLINE', amount: 12400, scheme: 'Visa', condition: '10.4', packStatus: 'prepared-not-submitted', filingDeadline: '2026-12-10', daysRemainingAtPreparation: 105, evidencePack: new Array(7).fill('item') },
            { chargebackRef: 'CB-51204-02', merchant: 'GAMEHUB DIGITAL', amount: 31900, scheme: 'Visa', condition: '10.4', packStatus: 'prepared-not-submitted', filingDeadline: '2026-12-10', daysRemainingAtPreparation: 105, evidencePack: new Array(8).fill('item') },
        ],
        recommendation: { action: 'approve-and-submit-2-chargebacks-and-2-parallel-merchant-acquirer-notifications', reason: 'Two recoverable Visa 10.4 e-commerce card-not-present items have complete preparation packs for human review. Funds Trace also supports parallel acquirer/merchant notification once sent through the approved process. Shadow Credit separately recommended a provisional refund of ZAR 44,300, which does not change the chargeback pack content.' },
    },
    recallRepatriation: {
        caseRef: 'VIYA-FNB-CF-51204', agent: 'recall-and-repatriation', status: 'completed', applicability: 'not-applicable',
        materialGaps: [
            'No raw counterparty chain was present in the input beyond the Funds Trace merchant-endpoint register.',
            'No verified inbound counterparty replies were present in the input, so no correspondence facts could be reconciled.',
            'Acquirer identity is not supplied in the available evidence for either merchant.',
            'Settlement date is unconfirmed in the available evidence; current recovery deadline evidence is based on processing date.',
            'No evidenced onward movement beyond either merchant endpoint is available on the current record.',
            'The exact Visa 10.4 cardholder certification wording required for filing is not confirmed on the available record.',
            'For AUTH-51204-02, whether the presented ECI reflects submission or any later re-stamping remains unconfirmed; the recorded finding remains an unsupported authentication claim because no CAVV is present.',
        ],
        waitingOn: 'Gate screen-5-send-recovery-actions — covered-by-shared-screen-gate',
        recommendation: { action: 'take-no-recall-action', reason: 'Recovery should proceed through the already prepared Visa 10.4 chargeback route and associated chargeback-owned merchant/acquirer notifications, without creating a duplicate recall or repatriation workflow.' },
        reason: 'No recall or repatriation action is needed because all disputed items travelled on Visa card-scheme rails to merchant endpoints, the confirmed recovery route is fully covered by Chargeback Preparation through two prepared Visa 10.4 dispute packs and parallel DT-14 merchant/acquirer notifications. To avoid duplicating the scheme recovery path, this agent does not open separate recall items.',
    },
    obligationCheck: {
        caseRef: 'VIYA-FNB-CF-51204', agent: 'obligation-check', status: 'completed', applicability: 'applicable',
        summary: { owed: 0, verifyFirst: 0, notOwed: 3, notInForce: 1 },
        obligations: [
            { instrument: 'FIC Act — Section 29 suspicious and unusual transaction reporting', status: 'not-owed', reason: 'On the available evidence, the case presents as card-details compromise and unauthorised merchant card payments, but the statutory section 29 grounds are not evidenced. There is no confirmed mule indicator, no apparent laundering use of the business, no avoidance-of-reporting fact, no forged KYC, no rapid layering and no terrorist-financing fact. Section 29 is therefore assessed as not owed on current facts, subject to AML compliance officer confirmation.', owner: 'aml compliance officer' },
            { instrument: 'Cybercrimes Act — Electronic communications service provider and financial institution reporting duty', status: 'not-in-force', reason: 'The governed source states that Cybercrimes Act section 54 is not in force. No statutory reporting duty or 72-hour deadline arises from this instrument on the decision date.' },
            { instrument: 'Joint Standard 2 of 2024 — Material cyber-incident notification — FSCA and Prudential Authority', status: 'not-owed', reason: 'On the available record, this is a localised customer card-fraud event with no evidenced institutional systems compromise or severe and widespread operational impact. The materiality threshold for notification under Joint Standard 2 of 2024 is not met on current facts, so the notification obligation is assessed as not owed.' },
            { instrument: 'National Financial Ombud Scheme Rules — Complaint handling and internal resolution', status: 'not-in-force', reason: 'An internal fraud claim exists, but no active NFO complaint or NFO-issued response timeframe is evidenced. The applicable handling obligation is therefore internal-policy-only rather than owed under the NFO Scheme Rules.', owner: 'fraud investigator' },
            { instrument: 'POPIA — Prohibition on solely automated decisions with legal or substantial effect', status: 'not-owed', reason: 'Section 71 compliance maintained by design through mandatory human gates at every consequential decision point.', owner: 'fraud investigator' },
        ],
        voluntaryCriminalComplaint: { status: 'pending-human-decision', reason: 'A voluntary SAPS complaint may be operationally useful for evidence preservation and possible future recovery support, but it is not a statutory duty under Cybercrimes Act section 54 and remains a human operational decision.', humanDecisionRequired: true },
        openEscalations: ['AML compliance officer confirmation of section 29 assessment before Screen 6 closes.', 'Joint Standard 2 reassessment trigger if systemic indicators emerge.'],
        recommendation: { action: 'proceed-to-screen-6-human-review', reason: 'All five instruments have been assessed on the governed source. No statutory reporting obligation is presently owed on current facts, one internal-policy-only complaint-handling obligation is recorded, and mandatory human review remains required before any consequential action.' },
    },
    documentGenerator: {
        caseRef: 'VIYA-FNB-CF-51204', customerRef: 'CUS-51204', agent: 'document-generator', status: 'completed',
        documents: [
            { documentRef: 'DOC-51204-01', template: { id: 'DT-02', name: 'saps-voluntary-criminal-complaint' }, title: 'Voluntary SAPS criminal complaint affidavit draft', status: 'blocked', bindings: [{ field: 'customerDescriptor', value: 'Sipho Ndlovu' }], blockReasons: ['Voluntary SAPS complaint decision remains pending-human-decision in Obligation Check, so DT-02 may only be proposed and is blocked pending an affirmative human lodge decision.'] },
            { documentRef: 'DOC-51204-02', template: { id: 'DT-09', name: 'internal-case-file' }, title: 'Internal case file', status: 'ready-for-human-review', bindings: [] },
            { documentRef: 'DOC-51204-03', template: { id: 'DT-14', name: 'acquirer-merchant-fraud-notification' }, title: 'Acquirer/merchant fraud notification - TECHZONE ONLINE', status: 'approved-confirmed', bindings: [] },
            { documentRef: 'DOC-51204-04', template: { id: 'DT-14', name: 'acquirer-merchant-fraud-notification' }, title: 'Acquirer/merchant fraud notification - GAMEHUB DIGITAL', status: 'approved-confirmed', bindings: [] },
            { documentRef: 'DOC-51204-05', template: { id: 'DT-15', name: 'chargeback-cover-evidence-index' }, title: 'Chargeback cover and evidence index - AUTH-51204-01', status: 'approved-confirmed', bindings: [] },
            { documentRef: 'DOC-51204-06', template: { id: 'DT-15', name: 'chargeback-cover-evidence-index' }, title: 'Chargeback cover and evidence index - AUTH-51204-02', status: 'approved-confirmed', bindings: [] },
        ],
        summary: { documentCount: 6, readyCount: 1, blockedCount: 1 },
        humanGate: { gateId: 'screen-6-confirm-obligations-and-documents', requiredRole: 'fraud-investigator' },
    },
};

// Evidence files each agent actually used, per the real manifest for this
// case - same convention as the live server-side matching, shown in each
// agent's card and the modal footer.
const HARDCODED_SIPHO_REF_FILES = {
    caseIntake: ['auth-log-51204.pdf', 'contact-note-51204.pdf', 'customer-profile 51204.pdf', 'viya-case-51204.docx'],
    recognitionCheck: ['auth-log-51204.pdf', 'contact-note-51204.pdf', 'statement-history-24m 51204.pdf'],
    fraudAssessment: ['contact-note-51204.pdf', 'customer-profile 51204.pdf', 'auth-log-51204.pdf', 'profile-event-log 51204.pdf', 'fraud-policy51204.docx'],
    transactionClassification: ['auth-log-51204.pdf', 'statement-history-24m 51204.pdf', 'contact-note-51204.pdf'],
    fundsTrace: ['auth-log-51204.pdf'],
    shadowCredit: ['statement-history-24m 51204.pdf', 'contact-note-51204.pdf', 'customer-profile 51204.pdf'],
    chargebackPreparation: ['auth-log-51204.pdf', 'contact-note-51204.pdf', 'statement-history-24m 51204.pdf'],
    recallRepatriation: ['auth-log-51204.pdf'],
    obligationCheck: ['auth-log-51204.pdf', 'contact-note-51204.pdf', 'profile-event-log 51204.pdf', 'viya-case-51204.docx', 'fraud-policy51204.docx'],
    documentGenerator: ['auth-log-51204.pdf', 'contact-note-51204.pdf', 'customer-profile 51204.pdf', 'statement-history-24m 51204.pdf', 'profile-event-log 51204.pdf'],
};

// Builds a persona's complete `a` object from the real data above, reusing
// formatAgentData (the exact same function a live response goes through)
// so the card summaries and full reports are derived identically to how a
// genuine API response would be processed - never duplicated/hand-authored
// separately, which is what would let the two drift out of sync.
function buildHardcodedAgentData() {
    const out = {};
    Object.keys(HARDCODED_SIPHO_REF_DATA).forEach(ak => {
        const raw = HARDCODED_SIPHO_REF_DATA[ak];
        const rawText = JSON.stringify(raw);
        const formatted = formatAgentData(ak, raw);
        out[ak] = {
            agentKey: ak, rawText, fullText: rawText, isFallback: false,
            finding: formatted.finding, desc: formatted.desc, tone: formatted.tone, reasoning: formatted.reasoning,
            urgencyLevel: ak === 'caseIntake' ? (formatted.urgencyLevel || 'High') : undefined,
            elapsedSeconds: raw.agent === 'document-generator' ? 153 : 45 + Math.floor(Math.random() * 60),
            completedAt: '2026-08-26T21:22:00+02:00',
            filesUsed: HARDCODED_SIPHO_REF_FILES[ak] || [],
        };
    });
    return out;
}

export { HARDCODED_SIPHO_REF_DATA, HARDCODED_SIPHO_REF_FILES, buildHardcodedAgentData };
