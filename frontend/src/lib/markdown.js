/* Small markdown renderer for the obligation drafts (F3). No library.
   Supports: # / ## / ### headings, paragraphs, **bold**, *italic*, `code`,
   bullet and numbered lists, pipe tables, and the fact tokens the templates
   use: `[fact: X]` or `{{placeholder}}`, rendered as clickable chips
   (<button class="md-fact" data-fact="X">). The source is HTML-escaped before
   any markup is applied, so a draft can never inject markup of its own.
   Returns an HTML string; the caller renders it and listens for clicks on
   .md-fact to open the fact.

   annotateHtml() marks up the rendered letter inline: facts that came from
   the case record (blue, with a superscript source label), details still
   missing (orange brackets) and tipping-off phrases (red underline).
   wordDiff() is a plain word-level diff for the "show changes" view. */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, c => ESC[c]); }
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const TOKEN_RE = /\[fact:\s*([^\]]+?)\s*\]|\{\{\s*([^}]+?)\s*\}\}/g;

/** Every fact / placeholder token in the draft, in order of first appearance. */
export function tokensIn(md) {
    const out = [];
    const seen = new Set();
    String(md || '').replace(TOKEN_RE, (_, a, b) => { const t = (a || b || '').trim(); if (t && !seen.has(t)) { seen.add(t); out.push(t); } return ''; });
    return out;
}

function chip(name, missing) {
    const n = escapeHtml(name.trim());
    if (missing && missing.has(name.trim().toLowerCase())) return `<span class="md-missing" title="This detail is still missing">[${n}]</span>`;
    return `<button type="button" class="md-fact" data-fact="${n}" title="Open the source of this fact">${n}</button>`;
}

/** Inline markup on an already-escaped line. */
export function renderInline(escaped, missing) {
    let s = escaped;
    // tokens first so their text never gets bold/italic treatment
    s = s.replace(TOKEN_RE, (_, a, b) => chip(a || b || '', missing));
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
    return s;
}

const isTableRow = l => /^\s*\|.*\|\s*$/.test(l);
const isTableSep = l => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const splitRow = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
const bulletRe = /^\s*[-*+]\s+(.*)$/;
const numberRe = /^\s*\d+[.)]\s+(.*)$/;

/** Markdown → HTML string (escaped). opts.missing: field names whose tokens render as missing. */
export function renderMarkdown(md, opts) {
    const missing = opts && Array.isArray(opts.missing) && opts.missing.length ? new Set(opts.missing.map(m => String(m).trim().toLowerCase())) : null;
    const inline = s => renderInline(s, missing);
    const lines = escapeHtml(md).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let para = [];
    const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };

    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) { flushPara(); i += 1; continue; }

        const h = line.match(/^\s*(#{1,3})\s+(.*)$/);
        if (h) { flushPara(); out.push(`<h${h[1].length}>${inline(h[2].trim())}</h${h[1].length}>`); i += 1; continue; }

        if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flushPara(); out.push('<hr>'); i += 1; continue; }

        if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
            flushPara();
            const head = splitRow(line);
            i += 2;
            const rows = [];
            while (i < lines.length && isTableRow(lines[i])) { rows.push(splitRow(lines[i])); i += 1; }
            out.push(`<table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, ci) => `<td>${inline(r[ci] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
            continue;
        }

        const bullet = line.match(bulletRe);
        const number = line.match(numberRe);
        if (bullet || number) {
            flushPara();
            const tag = bullet ? 'ul' : 'ol';
            const re = bullet ? bulletRe : numberRe;
            const items = [];
            while (i < lines.length) {
                const m = lines[i].match(re);
                if (m) { items.push(m[1]); i += 1; continue; }
                // a continuation line (indented, not blank) belongs to the previous item
                if (items.length && /^\s{2,}\S/.test(lines[i]) && !lines[i].match(bulletRe) && !lines[i].match(numberRe)) { items[items.length - 1] += ` ${lines[i].trim()}`; i += 1; continue; }
                break;
            }
            out.push(`<${tag}>${items.map(it => `<li>${inline(it)}</li>`).join('')}</${tag}>`);
            continue;
        }

        const q = line.match(/^\s*&gt;\s?(.*)$/);
        if (q) { flushPara(); out.push(`<blockquote>${inline(q[1])}</blockquote>`); i += 1; continue; }

        para.push(line.trim());
        i += 1;
    }
    flushPara();
    return out.join('\n');
}

/* ---------- inline annotations over the rendered HTML ---------- */

/**
 * Mark facts, missing details and tipping-off phrases in rendered HTML.
 * facts: [{ text, label, key }] — text as it appears in the letter, the
 *        superscript source label, and the data-fact value for the click.
 * missing: field names; `[name]` in the text becomes an orange token.
 * phrases: tipping-off phrases (matched case-insensitively, whole words).
 * Only text between tags is touched, and never inside an existing
 * annotation, so the markup stays well formed. Returns { html, factHits }.
 */
export function annotateHtml(html, { facts = [], missing = [], phrases = [] } = {}) {
    const factList = facts.filter(f => f && f.text && String(f.text).trim().length >= 3)
        .map(f => ({ ...f, esc: escapeHtml(String(f.text).trim()) }))
        .sort((a, b) => b.esc.length - a.esc.length);
    const missList = missing.map(m => escapeHtml(String(m).trim())).filter(Boolean).sort((a, b) => b.length - a.length);
    const phraseList = phrases.map(p => escapeHtml(String(p).trim())).filter(Boolean).sort((a, b) => b.length - a.length);
    if (!factList.length && !missList.length && !phraseList.length) return { html, factHits: 0 };

    const parts = [];
    if (phraseList.length) parts.push(`(?<![A-Za-z])(${phraseList.map(p => escapeRe(p).replace(/\s+/g, '\\s+')).join('|')})(?![A-Za-z])`); else parts.push('(?!x)x()');
    if (missList.length) parts.push(`(\\[(?:${missList.map(escapeRe).join('|')})\\])`); else parts.push('(?!x)x()');
    if (factList.length) parts.push(`(${factList.map(f => escapeRe(f.esc)).join('|')})`); else parts.push('(?!x)x()');
    const re = new RegExp(parts.join('|'), 'gi');
    const factByEsc = new Map(factList.map(f => [f.esc.toLowerCase(), f]));

    let hits = 0;
    const annotateText = text => text.replace(re, (m, tip, miss, fact) => {
        if (tip !== undefined) return `<span class="md-tip" title="Tipping-off risk: this refers to a report to the authorities">${m}</span>`;
        if (miss !== undefined) return `<span class="md-missing" title="This detail is still missing">${m}</span>`;
        const f = factByEsc.get(String(fact).toLowerCase());
        if (!f) return m;
        hits += 1;
        const key = escapeHtml(f.key || f.label || f.text);
        const label = f.label ? `<sup class="md-src">${escapeHtml(f.label)}</sup>` : '';
        return `<mark class="md-fact" data-fact="${key}" title="From the case record${f.label ? `: ${escapeHtml(f.label)}` : ''}. Click to see the source.">${m}${label}</mark>`;
    });

    const segs = String(html).split(/(<[^>]+>)/);
    let skip = 0;
    const out = segs.map(seg => {
        if (!seg) return seg;
        if (seg[0] === '<') {
            if (/^<(button|mark|span)\b[^>]*class="md-(fact|missing|tip)"/.test(seg)) skip += 1;
            else if (skip && /^<\/(button|mark|span)>/.test(seg)) skip -= 1;
            return seg;
        }
        return skip ? seg : annotateText(seg);
    });
    return { html: out.join(''), factHits: hits };
}

/* ---------- word diff for "show changes" ---------- */

const words = s => String(s || '').split(/(\s+)/).filter(w => w.length);

/**
 * Word-level diff of two texts → [{ t: 'same'|'add'|'del', s }]. Whitespace
 * runs are tokens too so the output re-flows as the original did. Returns
 * null when the texts are too long to diff cheaply.
 */
export function wordDiff(before, after) {
    const a = words(before);
    const b = words(after);
    if (a.length * b.length > 2_000_000) return null;
    const n = a.length; const m = b.length;
    const dp = new Uint32Array((n + 1) * (m + 1));
    const W = m + 1;
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            dp[i * W + j] = a[i] === b[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
        }
    }
    const ops = [];
    const push = (t, s) => { const last = ops[ops.length - 1]; if (last && last.t === t) last.s += s; else ops.push({ t, s }); };
    let i = 0; let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) { push('same', a[i]); i += 1; j += 1; } else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) { push('del', a[i]); i += 1; } else { push('add', b[j]); j += 1; }
    }
    while (i < n) { push('del', a[i]); i += 1; }
    while (j < m) { push('add', b[j]); j += 1; }
    return ops;
}

/** Number of words added or removed in a diff (whitespace-only changes ignored). */
export function changedWords(ops) {
    if (!ops) return 0;
    return ops.reduce((n, op) => (op.t === 'same' ? n : n + op.s.split(/\s+/).filter(Boolean).length), 0);
}

/** Diff ops → HTML with <ins> / <del>, escaped. */
export function diffHtml(ops) {
    return (ops || []).map(op => (op.t === 'same' ? escapeHtml(op.s) : op.t === 'add' ? `<ins>${escapeHtml(op.s)}</ins>` : `<del>${escapeHtml(op.s)}</del>`)).join('');
}
