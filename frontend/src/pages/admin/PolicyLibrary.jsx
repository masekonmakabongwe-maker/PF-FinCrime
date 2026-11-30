/* Bank policies for the platform administrator: the policy documents of every bank and the rules
   and templates inside them (policy_documents, policy_rules, policy_templates).

   - Upload a .docx / .doc / .pdf: the backend reads it and stores every rule and template word for word
     as a DRAFT, then runs the review check (the logic of the former policy-ingest service).
   - Open a document: its rules and templates, searchable. A draft can be edited: add, change or delete a
     rule or a template. Approved and retired documents are locked; "Back to draft" unlocks one.
   - Approve a draft (the version approved before is retired), reject it, retire an approved one, or
     delete a draft. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Crumb, Dchip } from '../../shell/Shell.jsx';
import Ic from '../../shell/icons.jsx';
import { api } from '../../auth/api.js';
import '../../styles/policies.css';

const STATUS_CHIP = { draft: 'amber', approved: 'green', retired: '', rejected: 'red' };
const STATUS_TEXT = { draft: 'Draft', approved: 'Approved', retired: 'Retired', rejected: 'Rejected' };
const KIND = { CFP: 'Card fraud policy', RI: 'Regulatory instruments', SR: 'Scheme dispute rules', DT: 'Document templates' };
const TYPE_TEXT = { definition: 'Definition', rule: 'Rule', obligation: 'Obligation', decision_path: 'Decision path', lookup_table: 'Lookup table', output_schema: 'Output schema', to_confirm: 'To confirm', note: 'Note' };
const TYPE_CHIP = { obligation: 'brand', decision_path: 'blue', definition: 'gold', to_confirm: 'amber', note: '' };
const kindOf = code => KIND[String(code || '').split('-')[0]] || 'Policy document';
const when = v => (v ? new Date(v).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
const list = v => (Array.isArray(v) ? v.join(', ') : v || '');
const clip = (t, n = 180) => { const s = String(t || ''); return s.length > n ? `${s.slice(0, n)}…` : s; };

function Modal({ eyebrow, title, wide, onClose, children, foot }) {
    return (
        <>
            <div className="pf-scrim on" onClick={onClose}></div>
            <div className="pf-modal on" style={wide ? { width: 'min(780px, 94vw)' } : undefined} role="dialog" aria-label={title}>
                <div className="mh"><div className="eyebrow">{eyebrow}</div><h3 style={{ margin: '4px 0 0' }}>{title}</h3></div>
                <div className="mb" style={{ maxHeight: '64vh', overflow: 'auto' }}>{children}</div>
                <div className="mf">{foot}</div>
            </div>
        </>
    );
}

/* ---------------------------------------------------------------- upload */
function NewBank({ onAdded, onCancel }) {
    const [f, setF] = useState({ name: '', country_code: '', currency: '', region_code: '' });
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const set = k => e => setF(x => ({ ...x, [k]: k === 'name' ? e.target.value : e.target.value.toUpperCase() }));
    const go = async () => {
        setBusy(true); setErr('');
        try { onAdded(await api('/api/admin/policy-documents/banks', { method: 'POST', body: f })); }
        catch (e) { setErr(e.message); setBusy(false); }
    };
    return (
        <div className="pl-newbank">
            <div className="row" style={{ justifyContent: 'space-between' }}><b className="sm">New bank</b><button className="pbtn sm ghost" onClick={onCancel}>Cancel</button></div>
            <div className="grid g2" style={{ gap: '0 10px' }}>
                <label className="field" style={{ gridColumn: '1 / -1' }}><span>Bank name <b style={{ color: 'var(--red)' }}>*</b></span><input value={f.name} onChange={set('name')} placeholder="e.g. Gulf Commerce Bank" /></label>
                <label className="field"><span>Country <b style={{ color: 'var(--red)' }}>*</b> <small className="muted" style={{ fontWeight: 400 }}>· 2 letters</small></span><input maxLength={2} value={f.country_code} onChange={set('country_code')} placeholder="AE" /></label>
                <label className="field"><span>Currency <b style={{ color: 'var(--red)' }}>*</b> <small className="muted" style={{ fontWeight: 400 }}>· 3 letters</small></span><input maxLength={3} value={f.currency} onChange={set('currency')} placeholder="AED" /></label>
                <label className="field" style={{ gridColumn: '1 / -1' }}><span>Region code <small className="muted" style={{ fontWeight: 400 }}>· e.g. MEA-AE; filled in for ZA, IN and GB</small></span><input maxLength={8} value={f.region_code} onChange={set('region_code')} placeholder="MEA-AE" /></label>
            </div>
            {err && <div className="lerr">{err}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}><button className="pbtn sm pri" disabled={busy || !f.name || !f.country_code || !f.currency} onClick={go}><Ic name="check" size={14} />{busy ? 'Adding…' : 'Add bank'}</button></div>
        </div>
    );
}

function UploadModal({ banks, defaultBank, onClose, onOpen, onUploaded, onBankAdded }) {
    const [file, setFile] = useState(null);
    const [bankId, setBankId] = useState(defaultBank || banks[0]?.client_id || '');
    const [adding, setAdding] = useState(false);
    const bank = banks.find(b => b.client_id === bankId);
    const [code, setCode] = useState('');
    const [version, setVersion] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const [res, setRes] = useState(null);
    const go = async () => {
        if (!file) { setErr('Choose a file first.'); return; }
        if (file.size > 4 * 1024 * 1024) { setErr('The file is larger than 4 MB.'); return; }
        setBusy(true); setErr('');
        try {
            if (!bankId) throw new Error('Choose the bank this document belongs to.');
            const q = new URLSearchParams({ file_name: file.name, document_code: code.trim(), document_version: version.trim(), client_id: bankId });
            const r = await fetch(`/api/admin/policy-documents?${q}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
            const data = await r.json().catch(() => null);
            if (!r.ok) throw new Error((data && data.detail) || `${r.status} ${r.statusText}`);
            setRes(data); onUploaded();
        } catch (e) { setErr(e.message); } finally { setBusy(false); }
    };
    if (res) {
        const rv = res.review || {};
        return (
            <Modal eyebrow="Upload policy document" title={`${res.document_code} ${res.version} stored as a draft`} wide onClose={onClose}
                foot={<><button className="pbtn" onClick={onClose}>Close</button><button className="pbtn pri" onClick={() => onOpen(res.document_id)}>Open the document</button></>}>
                <dl className="kv">
                    <dt>Document</dt><dd>{res.title}</dd>
                    <dt>Bank</dt><dd>{res.bank_name || res.region_code}</dd>
                    <dt>Read</dt><dd>{res.rules} rules · {res.templates} templates{res.file_format === 'pdf' ? ' (PDF: best effort, check before approving)' : ''}</dd>
                    {res.replaced_draft && <><dt>Replaced</dt><dd>The earlier draft of this version</dd></>}
                    <dt>Review check</dt><dd>{rv.failed ? `Could not run: ${rv.failed}` : rv.errors == null ? 'Not run' : `${rv.errors} errors · ${rv.warnings} warnings`}</dd>
                </dl>
                {(rv.items || []).length > 0 && (
                    <div className="pl-review">
                        {rv.items.map((it, i) => <div key={i} className={`pl-ri ${it.kind}`}><Dchip t={it.kind === 'error' ? 'Error' : 'Warning'} c={it.kind === 'error' ? 'red' : 'amber'} /><span className="mono xs">{it.section}</span><span className="sm">{it.text}</span></div>)}
                    </div>
                )}
                <p className="muted xs" style={{ margin: '12px 0 0' }}>The document is a draft: check its rules and templates, correct any, then approve it.</p>
            </Modal>
        );
    }
    return (
        <Modal eyebrow="Bank policies" title="Upload a policy document" onClose={onClose}
            foot={<><button className="pbtn" onClick={onClose}>Cancel</button><button className="pbtn pri" disabled={busy || !file || !bankId || adding} onClick={go}><Ic name="download" size={14} style={{ transform: 'rotate(180deg)' }} />{busy ? 'Reading the document…' : 'Upload and read'}</button></>}>
            {adding ? <NewBank onCancel={() => setAdding(false)} onAdded={b => { onBankAdded(b); setBankId(b.client_id); setAdding(false); }} /> : (
                <label className="field" style={{ marginTop: 0, marginBottom: 12 }}><span>Bank <b style={{ color: 'var(--red)' }}>*</b></span>
                    <div className="row" style={{ gap: 8 }}>
                        <select value={bankId} onChange={e => setBankId(e.target.value)} style={{ flex: 1 }}>
                            {banks.map(b => <option key={b.client_id} value={b.client_id}>{b.name} · {b.country_code}{b.region_code ? ` · ${b.region_code}` : ''}</option>)}
                        </select>
                        <button type="button" className="pbtn sm" onClick={() => setAdding(true)}>+ Add new bank</button>
                    </div>
                </label>
            )}
            <label className={`pl-drop${file ? ' has' : ''}`}>
                <input type="file" accept=".docx,.doc,.pdf" onChange={e => { setFile(e.target.files?.[0] || null); setErr(''); }} />
                <Ic name="policy" size={22} />
                <b>{file ? file.name : 'Choose a .docx, .doc or .pdf file'}</b>
                <span className="muted xs">{file ? `${(file.size / 1024).toFixed(0)} KB` : 'Card fraud policy, regulatory instruments, scheme rules or document templates · up to 4 MB'}</span>
            </label>
            <div className="grid g2" style={{ gap: 10 }}>
                <label className="field"><span>Document code <small className="muted" style={{ fontWeight: 400 }}>· read from the file when empty</small></span><input value={code} placeholder={`e.g. CFP-${bank?.suffix || 'SA'}`} onChange={e => setCode(e.target.value)} /></label>
                <label className="field"><span>Version <small className="muted" style={{ fontWeight: 400 }}>· read from the file when empty</small></span><input value={version} placeholder="e.g. 2.2" onChange={e => setVersion(e.target.value)} /></label>
            </div>
            <ul className="muted xs" style={{ margin: '12px 0 0', paddingLeft: 18, lineHeight: 1.6 }}>
                <li>The document is stored for the bank chosen above. Its code ends in that bank’s suffix: <b>-{bank?.suffix || '…'}</b> (CFP-{bank?.suffix || '…'}, RI-{bank?.suffix || '…'}, DT-{bank?.suffix || '…'}, SR{bank?.suffix && bank.suffix !== 'SA' ? `-${bank.suffix}` : ''}).</li>
                <li>Every rule and template is copied word for word (no AI) and stored as a <b>draft</b>.</li>
                <li>Uploading the same code and version again replaces that draft. An approved version cannot be replaced: give the changed document a new version number.</li>
            </ul>
            {err && <div className="lerr">{err}</div>}
        </Modal>
    );
}

/* ---------------------------------------------------------------- rule / template forms */
const RULE_FORM = [
    ['clause_id', 'Clause', 'text'], ['parent_clause_id', 'Parent clause', 'text'], ['section_title', 'Section', 'text'], ['heading', 'Heading', 'text'],
    ['rule_type', 'Type', 'type'], ['topic', 'Topic', 'text'], ['rule_text', 'Rule text', 'long'], ['labels', 'Labels', 'list'], ['refs', 'References', 'list'], ['to_confirm', 'Needs confirming', 'bool'],
];
const TEMPLATE_FORM = [
    ['template_code', 'Template code', 'text'], ['name', 'Name', 'text'], ['audience', 'Audience', 'text'], ['produced_by', 'Produced by', 'text'],
    ['select_when', 'Use when', 'long-s'], ['body', 'Template body', 'long'],
];

function PartModal({ kind, doc, row, types, onClose, onSaved }) {
    const form = kind === 'rule' ? RULE_FORM : TEMPLATE_FORM;
    const start = () => Object.fromEntries(form.map(([k, , t]) => [k, row ? (t === 'list' ? list(row[k]) : t === 'bool' ? !!row[k] : row[k] ?? '') : t === 'bool' ? false : k === 'rule_type' ? 'rule' : '']));
    const [f, setF] = useState(start);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const save = async () => {
        setBusy(true); setErr('');
        try {
            const first = start();
            const values = row ? Object.fromEntries(Object.entries(f).filter(([k, v]) => v !== first[k])) : f;
            if (row && !Object.keys(values).length) { onClose(); return; }
            const base = `/api/admin/policy-documents/${doc.id}/${kind === 'rule' ? 'rules' : 'templates'}`;
            await api(row ? `${base}/${row.id}` : base, { method: 'POST', body: { values } });
            onSaved(row ? `${kind === 'rule' ? 'Rule' : 'Template'} saved.` : `${kind === 'rule' ? 'Rule' : 'Template'} added.`);
        } catch (e) { setErr(e.message); setBusy(false); }
    };
    const field = ([k, l, t]) => {
        const set = v => setF(x => ({ ...x, [k]: v }));
        const req = ['rule_text', 'template_code', 'name'].includes(k);
        let input;
        if (t === 'type') input = <select value={f[k]} onChange={e => set(e.target.value)}>{types.map(x => <option key={x} value={x}>{TYPE_TEXT[x] || x}</option>)}</select>;
        else if (t === 'bool') return <label key={k} className="pl-check"><input type="checkbox" checked={f[k]} onChange={e => set(e.target.checked)} /><span>{l}<small className="muted"> · the wording still has to be confirmed with the bank</small></span></label>;
        else if (t === 'long' || t === 'long-s') input = <textarea rows={t === 'long' ? 9 : 3} value={f[k]} onChange={e => set(e.target.value)} />;
        else input = <input value={f[k]} onChange={e => set(e.target.value)} placeholder={t === 'list' ? 'Separate with commas' : undefined} />;
        return <label key={k} className="field" style={t.startsWith('long') ? { gridColumn: '1 / -1' } : undefined}><span>{l}{req && <b style={{ color: 'var(--red)' }}> *</b>}</span>{input}</label>;
    };
    const title = row ? `Change ${kind === 'rule' ? (row.clause_id ? `clause ${row.clause_id}` : 'this rule') : row.template_code}` : `Add a ${kind}`;
    return (
        <Modal eyebrow={`${doc.document_code} ${doc.version} · ${doc.bank_name || doc.region_code}`} title={title} wide onClose={onClose}
            foot={<><button className="pbtn" onClick={onClose}>Cancel</button><button className="pbtn pri" disabled={busy} onClick={save}><Ic name="check" size={14} />{busy ? 'Saving…' : row ? 'Save changes' : `Add ${kind}`}</button></>}>
            <div className="grid g2" style={{ gap: '0 12px' }}>{form.map(field)}</div>
            {err && <div className="lerr">{err}</div>}
        </Modal>
    );
}

function ConfirmModal({ eyebrow, title, text, danger, action, onClose, onDone }) {
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const go = async () => { setBusy(true); setErr(''); try { onDone(await action()); } catch (e) { setErr(e.message); setBusy(false); } };
    return (
        <Modal eyebrow={eyebrow} title={title} onClose={onClose}
            foot={<><button className="pbtn" onClick={onClose}>Cancel</button><button className="pbtn pri" style={danger ? { background: 'var(--red)', borderColor: 'var(--red)' } : undefined} disabled={busy} onClick={go}>{busy ? 'Working…' : danger || 'Confirm'}</button></>}>
            <div className="sm">{text}</div>
            {err && <div className="lerr">{err}</div>}
        </Modal>
    );
}

/* ---------------------------------------------------------------- one document */
function DocumentView({ id, onBack, onChanged }) {
    const [data, setData] = useState(null);
    const [tab, setTab] = useState('rules');
    const [q, setQ] = useState('');
    const [type, setType] = useState('');
    const [edit, setEdit] = useState(null);       // { kind, row? }
    const [ask, setAsk] = useState(null);         // confirm modal props
    const [msg, setMsg] = useState('');
    const [err, setErr] = useState('');
    const [open, setOpen] = useState(null);       // expanded row id
    const load = useCallback(() => api(`/api/admin/policy-documents/${id}`).then(x => { setData(x); setErr(''); }).catch(e => setErr(e.message)), [id]);
    useEffect(() => { load(); }, [load]);

    const d = data?.document;
    const draft = d?.status === 'draft';
    const rules = useMemo(() => {
        const n = q.trim().toLowerCase();
        return (data?.rules || []).filter(r => (!type || r.rule_type === type) && (!n || [r.clause_id, r.heading, r.section_title, r.rule_text, r.topic, list(r.labels)].some(v => String(v || '').toLowerCase().includes(n))));
    }, [data, q, type]);
    const templates = useMemo(() => {
        const n = q.trim().toLowerCase();
        return (data?.templates || []).filter(t => !n || [t.template_code, t.name, t.select_when, t.audience, t.body].some(v => String(v || '').toLowerCase().includes(n)));
    }, [data, q]);
    const typeCounts = useMemo(() => (data?.rules || []).reduce((m, r) => ({ ...m, [r.rule_type]: (m[r.rule_type] || 0) + 1 }), {}), [data]);

    if (err && !data) return <div className="callout red">{err}</div>;
    if (!d) return <div className="muted sm">Loading the document…</div>;

    const after = (m) => { setMsg(m); setAsk(null); setEdit(null); load(); onChanged(); };
    const move = (to, label, text, danger) => setAsk({
        eyebrow: `${d.document_code} ${d.version}`, title: label, text, danger,
        action: () => api(`/api/admin/policy-documents/${d.id}/status`, { method: 'POST', body: { status: to } }),
        onDone: r => after(`${d.document_code} ${d.version} is now ${STATUS_TEXT[to].toLowerCase()}.${r.retired?.length ? ` ${r.retired.map(x => `${x.document_code} ${x.version}`).join(', ')} retired.` : ''}`),
    });
    const removePart = (kind, row) => setAsk({
        eyebrow: `${d.document_code} ${d.version}`, title: `Delete ${kind === 'rule' ? (row.clause_id ? `clause ${row.clause_id}` : 'this rule') : row.template_code}?`, danger: 'Delete',
        text: <><p style={{ margin: 0 }}>{clip(kind === 'rule' ? row.rule_text : row.name, 240)}</p><p className="muted" style={{ margin: '8px 0 0' }}>It is removed from this draft for good.</p></>,
        action: () => api(`/api/admin/policy-documents/${d.id}/${kind === 'rule' ? 'rules' : 'templates'}/${row.id}/delete`, { method: 'POST' }),
        onDone: () => after(`${kind === 'rule' ? 'Rule' : 'Template'} deleted.`),
    });

    return (
        <>
            <button className="pbtn sm ghost" style={{ marginBottom: 12 }} onClick={onBack}><Ic name="back" size={14} />All policy documents</button>
            {msg && <div className="callout green" style={{ marginBottom: 14 }}>{msg}</div>}
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            <div className="card pl-head">
                <div className="bd">
                    <div className="pl-title">
                        <span className="pl-code">{d.document_code}</span>
                        <div style={{ minWidth: 0 }}>
                            <h2>{d.title}</h2>
                            <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                                <Dchip t={STATUS_TEXT[d.status]} c={STATUS_CHIP[d.status]} /><Dchip t={`Version ${d.version}`} c="line" /><Dchip t={d.bank_name || d.region_name} c="brand" /><Dchip t={kindOf(d.document_code)} c="line" />
                                {d.file_format && <Dchip t={d.file_format.toUpperCase()} c="line" />}
                            </div>
                        </div>
                    </div>
                    <div className="pl-acts">
                        {d.file_path && <a className="pbtn sm" href={`/api/admin/policy-documents/${d.id}/file`} target="_blank" rel="noreferrer"><Ic name="download" size={14} />Original file</a>}
                        {draft && <button className="pbtn sm ghost" style={{ color: 'var(--red)' }} onClick={() => move('rejected', 'Reject this draft?', 'The draft stays in the list as rejected and is not used. You can move it back to draft later.', 'Reject')}>Reject</button>}
                        {(draft || d.status === 'rejected') && <button className="pbtn sm ghost" style={{ color: 'var(--red)' }} onClick={() => setAsk({
                            eyebrow: `${d.document_code} ${d.version}`, title: 'Delete this document?', danger: 'Delete document',
                            text: `The document, its ${d.rule_count} rules and ${d.template_count} templates and its stored file are removed for good.`,
                            action: () => api(`/api/admin/policy-documents/${d.id}/delete`, { method: 'POST' }), onDone: () => { setAsk(null); onChanged(); onBack(); },
                        })}>Delete</button>}
                        {d.status !== 'draft' && <button className="pbtn sm" onClick={() => move('draft', 'Move back to draft?', d.status === 'approved' ? 'The document stops being the approved version until you approve it again. As a draft its rules and templates can be changed.' : 'As a draft its rules and templates can be changed and it can be approved again.')}>Back to draft</button>}
                        {d.status === 'approved' && <button className="pbtn sm" onClick={() => move('retired', 'Retire this version?', 'A retired version is kept for the record but is no longer the one in force.', 'Retire')}>Retire</button>}
                        {draft && <button className="pbtn sm pri" onClick={() => move('approved', `Approve ${d.document_code} ${d.version}?`, <>This version becomes the one in force for {d.bank_name || d.region_name}. Any version of {d.document_code} approved before is retired. Review errors: {d.review_errors ?? 'not checked'}.</>)}><Ic name="check" size={14} />Approve</button>}
                    </div>
                </div>
                <div className="bd pl-facts">
                    <div><span>Rules</span><b>{d.rule_count}</b></div>
                    <div><span>Templates</span><b>{d.template_count}</b></div>
                    <div><span>Review</span><b className={d.review_errors ? 'bad' : ''}>{d.review_errors == null ? '–' : `${d.review_errors} errors · ${d.review_warnings ?? 0} warnings`}</b></div>
                    <div><span>Uploaded</span><b>{when(d.created_at)}</b></div>
                    <div><span>Approved</span><b>{d.approved_at ? when(d.approved_at) : '–'}</b></div>
                </div>
                {!draft && <div className="bd" style={{ paddingTop: 0 }}><div className="callout amber sm"><b>Locked.</b> An {d.status} document cannot be changed. Use “Back to draft” to correct it, then approve it again.</div></div>}
                {d.ingestion_error && <div className="bd" style={{ paddingTop: 0 }}><div className="callout sm">{d.ingestion_error}</div></div>}
            </div>

            <div className="card" style={{ marginTop: 14 }}>
                <div className="tabs">
                    <button className={tab === 'rules' ? 'on' : ''} onClick={() => { setTab('rules'); setQ(''); }}>Rules<span className="c">{data.rules.length}</span></button>
                    <button className={tab === 'templates' ? 'on' : ''} onClick={() => { setTab('templates'); setQ(''); }}>Templates<span className="c">{data.templates.length}</span></button>
                </div>
                <div className="bd pl-tools">
                    <div className="search"><Ic name="search" size={15} sw={2} /><input placeholder={tab === 'rules' ? 'Search clauses, headings, text…' : 'Search templates…'} value={q} onChange={e => setQ(e.target.value)} /></div>
                    {tab === 'rules' && (
                        <div className="pl-types">
                            <button className={!type ? 'on' : ''} onClick={() => setType('')}>All</button>
                            {Object.keys(typeCounts).sort().map(t => <button key={t} className={type === t ? 'on' : ''} onClick={() => setType(t === type ? '' : t)}>{TYPE_TEXT[t] || t} <span>{typeCounts[t]}</span></button>)}
                        </div>
                    )}
                    {draft && <button className="pbtn sm pri" style={{ marginLeft: 'auto' }} onClick={() => setEdit({ kind: tab === 'rules' ? 'rule' : 'template' })}><Ic name="spark" size={14} />Add {tab === 'rules' ? 'rule' : 'template'}</button>}
                </div>
                <div className="bd" style={{ paddingTop: 0 }}>
                    {tab === 'rules' && (rules.length === 0 ? <div className="muted sm pl-empty">{data.rules.length ? 'No rule matches.' : 'This document has no rules.'}</div> : (
                        <div className="pl-list">{rules.map(r => (
                            <div key={r.id} className={`pl-item${open === r.id ? ' open' : ''}`}>
                                <button className="pl-ih" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
                                    <span className="pl-clause mono">{r.clause_id || `#${r.seq}`}</span>
                                    <span className="pl-main"><b>{r.heading || r.section_title || clip(r.rule_text, 90)}</b>{open !== r.id && <span className="muted sm">{clip(r.rule_text, 160)}</span>}</span>
                                    <Dchip t={TYPE_TEXT[r.rule_type] || r.rule_type} c={TYPE_CHIP[r.rule_type] ?? 'line'} />
                                    {r.to_confirm && <Dchip t="To confirm" c="amber" />}
                                    <Ic name="chev" size={13} sw={2} className="pl-chev" />
                                </button>
                                {open === r.id && (
                                    <div className="pl-ib">
                                        <p className="pl-text">{r.rule_text}</p>
                                        <dl className="kv">
                                            {r.section_title && <><dt>Section</dt><dd>{r.section_title}</dd></>}
                                            {r.parent_clause_id && <><dt>Parent clause</dt><dd className="mono">{r.parent_clause_id}</dd></>}
                                            <dt>Topic</dt><dd>{r.topic}</dd>
                                            {r.labels?.length > 0 && <><dt>Labels</dt><dd>{list(r.labels)}</dd></>}
                                            {r.refs?.length > 0 && <><dt>References</dt><dd className="mono xs">{list(r.refs)}</dd></>}
                                        </dl>
                                        {draft && <div className="row" style={{ gap: 8, marginTop: 10 }}><button className="pbtn sm" onClick={() => setEdit({ kind: 'rule', row: r })}>Change</button><button className="pbtn sm ghost" style={{ color: 'var(--red)' }} onClick={() => removePart('rule', r)}>Delete</button></div>}
                                    </div>
                                )}
                            </div>
                        ))}</div>
                    ))}
                    {tab === 'templates' && (templates.length === 0 ? <div className="muted sm pl-empty">{data.templates.length ? 'No template matches.' : 'This document has no templates.'}</div> : (
                        <div className="pl-list">{templates.map(t => (
                            <div key={t.id} className={`pl-item${open === t.id ? ' open' : ''}`}>
                                <button className="pl-ih" onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id}>
                                    <span className="pl-clause mono">{t.template_code}</span>
                                    <span className="pl-main"><b>{t.name}</b>{open !== t.id && t.select_when && <span className="muted sm">Use when: {clip(t.select_when, 150)}</span>}</span>
                                    {t.audience && <Dchip t={t.audience} c="line" />}
                                    <Ic name="chev" size={13} sw={2} className="pl-chev" />
                                </button>
                                {open === t.id && (
                                    <div className="pl-ib">
                                        <dl className="kv">
                                            {t.select_when && <><dt>Use when</dt><dd>{t.select_when}</dd></>}
                                            {t.produced_by && <><dt>Produced by</dt><dd>{t.produced_by}</dd></>}
                                        </dl>
                                        {t.body && <pre className="pl-body">{t.body}</pre>}
                                        {draft && <div className="row" style={{ gap: 8, marginTop: 10 }}><button className="pbtn sm" onClick={() => setEdit({ kind: 'template', row: t })}>Change</button><button className="pbtn sm ghost" style={{ color: 'var(--red)' }} onClick={() => removePart('template', t)}>Delete</button></div>}
                                    </div>
                                )}
                            </div>
                        ))}</div>
                    ))}
                </div>
            </div>
            {edit && <PartModal kind={edit.kind} doc={d} row={edit.row} types={data.rule_types} onClose={() => setEdit(null)} onSaved={after} />}
            {ask && <ConfirmModal {...ask} onClose={() => setAsk(null)} />}
        </>
    );
}

/* ---------------------------------------------------------------- the library */
export default function PolicyLibrary() {
    const [docs, setDocs] = useState(null);
    const [banks, setBanks] = useState([]);
    const [bank, setBank] = useState('');
    const [status, setStatus] = useState('');
    const [q, setQ] = useState('');
    const [openId, setOpenId] = useState(null);
    const [upload, setUpload] = useState(false);
    const [err, setErr] = useState('');
    const load = useCallback(() => api('/api/admin/policy-documents').then(x => { setDocs(x.documents); setBanks(x.banks || []); setErr(''); }).catch(e => setErr(e.message)), []);
    useEffect(() => { load(); }, [load]);

    const shown = useMemo(() => {
        const n = q.trim().toLowerCase();
        return (docs || []).filter(d => (!bank || d.client_id === bank) && (!status || d.status === status)
            && (!n || [d.document_code, d.title, d.version, d.file_name].some(v => String(v || '').toLowerCase().includes(n))));
    }, [docs, bank, status, q]);
    const count = id => (docs || []).filter(d => !id || d.client_id === id).length;
    const totals = useMemo(() => (docs || []).reduce((t, d) => ({ rules: t.rules + (d.rule_count || 0), templates: t.templates + (d.template_count || 0), [d.status]: (t[d.status] || 0) + 1 }), { rules: 0, templates: 0 }), [docs]);

    return (
        <div className="pf-page">
            <div className="ph">
                <div><Crumb root="Admin console" rootTo="/admin/home" t="Bank policies" /><h1>Bank policies</h1>
                    <div className="sub">The policy documents of each bank and the rules and templates the digital experts check that bank&apos;s cases against. Upload a new document, correct a draft, approve it.</div></div>
                <div className="acts"><button className="pbtn pri" onClick={() => setUpload(true)}><Ic name="policy" size={14} />Upload policy document</button></div>
            </div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            {openId ? <DocumentView id={openId} onBack={() => setOpenId(null)} onChanged={load} /> : (
                <>
                    {docs && (
                        <div className="pl-stats">
                            <div className="card"><span>Documents</span><b>{docs.length}</b></div>
                            <div className="card"><span>Approved</span><b className="ok">{totals.approved || 0}</b></div>
                            <div className="card"><span>Drafts</span><b className="warn">{totals.draft || 0}</b></div>
                            <div className="card"><span>Rules</span><b>{totals.rules}</b></div>
                            <div className="card"><span>Templates</span><b>{totals.templates}</b></div>
                        </div>
                    )}
                    <div className="card">
                        <div className="tabs">
                            <button className={!bank ? 'on' : ''} onClick={() => setBank('')}>All banks<span className="c">{count('')}</span></button>
                            {banks.map(b => <button key={b.client_id} className={bank === b.client_id ? 'on' : ''} onClick={() => setBank(b.client_id)}>{b.name}<span className="c">{count(b.client_id)}</span></button>)}
                        </div>
                        <div className="bd pl-tools">
                            <div className="search"><Ic name="search" size={15} sw={2} /><input placeholder="Search documents…" value={q} onChange={e => setQ(e.target.value)} /></div>
                            <div className="pl-types">
                                {['', 'draft', 'approved', 'retired', 'rejected'].map(s => <button key={s || 'all'} className={status === s ? 'on' : ''} onClick={() => setStatus(s)}>{s ? STATUS_TEXT[s] : 'Any status'}</button>)}
                            </div>
                        </div>
                        <div className="bd" style={{ paddingTop: 0, overflowX: 'auto' }}>
                            {!docs ? <div className="muted sm pl-empty">Loading…</div> : shown.length === 0 ? <div className="muted sm pl-empty">{docs.length ? 'No document matches.' : 'No policy documents yet. Upload the first one.'}</div> : (
                                <table className="tbl pl-table">
                                    <thead><tr><th>Document</th><th>Bank</th><th>Version</th><th>Status</th><th className="num">Rules</th><th className="num">Templates</th><th>Review</th><th>Uploaded</th></tr></thead>
                                    <tbody>{shown.map(d => (
                                        <tr key={d.id} onClick={() => setOpenId(d.id)} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') setOpenId(d.id); }}>
                                            <td><div className="pl-doc"><span className="pl-code sm">{d.document_code}</span><div><b>{d.title}</b><div className="muted xs">{kindOf(d.document_code)}</div></div></div></td>
                                            <td className="sm" style={{ whiteSpace: 'nowrap' }}>{d.bank_name || '–'}<div className="muted xs">{d.region_name}</div></td>
                                            <td className="mono sm">{d.version}</td>
                                            <td><Dchip t={STATUS_TEXT[d.status]} c={STATUS_CHIP[d.status]} /></td>
                                            <td className="num">{d.rule_count ?? 0}</td>
                                            <td className="num">{d.template_count ?? 0}</td>
                                            <td className="sm">{d.review_errors == null ? <span className="muted">–</span> : d.review_errors ? <span style={{ color: 'var(--red)' }}>{d.review_errors} errors</span> : <span style={{ color: 'var(--green)' }}>Clean</span>}</td>
                                            <td className="muted sm" style={{ whiteSpace: 'nowrap' }}>{when(d.created_at)}</td>
                                        </tr>
                                    ))}</tbody>
                                </table>
                            )}
                        </div>
                    </div>
                </>
            )}
            {upload && <UploadModal banks={banks} defaultBank={bank} onBankAdded={b => { setBanks(x => [...x, b]); load(); }} onClose={() => setUpload(false)} onUploaded={load} onOpen={id => { setUpload(false); setOpenId(id); }} />}
        </div>
    );
}
