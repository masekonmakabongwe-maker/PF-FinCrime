/* "Linked to N cases" in the case header (F4). Reads GET /api/cases/{ref}/links;
   the popover names the shared parties and opens the Intelligence page on one. */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../auth/api.js';
import { fmtMoney } from '../../lib/fmt.js';
import { getCached, setCached } from '../../lib/caseCache.js';
import '../../styles/intel.css';

const cache = new Map();

export default function LinkedFlag({ caseRef }) {
    const [links, setLinks] = useState(cache.get(caseRef) || null);
    const [open, setOpen] = useState(false);
    const box = useRef(null);
    const nav = useNavigate();
    useEffect(() => {
        let alive = true;
        setOpen(false);
        const pre = getCached(caseRef, 'links');
        if (pre) { cache.set(caseRef, pre); setLinks(pre); return undefined; }
        if (cache.has(caseRef)) { setLinks(cache.get(caseRef)); return undefined; }
        setLinks(null);
        api(`/api/cases/${encodeURIComponent(caseRef)}/links`).then(d => { cache.set(caseRef, d); setCached(caseRef, 'links', d); if (alive) setLinks(d); }).catch(() => { if (alive) setLinks({ count: 0, parties: [] }); });
        return () => { alive = false; };
    }, [caseRef]);
    useEffect(() => {
        if (!open) return undefined;
        const onDoc = e => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
        document.addEventListener('mousedown', onDoc);
        return () => document.removeEventListener('mousedown', onDoc);
    }, [open]);
    if (!links || !links.count) return null;
    const plural = n => (n === 1 ? '' : 's');
    return (
        <span className="it-flag" ref={box}>
            <button type="button" onClick={() => setOpen(o => !o)} title="This case shares a party with other cases of the bank">⚑ Linked to {links.count} case{plural(links.count)}</button>
            {open && (
                <div className="pop">
                    <div style={{ fontWeight: 700, marginBottom: 4 }}>Shared with other cases</div>
                    {links.parties.map(p => (
                        <div key={p.party_type + p.party_key} className="p">
                            <span className={`it-type ${p.party_type}`}>{p.label}</span> <b>{p.display}</b> · {p.cases.length} other case{plural(p.cases.length)}
                            <small>{p.cases.slice(0, 4).map(c => `${c.reference} (${c.customer_name || '—'}, ${fmtMoney(c.disputed_total, c.currency)})`).join(' · ')}{p.cases.length > 4 ? ` · +${p.cases.length - 4} more` : ''}</small>
                            <button className="it-link" style={{ marginTop: 4 }} onClick={() => { setOpen(false); nav(`/fraud/intel?party=${encodeURIComponent(p.party_type + ':' + p.party_key)}`); }}>Open network view →</button>
                        </div>))}
                </div>
            )}
        </span>
    );
}
