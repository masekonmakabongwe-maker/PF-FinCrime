/* Right-hand slide-over shared by the forensic timeline and the money trail.
   Renders over a scrim; closes on the scrim, the close button or Escape.
   The caller provides the head (chips + title), the body and an optional
   footer. Keeps scrolling inside the drawer body. */
import { useEffect } from 'react';
import '../../styles/drawer.css';

export default function SideDrawer({ open, onClose, label, chips, title, subtitle, footer, wide, children }) {
    useEffect(() => {
        if (!open) return undefined;
        const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, onClose]);

    if (!open) return null;
    return (
        <>
            <div className="sd-scrim" onClick={onClose} />
            <aside className={`sd${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={label || 'Details'}>
                <div className="sd-head">
                    <div className="sd-head-main">
                        {chips && <div className="sd-chips">{chips}</div>}
                        {title && <div className="sd-title">{title}</div>}
                        {subtitle && <div className="sd-sub">{subtitle}</div>}
                    </div>
                    <button className="sd-close" title="Close (Esc)" aria-label="Close" onClick={onClose}>✕</button>
                </div>
                <div className="sd-body">{children}</div>
                {footer && <div className="sd-foot">{footer}</div>}
            </aside>
        </>
    );
}

/* Two-column facts table: rows = [{ l, v, mono }] */
export function FactsTable({ rows }) {
    return (
        <table className="sd-facts">
            <tbody>
                {rows.filter(Boolean).map((r, i) => (
                    <tr key={i}><th>{r.l}</th><td className={r.mono ? 'mono' : ''}>{r.v === null || r.v === undefined || r.v === '' ? <span className="sd-null">—</span> : r.v}</td></tr>
                ))}
            </tbody>
        </table>
    );
}

export function DrawerSection({ children }) {
    return <div className="sd-section">{children}</div>;
}

export function DrawerTabs({ tabs, active, onChange }) {
    return (
        <div className="sd-tabs" role="tablist">
            {tabs.map(t => (
                <button key={t.id} role="tab" aria-selected={active === t.id} className={`sd-tab${active === t.id ? ' on' : ''}`} onClick={() => onChange(t.id)}>
                    {t.label}{t.count !== undefined && t.count !== null ? <span className="sd-tab-n">{t.count}</span> : null}
                </button>
            ))}
        </div>
    );
}
