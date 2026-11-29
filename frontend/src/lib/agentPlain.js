// Plain-English presentation of the nine card-fraud agents' outputs.
//
// The agents return structured JSON written for machines: kebab-case codes,
// camelCase keys, ISO timestamps, database table names and inline policy
// citations. Nothing here shows that raw form. Every value goes through the
// same small set of rules (labels, codes, money, dates, free text), so a field
// an agent adds tomorrow is still shown in clean English under "Other details"
// instead of being dropped or dumped as JSON.
//
// Two entry points:
//   summariseAgent(agentKey, output)  -> what the agent card shows
//   renderAgentReport(agentKey, output) -> the full report (HTML string)

import { currencyPrefix } from './fmt.js';

/* ============================================================ words, labels, codes */

const ACRONYMS = {
    otp: 'OTP', pin: 'PIN', cvv: 'CVV', sms: 'SMS', sca: 'SCA', eci: 'ECI', cavv: 'CAVV', arn: 'ARN', str: 'STR', sar: 'SAR',
    ip: 'IP', id: 'ID', mno: 'MNO', sim: 'SIM', eft: 'EFT', imps: 'IMPS', casp: 'CASP', fos: 'FOS', nfo: 'NFO', saps: 'SAPS',
    fic: 'FIC', mcc: 'MCC', cnp: 'CNP', psr: 'PSR', atm: 'ATM', kyc: 'KYC', uk: 'UK', rbi: 'RBI', pmla: 'PMLA', upi: 'UPI',
    '3ds': '3-D Secure', visa: 'Visa', fnb: 'the bank', nca: 'NCA', fca: 'FCA', sarb: 'SARB', pasa: 'PASA', iban: 'IBAN',
};

function splitWords(key) {
    return String(key)
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ')
        .trim().split(/\s+/).filter(Boolean);
}

function sentenceCase(words) {
    const out = words.map(w => ACRONYMS[w.toLowerCase()] || (/^[A-Z0-9]{2,}$/.test(w) ? w : w.toLowerCase()));
    if (out.length && /^[a-z]/.test(out[0])) out[0] = out[0][0].toUpperCase() + out[0].slice(1);
    return out.join(' ');
}

const LABELS = {
    arn: 'Acquirer reference number', eciPresented: 'ECI presented by the merchant', threeDSStatus: '3-D Secure status',
    cavvPresent: 'Authentication proof (CAVV) present', transactionRef: 'Transaction', sourceRef: 'Source', fullName: 'Name',
    cardEnding: 'Card ending', verifiedContact: 'Verified contact number', accountRef: 'Account', caseRef: 'Case', customerRef: 'Customer reference',
    blockingActionsOnFNB: 'Blocking actions on our own accounts', fnbActionCount: 'Actions on our own accounts',
    strStatus: 'Suspicious transaction report (STR)', strDeadline: 'STR deadline', sarStatus: 'Suspicious activity report (SAR)',
    ficS29Status: 'FIC Act section 29 report', ficS29Deadline: 'FIC Act section 29 deadline', sapsComplaintStatus: 'Police (SAPS) complaint',
    nfoStage: 'Ombud (NFO) stage', fosRightStated: 'Ombudsman (FOS) right stated to the customer', ombudsmanRightStated: 'Ombudsman right stated to the customer',
    scaApplied: 'Strong customer authentication applied', scaRequired: 'Strong customer authentication required',
    section75Relevant: 'Section 75 relevant', section_75_eligible: 'Section 75 eligible', section_75_basis: 'Section 75 basis',
    sca_applied_all_items: 'Strong customer authentication applied to every item', sca_applied_by_item: 'Strong customer authentication by item',
    was_otp_completed: 'OTP completed', mobile_registered: 'Mobile number registered with the bank', otpCompleted: 'OTP completed',
    otpCompromiseMethod: 'How the OTP was compromised', mobileRegistered: 'Mobile number registered with the bank',
    plainEnglish: 'In short', windowHours: 'Period reviewed (hours)', heldAsOf: 'Held amount confirmed as of', replyAt: 'Reply received',
    nextChaseDueAt: 'Next chase due', amountMovedOn: 'Amount moved on', amountGone: 'Amount gone', amountHeld: 'Amount held',
    amountSubjectToRecall: 'Amount to recall', counterpartyRef: 'Counterparty reference', recallRef: 'Recall reference', requestRef: 'Request reference',
    outboundActionRef: 'Outbound action', actionRef: 'Outbound action', chargebackRef: 'Chargeback reference', contactRef: 'Contact reference',
    movementRef: 'Movement', replyId: 'Reply', smsId: 'SMS reference', mandateId: 'Mandate', templateRef: 'Template',
    decisionDueBy: 'Decision due by', deadlineAt: 'Deadline', awarenessAt: 'Bank became aware', policySearched: 'Policy clauses searched',
    casePresentsAsFraud: 'Presents as fraud', priorFraudDisputes: 'Earlier fraud disputes', transactionRowsReviewed: 'Statement rows reviewed',
    highestPriorCardSpend: 'Highest earlier card spend', reopenWindowDays: 'Days the customer has to reopen as fraud',
    customerCanContinueUsingBankingApp: 'Customer can keep using the banking app', bankRestorationAmount: 'Amount the bank restores',
    customerLiabilityAmount: 'Amount the customer bears', postNotificationLossBorneByBank: 'Loss after notification borne by the bank',
    daysRemainingAtPreparation: 'Days left when prepared', filingWindowDays: 'Filing window (days)', windowMeasuredFrom: 'Window measured from',
};

function labelFor(key) {
    if (LABELS[key]) return LABELS[key];
    if (/^[A-Z0-9]+(?:[-_][A-Z0-9]+)+$/.test(key) && !/_/.test(key)) return key;      // a reference used as a key (AUTH-71204-01)
    return sentenceCase(splitWords(key));
}

const CODES = {
    'no-match': 'Not recognised', match: 'Recognised', 'human-review-required': 'Needs human review', 'human-review': 'Needs human review',
    'not-met': 'Not met', met: 'Met', 'verify-first': 'Verify first', 'not-in-force': 'Not in force', owed: 'Owed', 'not-owed': 'Not owed',
    voluntary: 'Voluntary', 'internal-policy-only': 'Internal policy only', recoverable: 'Recoverable', 'not-recoverable': 'Not recoverable',
    'prepared-not-submitted': 'Prepared, not submitted', 'not-submitted': 'Not submitted', 'awaiting-review': 'Awaiting review',
    'not-required': 'Not required', 'covered-by-shared-screen-gate': 'Covered by the shared decision on this screen',
    'already-completed': 'Already done', proposed: 'Proposed', applies: 'Applies', 'does-not-apply': 'Does not apply', unknown: 'Not known',
    full_until_reported: 'Customer bears the loss up to the time it was reported', zero: 'Zero customer liability', 'bank-liable': 'Bank is liable',
    'blocked-pending-human-approval': 'Held until a person approves', 'none-evidenced': 'None on record', 'no-reply': 'No reply yet',
    'reply-quarantined': 'Reply set aside (not trusted)', 'not-scheduled': 'Not scheduled', 'prepared-awaiting-approval': 'Prepared, awaiting approval',
    'unranked-no-window-evidenced': 'Not ranked: no recovery window on record', 'none-content-quarantined-and-flagged': 'None taken: content set aside and flagged',
    'merchant-known-acquirer-unknown': 'Merchant known, acquirer not known', 'fully-identified': 'Fully identified',
    'calendar-days': 'Calendar days', 'business-days': 'Business days', none: 'None', 'scheme-card': 'Card scheme', 'bank-transfer': 'Bank transfer',
    'card-scheme': 'Card scheme', 'e-commerce-card-not-present': 'Online purchase (card not present)',
    'liability-shifted-to-issuer': 'Liability has shifted to the bank as issuer', 'no-scheme-rails': 'Not a card scheme payment',
    'acquirer-and-merchant': 'Acquirer and merchant', 'not-applicable-non-scheme-rail': 'Not applicable (not a card scheme payment)',
    'transaction-processing-date': 'Transaction processing date', 'not-authenticated': 'Not authenticated', authenticated: 'Authenticated',
    'authentication-claim-unsupported': 'Authentication claimed but not supported by the record',
    'no-involvement': 'No customer involvement', 'customer-involvement': 'Customer involvement',
    'fraud-investigator': 'Fraud investigator', 'fraud-manager': 'Fraud manager', 'not-applicable': 'Not applicable', applicable: 'Applicable',
    'unauthorised-card-payments': 'Unauthorised card payments', 'account-takeover': 'Account takeover',
    'smishing-card-details-compromise': 'Card details taken through a fake SMS (smishing)', 'malware-device-takeover': 'Device taken over by malware',
    'sim-swap-account-takeover': 'Account takeover after a SIM swap', 'bank-account': 'Bank account', 'recall-request': 'Recall request',
    'initial-recall-request': 'First recall request', 'scheme-required': 'Required by the card scheme', 'internal-supporting': 'Internal supporting evidence',
    'internal-supporting-pre-empt-representment': 'Internal supporting evidence (to answer a merchant challenge)',
    'continue-to-fraud-assessment': 'Continue to Fraud Assessment', 'recognition-review': 'Review the recognition before going further',
    'internal-complaint': 'Internal complaint', 'one-off-merchant': 'One-off merchant', 'recurring-arrangement': 'Recurring arrangement',
    'beneficiary-payment': 'Payment to a beneficiary', 'recurring-biller': 'Recurring biller', sim_swap: 'SIM swap', credit_card_upto_5L: 'Credit card, limit up to 5 lakh',
};

const isRef = s => /^[A-Z][A-Z0-9*]*(?:[-_/][A-Z0-9*]+)+$/.test(s);                       // CASE-ABC-61204, DT-IN-14
const isCode = s => /^[a-z0-9]+(?:[-_][a-zA-Z0-9]+)*$/.test(s) && /[a-z]/.test(s) && s.length < 90;

function codeText(value) {
    const s = String(value);
    if (CODES[s]) return CODES[s];
    if (/^[A-Z]{2,5}_\d{4}$/.test(s)) return s.replace('_', ' ');                          // PSR_2017
    return sentenceCase(splitWords(s));
}

/* ============================================================ escaping, money, dates */

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ISO_DT = /(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/;
const ISO_D = /(\d{4})-(\d{2})-(\d{2})/;

// Times are shown as the bank recorded them (its own local time), never moved into the viewer's time zone.
function dateText(y, m, d) { return `${Number(d)} ${MONTHS[Number(m) - 1] || m} ${y}`; }
function formatWhen(value) {
    const s = String(value);
    let m = s.match(new RegExp(`^${ISO_DT.source}$`));
    if (m) return `${dateText(m[1], m[2], m[3])}, ${m[4]}:${m[5]}`;
    m = s.match(new RegExp(`^${ISO_D.source}$`));
    if (m) return dateText(m[1], m[2], m[3]);
    m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/);
    if (m) return `${dateText(m[1], m[2], m[3])}, ${m[4]}:${m[5]}`;
    return null;
}

function groupDigits(n, decimals) {
    const fixed = Math.abs(Number(n)).toFixed(decimals);
    const [whole, frac] = fixed.split('.');
    return (Number(n) < 0 ? '-' : '') + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac ? `.${frac}` : '');
}
// Amounts carry the symbol of the case's currency: R (ZAR), ₹ (INR), £ (GBP). See lib/fmt.js.
function money(amount, currency) {
    if (amount === null || amount === undefined || amount === '' || isNaN(Number(amount))) return null;
    return `${currencyPrefix(currency)}${groupDigits(amount, 2)}`;
}
const isMoneyObject = v => v && typeof v === 'object' && !Array.isArray(v) && typeof v.amount === 'number' && Object.keys(v).every(k => k === 'amount' || k === 'currency');
const MONEY_KEY = /(amount|total|balance|refund|limit|held|gone|returned|unexplained|recoverable|restrictable|variance|positions|difference|spend|movedon|restoration|offset|debit|bornebybank|cappertransaction)/i;
const NOT_MONEY_KEY = /(count|days|level|tier|band|rank|score|hours|events|logins|rows|occurrences|found$)/i;

/* ============================================================ free text */

const SOURCES = {
    card_authorisations: 'card authorisation records', contact_notes: 'contact notes', non_card_payments: 'payment records',
    statement_history_12m: '12-month statement history', counterparty_chain: 'counterparty chain record', counterparty_replies: 'counterparty replies',
    mandate_register: 'mandate register', merchant_descriptor_map: 'merchant descriptor directory', policy_rules: 'policy rules',
    policy_templates: 'document templates', visa_fraud_reports: 'Visa fraud reports', profile_event_log: 'profile event log',
    sca_log: 'strong-authentication log', device_ip_log: 'device and IP log', sms_alert_log: 'SMS alert log', mno_feed_log: 'mobile network feed',
    otp_log: 'OTP log', alert_sent_at: 'the alert time', amount_still_held: 'amount still held', as_of: 'as-of', three_ds_status: '3-D Secure status',
    verification_client: 'verification device',
};
const SOURCE_WORDS = { customers: 'customer record', cases: 'case record' };
const TEXT_CODES = ['verify-first', 'not-recoverable', 'prepared-not-submitted', 'not-applicable', 'recognition-review', 'human-review-required',
    'human-review', 'no-match', 'not-in-force', 'not-owed', 'full_until_reported', 'liability-shifted-to-issuer', 'no-scheme-rails',
    'approve-provisional-refund', 'none-evidenced', 'reply-quarantined', 'not-met', 'zero-liability', 'scheme-card', 'one-off-merchant'];
const TEXT_CODE_WORDS = { 'approve-provisional-refund': 'approve the provisional refund', 'zero-liability': 'zero liability', 'no-match': 'no match',
    full_until_reported: 'customer bears the loss until it was reported', 'liability-shifted-to-issuer': 'liability shifted to the bank as issuer',
    'no-scheme-rails': 'not a card scheme payment', 'none-evidenced': 'none on record', 'reply-quarantined': 'reply set aside',
    'scheme-card': 'card scheme', 'one-off-merchant': 'one-off merchant' };
const CURRENCIES = 'INR|ZAR|GBP|USD|EUR';
const COMPOUNDS = new Set(['card-not-present', 'point-of-sale', 'one-time-password', 'day-to-day', 'end-to-end', 'face-to-face', 'peer-to-peer', 'out-of-pocket',
    'up-to-date', 'person-to-person', 'business-to-business', 'three-d-secure', 'know-your-customer', 'state-of-the-art', 'e-commerce-card-not-present']);

function snakeWords(token) {
    if (SOURCES[token]) return SOURCES[token];
    return token.split('_').map(w => ACRONYMS[w] || w).join(' ');
}

/** Free text from an agent -> safe HTML in plain English (dates, amounts, citations, table names, stray codes). */
function plain(text) {
    if (text === null || text === undefined) return '';
    let s = esc(String(text).trim());
    s = s.replace(/\s*\[source:\s*([^\]]+)\]/gi, (_, src) => ` <span class="ar-src">${sourceText(src)}</span>`);
    s = s.replace(/\s*\[((?:[A-Z]{2,5}-)+[A-Za-z0-9.()]+(?:\s*,\s*(?:[A-Z]{2,5}-)+[A-Za-z0-9.()]+)*)\]/g, (_, refs) => ' ' + refs.split(/\s*,\s*/).map(cite).join(''));
    s = s.replace(new RegExp(ISO_DT.source, 'g'), (_, y, mo, d, h, mi) => `${dateText(y, mo, d)}, ${h}:${mi}`);
    s = s.replace(/(?<![\w-])(\d{4})-(\d{2})-(\d{2})(?![\w-]|T\d)/g, (_, y, mo, d) => dateText(y, mo, d));
    s = s.replace(new RegExp(`(?<![\\w-])(${CURRENCIES})\\s?(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)(?![\\w-])`, 'g'), (_, c, n) => `${currencyPrefix(c)}${n.includes(',') ? n : groupDigits(n, n.includes('.') ? 2 : 0)}`);
    s = s.replace(new RegExp(`(?<![\\w.,-])(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)\\s(${CURRENCIES})(?![\\w-])`, 'g'), (_, n, c) => `${currencyPrefix(c)}${n.includes(',') ? n : groupDigits(n, n.includes('.') ? 2 : 0)}`);
    s = s.replace(/(?<![\w-])gate-\d-[a-z-]+(?![\w-])/g, g => (GATE_NAMES[g] ? `the \u201c${GATE_NAMES[g]}\u201d decision` : g.replace(/-/g, ' ')));
    s = s.replace(/(?<![\w-])(case-intake|recognition-check|fraud-assessment|transaction-classification|funds-trace|shadow-credit|chargeback-preparation|recall-and-repatriation|obligation-check|document-generator)(?![\w-])/g, a => AGENT_NAMES[a]);
    TEXT_CODES.forEach(code => { s = s.split(code).join(TEXT_CODE_WORDS[code] || code.replace(/[-_]/g, ' ')); });
    // three or more hyphenated lower-case words are codes, not English (sim-swap-account-takeover); real compounds are kept
    s = s.replace(/(?<![\w*-])[a-z]+(?:-[a-z0-9]+){2,}(?![\w-])/g, w => (COMPOUNDS.has(w) ? w : (CODES[w] ? CODES[w].toLowerCase().replace(/\bsim\b/g, 'SIM') : w.split('-').map(x => ACRONYMS[x] || x).join(' '))));
    s = s.replace(/(?<![\w*-])[a-z0-9]+(?:_[a-z0-9]+)+(?![\w-])/g, snakeWords);
    s = s.replace(/(?<![\w*&;-])[a-z]+(?:[A-Z][a-z0-9]+)+(?![\w-])/g, w => splitWords(w).map(x => ACRONYMS[x.toLowerCase()] || x.toLowerCase()).join(' '));
    s = s.replace(/\bUNKNOWN\b/g, 'not known').replace(/(?<![\w-])true(?![\w-])/g, 'yes').replace(/(?<![\w-])false(?![\w-])/g, 'no').replace(/(?<![\w-])null(?![\w-])/g, 'not recorded');
    return s;
}

const cite = ref => `<span class="ar-cite" title="Policy reference">${esc(ref)}</span>`;

function sourceText(value) {
    return String(value).split(/\s*([/,])\s*/).map(part => {
        if (part === '/' || part === ',') return ', ';
        return esc(part.trim())
            .replace(/(?<![\w*-])([a-z][a-z0-9]*(?:_[a-z0-9]+)*)\.([a-z][a-z0-9_]*)(?![\w-])/g, (_, t, col) => `${t}: ${col.replace(/_/g, ' ')}`)   // table.column
            .replace(/(?<![\w*-])[a-z][a-z0-9]*(?:_[a-z0-9]+)*(?=$|[:\s])/g, t => SOURCES[t] || SOURCE_WORDS[t] || (t.includes('_') ? snakeWords(t) : t))
            .replace(/:(?=\S)/, ': ');
    }).join('');
}

/** A long run-on answer split into short paragraphs at sentence ends (never inside an amount or a citation). */
function paragraphs(text, perParagraph = 2) {
    const raw = String(text || '').trim();
    if (raw.length < 320) return `<p>${plain(raw)}</p>`;
    const sentences = raw.match(/[\s\S]+?[.!?](?:\s*\[[^\]]+\])*(?=\s+[A-Z]|\s*$)/g) || [raw];
    const out = [];
    for (let i = 0; i < sentences.length; i += perParagraph) out.push(`<p>${plain(sentences.slice(i, i + perParagraph).join(' '))}</p>`);
    return out.join('');
}

/* ============================================================ values */

/** One scalar as HTML, or '' when there is nothing to show. `ctx.currency` turns amount-like numbers into money. */
function scalar(value, key, ctx) {
    if (value === null || value === undefined || value === '') return '';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (typeof value === 'number') {
        const k = String(key || '');
        if (/score$/i.test(k) && value > 0 && value <= 1) return `${Math.round(value * 100)} out of 100`;
        if (MONEY_KEY.test(k) && !NOT_MONEY_KEY.test(k)) return esc(money(value, ctx && ctx.currency));
        return esc(Number.isInteger(value) && Math.abs(value) < 10000 ? String(value) : groupDigits(value, Number.isInteger(value) ? 0 : 2));
    }
    const s = String(value).trim();
    if (/source/i.test(String(key || ''))) return capFirst(sourceText(s));
    const when = formatWhen(s);
    if (when) return esc(when);
    if (s === 'UNKNOWN') return 'Not known';
    if (isRef(s)) return `<span class="ar-ref">${esc(s)}</span>`;
    if (isCode(s) || CODES[s]) return esc(codeText(s));
    return capFirst(plain(s));
}
/** Capital first letter, without touching markup the text may start with. */
const capFirst = html => String(html).replace(/^(\s*)([a-z])/, (_, sp, c) => sp + c.toUpperCase());
const lowerFirst = text => String(text).replace(/^([A-Z])(?=[a-z])/, c => c.toLowerCase());

const isScalar = v => v === null || v === undefined || typeof v !== 'object';
const isEmpty = v => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
const currencyOf = (o, ctx) => (o && typeof o === 'object' && typeof o.currency === 'string' ? o.currency : ctx && ctx.currency) || null;

/* ============================================================ building blocks */

const TONES = { good: 'good', warn: 'warn', bad: 'bad', info: 'info', neutral: 'neutral' };
const badge = (text, tone = 'neutral') => (text ? `<span class="ar-badge ${TONES[tone] || 'neutral'}">${esc(text)}</span>` : '');
const section = (title, body, note) => (body && body.trim() ? `<section class="ar-sec"><h3>${esc(title)}</h3>${note ? `<div class="ar-note">${esc(note)}</div>` : ''}${body}</section>` : '');
const callout = (tone, title, body) => (body && body.trim() ? `<div class="ar-callout ${TONES[tone] || 'info'}"><div class="ar-callout-t">${esc(title)}</div><div class="ar-callout-b">${body}</div></div>` : '');
const bullets = (items, map = v => (isScalar(v) ? capFirst(plain(v)) : auto(v))) => { const li = (items || []).filter(i => !isEmpty(i)).map(i => `<li>${map(i)}</li>`); return li.length ? `<ul class="ar-list">${li.join('')}</ul>` : ''; };
const chips = items => { const c = (items || []).filter(i => !isEmpty(i)).map(i => `<span class="ar-chip">${capFirst(scalar(i))}</span>`); return c.length ? `<div class="ar-chips">${c.join('')}</div>` : ''; };
const tiles = list => { const t = list.filter(x => x && x[1] !== '' && x[1] !== null && x[1] !== undefined).map(([k, v, tone]) => `<div class="ar-tile ${TONES[tone] || ''}"><div class="k">${esc(k)}</div><div class="v">${v}</div></div>`); return t.length ? `<div class="ar-tiles">${t.join('')}</div>` : ''; };
/** Label / value pairs. Pairs with nothing to show are left out; long values take the full width. */
function facts(pairs) {
    const rows = pairs.filter(p => p && p[1] !== '' && p[1] !== null && p[1] !== undefined)
        .map(([k, v]) => `<div class="ar-fact${String(v).replace(/<[^>]+>/g, '').length > 90 ? ' wide' : ''}"><dt>${esc(k)}</dt><dd>${v}</dd></div>`);
    return rows.length ? `<dl class="ar-facts">${rows.join('')}</dl>` : '';
}
function table(headers, rows) {
    const body = rows.filter(r => r.some(c => c !== '' && c !== null && c !== undefined));
    if (!body.length) return '';
    return `<div class="ar-table-wrap"><table class="ar-table"><thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
        body.map(r => `<tr>${r.map(c => `<td>${c === '' || c === null || c === undefined ? '<span class="ar-dim">\u2013</span>' : c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const card = (title, right, body) => `<div class="ar-card"><div class="ar-card-h"><div class="ar-card-t">${title}</div>${right ? `<div class="ar-card-r">${right}</div>` : ''}</div>${body || ''}</div>`;
const sub = (title, body) => (body && body.trim() ? `<div class="ar-sub"><h4>${esc(title)}</h4>${body}</div>` : '');

/* ---------------- anything, in plain English ---------------- */

/** Any value an agent returned, shown readably: lists as bullets, uniform rows as a table, objects as labelled facts. */
function auto(value, key, ctx, depth = 0) {
    if (isEmpty(value)) return '';
    if (isScalar(value)) return scalar(value, key, ctx);
    if (isMoneyObject(value)) return esc(money(value.amount, value.currency || (ctx && ctx.currency)));
    if (Array.isArray(value)) {
        const items = value.filter(v => !isEmpty(v));
        if (items.every(isScalar)) {
            return items.every(v => String(v).length < 34) ? chips(items) : bullets(items, v => scalar(v, key, ctx));
        }
        if (items.every(v => v && typeof v === 'object' && !Array.isArray(v))) {
            const keys = [...new Set(items.flatMap(o => Object.keys(o)))].filter(k => items.some(o => !isEmpty(o[k])));
            const flat = items.every(o => keys.every(k => isScalar(o[k]) || isMoneyObject(o[k])));
            const cols = keys.filter(k => k !== 'currency' || !keys.some(x => MONEY_KEY.test(x)));
            if (flat && cols.length <= 6) {
                return table(cols.map(labelFor), items.map(o => cols.map(k => auto(o[k], k, { currency: currencyOf(o, ctx) }, depth + 1))));
            }
            return items.map(o => `<div class="ar-card">${autoObject(o, ctx, depth + 1)}</div>`).join('');
        }
        return bullets(items, v => auto(v, key, ctx, depth + 1));
    }
    return autoObject(value, ctx, depth);
}

function autoObject(obj, ctx, depth = 0, skip = []) {
    const here = { currency: currencyOf(obj, ctx) };
    const keys = Object.keys(obj).filter(k => !skip.includes(k) && !k.startsWith('_') && !isEmpty(obj[k]));
    const hideCurrency = keys.some(k => typeof obj[k] === 'number' && MONEY_KEY.test(k) && !NOT_MONEY_KEY.test(k));
    const simple = [], nested = [];
    keys.forEach(k => {
        if (k === 'currency' && hideCurrency) return;
        const v = obj[k];
        if (isScalar(v) || isMoneyObject(v)) simple.push([labelFor(k), auto(v, k, here, depth)]);
        else nested.push(sub(labelFor(k), auto(v, k, here, depth + 1)));
    });
    return facts(simple) + nested.join('');
}

/** Reads fields off an output and remembers which were shown, so the rest can be listed under "Other details". */
function reader(obj) {
    const used = new Set();
    const src = obj && typeof obj === 'object' ? obj : {};
    return {
        get(...keys) { for (const k of keys) { used.add(k); } for (const k of keys) { if (src[k] !== undefined && src[k] !== null) return src[k]; } return undefined; },
        skip(...keys) { keys.forEach(k => used.add(k)); },
        rest() { const out = {}; Object.keys(src).forEach(k => { if (!used.has(k) && !isEmpty(src[k])) out[k] = src[k]; }); return out; },
        currency: currencyOf(src, null),
    };
}
/** Named fields first (in the order given), then whatever else the object holds. */
function factsOf(obj, order = [], ctx, skip = []) {
    if (!obj || typeof obj !== 'object') return '';
    const here = { currency: currencyOf(obj, ctx) };
    const keys = [...order.filter(k => k in obj), ...Object.keys(obj).filter(k => !order.includes(k))].filter(k => !skip.includes(k) && !isEmpty(obj[k]));
    const hideCurrency = keys.some(k => typeof obj[k] === 'number' && MONEY_KEY.test(k) && !NOT_MONEY_KEY.test(k));
    const simple = [], nested = [];
    keys.forEach(k => {
        if (k === 'currency' && hideCurrency) return;
        if (isScalar(obj[k]) || isMoneyObject(obj[k])) simple.push([labelFor(k), auto(obj[k], k, here)]);
        else nested.push(sub(labelFor(k), auto(obj[k], k, here, 1)));
    });
    return facts(simple) + nested.join('');
}

/* ============================================================ parts every agent shares */

const AGENT_NAMES = {
    'case-intake': 'Case Intake', 'recognition-check': 'Recognition Check', 'fraud-assessment': 'Fraud Assessment',
    'transaction-classification': 'Transaction Classification', 'funds-trace': 'Funds Trace', 'shadow-credit': 'Shadow Credit',
    'chargeback-preparation': 'Chargeback Preparation', 'recall-and-repatriation': 'Recall and Repatriation',
    'obligation-check': 'Obligation Check', 'document-generator': 'Document Generator',
};
const GATE_NAMES = {
    'gate-1-confirm-intake': 'Confirm the case summary', 'gate-2-confirm-recognition-closure': 'Confirm the recognition and close',
    'gate-2-confirm-classification-containment': 'Confirm the fraud assessment and containment', 'gate-2-confirm-fraud-assessment': 'Confirm the fraud assessment',
    'gate-3-confirm-recovery-routes': 'Confirm the recovery routes', 'gate-4-customer-position': 'Decide the customer position',
    'gate-5-send-recovery-actions': 'Approve and send the recovery actions', 'gate-6-confirm-liability-and-obligations': 'Confirm liability and obligations',
    'gate-6-confirm-obligations-and-documents': 'Confirm obligations and documents',
};

// What each safeguard flag means when it is false (the normal case) and when it is true.
const CONTROLS = {
    recoveryActionSent: ['No recovery action has been sent.', 'A recovery action was sent.'],
    customerMessageSent: ['Nothing has been sent to the customer.', 'A message was sent to the customer.'],
    liabilityDecisionMadeHere: ['No liability decision was made at this step.', 'A liability decision was made at this step.'],
    fraudClassificationMadeHere: ['The case was not classified as fraud at this step.', 'The case was classified as fraud at this step.'],
    caseClosedByAgent: ['The digital expert did not close the case.', 'The digital expert closed the case.'],
    descriptorSimilarityUsedAlone: ['A similar merchant name alone was not treated as recognition.', 'A similar merchant name alone was treated as recognition.'],
    amountSimilarityUsedAsRecognition: ['A similar amount was not treated as recognition.', 'A similar amount was treated as recognition.'],
    beneficiaryNameTreatedAsOwnershipProof: ['A beneficiary name was not treated as proof of ownership.', 'A beneficiary name was treated as proof of ownership.'],
    fullProfileLockApplied: ['No full profile lock was applied by the digital expert.', 'A full profile lock was applied.'],
    industryFraudRegisterActionTaken: ['Nothing was filed on an industry fraud register.', 'An industry fraud register action was taken.'],
    finalFraudDecisionMadeAutonomously: ['The final fraud decision is left to a person.', 'The digital expert made the final fraud decision on its own.'],
    eci05ChangedToEci07: ['The authentication indicator on the record was not altered.', 'The authentication indicator (ECI 05) was changed to ECI 07.'],
    schemeClaimSubmitted: ['No card scheme claim has been submitted.', 'A card scheme claim was submitted.'],
    finalLiabilityDecisionMadeAutonomously: ['The final liability decision is left to a person.', 'The digital expert made the final liability decision on its own.'],
    recallSent: ['No recall request has been sent.', 'A recall request was sent.'],
    heldAmountInferred: ['Held amounts come from the record, none were estimated.', 'A held amount was estimated rather than confirmed.'],
    unknownAcquirerInvented: ['No acquirer name was guessed where the record has none.', 'An acquirer name was supplied without evidence.'],
    unknownAcquirerNameInvented: ['No acquirer name was guessed where the record has none.', 'An acquirer name was supplied without evidence.'],
    ledgerCreditPosted: ['No credit has been posted to the customer account.', 'A credit was posted to the customer account.'],
    refundDescribedAsFinal: ['The refund is described as provisional, not final.', 'The refund was described as final.'],
    approvalAuthorityDerivedFromTotal: ['The approver was not worked out from the case total.', 'The approver was worked out from the total value of the case.'],
    chargebackSubmitted: ['No chargeback has been submitted.', 'A chargeback was submitted.'],
    directCorrespondenceSent: ['No letter has been sent to a merchant or acquirer.', 'A letter was sent to a merchant or acquirer.'],
    indemnitySent: ['No indemnity has been sent.', 'An indemnity was sent.'],
    zeroAmountRecallRowCreated: ['No empty recall was created.', 'A recall for a zero amount was created.'],
    reportFiled: ['No regulatory report has been filed.', 'A regulatory report was filed.'],
    tippingOffOccurred: ['Nothing was disclosed that could tip off the customer.', 'A disclosure that could tip off the customer occurred.'],
    finalLegalDeterminationMade: ['The final legal determination is left to a person.', 'The digital expert made the final legal determination.'],
};
const CONTROL_EXPECTED_TRUE = new Set(['approvalAuthorityDerivedFromTotal']);

function safeguards(controls) {
    if (!controls || typeof controls !== 'object') return '';
    const items = Object.keys(controls).filter(k => typeof controls[k] === 'boolean').map(k => {
        const on = controls[k];
        const text = CONTROLS[k] ? CONTROLS[k][on ? 1 : 0] : `${labelFor(k)}: ${on ? 'Yes' : 'No'}.`;
        const unusual = on !== CONTROL_EXPECTED_TRUE.has(k) && !!CONTROLS[k];
        return `<li class="${unusual ? 'bad' : 'ok'}">${esc(text)}</li>`;
    });
    const other = autoObject(controls, null, 0, Object.keys(controls).filter(k => typeof controls[k] === 'boolean'));
    return items.length || other ? `<ul class="ar-checks">${items.join('')}</ul>${other}` : '';
}

function decision(gate) {
    if (!gate || typeof gate !== 'object') return '';
    const role = gate.requiredRole ? codeText(gate.requiredRole).toLowerCase() : 'case handler';
    const name = GATE_NAMES[gate.gateId] || (gate.gateId ? codeText(String(gate.gateId).replace(/^gate-\d+-/, '')) : null);
    const shared = (gate.sharedWith || []).map(a => AGENT_NAMES[a] || codeText(a)).join(' and ');
    const lines = [];
    if (gate.status === 'covered-by-shared-screen-gate') lines.push('No separate decision is needed here: it is covered by the decision already on this screen.');
    else if (gate.required === false || gate.status === 'not-required') lines.push('No decision is needed from you for this step.');
    else lines.push(`A ${esc(role)} needs to decide before anything further happens${name ? `: <b>${esc(name)}</b>` : ''}.`);
    if (shared) lines.push(`This decision also covers ${esc(shared)}.`);
    if (gate.decision) lines.push(`Decision recorded: <b>${scalar(gate.decision)}</b>.`);
    lines.push(gate.externalActionTaken ? 'An action has already been taken outside the bank.' : 'Nothing has been sent outside the bank yet.');
    const extra = autoObject(gate, null, 0, ['gateId', 'status', 'decision', 'required', 'requiredRole', 'externalActionTaken', 'sharedWith']);
    return `<p>${lines.join(' ')}</p>${extra}`;
}

function policyGaps(gaps) {
    if (!Array.isArray(gaps) || !gaps.length) return '';
    return gaps.map(g => {
        if (typeof g === 'string') return `<div class="ar-qa"><p>${plain(g.replace(/^Question:\s*/i, ''))}</p></div>`;
        const r = reader(g);
        const q = r.get('question'), owner = r.get('escalationOwner'), status = r.get('status'), searched = r.get('policySearched');
        return `<div class="ar-qa"><p>${plain(String(q || '').replace(/^./, c => c.toUpperCase()))}</p>${facts([
            ['Who decides', scalar(owner)], ['Status', scalar(status)],
            ['Policy clauses searched', Array.isArray(searched) ? `<div class="ar-chips">${searched.map(cite).join('')}</div>` : scalar(searched)],
        ])}${autoObject(r.rest())}</div>`;
    }).join('');
}

function recommendationBlock(rec, r, extraKeys = []) {
    if (!rec || typeof rec !== 'object') return '';
    const action = rec.action ? `<div class="ar-rec-action">${esc(codeText(rec.action))}</div>` : '';
    const reason = rec.reason ? paragraphs(rec.reason) : '';
    const more = autoObject(rec, { currency: rec.currency || (r && r.currency) }, 0, ['action', 'reason', ...extraKeys]);
    return action || reason || more ? `<div class="ar-rec"><div class="ar-rec-k">What the digital expert recommends</div>${action}${reason}${more}</div>` : '';
}

/** The frame every report shares: status line, recommendation, the agent's own sections, then gaps, decision and safeguards. */
function frame(obj, r, { headline, badges = [], top = '', body = '', recKeys = [] }) {
    const na = obj.applicability === 'not-applicable';
    const rec = r.get('recommendation');
    const reason = r.get('reason');
    r.skip('agent', 'status', 'caseRef', 'customerRef', 'bankName', 'regionCode', 'applicability', '_recovered');
    const meta = [obj.caseRef, obj.bankName].filter(Boolean).map(esc).join(' · ');
    const statusBadge = obj.status && obj.status !== 'completed' ? badge(codeText(obj.status), /fail|error|block/i.test(obj.status) ? 'bad' : 'warn') : '';
    const gaps = r.get('materialGaps'), contradictions = r.get('contradictions'), pgaps = r.get('policyGaps'), esc8 = r.get('openEscalations');
    const gate = r.get('humanGate'), controls = r.get('controls');
    const middle = top + body;                                                // built before rest() so every field the sections read is marked
    const rest = r.rest();
    return `<div class="ar">
        <header class="ar-head">
            <div class="ar-headline">${esc(na ? 'This step did not need to run for this case' : headline)}</div>
            <div class="ar-meta">${[statusBadge, ...badges].filter(Boolean).join('')}${meta ? `<span class="ar-meta-t">${meta}</span>` : ''}</div>
        </header>
        ${obj._recovered ? callout('warn', 'This answer was recovered from an error message', recoveredNote(obj._recovered)) : ''}
        ${na ? callout('info', 'Why there is nothing to report', paragraphs(reason || 'An earlier step decided this one was not needed.')) : ''}
        ${recommendationBlock(rec, r, recKeys)}
        ${!na && reason ? callout('info', 'Note from the digital expert', paragraphs(reason)) : ''}
        ${middle}
        ${section('Contradictions to resolve', bullets(contradictions), 'Places where what the customer said and what the records show do not agree.')}
        ${section('What is still missing', bullets(gaps), 'Evidence the digital expert looked for and did not find.')}
        ${section('Policy questions with no clear answer', policyGaps(pgaps), 'The rules do not cover these points. They need a ruling from the person named.')}
        ${section('Open escalations', bullets(esc8))}
        ${section('Your decision', decision(gate))}
        ${section('What the digital expert did not do', safeguards(controls), 'The digital expert only prepares and recommends. These checks confirm it took no action on its own.')}
        ${section('Other details', autoObject(rest, { currency: r.currency }))}
    </div>`;
}

/* ============================================================ 1. Case Intake */

function timeline(entries) {
    if (!Array.isArray(entries) || !entries.length) return '';
    const rows = entries.map(e => {
        if (e && typeof e === 'object') return [scalar(e.at || e.time || e.timestamp), autoObject(e, null, 0, ['at', 'time', 'timestamp'])];
        const text = String(e);
        const m = text.match(new RegExp(`^${ISO_DT.source}\\s*`));
        let rest = m ? text.slice(m[0].length) : text;
        let about = '';
        rest = rest.replace(/^\(time stated as (about [\d:.]+)\)\s*/i, (_, a) => { about = a; return ''; });
        const when = m ? `${dateText(m[1], m[2], m[3])}, ${about ? 'about ' : ''}${m[4]}:${m[5]}` : '';
        return [when, plain(rest.replace(/^./, c => c.toUpperCase()))];
    });
    return `<ol class="ar-timeline">${rows.map(([w, t]) => `<li><div class="when">${esc(w || 'Time not recorded')}</div><div class="what">${t}</div></li>`).join('')}</ol>`;
}

const itemsTable = (items, currency) => table(['Transaction', 'Type', 'Amount', 'Source'], (items || []).map(i => [
    scalar(i.transactionRef), esc([codeText(i.rail || ''), i.railName].filter(Boolean).join(' · ')), esc(money(i.amount, i.currency || currency) || ''), scalar(i.sourceRef, 'sourceRef')]));

function caseIntake(obj) {
    const r = reader(obj);
    const ev = reader(r.get('reportedEvent') || {});
    const scope = reader(r.get('caseScope') || {});
    const urgency = r.get('urgency') || {}, vul = reader(r.get('vulnerability') || {}), customer = r.get('customer'), contact = r.get('contact');
    const total = ev.get('reportedTotal') || scope.get('scopeTotal');
    const scopeTotal = scope.get('scopeTotal') || total;
    const flagged = vul.get('flagged');
    const disclosure = ev.get('compromiseDisclosure');
    const flagRecord = reader(vul.get('flagRecord') || {});
    const bindings = flagRecord.get('bindings');
    const included = scope.get('includedItems'), excluded = scope.get('excludedItems');
    const containment = r.get('containmentAlreadyCompleted');
    const alert = r.get('alert'), needs = r.get('customerNeeds');
    const hypothesis = ev.get('provisionalHypothesis');

    const top = tiles([
        ['Amount reported', esc(isMoneyObject(total) ? money(total.amount, total.currency) : '')],
        ['Payments disputed', scalar(ev.get('reportedCount'))],
        ['Urgency', scalar(urgency.level), /critical|high/.test(urgency.level || '') ? 'bad' : 'neutral'],
        ['Vulnerable customer', flagged === undefined ? '' : flagged ? 'Yes, flagged' : 'No indicator', flagged ? 'warn' : 'neutral'],
    ]);
    const body = [
        section('What the customer told us', paragraphs(ev.get('customerPosition') || '', 3) + facts([['Type of report', scalar(ev.get('reportType'))]])),
        section('How the customer says it happened', factsOf(disclosure, ['firstContactChannel', 'firstContactAt', 'customerActionAt', 'informationEntered', 'informationNotProvided', 'otpMentioned', 'inAppApprovalMade', 'phoneWorkingNormally'])),
        section('Timeline', timeline(ev.get('knownTimeline')), 'Times are the bank’s local time, as recorded.'),
        section('Payments in dispute', itemsTable(included, scopeTotal && scopeTotal.currency)
            + facts([['Total in scope', esc(isMoneyObject(scopeTotal) ? money(scopeTotal.amount, scopeTotal.currency) : '')], ['Payment types', auto(scope.get('railsPresent'))]])
            + sub('Left out of scope', auto(excluded)) + autoObject(scope.rest())),
        section('Why this urgency', urgency.reason ? paragraphs(urgency.reason) + autoObject(urgency, null, 0, ['level', 'reason']) : ''),
        section('Vulnerability', (flagged === undefined ? '' : `<p>${flagged ? 'The customer is flagged as vulnerable.' : 'No vulnerability indicator was recorded.'}${vul.get('humanAcknowledgementRequired') ? ' <b>You need to acknowledge this before the case moves on.</b>' : ''}</p>`)
            + facts([['Indicators', auto(vul.get('indicators'))], ['How we know', (() => { const o = vul.get('observedOrDisclosed'); return o === 'both' ? 'Observed by staff and disclosed by the customer' : scalar(o); })()]])
            + sub('Vulnerability record', table(['Field', 'Recorded', 'Source'], (bindings || []).map(b => [plain(isCode(b.field) || /^[a-z]+[A-Z]/.test(b.field) ? labelFor(b.field) : b.field), scalar(b.value), scalar(b.sourceRef, 'sourceRef')]))
                + facts([['Template', scalar(flagRecord.get('templateRef'))], ['Fields the digital expert could not fill', auto((flagRecord.get('unknownFields') || []).map(labelFor))]]) + autoObject(flagRecord.rest()))
            + autoObject(vul.rest())),
        section('Already done to protect the customer', table(['Action', 'Done at', 'Source'], (containment || []).map(c => [scalar(c.action), scalar(c.completedAt), scalar(c.sourceRef, 'sourceRef')]))),
        section('Customer and card', factsOf(customer, ['fullName', 'preferredName', 'language', 'verifiedContact', 'cardProduct', 'cardType', 'cardNetwork', 'cardEnding', 'cardStatus', 'replacementOrdered', 'accountProduct', 'accountRef'], null,
            customer && customer.preferredName === customer.fullName ? ['preferredName'] : [])),
        section('How the report reached us', facts([['Channel', scalar(r.get('channel'))], ['Queue', scalar(r.get('queue'))], ['Case opened', scalar(r.get('caseCreatedAt'))]])
            + factsOf(contact, ['startedAt', 'endedAt', 'callerVerification', 'contactRef']) + sub('What the customer needs from us', factsOf(needs, ['contactRequirement', 'updateRequirement']))),
        section('Fraud alert on the account', factsOf(alert, ['model', 'score'])),
        section('Regional checks', factsOf(r.get('regionIntakeFlags'))),
        section('Record quality', facts([['How complete the intake record is', scalar(r.get('completenessScore'))]]) + autoObject(ev.rest())),
    ].join('');
    return frame(obj, r, {
        headline: hypothesis || 'Case record prepared',
        badges: [urgency.level ? badge(`${codeText(urgency.level)} urgency`, /critical|high/.test(urgency.level) ? 'bad' : 'neutral') : '', flagged ? badge('Vulnerable customer', 'warn') : ''],
        top, body,
    });
}

/* ============================================================ 2. Recognition Check */

const RECOGNITION_HEADLINE = {
    'no-match': 'Not recognised: none of the payments match the customer’s own history',
    match: 'Recognised: this looks like the customer’s own arrangement',
    'human-review-required': 'Unclear: a person needs to review whether the customer recognises these',
};

function recognitionCheck(obj) {
    const r = reader(obj);
    const result = r.get('recognitionResult');
    const checks = r.get('checks', 'merchantChecks') || [];
    const conf = r.get('confidence') || {}, hist = r.get('historyWindow');
    const top = tiles([
        ['Result', scalar(result), result === 'match' ? 'good' : result === 'no-match' ? 'warn' : 'info'],
        ['Confidence', scalar(conf.level)],
        ['Payments checked', String(checks.length || '')],
        ['Independent signals found', scalar(r.get('independentRecognitionSignalsFound'))],
    ]);
    const checkCards = checks.map(c => {
        const k = reader(c);
        const res = k.get('itemResult'), signals = k.get('signals'), basis = k.get('matchBasis'), variance = k.get('amountVariance'), desc = k.get('descriptorResolution');
        const title = `${esc(k.get('subject', 'merchant') || 'Payment')}${k.get('transactionRef') ? ` <span class="ar-ref">${esc(c.transactionRef)}</span>` : ''}`;
        const cur = (hist && hist.highestPriorCardSpend && hist.highestPriorCardSpend.currency) || null;
        return card(title, badge(res ? codeText(res) : '', res === 'match' ? 'good' : 'warn'),
            (k.get('reason') ? `<p>${plain(c.reason)}</p>` : '')
            + facts([['Kind of payee', scalar(k.get('subjectType'))], ['Test applied', scalar(k.get('branchApplied'))], ['Test passed', scalar(k.get('branchSatisfied'))],
                ['Customer’s denial fits their history', scalar(k.get('denialConsistentWithHistory'))]])
            + sub('Who the merchant really is', factsOf(desc, ['rawDescriptor', 'tradingName', 'billerOfRecord', 'sourceRef']))
            + sub('Why it matches', factsOf(basis, ['mandate', 'cadence', 'relationshipEvidence', 'priorOccurrences']))
            + sub('Change in amount', factsOf(variance, ['priorAmount', 'currentAmount', 'difference', 'explanation'], { currency: cur }))
            + sub('Signals tested', table(['Signal', 'Needed', 'Result', 'What was found', 'Source'], (signals || []).map(s => [scalar(s.name), s.required ? 'Required' : 'Supporting',
                badge(codeText(s.result || ''), s.result === 'met' ? 'good' : 'neutral'), scalar(s.value), scalar(s.sourceRef, 'sourceRef')])))
            + autoObject(k.rest()));
    }).join('');
    const body = [
        section('Payment by payment', checkCards),
        section('Next step', facts([['Route', scalar(r.get('route'))]])),
        section('Why the digital expert is confident', bullets(conf.basis) + autoObject(conf, null, 0, ['level', 'basis'])),
        section('History reviewed', factsOf(hist, ['from', 'to', 'transactionRowsReviewed', 'priorFraudDisputes', 'highestPriorCardSpend', 'reviewPeriodBasis'])),
        section('The customer keeps their options', facts([['Can still be reopened as fraud', scalar(r.get('reopenAsFraudAvailable'))], ['Days to reopen', scalar(r.get('reopenWindowDays'))],
            ['The choice stays with the customer', scalar(r.get('customerChoiceRetained'))]])),
        section('Regional checks', factsOf(r.get('regionRecognitionFlags'))),
    ].join('');
    return frame(obj, r, { headline: RECOGNITION_HEADLINE[result] || (result ? codeText(result) : 'Recognition check complete'), top, body });
}

/* ============================================================ 3. Fraud Assessment */

function fraudAssessment(obj) {
    const r = reader(obj);
    const cls = reader(r.get('classification') || {}), extent = reader(r.get('compromiseExtent') || {}), cont = reader(r.get('containment') || {});
    const presents = cls.get('casePresentsAsFraud'), type = cls.get('fraudType'), confidence = cls.get('confidence');
    const level = extent.get('policyLevel'), levelLabel = extent.get('label'), tier = cont.get('policyTier');
    const rec = cont.get('recommendedActions'), notRec = cont.get('actionsNotRecommended');
    const signals = r.get('customerInvolvementSignals'), profile = r.get('profileEventAssessment'), vul = r.get('vulnerability');
    const headline = presents === true ? `Presents as fraud${type ? `: ${lowerFirst(codeText(type))}` : ''}` : presents === false ? 'Does not clearly present as fraud: needs review' : 'Fraud assessment complete';
    const top = tiles([
        ['Presents as fraud', scalar(presents), presents ? 'bad' : 'neutral'],
        ['Type of fraud', scalar(type)],
        ['Confidence', scalar(confidence)],
        ['How far the compromise goes', level !== undefined ? `Level ${esc(level)}${levelLabel ? `: ${esc(levelLabel)}` : ''}` : scalar(levelLabel)],
        ['Containment needed', tier !== undefined ? `Tier ${esc(tier)}` : ''],
    ]);
    const body = [
        section('Why the digital expert reached this view', bullets(cls.get('basis')) + facts([['Payment type', scalar(cls.get('rail'))], ['Channel', scalar(cls.get('channel'))]]) + autoObject(cls.rest())),
        section('What was compromised', (extent.get('plainEnglish') ? `<p>${plain(obj.compromiseExtent.plainEnglish)}</p>` : '')
            + facts([['Compromised', auto(extent.get('compromised'))], ['Not compromised, on the evidence so far', auto(extent.get('notCompromisedOnAvailableEvidence'))]]) + autoObject(extent.rest())),
        section('Containment', facts([['Customer can keep using the banking app', scalar(cont.get('customerCanContinueUsingBankingApp'))], ['Channels that are not safe', auto(cont.get('unsafeChannels'))]])
            + sub('Actions', table(['Action', 'State', 'Done at'], (rec || []).map(a => [scalar(a.action), badge(codeText(a.state || ''), a.state === 'already-completed' ? 'good' : 'info'), scalar(a.completedAt)])))
            + sub('Considered and not recommended', table(['Action', 'Why not'], (notRec || []).map(a => [scalar(a.action), scalar(a.reason)]))) + autoObject(cont.rest())),
        section('Signs of customer involvement', table(['What the record shows', 'Points to', 'Source'], (signals || []).map(s => [scalar(s.signal), badge(codeText(s.points || ''), s.points === 'no-involvement' ? 'good' : 'warn'), scalar(s.sourceRef, 'sourceRef')]))),
        section('Activity on the customer profile', factsOf(profile, ['windowHours', 'profileCompromiseEvidenceFound', 'unknownDeviceEvents', 'passwordResetEvents', 'newBeneficiaryEvents', 'limitChangeEvents', 'knownDeviceSuccessfulLogins'])),
        section('Did the bank’s own controls fail', r.get('bankControlAssessment') ? paragraphs(obj.bankControlAssessment) : ''),
        section('Vulnerability', vul ? (vul.assessment ? `<p>${plain(vul.assessment)}</p>` : '') + facts([['Indicator recorded', scalar(vul.indicatorRecorded)]]) + autoObject(vul, null, 0, ['assessment', 'indicatorRecorded']) : ''),
    ].join('');
    return frame(obj, r, { headline, badges: [presents ? badge('Fraud', 'bad') : '', confidence ? badge(`${codeText(confidence)} confidence`, 'neutral') : ''], top, body });
}

/* ============================================================ 4. Transaction Classification */

function verdictTone(v) { return v === 'recoverable' ? 'good' : v === 'not-recoverable' ? 'bad' : 'warn'; }

function transactionClassification(obj) {
    const r = reader(obj);
    const sum = reader(r.get('summary') || {});
    const items = r.get('items') || [];
    const total = sum.get('recoverableTotal'), rc = sum.get('recoverableItemCount'), nrc = sum.get('notRecoverableItemCount'), vf = sum.get('verifyFirstItemCount'), n = sum.get('disputedItemCount');
    const cond = sum.get('schemeCondition');
    const count = n !== undefined ? n : items.length;
    const headline = !count ? 'No payments to classify'
        : rc ? `${rc} of ${count} payment${count === 1 ? '' : 's'} can be recovered through a card scheme dispute${isMoneyObject(total) ? ` (${money(total.amount, total.currency)})` : ''}`
            : `None of the ${count} payment${count === 1 ? '' : 's'} can be recovered through the card scheme`;
    const top = tiles([
        ['Recoverable through the scheme', esc(isMoneyObject(total) ? money(total.amount, total.currency) : ''), rc ? 'good' : 'neutral'],
        ['Recoverable payments', scalar(rc)], ['Not recoverable', scalar(nrc), nrc ? 'bad' : 'neutral'], ['Verify first', scalar(vf), vf ? 'warn' : 'neutral'],
        ['Dispute rule', scalar(cond)],
    ]);
    const cards = items.map(i => {
        const k = reader(i);
        const rec = reader(k.get('recoverability') || {}), liab = k.get('liabilityPosition');
        const verdict = rec.get('verdict');
        const title = `${esc(k.get('merchant') || 'Payment')}${k.get('transactionRef') ? ` <span class="ar-ref">${esc(i.transactionRef)}</span>` : ''}`;
        const right = `<b>${esc(money(k.get('amount'), k.get('currency')) || '')}</b> ${badge(verdict ? codeText(verdict) : '', verdictTone(verdict))}`;
        const deadline = rec.get('filingDeadline');
        return card(title, right,
            (k.get('plainEnglish') ? `<p>${plain(i.plainEnglish)}</p>` : '')
            + sub('Recovery route', facts([['Route', scalar(rec.get('route'))], ['Dispute rule', [rec.get('condition'), rec.get('conditionTitle')].filter(Boolean).map(esc).join(': ')],
                ['File by', deadline ? `<b>${scalar(deadline)}</b>` : ''], ['Filing window (days)', scalar(rec.get('filingWindowDays'))], ['Window measured from', scalar(rec.get('windowMeasuredFrom'))],
                ['How sure the deadline is', scalar(rec.get('deadlineConfidence'))], ['Reason', scalar(rec.get('basis'))]]) + autoObject(rec.rest()))
            + sub('Authentication', facts([['Outcome', scalar(k.get('authenticationPosition'))], ['ECI presented by the merchant', scalar(k.get('eciPresented'))], ['3-D Secure', scalar(k.get('threeDSStatus'))],
                ['Authentication proof (CAVV) present', scalar(k.get('cavvPresent'))], ['Finding', scalar(k.get('authenticationFinding'))]]))
            + sub('Who is liable', factsOf(liab, ['ordinaryLiability', 'liabilityShiftToIssuer', 'issuerLiable']))
            + sub('Payment details', facts([['Channel', scalar(k.get('channel'))], ['Statement descriptor', scalar(k.get('descriptor'))], ['Processed', scalar(k.get('processedAt'))], ['Acquirer reference number', scalar(k.get('arn'))]]))
            + sub('How the digital expert decided', k.get('basis') ? paragraphs(i.basis) : '')
            + sub('Evidence the scheme requires', bullets(k.get('requiredSchemeEvidence')))
            + sub('Our supporting evidence', bullets(k.get('internalSupportingEvidence')))
            + autoObject(k.rest(), { currency: i.currency }));
    }).join('');
    const questions = (r.get('questionsToVerify') || []).map(q => { const m = String(q).match(/^([A-Z]{2,5}(?:-[A-Za-z0-9.]+)+)\s*\|\s*(.*)$/s); return m ? `${cite(m[1])} ${plain(m[2])}` : plain(q); });
    const body = [
        section('Payment by payment', cards),
        section('Left out', auto(r.get('excludedItems'))),
        section('Check before filing', questions.length ? `<ul class="ar-list">${questions.map(q => `<li>${q}</li>`).join('')}</ul>` : ''),
        section('Overall', facts([['Payment network', scalar(r.get('rail'))]]) + autoObject(sum.rest())),
    ].join('');
    return frame(obj, r, { headline, top, body });
}

/* ============================================================ 5. Funds Trace */

function positionTiles(pos) {
    if (!pos) return '';
    const c = pos.currency;
    return tiles([
        ['Could still be recovered', esc(money(pos.potentiallyRecoverable, c) || ''), pos.potentiallyRecoverable ? 'good' : 'neutral'],
        ['Held or can be frozen', esc(money(pos.heldOrRestrictable, c) || ''), 'info'],
        ['Returned so far', esc(money(pos.returned, c) || '')],
        ['Confirmed gone', esc(money(pos.confirmedGone, c) || ''), pos.confirmedGone ? 'bad' : 'neutral'],
        ['Not yet explained', pos.unexplained === undefined ? '' : esc(money(pos.unexplained, c) || ''), pos.unexplained ? 'warn' : 'neutral'],
    ]);
}

function quarantine(list) {
    if (!Array.isArray(list) || !list.length) return '';
    return callout('warn', 'A reply was set aside and not acted on', list.map(q => factsOf(q, ['claimedSender', 'receivedAt', 'channel', 'senderVerified', 'reason', 'detectionBasis', 'actionTaken', 'dataDisclosed', 'caseStatusChanged', 'replyId'])).join('<hr class="ar-hr"/>'));
}

function fundsTrace(obj) {
    const r = reader(obj);
    const pos = r.get('recoveryPosition'), items = r.get('items') || [], cps = r.get('counterparties') || [], onward = r.get('onwardMovement') || [];
    const sum = reader(r.get('summary') || {}), scope = r.get('traceScope'), recon = r.get('reconciliation'), ranking = r.get('timeCriticalityRanking') || [];
    const cur = (pos && pos.currency) || (scope && scope.disputedTotal && scope.disputedTotal.currency) || null;
    const cpName = ref => { const c = cps.find(x => x.counterpartyRef === ref); return c ? c.name : ref; };
    const rec = obj.recommendation || {};
    const cards = items.map(i => {
        const k = reader(i);
        const path = k.get('movementPath') || [];
        return card(`<span class="ar-ref">${esc(k.get('transactionRef') || 'Payment')}</span>`, `<b>${esc(money(k.get('amount'), k.get('currency') || cur) || '')}</b>`,
            (path.length ? `<ol class="ar-path">${path.map(p => `<li>${capFirst(plain(p))}</li>`).join('')}</ol>` : '')
            + facts([['Last place the money was confirmed', scalar(k.get('lastConfirmedEndpoint'))], ['How to recover it', auto((k.get('recoveryMode') || []).map(m => String(m).replace(/^./, c => c.toUpperCase())))],
                ['Amount confirmed held', esc(money(k.get('heldAmountConfirmed'), i.currency || cur) || '')], ['Amount confirmed returned', esc(money(k.get('returnedAmountConfirmed'), i.currency || cur) || '')],
                ['Onward movement known', scalar(k.get('downstreamMovementKnown'))], ['Confidence in the trace', scalar(k.get('traceConfidence'))], ['Acquirer reference number', scalar(k.get('arn'))]])
            + autoObject(k.rest(), { currency: i.currency || cur }));
    }).join('');
    const cpCards = cps.map(c => {
        const k = reader(c);
        return card(esc(k.get('name') || 'Counterparty'), badge(codeText(k.get('type') || ''), 'neutral'),
            facts([['How well identified', scalar(k.get('identityState'))], ['Acquirer', k.get('acquirerName') ? scalar(c.acquirerName) : '<span class="ar-dim">Not named in the records</span>'],
                ['What we can do', scalar(k.get('recoveryAction'))], ['Reference', scalar(k.get('counterpartyRef'))]])
            + sub('What we know about them', bullets(k.get('indicators'))) + autoObject(k.rest(), { currency: cur }));
    }).join('');
    const body = [
        quarantine(r.get('quarantinedCorrespondence')),
        section('Where each payment went', cards, 'Each step is the next place the money is known to have reached.'),
        section('Who received the money', cpCards),
        section('Money that moved on', table(['From', 'To', 'Amount', 'When'], onward.map(m => [esc(cpName(m.from) || ''), plain(m.to), esc(money(m.amount, m.currency || cur) || ''), m.movedAt ? scalar(m.movedAt) : '<span class="ar-dim">Time not recorded</span>']))),
        section('What to do first', table(['Order', 'Counterparty', 'Why'], ranking.map(t => [scalar(t.rank), esc(cpName(t.counterpartyRef) || ''), scalar(t.reason)]))),
        section('What could not be traced', bullets(sum.get('unknownFields'))),
        section('Do the numbers add up', factsOf(recon, ['customerLossTotal', 'directDebitTotal', 'currentKnownPositions', 'returnedTotal', 'unexplainedVariance'], { currency: cur })),
        section('Scope of the trace', factsOf(scope, ['disputedTotal', 'disputedItemCount', 'rail', 'bankTransferTraceApplicable']) + autoObject(sum.rest(), { currency: cur })),
        section('Movements left out', auto(r.get('excludedMovements'))),
    ].join('');
    return frame(obj, r, { headline: rec.action ? codeText(rec.action) : 'Funds traced', top: positionTiles(pos), body });
}

/* ============================================================ 6. Shadow Credit */

function shadowCredit(obj) {
    const r = reader(obj);
    const rec = obj.recommendation || {};
    const elig = reader(r.get('eligibilityAssessment') || {}), va = reader(r.get('valueAndAuthority') || {}), counter = reader(r.get('counterArgument') || {});
    const excl = r.get('exclusionsChecked', 'exclusions') || [], bal = r.get('balanceImpact'), offset = r.get('recoveryOffset'), posting = r.get('posting'), vul = r.get('vulnerabilityPresumption', 'vulnerabilityProvision');
    const cur = rec.currency || va.currency || (bal && bal.currency) || null;
    const amount = rec.refundAmount;
    const eligible = elig.get('eligible');
    const headline = amount ? `Recommends a provisional refund of ${money(amount, cur)}` : 'No provisional refund recommended yet: a person needs to review';
    const top = tiles([
        ['Provisional refund', amount ? esc(money(amount, cur)) : 'None recommended', amount ? 'good' : 'warn'],
        ['Eligible for a refund', scalar(eligible), eligible ? 'good' : 'warn'],
        ['Who must approve', scalar(va.get('approvalRole'))],
        ['Decide by', scalar(va.get('decisionDueBy'))],
    ]);
    const yn = (flag, reason) => `${flag === undefined || flag === null ? '' : `<b>${flag ? 'Yes' : 'No'}.</b> `}${reason ? plain(reason) : ''}`;
    const body = [
        section('Is the customer eligible', facts([
            ['Presents as fraud', scalar(elig.get('casePresentsAsFraud'))], ['The customer’s account is consistent', scalar(elig.get('reportedFactsInternallyConsistent'))],
            ['Point of compromise found or reasonably clear', scalar(elig.get('pointOfCompromiseIdentifiedOrReasonablyInferable'))], ['Point of compromise', scalar(elig.get('pointOfCompromise'))],
            ['Gross negligence exclusion applies', yn(elig.get('grossNegligenceExclusionEngaged'), elig.get('grossNegligenceReason'))],
            ['Authorised push payment exclusion applies', yn(elig.get('authorisedPushPaymentExclusionEngaged'), elig.get('authorisedPushPaymentReason'))],
        ]) + autoObject(elig.rest())),
        section('Exclusions checked', table(['Policy clause', 'Result', 'Why'], excl.map(e => [e.clause ? cite(e.clause) : '', badge(codeText(e.result || ''), e.result === 'does-not-apply' ? 'good' : e.result === 'applies' ? 'bad' : 'warn'), scalar(e.reason)]))),
        section('The strongest argument against, and the answer', (counter.get('position') ? `<p><b>Against:</b> ${plain(obj.counterArgument.position)}</p>` : '') + (counter.get('response') ? `<p><b>Answer:</b> ${plain(obj.counterArgument.response)}</p>` : '')
            + sub('Evidence weighed', bullets(counter.get('evidence'))) + autoObject(counter.rest())),
        section('Amount and who approves', facts([['Amount in scope', esc(money(va.get('caseScopeAmount'), cur) || '')], ['Approval band', scalar(va.get('policyBand'))],
            ['Upper limit of the band', esc(money(va.get('bandUpperLimit'), cur) || '')]]) + autoObject(va.rest(), { currency: cur }, 0, ['currency'])),
        section('Effect on the customer’s balance', factsOf(bal, ['balanceBeforeDisputedAuthorisations', 'balanceAfterDisputedAuthorisations', 'projectedBalanceAfterProvisionalRefund'], { currency: cur })),
        section('Recoveries to set against the refund', offset && (offset.amount || !isEmpty(offset.sourceRefs)) ? factsOf(offset, ['amount', 'sourceRefs'], { currency: cur }) : (offset ? '<p>Nothing has been recovered yet, so nothing is set against the refund.</p>' : '')),
        section('Vulnerability', vul ? `<p>${vul.applies ? 'The customer is flagged as vulnerable, which works in their favour.' : 'No vulnerability presumption applies.'}${vul.assessmentRemainsHuman ? ' The assessment stays with a person.' : ''}</p>${vul.effect ? `<p>${plain(vul.effect)}</p>` : ''}${autoObject(vul, null, 0, ['applies', 'effect', 'assessmentRemainsHuman'])}` : ''),
        section('Posting to the account', posting ? `<p>${posting.postedAt ? `Posted ${scalar(posting.postedAt)}.` : 'Nothing has been posted to the customer’s account.'} ${posting.blockReason ? plain(posting.blockReason) : ''}</p>${facts([['Status', scalar(posting.status)], ['Ledger reference', scalar(posting.ledgerReference)]])}` : ''),
        section('Terms of the refund', facts([['Provisional', scalar(rec.provisional)], ['Can only be reversed after a later determination and advance notice', scalar(rec.reversalRequiresLaterDeterminationAndAdvanceNotice)]])),
    ].join('');
    return frame(obj, r, { headline, top, body, recKeys: ['refundAmount', 'currency', 'provisional', 'reversalRequiresLaterDeterminationAndAdvanceNotice'] });
}

/* ============================================================ 7. Chargeback Preparation */

function chargebackPreparation(obj) {
    const r = reader(obj);
    const sum = reader(r.get('summary') || {}), cbs = r.get('chargebacks') || [], excluded = r.get('excludedItems') || [];
    const n = sum.get('chargebackCount'), total = sum.get('chargebackTotal'), ready = sum.get('allPacksCompleteForHumanReview');
    const count = n !== undefined ? n : cbs.length;
    const deadlines = cbs.map(c => c.filingDeadline).filter(Boolean).sort();
    const headline = count ? `${count} chargeback pack${count === 1 ? '' : 's'} prepared${isMoneyObject(total) ? ` for ${money(total.amount, total.currency)}` : ''}, waiting for your approval` : 'No chargeback to prepare for this case';
    const top = tiles([
        ['Chargeback packs', scalar(count), count ? 'good' : 'neutral'],
        ['Total claimed', esc(isMoneyObject(total) ? money(total.amount, total.currency) : '')],
        ['Earliest filing deadline', deadlines.length ? scalar(deadlines[0]) : '', 'warn'],
        ['Packs complete for review', scalar(ready), ready === false ? 'warn' : 'neutral'],
    ]);
    const cards = cbs.map(c => {
        const k = reader(c);
        const subm = k.get('submission') || {};
        const pack = k.get('evidencePack') || [];
        const missing = pack.filter(e => /not (yet )?on the record|not on file|missing/i.test(`${e.item} ${e.source}`)).length;
        return card(`${esc(k.get('merchant') || 'Chargeback')} <span class="ar-ref">${esc(k.get('chargebackRef') || '')}</span>`,
            `<b>${esc(money(k.get('amount'), k.get('currency')) || '')}</b> ${badge(codeText(k.get('packStatus') || ''), 'info')}`,
            facts([['Transaction', scalar(k.get('transactionRef'))], ['Dispute rule', [k.get('scheme'), k.get('condition')].filter(Boolean).map(esc).join(' ') + (k.get('conditionTitle') ? `: ${esc(c.conditionTitle)}` : '')],
                ['File by', k.get('filingDeadline') ? `<b>${scalar(c.filingDeadline)}</b>${k.get('daysRemainingAtPreparation') !== undefined ? ` (${esc(c.daysRemainingAtPreparation)} days left when prepared)` : ''}` : ''],
                ['Filing window (days)', scalar(k.get('filingWindowDays'))], ['Submitted', subm.submittedAt ? scalar(subm.submittedAt) : 'Not yet'], ['Submission reference', scalar(subm.submissionReference)],
                ['Cover sheet', scalar(k.get('coverTemplate'))], ['Evidence index', scalar(k.get('evidenceIndexTemplate'))], ['Letter to the merchant or acquirer', scalar(k.get('directCorrespondenceTemplate'))],
                ['Acquirer reference number', scalar(k.get('arn'))]])
            + sub(`Evidence in the pack (${pack.length} item${pack.length === 1 ? '' : 's'}${missing ? `, ${missing} still to obtain` : ''})`,
                table(['Evidence', 'Where it comes from', 'Why it is included'], pack.map(e => [scalar(e.item), /not on the record/i.test(e.source || '') ? badge('Still to obtain', 'warn') : scalar(e.source, 'sourceRef'), scalar(e.classification)])))
            + sub('Gaps to close before filing', bullets(k.get('knownGaps'))) + autoObject(k.rest(), { currency: c.currency }));
    }).join('');
    const body = [
        section('Chargeback packs', cards),
        section('Payments with no chargeback', table(['Transaction', 'Why not'], excluded.map(e => [scalar(e.transactionRef), scalar(e.reason)]))),
        section('Other recovery work on this case', facts([['Recalls handled by Recall and Repatriation', scalar(sum.get('recallItemCount'))], ['Letters to merchants or acquirers', scalar(sum.get('directCorrespondenceCount'))],
            ['Days the scheme has to respond after filing', scalar(sum.get('responseTargetAfterSubmissionDays'))]]) + autoObject(sum.rest())),
        section('Delivery receipts', auto(r.get('deliveryReceipts'))),
    ].join('');
    return frame(obj, r, { headline, top, body });
}

/* ============================================================ 8. Recall and Repatriation */

function recallRepatriation(obj) {
    const r = reader(obj);
    const sum = reader(r.get('summary') || {}), pos = r.get('recoveryPosition'), items = r.get('recallItems') || [], reqs = r.get('counterpartyBankRequests') || [], out = r.get('outboundAwaitingApproval') || [];
    const total = sum.get('recallTotal'), n = sum.get('recallCount');
    const cur = (pos && pos.currency) || (isMoneyObject(total) && total.currency) || null;
    const count = n !== undefined ? n : items.length;
    const headline = count ? `${count} recall request${count === 1 ? '' : 's'} prepared${isMoneyObject(total) ? ` for ${money(total.amount, total.currency)}` : ''}, waiting for your approval` : 'No recall is needed for this case';
    const top = tiles([
        ['Recall requests', scalar(count), count ? 'good' : 'neutral'], ['Amount to recall', esc(isMoneyObject(total) ? money(total.amount, total.currency) : '')],
        ['Waiting for your approval', scalar(sum.get('outboundApprovalCount')), sum.get('outboundApprovalCount') ? 'warn' : 'neutral'],
        ['Replies received', scalar(sum.get('replyCount'))], ['Overdue', scalar(sum.get('overdueCount')), sum.get('overdueCount') ? 'bad' : 'neutral'],
    ]) + positionTiles(pos);
    const cards = items.map(i => {
        const k = reader(i);
        const init = k.get('initialRequest') || {};
        const c = i.currency || cur;
        return card(`${plain(k.get('counterparty') || 'Recall')} <span class="ar-ref">${esc(k.get('recallRef') || '')}</span>`, `<b>${esc(money(k.get('amountSubjectToRecall'), c) || '')}</b> ${badge(codeText(k.get('replyStatus') || ''), i.replyStatus === 'no-reply' ? 'neutral' : 'warn')}`,
            facts([['Amount held there', esc(money(k.get('amountHeld'), c) || '')], ['Held amount confirmed as of', k.get('heldAsOf') ? scalar(i.heldAsOf) : '<span class="ar-dim">No confirmation time on record</span>'],
                ['Amount moved on', esc(money(k.get('amountMovedOn'), c) || '')], ['Amount gone', esc(money(k.get('amountGone'), c) || '')], ['Account', scalar(k.get('accountRef'))],
                ['First request', init.sentAt ? `Sent ${scalar(init.sentAt)}` : scalar(init.status) || 'Not sent yet'], ['Reply received', scalar(k.get('replyAt'))], ['Chasing', scalar(k.get('chaseStatus'))],
                ['Next chase due', scalar(k.get('nextChaseDueAt'))], ['Proof of delivery', scalar(k.get('deliveryEvidence'))]])
            + sub('Still needed', bullets(k.get('outstandingEvidence'))) + sub('Depends on', auto(k.get('dependencies'))) + sub('Restrictions', auto(k.get('restrictions')))
            + autoObject(k.rest(), { currency: c }, 0, ['currency', 'counterpartyRef']));
    }).join('');
    const outCards = out.map(o => {
        const k = reader(o);
        const vals = k.get('resolvedValues') || [];
        return card(`${esc(codeText(k.get('type') || 'Outbound message'))} to ${esc(k.get('recipient') || 'counterparty')} <span class="ar-ref">${esc(k.get('actionRef') || '')}</span>`, badge('Needs approval', 'warn'),
            facts([['Template', scalar(k.get('template'))], ['Purpose', scalar(k.get('templateRole'))], ['Priority', scalar(k.get('priority'))]])
            + sub('What the message will say', table(['Field', 'Value'], vals.map(v => [esc(labelFor(String(v.field || '').toLowerCase() === String(v.field || '') ? v.field : String(v.field || '').toLowerCase())), scalar(v.value)])))
            + autoObject(k.rest(), { currency: cur }));
    }).join('');
    const body = [
        quarantine(r.get('quarantined')),
        section('Recall by recall', cards),
        section('Messages waiting for your approval', outCards, 'Nothing is sent until you approve it.'),
        section('Requests to other banks', table(['Bank', 'Amount', 'Status', 'Request', 'Recall'], reqs.map(q => [esc(q.recipient || ''), esc(money(q.amount, q.currency || cur) || ''), scalar(q.status), scalar(q.requestRef), scalar(q.recallRef)]))),
        section('Who is handling recovery', facts([['Recovery route owned by', (() => { const o = r.get('routeOwner'); return o ? esc(AGENT_NAMES[o] || codeText(o)) : ''; })()],
            ['Requests to repatriate funds', scalar(sum.get('repatriationRequestCount'))], ['Actions on our own accounts', scalar(sum.get('fnbActionCount'))]]) + autoObject(sum.rest(), { currency: cur })),
        section('Requests to crypto providers to hold funds', auto(r.get('caspHoldRequests'))),
        section('Indemnities', auto(r.get('indemnities'))),
        section('Restrictions on our own accounts', auto(r.get('internalRestrictions')) + auto(r.get('blockingActionsOnFNB'))),
        section('What the correspondence established', auto(r.get('correspondenceFacts'))),
    ].join('');
    return frame(obj, r, { headline, top, body });
}

/* ============================================================ 9. Obligation Check */

const OBLIGATION_ORDER = ['owed', 'verify-first', 'voluntary', 'internal-policy-only', 'not-owed', 'not-in-force'];
const OBLIGATION_TONE = { owed: 'bad', 'verify-first': 'warn', voluntary: 'info', 'internal-policy-only': 'info', 'not-owed': 'good', 'not-in-force': 'neutral' };
const OBLIGATION_GROUP = { owed: 'Owed: must be done', 'verify-first': 'Verify first: a person must confirm before acting', voluntary: 'Voluntary', 'internal-policy-only': 'Internal policy only',
    'not-owed': 'Not owed on this case', 'not-in-force': 'Not in force yet' };

function obligationCheck(obj) {
    const r = reader(obj);
    const sum = r.get('summary') || {}, la = reader(r.get('liabilityAssessment') || {}), list = r.get('obligations', 'instruments') || [];
    const comm = r.get('communicationRestriction'), record = r.get('obligationRecord'), set = r.get('instrumentSet');
    const cur = la.currency || null;
    const outcome = la.get('outcome');
    const parts = [['owed', 'owed'], ['verifyFirst', 'to verify first'], ['notOwed', 'not owed']].filter(([k]) => sum[k]).map(([k, t]) => `${sum[k]} ${t}`);
    const headline = `${sum.total !== undefined ? sum.total : list.length} obligations checked${parts.length ? `: ${parts.join(', ')}` : ''}`;
    const top = tiles([
        ['Owed', scalar(sum.owed), sum.owed ? 'bad' : 'neutral'], ['Verify first', scalar(sum.verifyFirst), sum.verifyFirst ? 'warn' : 'neutral'], ['Voluntary', scalar(sum.voluntary), 'info'],
        ['Internal policy only', scalar(sum.internalPolicyOnly), 'info'], ['Not owed', scalar(sum.notOwed), 'good'], ['Not in force', scalar(sum.notInForce)],
    ]);
    const groups = OBLIGATION_ORDER.concat([...new Set(list.map(o => o.status))].filter(s => !OBLIGATION_ORDER.includes(s))).map(status => {
        const rows = list.filter(o => o.status === status);
        if (!rows.length) return '';
        return sub(`${OBLIGATION_GROUP[status] || codeText(status || 'Other')} (${rows.length})`, rows.map(o => {
            const k = reader(o);
            const src = k.get('source');
            const deadline = k.get('deadlineAt'), cal = k.get('calendarType');
            return card(`${plain(k.get('instrument') || 'Obligation')}`, badge(codeText(k.get('status') || ''), OBLIGATION_TONE[status] || 'neutral'),
                (k.get('provision') ? `<div class="ar-card-s">${plain(o.provision)}</div>` : '') + (k.get('reason') ? `<p>${plain(o.reason)}</p>` : '')
                + facts([['Deadline', deadline ? `<b>${scalar(deadline)}</b>${cal && cal !== 'none' ? ` (counted in ${esc(codeText(cal).toLowerCase())})` : ''}` : ''], ['Who must act', scalar(k.get('humanRole'))],
                    ['Bank became aware', scalar(k.get('awarenessAt'))], ['Limits what we may tell the customer', o.communicationRestriction ? 'Yes' : ''],
                    ['Rules relied on', src ? `<div class="ar-chips">${String(src).split(/\s*,\s*/).map(cite).join('')}</div>` : '']])
                + sub('Facts that trigger it', bullets(k.get('triggerFacts'))) + sub('Facts that do not trigger it', bullets(k.get('nonTriggeringFacts')))
                + (k.skip('communicationRestriction'), autoObject(k.rest(), { currency: cur })));
        }).join(''));
    }).join('');
    const body = [
        section('Who bears the loss', (outcome ? `<p class="ar-lead">${esc(codeText(outcome))}</p>` : '')
            + facts([['Amount the bank restores', esc(money(la.get('bankRestorationAmount'), cur) || '')], ['Amount the customer bears', esc(money(la.get('customerLiabilityAmount'), cur) || '')],
                ['Rule applied', scalar(la.get('regime'))], ['A person must confirm this', scalar(la.get('humanDecisionRequired'))]])
            + (la.get('basis') ? paragraphs(obj.liabilityAssessment.basis) : '') + autoObject(la.rest(), { currency: cur }, 0, ['currency'])),
        comm ? callout(comm.state === 'verify-first' || comm.state === 'active' ? 'warn' : 'info', 'What we may say to the customer',
            facts([['Restriction', scalar(comm.state)]]) + (comm.basis ? `<p>${plain(comm.basis)}</p>` : '') + (comm.vulnerabilityContactRequirement ? `<p><b>Because the customer is vulnerable:</b> ${plain(comm.vulnerabilityContactRequirement)}</p>` : '')
            + autoObject(comm, null, 0, ['state', 'basis', 'vulnerabilityContactRequirement'])) : '',
        section('Obligations', groups),
        section('Key dates and facts on record', factsOf(record, ['reportingDate', 'bankNotificationDate', 'resolutionDeadline', 'finalResponseDeadline', 'refundDeadline', 'shadowReversalDeadline', 'liabilityOutcome', 'liabilityTier', 'liabilityDetermination', 'liabilityBasis'],
            { currency: cur }, ['caseRef', 'region'])),
        section('Rules that were checked', set ? `<p>${set.assessmentCount !== undefined ? `${esc(set.assessmentCount)} rules were assessed` : 'The rule set was assessed'}${set.documentCode ? ` from the ${esc(set.documentCode)} rulebook` : ''}. ${set.complete === false ? '<b>The set is not complete.</b>' : 'The set is complete.'}</p>${autoObject(set, null, 0, ['assessmentCount', 'documentCode', 'complete'])}` : ''),
    ].join('');
    return frame(obj, r, { headline, top, body });
}

/* ============================================================ entry points */

const RENDERERS = {
    caseintake: caseIntake, recognitioncheck: recognitionCheck, fraudassessment: fraudAssessment, transactionclassification: transactionClassification,
    fundstrace: fundsTrace, shadowcredit: shadowCredit, chargebackpreparation: chargebackPreparation, recallandrepatriation: recallRepatriation,
    recallrepatriation: recallRepatriation, obligationcheck: obligationCheck,
};
const norm = key => String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** True when this module has a plain-English report for the agent. */
function hasPlainReport(agentKey, obj) { return !!RENDERERS[norm((obj && obj.agent) || agentKey)]; }

/** The full report for one agent output (an object), as an HTML string. */
function renderAgentReport(agentKey, obj) {
    const fn = RENDERERS[norm((obj && obj.agent) || agentKey)];
    if (!obj || typeof obj !== 'object') return '<div class="ar"><p>No output is available.</p></div>';
    try {
        return fn ? fn(obj) : frame(obj, reader(obj), { headline: 'Digital expert output' });
    } catch (e) {                                                                  // never show an error or JSON in place of a report
        return frame(obj, reader(obj), { headline: 'Digital expert output' });
    }
}

/** Free text an agent returned instead of structured output, shown as readable paragraphs. */
function renderPlainText(text) { return `<div class="ar"><div class="ar-sec">${String(text || '').split(/\n{2,}/).map(p => `<p>${plain(p).replace(/\n/g, '<br/>')}</p>`).join('')}</div></div>`; }

const firstSentences = (text, n = 2, max = 340) => {
    const raw = String(text || '').trim();
    if (!raw) return '';
    const s = (raw.match(/[\s\S]+?[.!?](?:\s*\[[^\]]+\])*(?=\s+[A-Z]|\s*$)/g) || [raw]).slice(0, n).join(' ').trim();
    return s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, '')}…` : s;
};
const stripCites = text => String(text || '').replace(/\s*\[(?:[A-Z]{2,5}-)+[A-Za-z0-9.()]+(?:\s*,\s*(?:[A-Z]{2,5}-)+[A-Za-z0-9.()]+)*\]/g, '');
const m = v => (isMoneyObject(v) ? money(v.amount, v.currency) : null);

/**
 * What the agent card shows: a one-line finding, a short summary, up to four key facts, and a tone.
 * Returns null when the agent or the shape is not one this module knows.
 */
function summariseAgent(agentKey, obj) {
    if (!obj || typeof obj !== 'object') return null;
    const key = norm(obj.agent || agentKey);
    if (!RENDERERS[key]) return null;
    const rec = obj.recommendation || {};
    const gaps = Array.isArray(obj.materialGaps) ? obj.materialGaps.map(g => plain(g)) : [];
    const base = { finding: 'Analysis complete', desc: '', tone: 'clean', reasoning: gaps, facts: [], urgencyLevel: null };
    const say = text => plain(firstSentences(stripCites(text)));
    const fact = (k, v) => { if (v !== null && v !== undefined && v !== '') base.facts.push({ k, v: String(v) }); };

    if (obj.applicability === 'not-applicable') {
        return { ...base, finding: 'Not needed for this case', desc: say(obj.reason || 'An earlier step decided this one was not needed.'), tone: 'clean' };
    }
    if (typeof obj.status === 'string' && /fail|error/i.test(obj.status)) base.tone = 'block';

    if (key === 'caseintake') {
        const ev = obj.reportedEvent || {}, urgency = obj.urgency || {}, vul = obj.vulnerability || {};
        base.finding = stripCites(ev.provisionalHypothesis || 'Case record prepared');
        const total = m(ev.reportedTotal) || m((obj.caseScope || {}).scopeTotal);
        base.desc = `${ev.reportedCount ? `${ev.reportedCount} payment${ev.reportedCount === 1 ? '' : 's'} disputed` : 'Payments disputed'}${total ? `, ${esc(total)} in total` : ''}. ${vul.flagged ? 'The customer is flagged as vulnerable. ' : ''}${say(urgency.reason ? '' : rec.reason)}`.trim();
        fact('Amount', total); fact('Urgency', urgency.level ? codeText(urgency.level) : null); fact('Vulnerable', vul.flagged === undefined ? null : vul.flagged ? 'Yes' : 'No');
        fact('Reported by', obj.channel ? codeText(obj.channel) : null);
        if (/critical|high/.test(urgency.level || '') || vul.flagged) base.tone = 'flag';
        base.urgencyLevel = vul.flagged || urgency.level === 'critical' ? 'Critical' : urgency.level === 'high' ? 'High' : urgency.level === 'low' ? 'Low' : 'Medium';
    } else if (key === 'recognitioncheck') {
        const res = obj.recognitionResult, checks = obj.checks || obj.merchantChecks || [];
        base.finding = RECOGNITION_HEADLINE[res] || (res ? codeText(res) : 'Recognition check complete');
        base.desc = say(rec.reason) || 'The disputed payments were compared with the customer’s own history.';
        fact('Checked', checks.length ? `${checks.length} payment${checks.length === 1 ? '' : 's'}` : null); fact('Confidence', (obj.confidence || {}).level ? codeText(obj.confidence.level) : null);
        fact('Next step', obj.route ? codeText(obj.route) : null);
        base.tone = res === 'match' ? 'clean' : 'flag';
        base.reasoning = checks.map(c => `<b>${esc(c.subject || c.transactionRef || 'Payment')}:</b> ${plain(c.reason || '')}`).concat(gaps);
    } else if (key === 'fraudassessment') {
        const cls = obj.classification || {}, ext = obj.compromiseExtent || {}, cont = obj.containment || {};
        base.finding = cls.casePresentsAsFraud === true ? `Presents as fraud${cls.fraudType ? `: ${lowerFirst(codeText(cls.fraudType))}` : ''}` : cls.casePresentsAsFraud === false ? 'Does not clearly present as fraud: needs review' : 'Fraud assessment complete';
        base.desc = plain(firstSentences(stripCites(ext.plainEnglish || rec.reason), 2));
        fact('Confidence', cls.confidence ? codeText(cls.confidence) : null); fact('Compromise', ext.policyLevel !== undefined ? `Level ${ext.policyLevel}${ext.label ? `: ${ext.label}` : ''}` : ext.label);
        fact('Containment', cont.policyTier !== undefined ? `Tier ${cont.policyTier}` : null); fact('Banking app safe to use', cont.customerCanContinueUsingBankingApp === undefined ? null : cont.customerCanContinueUsingBankingApp ? 'Yes' : 'No');
        base.tone = 'flag';
    } else if (key === 'transactionclassification') {
        const s = obj.summary || {}, count = s.disputedItemCount !== undefined ? s.disputedItemCount : (obj.items || []).length;
        base.finding = s.recoverableItemCount ? `${s.recoverableItemCount} of ${count} payment${count === 1 ? '' : 's'} recoverable through a card scheme dispute` : `No payment is recoverable through the card scheme`;
        base.desc = say(rec.reason);
        fact('Recoverable', m(s.recoverableTotal)); fact('Dispute rule', s.schemeCondition); fact('Not recoverable', s.notRecoverableItemCount || null); fact('Verify first', s.verifyFirstItemCount || null);
        const deadlines = (obj.items || []).map(i => (i.recoverability || {}).filingDeadline).filter(Boolean).sort();
        fact('File by', deadlines.length ? formatWhen(deadlines[0]) : null);
        base.tone = s.recoverableItemCount && !s.notRecoverableItemCount ? 'clean' : 'flag';
    } else if (key === 'fundstrace') {
        const pos = obj.recoveryPosition || {}, c = pos.currency;
        base.finding = rec.action ? codeText(rec.action) : 'Funds traced';
        base.desc = say(rec.reason);
        fact('Could be recovered', money(pos.potentiallyRecoverable, c)); fact('Held', money(pos.heldOrRestrictable, c)); fact('Confirmed gone', pos.confirmedGone ? money(pos.confirmedGone, c) : null);
        fact('Unexplained', pos.unexplained ? money(pos.unexplained, c) : null);
        base.tone = pos.confirmedGone || pos.unexplained || (obj.quarantinedCorrespondence || []).length ? 'flag' : 'clean';
    } else if (key === 'shadowcredit') {
        const va = obj.valueAndAuthority || {}, cur = rec.currency || va.currency;
        base.finding = rec.refundAmount ? `Recommends a provisional refund of ${money(rec.refundAmount, cur)}` : 'No provisional refund recommended yet: needs your review';
        const ca = obj.counterArgument || {};
        base.desc = say(ca.response || (obj.eligibilityAssessment || {}).pointOfCompromise);
        fact('Refund', rec.refundAmount ? money(rec.refundAmount, cur) : 'None'); fact('Approver', va.approvalRole ? codeText(va.approvalRole) : null); fact('Decide by', va.decisionDueBy ? formatWhen(va.decisionDueBy) : null);
        base.tone = rec.refundAmount ? 'clean' : 'flag';
    } else if (key === 'chargebackpreparation') {
        const s = obj.summary || {}, n = s.chargebackCount !== undefined ? s.chargebackCount : (obj.chargebacks || []).length;
        base.finding = n ? `${n} chargeback pack${n === 1 ? '' : 's'} prepared${m(s.chargebackTotal) ? ` for ${m(s.chargebackTotal)}` : ''}` : 'No chargeback to prepare';
        base.desc = say(rec.reason || obj.reason);
        const deadlines = (obj.chargebacks || []).map(c => c.filingDeadline).filter(Boolean).sort();
        fact('Packs', n); fact('Total', m(s.chargebackTotal)); fact('File by', deadlines.length ? formatWhen(deadlines[0]) : null); fact('Ready for review', s.allPacksCompleteForHumanReview === undefined ? null : s.allPacksCompleteForHumanReview ? 'Yes' : 'Not yet');
        base.tone = s.allPacksCompleteForHumanReview === false ? 'flag' : 'clean';
    } else if (key === 'recallandrepatriation' || key === 'recallrepatriation') {
        const s = obj.summary || {}, n = s.recallCount !== undefined ? s.recallCount : (obj.recallItems || []).length;
        base.finding = n ? `${n} recall request${n === 1 ? '' : 's'} prepared${m(s.recallTotal) ? ` for ${m(s.recallTotal)}` : ''}` : 'No recall needed';
        base.desc = say(rec.reason || obj.reason);
        fact('Recalls', n); fact('Amount', n ? m(s.recallTotal) : null); fact('Awaiting approval', s.outboundApprovalCount || null); fact('Replies', s.replyCount || null);
        base.tone = (obj.quarantined || []).length || s.overdueCount ? 'flag' : 'clean';
    } else if (key === 'obligationcheck') {
        const s = obj.summary || {}, la = obj.liabilityAssessment || {};
        base.finding = `${s.total !== undefined ? s.total : (obj.obligations || []).length} obligations checked: ${s.owed || 0} owed, ${s.verifyFirst || 0} to verify first`;
        base.desc = `${la.outcome ? `${esc(codeText(la.outcome))}. ` : ''}${say(rec.reason)}`;
        const next = (obj.obligations || []).filter(o => o.status === 'owed' && o.deadlineAt).map(o => o.deadlineAt).sort()[0];
        fact('Owed', s.owed); fact('Verify first', s.verifyFirst); fact('Bank restores', la.bankRestorationAmount !== undefined ? money(la.bankRestorationAmount, la.currency) : null); fact('Next deadline', next ? formatWhen(next) : null);
        base.tone = s.owed || s.verifyFirst ? 'flag' : 'clean';
    }
    base.facts = base.facts.slice(0, 4);
    if (!base.desc) base.desc = 'Open the full output for the detail.';
    return base;
}

/* ---------------- an answer wrapped in something else ---------------- */

function objectEnd(text, start) {
    let depth = 0, inString = false, escaped = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; }
        else if (ch === '"') inString = true;
        else if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) return i; }
    }
    return -1;
}

/**
 * The agent's answer when it arrives inside other text, most often an error message: an agent that fails
 * while saving its own copy returns the database error, with the whole answer inside the failed statement.
 * Returns the largest complete JSON object in the text (with `_recovered`: the wrapper's first line), or null.
 */
function recoverJson(text) {
    const src = String(text || '');
    if (!src.includes('{')) return null;
    let best = null, bestLen = 0;
    const inSql = /\[SQL:|insert\s+into|update\s+\w+\s+set/i.test(src);
    for (let i = src.indexOf('{'); i !== -1;) {
        const end = objectEnd(src, i);
        if (end !== -1 && end - i > bestLen) {
            const chunk = src.slice(i, end + 1);
            // inside a SQL statement an apostrophe is written twice: undo that first when the text is SQL
            for (const candidate of (inSql ? [chunk.replace(/''/g, "'"), chunk] : [chunk])) {
                try {
                    const value = JSON.parse(candidate);
                    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length >= 1) { best = value; bestLen = end - i; }
                    break;
                } catch (e) { /* try the next spelling */ }
            }
        }
        i = end === -1 || bestLen < end - i ? src.indexOf('{', i + 1) : src.indexOf('{', end + 1);
    }
    if (!best) return null;
    const wrapper = src.trim().split(/\[SQL:|\{/)[0].trim();
    return /error|failed|exception|traceback/i.test(wrapper) ? { ...best, _recovered: wrapper.slice(0, 300) } : best;   // a few words of prose around an answer are not an error
}

/** What went wrong when an answer had to be recovered, in plain words. */
function recoveredNote(wrapper) {
    const w = String(wrapper || '');
    const saving = /write query failed|insert into|syntax error|psycopg|sql/i.test(w);
    return `<p>${saving
        ? 'The digital expert finished its analysis, but failed when it tried to save its own copy to the database. Its full answer was inside that error message and is shown here.'
        : 'The digital expert\u2019s answer arrived inside other text and was read out of it.'} The findings are complete; rerun the digital expert if you want a clean record.</p>`
        + `<details class="ar-tech"><summary>Technical detail</summary><p>${esc(w)}</p></details>`;
}

/** One source record (a database row, a timeline event) as labelled facts in plain English. */
function renderRecord(record) {
    if (record === null || record === undefined) return '';
    if (typeof record !== 'object') return renderPlainText(String(record));
    return `<div class="ar ar-compact">${auto(record) || '<p>This record is empty.</p>'}</div>`;
}

export { recoverJson, summariseAgent, renderAgentReport, renderPlainText, renderRecord, hasPlainReport, plain, codeText, labelFor, money, formatWhen };
