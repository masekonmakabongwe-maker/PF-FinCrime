/* ============================================================
   USERS / ROLES
   ============================================================ */
const ROLES = [
    { id: 'accountable', name: 'K. Adebayo', title: 'Accountable Person', initials: 'KA', rank: 3, scope: 'Approves every gate for every case', username: 'k.adebayo@cfddemo.bank' },
];
const GATE_MIN_RANK = [1, 1, 1, 1, 1, 3];

/* ============================================================
   MODEL — 6 screens · 11 agents
   ============================================================ */
const SCREENS = [
    { n: 1, id: 's1', title: 'Case Summary', sub: 'Confirm the record', gateRole: 'Investigator', gateAuthority: null, agents: ['caseIntake', 'recognitionCheck'] },
    { n: 2, id: 's2', title: 'Fraud Assessment', sub: 'Confirm cause · approve containment', gateRole: 'Investigator', gateAuthority: null, agents: ['fraudAssessment'] },
    { n: 3, id: 's3', title: 'Recovery Assessment', sub: 'Confirm route per transaction', gateRole: 'Investigator', gateAuthority: null, agents: ['transactionClassification', 'fundsTrace'] },
    { n: 4, id: 's4', title: 'Customer Position', sub: 'Refund now, or not', gateRole: 'Investigator or fraud manager', gateAuthority: 'Authority by value', agents: ['shadowCredit'] },
    { n: 5, id: 's5', title: 'Recovery Actions', sub: 'Approve what leaves the bank', gateRole: 'Investigator', gateAuthority: null, agents: ['chargebackPreparation', 'recallRepatriation'] },
    { n: 6, id: 's6', title: 'Obligations & Closure', sub: 'Sign off filings', gateRole: 'Accountable person', gateAuthority: null, agents: ['obligationCheck', 'documentGenerator'] },
];

const AGENTS = {
    caseIntake: { label: 'Case Intake', tier: 'standard', icon: 'search', desc: 'Builds the first reliable case record from raw evidence, flags vulnerability, sets urgency and gates all downstream automation until a human reviews.' },
    recognitionCheck: { label: 'Recognition Check', tier: 'reasoning', icon: 'shieldcheck', desc: "Checks every disputed transaction against the customer's own history to see if it could be their own spend before fraud investigation begins." },
    fraudAssessment: { label: 'Fraud Assessment', tier: 'reasoning', icon: 'shieldcheck', desc: 'Classifies how the fraud happened, determines how deep the compromise went using the policy scale and recommends proportionate containment.' },
    transactionClassification: { label: 'Transaction Classification', tier: 'reasoning', icon: 'card', desc: 'Reads ECI codes, scheme rails and card-present indicators to determine whether a disputed transaction is recoverable, not-recoverable or needs human verification before any chargeback effort begins.' },
    fundsTrace: { label: 'Funds Trace', tier: 'reasoning', icon: 'trace', desc: "Reconstructs where the disputed value went after leaving the customer's account, identifies recovery targets by counterparty class and assigns the right recovery action to each. Does not send recalls." },
    shadowCredit: { label: 'Shadow Credit', tier: 'reasoning', icon: 'piggy', desc: 'Assesses whether the customer is eligible for a provisional refund, checks exclusions, surfaces counterarguments, derives the authority band and recommends a named human decision.' },
    chargebackPreparation: { label: 'Chargeback Preparation', tier: 'standard', icon: 'filetext', desc: 'Assembles the evidence pack for each recoverable scheme-card transaction, selects the correct templates, and prepares everything for human review and submission. Never submits anything itself.' },
    recallRepatriation: { label: 'Recall & Repatriation', tier: 'reasoning', icon: 'send', desc: 'Reconciles the Funds Trace register with counterparty replies, prepares recall requests, chase plans and CASP hold requests for human approval.' },
    obligationCheck: { label: 'Obligation Check', tier: 'reasoning', icon: 'clock', desc: "Reviews all regulatory and operational obligations arising from the case across five instruments and tells the human what is owed, what isn't, and what needs a decision." },
    documentGenerator: { label: 'Document Generator', tier: 'standard', icon: 'fileplus', desc: 'Selects the right document templates for the case state, resolves all variables from approved evidence and produces a structured package for the deterministic renderer.' },
    messageComposer: { label: 'Message Composer', tier: 'standard', icon: 'msg', desc: 'Drafts customer-facing updates once a human decision is recorded at a gate, matching channel and tone to what actually happened in the case.' },
};

// Map specifying exact allowed upstream entities per agent
// Field lists below are taken directly from the live Purple Fabric "Run" screens for
// each agent (screenshots, 20 Aug), cross-checked against each asset's OpenAPI spec.
// Every field shown on an agent's Run screen is a required multipart field there - so,
// unlike the earlier version of this map, ALLOWED and MANDATORY are now identical sets
// per agent. Kept as two separate maps for clarity of intent (one gates payload
// contents, the other gates whether the agent runs at all) even though the values match.
const AGENT_ALLOWED_INPUTS = {
    caseIntake: [],
    recognitionCheck: ['CASE_INTAKE_OUTPUT_TEXT'],
    fraudAssessment: ['CASE_INTAKE_OUTPUT_TEXT', 'RECOGNITION_CHECK_OUTPUT_TEXT'],
    transactionClassification: ['RECOGNITION_CHECK_OUTPUT_TEXT', 'FRAUD_ASSESSMENT_OUTPUT_TEXT'],
    fundsTrace: ['FRAUD_ASSESSMENT_OUTPUT_TEXT', 'TRANSACTION_CLASSIFICATION_OUTPUT_TEXT'],
    shadowCredit: ['CASE_INTAKE_OUTPUT_TEXT', 'FRAUD_ASSESSMENT_OUTPUT_TEXT', 'TRANSACTION_CLASSIFICATION_OUTPUT_TEXT', 'FUNDS_TRACE_OUTPUT_TEXT'],
    chargebackPreparation: ['FRAUD_ASSESSMENT_OUTPUT_TEXT', 'TRANSACTION_CLASSIFICATION_OUTPUT_TEXT', 'FUNDS_TRACE_OUTPUT_TEXT', 'SHADOW_CREDIT_OUTPUT_TEXT'],
    recallRepatriation: ['TRANSACTION_CLASSIFICATION_OUTPUT_TEXT', 'FUNDS_TRACE_OUTPUT_TEXT', 'SHADOW_CREDIT_OUTPUT_TEXT', 'CHARGEBACK_PREPARATION_OUTPUT_TEXT'],
    obligationCheck: ['CASE_INTAKE_OUTPUT_TEXT', 'RECOGNITION_CHECK_OUTPUT_TEXT', 'FRAUD_ASSESSMENT_OUTPUT_TEXT', 'TRANSACTION_CLASSIFICATION_OUTPUT_TEXT', 'FUNDS_TRACE_OUTPUT_TEXT', 'SHADOW_CREDIT_OUTPUT_TEXT', 'CHARGEBACK_PREPARATION_OUTPUT_TEXT', 'RECALL_REPATRIATION_OUTPUT_TEXT'],
    documentGenerator: ['CASE_INTAKE_OUTPUT_TEXT', 'RECOGNITION_CHECK_OUTPUT_TEXT', 'FRAUD_ASSESSMENT_OUTPUT_TEXT', 'TRANSACTION_CLASSIFICATION_OUTPUT_TEXT', 'FUNDS_TRACE_OUTPUT_TEXT', 'SHADOW_CREDIT_OUTPUT_TEXT', 'CHARGEBACK_PREPARATION_OUTPUT_TEXT', 'RECALL_REPATRIATION_OUTPUT_TEXT', 'OBLIGATION_CHECK_OUTPUT_TEXT']
};

// Strict mandatory inputs that must exist before calling an agent - see note above,
// these now match AGENT_ALLOWED_INPUTS exactly per the live Run screens.
const AGENT_MANDATORY_INPUTS = {
    caseIntake: [],
    recognitionCheck: ['CASE_INTAKE_OUTPUT_TEXT'],
    fraudAssessment: ['CASE_INTAKE_OUTPUT_TEXT', 'RECOGNITION_CHECK_OUTPUT_TEXT'],
    transactionClassification: ['RECOGNITION_CHECK_OUTPUT_TEXT', 'FRAUD_ASSESSMENT_OUTPUT_TEXT'],
    fundsTrace: ['FRAUD_ASSESSMENT_OUTPUT_TEXT', 'TRANSACTION_CLASSIFICATION_OUTPUT_TEXT'],
    shadowCredit: ['CASE_INTAKE_OUTPUT_TEXT', 'FRAUD_ASSESSMENT_OUTPUT_TEXT', 'TRANSACTION_CLASSIFICATION_OUTPUT_TEXT', 'FUNDS_TRACE_OUTPUT_TEXT'],
    chargebackPreparation: ['FRAUD_ASSESSMENT_OUTPUT_TEXT', 'TRANSACTION_CLASSIFICATION_OUTPUT_TEXT', 'FUNDS_TRACE_OUTPUT_TEXT', 'SHADOW_CREDIT_OUTPUT_TEXT'],
    recallRepatriation: ['TRANSACTION_CLASSIFICATION_OUTPUT_TEXT', 'FUNDS_TRACE_OUTPUT_TEXT', 'SHADOW_CREDIT_OUTPUT_TEXT', 'CHARGEBACK_PREPARATION_OUTPUT_TEXT'],
    obligationCheck: ['CASE_INTAKE_OUTPUT_TEXT', 'RECOGNITION_CHECK_OUTPUT_TEXT', 'FRAUD_ASSESSMENT_OUTPUT_TEXT', 'TRANSACTION_CLASSIFICATION_OUTPUT_TEXT', 'FUNDS_TRACE_OUTPUT_TEXT', 'SHADOW_CREDIT_OUTPUT_TEXT', 'CHARGEBACK_PREPARATION_OUTPUT_TEXT', 'RECALL_REPATRIATION_OUTPUT_TEXT'],
    documentGenerator: ['CASE_INTAKE_OUTPUT_TEXT', 'RECOGNITION_CHECK_OUTPUT_TEXT', 'FRAUD_ASSESSMENT_OUTPUT_TEXT', 'TRANSACTION_CLASSIFICATION_OUTPUT_TEXT', 'FUNDS_TRACE_OUTPUT_TEXT', 'SHADOW_CREDIT_OUTPUT_TEXT', 'CHARGEBACK_PREPARATION_OUTPUT_TEXT', 'RECALL_REPATRIATION_OUTPUT_TEXT', 'OBLIGATION_CHECK_OUTPUT_TEXT']
};

const ARTEFACT_DEFS = [
    { id: 'chargeback', label: 'Chargeback filing', afterGate: 5, needsChargeback: true },
    { id: 'recall', label: 'Recall request', afterGate: 5, needsMule: true },
    { id: 'hold', label: 'Hold request', afterGate: 5, needsCASP: true },
    { id: 'str', label: 'Suspicious transaction report', afterGate: 6, needsSTR: true },
    { id: 'criminal', label: 'Criminal case report', afterGate: 6, needsMule: true },
    { id: 'determination', label: 'Written determination', afterGate: 6, always: true },
];

const POLICY_TEXT = {
    'FNB-51204': { clause: 'Policy clause 4.2(b)', text: 'Where card-not-present fraud is confirmed recoverable under scheme rules and the cardholder’s own verification is clean, a provisional refund may be issued ahead of scheme resolution.' },
    'FNB-51890': { clause: 'Policy clause 6.1 / Recall', text: 'Where scheme recovery is unavailable due to full authentication via device malware, immediate cross-institution recall and repatriation across counterparty chains is authorized.' },
    'FNB-52377': { clause: 'Policy clause 2.1 (Deflection)', text: 'Amount similarity alone never establishes recognition, and amount difference alone never defeats it. Active recurring mandates with consistent cadence resolve to customer liability.' },
    'FNB-53042': { clause: 'Policy clauses 4.2(b) and 7.3', text: 'Vulnerable customer provision permits immediate full provisional credit ahead of recovery completion where vulnerability flags and third-party data latency coincide.' }
};

const CHANNEL_ICON = { 'App push': 'radio', 'SMS': 'send', 'Email': 'filetext', 'Voice call': 'user' };

export { ROLES, GATE_MIN_RANK, SCREENS, AGENTS, AGENT_ALLOWED_INPUTS, AGENT_MANDATORY_INPUTS, ARTEFACT_DEFS, POLICY_TEXT, CHANNEL_ICON };
