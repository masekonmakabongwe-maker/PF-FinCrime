// One place for money on screen. The symbol follows the currency of the case (its region):
// South Africa R, India ₹, United Kingdom £. A currency with no symbol here shows its code.
export const CURRENCY_SYMBOLS = { ZAR: 'R', INR: '₹', GBP: '£', EUR: '€', USD: '$' };

const cleanCode = cur => String(cur || '').trim().toUpperCase();
/** "£" for GBP, "₹" for INR, "R" for ZAR; "AUD " (code and a space) for a currency without a symbol; "" when none is given. */
export function currencyPrefix(cur) {
    const code = cleanCode(cur);
    return CURRENCY_SYMBOLS[code] || (code ? `${code} ` : '');
}
const grouped = (n, decimals) => Number(n).toLocaleString('en-GB', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

/** Full amount with two decimals: £4,430.00, ₹44,300.00, R143,750.00. */
export function formatMoney(amount, cur) {
    if (amount === null || amount === undefined || amount === '' || Number.isNaN(Number(amount))) return '—';
    return currencyPrefix(cur) + grouped(amount, 2);
}
/** Whole amount for dashboards and lists: £4,430. */
export function fmtMoney(n, cur) {
    if (n == null || n === '' || Number.isNaN(Number(n))) return '—';
    return currencyPrefix(cur) + grouped(n, 0);
}
export function fmtDate(v) {
    if (!v) return '—';
    const d = new Date(v);
    return isNaN(d) ? String(v) : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
