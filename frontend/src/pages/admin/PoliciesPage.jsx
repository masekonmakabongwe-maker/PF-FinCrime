/* Bank policies: the policy tables the agents read (policy_rules, policy_templates).
   An administrator can add a policy, change one and delete one. The columns are read
   from the database, so the form always matches the table as it is. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Crumb, Dchip } from '../../shell/Shell.jsx';
import Ic from '../../shell/icons.jsx';
import { api } from '../../auth/api.js';
import { useSession } from '../../auth/SessionProvider.jsx';
import PolicyLibrary from './PolicyLibrary.jsx';

const ACRONYMS = { id: 'ID', sla: 'SLA', sca: 'SCA', otp: 'OTP', url: 'URL', uk: 'UK', eci: 'ECI' };
const label = name => { const w = String(name).split('_').map(x => ACRONYMS[x] || x); return (w[0] ? w[0][0].toUpperCase() + w[0].slice(1) : '') + (w.length > 1 ? ' ' + w.slice(1).join(' ') : ''); };
const tableName = t => label(t);
const LONG = /(text|body|description|content|rule|clause|wording|summary|template|notes?|rationale|guidance)/;

function show(v) {
    if (v === null || v === undefined || v === '') return '';
    if (typeof v === 'boolean') return v ? 'Yes' : 'No';
    if (Array.isArray(v)) return v.join(', ');
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
}
function forInput(col, v) {
    if (v === null || v === undefined) return '';
    if (col.kind === 'json') return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
    if (col.kind === 'list') return Array.isArray(v) ? v.join(', ') : String(v);
    if (col.kind === 'boolean') return v === true ? 'true' : v === false ? 'false' : '';
    if (col.kind === 'datetime') return String(v).replace(' ', 'T').slice(0, 16);
    return String(v);
}

function Field({ col, value, onChange, locked }) {
    const req = !col.nullable && !col.has_default && !col.auto;
    const hint = col.kind === 'list' ? 'Separate items with commas' : col.kind === 'json' ? 'JSON' : col.system ? 'Filled in automatically when left empty' : null;
    const common = { value, disabled: locked, onChange: e => onChange(e.target.value) };
    let input;
    if (col.kind === 'boolean') input = <select {...common}>{col.nullable && <option value="">Not set</option>}<option value="true">Yes</option><option value="false">No</option></select>;
    else if (col.kind === 'integer' || col.kind === 'number') input = <input type="number" step={col.kind === 'integer' ? 1 : 'any'} {...common} />;
    else if (col.kind === 'date') input = <input type="date" {...common} />;
    else if (col.kind === 'datetime') input = <input type="datetime-local" {...common} />;
    else if (col.kind === 'json') input = <textarea rows={5} className="mono" spellCheck={false} {...common} />;
    else if (col.kind === 'text' && (LONG.test(col.name) || String(value).length > 90)) input = <textarea rows={Math.min(10, Math.max(3, Math.ceil(String(value).length / 80)))} {...common} />;
    else input = <input type="text" maxLength={col.max_length || undefined} {...common} />;
    return <label className="field" style={col.kind === 'json' || input.type === 'textarea' ? { gridColumn: '1 / -1' } : undefined}><span>{label(col.name)}{req && <b style={{ color: 'var(--red)' }}> *</b>}{hint && <small className="muted" style={{ fontWeight: 400 }}> · {hint}</small>}</span>{input}</label>;
}

function PolicyModal({ table, columns, row, onClose, onSaved }) {
    const adding = !row;
    const cols = columns.filter(c => !c.auto && !(adding ? false : c.key && c.system));
    const [f, setF] = useState(() => Object.fromEntries(cols.map(c => [c.name, adding ? (c.kind === 'boolean' && !c.nullable && !c.has_default ? 'false' : '') : forInput(c, row.values[c.name])])));
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const save = async () => {
        setBusy(true); setErr('');
        try {
            let values = f;
            if (!adding) {                                   // send only what changed
                values = {};
                cols.forEach(c => { if (f[c.name] !== forInput(c, row.values[c.name])) values[c.name] = f[c.name]; });
            }
            const saved = adding ? await api(`/api/admin/policies/${table}`, { method: 'POST', body: { values } })
                : await api(`/api/admin/policies/${table}/update`, { method: 'POST', body: { key: row.key, values } });
            onSaved(saved, adding ? 'Policy added.' : 'Policy saved.');
        } catch (e) { setErr(e.message); } finally { setBusy(false); }
    };
    return (
        <>
            <div className="pf-scrim on" onClick={onClose}></div>
            <div className="pf-modal on" style={{ width: 'min(760px, 94vw)' }}>
                <div className="mh"><div className="eyebrow">{tableName(table)}</div><h3 style={{ margin: '4px 0 0' }}>{adding ? 'Add a policy' : 'Change this policy'}</h3></div>
                <div className="mb" style={{ maxHeight: '62vh', overflow: 'auto' }}>
                    <div className="grid g2" style={{ gap: 10 }}>{cols.map(c => <Field key={c.name} col={c} value={f[c.name]} locked={!adding && c.key} onChange={v => setF(x => ({ ...x, [c.name]: v }))} />)}</div>
                    <p className="muted xs" style={{ margin: '10px 0 0' }}>The digital experts read this table on their next run, so a change applies to cases run after you save.</p>
                    {err && <div className="lerr" style={{ marginTop: 10 }}>{err}</div>}
                </div>
                <div className="mf"><button className="pbtn" onClick={onClose}>Cancel</button><button className="pbtn pri" disabled={busy} onClick={save}><Ic name="check" size={14} />{busy ? 'Saving…' : adding ? 'Add policy' : 'Save changes'}</button></div>
            </div>
        </>
    );
}

function DeleteModal({ table, row, title, onClose, onDeleted }) {
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const go = async () => {
        setBusy(true); setErr('');
        try { await api(`/api/admin/policies/${table}/delete`, { method: 'POST', body: { key: row.key } }); onDeleted(); }
        catch (e) { setErr(e.message); setBusy(false); }
    };
    return (
        <>
            <div className="pf-scrim on" onClick={onClose}></div>
            <div className="pf-modal on">
                <div className="mh"><div className="eyebrow">{tableName(table)}</div><h3 style={{ margin: '4px 0 0' }}>Delete this policy?</h3></div>
                <div className="mb">
                    <p style={{ margin: 0 }}><b>{title}</b></p>
                    <p className="muted sm" style={{ margin: '8px 0 0' }}>The policy is removed from the database for good and cannot be brought back from here. The digital experts stop using it from their next run.</p>
                    {err && <div className="lerr" style={{ marginTop: 10 }}>{err}</div>}
                </div>
                <div className="mf"><button className="pbtn" onClick={onClose}>Keep it</button><button className="pbtn pri" style={{ background: 'var(--red)', borderColor: 'var(--red)' }} disabled={busy} onClick={go}>{busy ? 'Deleting…' : 'Delete policy'}</button></div>
            </div>
        </>
    );
}

function TablePolicies() {
    const [data, setData] = useState(null);
    const [table, setTable] = useState(null);
    const [q, setQ] = useState('');
    const [edit, setEdit] = useState(null);       // { row } or { add: true }
    const [del, setDel] = useState(null);
    const [msg, setMsg] = useState('');
    const [err, setErr] = useState('');
    const load = useCallback(t => {
        setErr('');
        return api(`/api/admin/policies${t ? `?table=${encodeURIComponent(t)}` : ''}`).then(x => { setData(x); setTable(x.table); }).catch(e => setErr(e.message));
    }, []);
    useEffect(() => { load(null); }, [load]);

    const columns = useMemo(() => data?.columns || [], [data]);
    // the columns worth a place in the list: what a person recognises a policy by (its code, then its title),
    // the region last, one long text column at the end; a column that is empty on every row is left out
    const listed = useMemo(() => {
        const all = data?.rows || [];
        const filled = c => all.length === 0 || all.some(r => show(r.values[c.name]) !== '');
        const usable = columns.filter(c => !c.system && c.kind !== 'json' && filled(c));
        const rank = c => (c.name === data?.region_column ? 9 : /(code|ref|number|key)$/.test(c.name) ? 0 : /(title|name)$/.test(c.name) ? 1 : 5);
        const short = usable.filter(c => !(c.kind === 'text' && LONG.test(c.name))).sort((x, y) => rank(x) - rank(y));
        const long = usable.filter(c => c.kind === 'text' && LONG.test(c.name));
        return [...short.slice(0, 5), ...long.slice(0, 1)];
    }, [columns, data]);
    const rows = useMemo(() => {
        const all = data?.rows || [];
        const needle = q.trim().toLowerCase();
        return needle ? all.filter(r => Object.values(r.values).some(v => show(v).toLowerCase().includes(needle))) : all;
    }, [data, q]);
    const titleOf = r => listed.slice(0, 2).map(c => show(r.values[c.name])).filter(Boolean).join(' · ') || 'This policy';

    return (
        <div className="pf-page">
            <div className="ph">
                <div><Crumb root="Admin console" rootTo="/admin/home" t="Bank policies" /><h1>Bank policies</h1>
                    <div className="sub">The rules and templates the digital experts check every case against. Add a policy, change one or delete one.</div></div>
                {data?.exists && <div className="acts"><button className="pbtn pri" onClick={() => setEdit({ add: true })}><Ic name="spark" size={14} />Add policy</button></div>}
            </div>
            {err && <div className="callout red" style={{ marginBottom: 14 }}>{err}</div>}
            {msg && <div className="callout green" style={{ marginBottom: 14 }}>{msg}</div>}
            {data && data.tables.length === 0 && <div className="callout amber">No policy table is configured. Set POLICY_TABLES in the backend settings.</div>}
            {data && data.tables.length > 0 && (
                <div className="card">
                    <div className="tabs">{data.tables.map(t => <button key={t} className={t === table ? 'on' : ''} onClick={() => { setQ(''); setMsg(''); load(t); }}>{tableName(t)}{t === table && data.exists && <span className="c">{data.count}</span>}</button>)}</div>
                    {!data.exists ? (
                        <div className="bd"><div className="callout amber"><b>The table “{table}” is not in this database.</b><div className="sm" style={{ marginTop: 4 }}>This screen edits the policy tables the digital experts read. If they are kept under another name, set POLICY_TABLES in the backend settings (backend/.env) to that name and restart.</div></div></div>
                    ) : (
                        <>
                            <div className="bd" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', paddingBottom: 0 }}>
                                <div className="search" style={{ flex: '1 1 260px', maxWidth: 420 }}><Ic name="search" size={15} sw={2} /><input placeholder="Search these policies…" value={q} onChange={e => setQ(e.target.value)} /></div>
                                <span className="muted sm">{rows.length === data.rows.length ? `${data.count} ${data.count === 1 ? 'policy' : 'policies'}` : `${rows.length} of ${data.rows.length} shown`}</span>
                                {data.restricted && <Dchip t={`Your region only · ${(data.region_values || []).join(', ')}`} c="blue" />}
                                {data.truncated && <Dchip t="First 2,000 shown" c="amber" />}
                            </div>
                            <div className="bd" style={{ overflowX: 'auto' }}>
                                {rows.length === 0 ? <div className="muted sm" style={{ padding: '18px 4px' }}>{data.rows.length ? 'No policy matches the search.' : 'No policies yet. Add the first one.'}</div> : (
                                    <table className="tbl" style={{ minWidth: 640 }}>
                                        <thead><tr>{listed.map(c => <th key={c.name}>{label(c.name)}</th>)}<th style={{ width: 150 }}></th></tr></thead>
                                        <tbody>{rows.map((r, i) => (
                                            <tr key={JSON.stringify(r.key) + i}>
                                                {listed.map((c, n) => { const v = show(r.values[c.name]); return <td key={c.name} style={n === 0 ? { fontWeight: 600, whiteSpace: 'nowrap' } : { maxWidth: 420 }} title={v.length > 110 ? v : undefined}>{v.length > 110 ? `${v.slice(0, 110)}…` : v || <span className="muted">–</span>}</td>; })}
                                                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                                                    <button className="pbtn sm" onClick={() => setEdit({ row: r })}>Change</button>{' '}
                                                    <button className="pbtn sm ghost" style={{ color: 'var(--red)' }} onClick={() => setDel(r)}>Delete</button>
                                                </td>
                                            </tr>
                                        ))}</tbody>
                                    </table>
                                )}
                            </div>
                        </>
                    )}
                </div>
            )}
            {edit && <PolicyModal table={table} columns={columns} row={edit.row} onClose={() => setEdit(null)} onSaved={(_, m) => { setEdit(null); setMsg(m); load(table); }} />}
            {del && <DeleteModal table={table} row={del} title={titleOf(del)} onClose={() => setDel(null)} onDeleted={() => { setDel(null); setMsg('Policy deleted.'); load(table); }} />}
        </div>
    );
}

/* The platform administrator manages the policy documents of every region (upload, edit, approve);
   a bank's client administrator keeps the row editor above, limited to their own region. */
export default function PoliciesPage() {
    const s = useSession();
    return s.platformAdmin && !s.membership ? <PolicyLibrary /> : <TablePolicies />;
}
