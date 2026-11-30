import { useEffect, useState } from 'react';
import { BrandMark } from './Brand.jsx';
import { ROLES } from '../data/constants.js';

export default function TopBar({ user, onSwitchRole, onSignOut }) {
    const [menuOpen, setMenuOpen] = useState(false);

    // Any click outside the chip closes the menu.
    useEffect(() => {
        if (!menuOpen) return undefined;
        const close = () => setMenuOpen(false);
        document.addEventListener('click', close);
        return () => document.removeEventListener('click', close);
    }, [menuOpen]);

    return (
        <header className="topbar">
            <BrandMark />
            <div className="divider-v"></div>
            <div className="product-name">Card Fraud Dispute Management</div>
            <div className="topbar-spacer"></div>
            <div className="env-tag"><span className="liveping"></span>Powered by Purple Fabric </div>
            <div className="user-chip" id="userChip" onClick={e => { e.stopPropagation(); setMenuOpen(o => !o); }}>
                <div className="avatar" id="topAvatar">{user ? user.initials : '—'}</div>
                <div className="user-meta" id="topUserMeta">{user ? <><b>{user.name}</b> · {user.title}</> : '—'}</div>
                <div className={`user-menu${menuOpen ? ' open' : ''}`} id="userMenu">
                    <div className="um-label">Switch role</div>
                    <div id="userMenuList">
                        {ROLES.map(r => (
                            <div
                                key={r.id}
                                className={`um-item ${user && r.id === user.id ? 'current' : ''}`}
                                onClick={e => { e.stopPropagation(); onSwitchRole(r); setMenuOpen(false); }}
                            >
                                <div className="avatar">{r.initials}</div>
                                <div>{r.name}<div style={{ fontSize: '10.3px', color: 'var(--text-3)', fontWeight: 400 }}>{r.title}</div></div>
                            </div>
                        ))}
                    </div>
                    <div className="um-sep"></div>
                    <div className="um-item um-signout" id="signOutItem" onClick={e => { e.stopPropagation(); setMenuOpen(false); onSignOut(); }}>Sign out</div>
                </div>
            </div>
        </header>
    );
}
