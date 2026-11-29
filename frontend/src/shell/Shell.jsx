/* The product shell, as in the UI mock: global bar (brand, search, bell, theme,
   account), sidebar (back link, module switcher, tenant, nav) and the view. */
import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import Ic from './icons.jsx';
import BackToTop from '../components/BackToTop.jsx';
import Assistant from '../components/Assistant.jsx';
import { MODULES, ROLE_TITLE, destinations, moduleOf, navFor } from './modules.js';
import { useSession, suiteUser } from '../auth/SessionProvider.jsx';
import { api } from '../auth/api.js';

const THEME_KEY = 'pf-fincrime-theme';
export const LOGO = '/img/purple-fabric-wordmark.png';

export default function Shell({ children }) {
    const s = useSession();
    const loc = useLocation();
    const nav = useNavigate();
    const mod = moduleOf(loc.pathname);
    const M = MODULES[mod];
    const dests = destinations(s);
    const [menu, setMenu] = useState(null); // 'mod' | 'user' | null
    // Light theme only: the suite screens and the feature tabs carry no dark palette, so the toggle was removed (25 Nov).
    const dark = false;
    useEffect(() => { try { localStorage.removeItem(THEME_KEY); } catch { /* ignore */ } }, []);
    const u = suiteUser(s);

    // A platform administrator has no bank of their own. In the admin console the bank-scoped screens (users, modules,
    // email…) need one, so a picker is shown and the first active bank is chosen when none is.
    const pickBank = s.platformAdmin && s.memberships.length === 0 && mod === 'admin';
    const [banks, setBanks] = useState([]);
    useEffect(() => {
        if (!pickBank) return;
        api('/api/platform/clients').then(rows => {
            const active = (rows || []).filter(b => b.is_active);
            setBanks(active);
            if (active.length && !active.some(b => b.id === s.clientId)) s.chooseClient(active[0].id);
        }).catch(() => setBanks([]));
    }, [pickBank]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => { if (!menu) return undefined; const c = () => setMenu(null); document.addEventListener('click', c); return () => document.removeEventListener('click', c); }, [menu]);

    const tenant = s.membership ? s.membership.client.name : s.platformAdmin ? (s.clientId ? (s.permissions ? 'Browsing a bank (read-only)' : 'Platform') : 'Intellect · platform') : '—';
    const roleLine = s.membership ? ROLE_TITLE[s.membership.role] : s.platformAdmin ? ROLE_TITLE.platform_admin : 'Access pending';
    const items = navFor(mod, s);
    const shown = items.filter((n, i) => !n.g || (items[i + 1] && !items[i + 1].g));

    return (
        <div className={`pf${dark ? ' dark' : ''}`}>
            <div className="app">
                <header className="gbar">
                    <Link className="gbrand" to={s.landing} title="PF FinCrime"><img src={LOGO} alt="Purple Fabric" /><span className="prod">PF FinCrime</span></Link>
                    <div className="sp"></div>
                    <div className="search hide-sm"><Ic name="search" size={15} sw={2} /><input placeholder={mod === 'fraud' ? 'Search cases, customers, accounts…' : mod === 'admin' ? 'Search users, roles…' : 'Search across your modules: customers, cases…'} /><span className="kbd">/</span></div>
                    {pickBank && banks.length > 0 && (
                        <label className="regsel hide-sm" title="Bank the bank-scoped admin screens show (users, modules, email)">
                            <Ic name="globe" size={14} />
                            <select value={s.clientId} onChange={e => s.chooseClient(e.target.value)} aria-label="Bank">
                                {banks.map(b => <option key={b.id} value={b.id}>{b.name} · {b.country_code}</option>)}
                            </select>
                        </label>
                    )}
                    {s.memberships.length > 1 && (
                        <select className="regsel" value={s.clientId} onChange={e => s.chooseClient(e.target.value)} title="Bank you are acting for">
                            {s.memberships.map(m => <option key={m.client.id} value={m.client.id}>{m.client.name}</option>)}
                        </select>
                    )}
                    <button className="iconbtn hide-sm" title="Notifications" onClick={() => setMenu(menu === 'bell' ? null : 'bell')}><Ic name="bell" /></button>
                    <div className="uwrap">
                        <button className="uchip" aria-haspopup="true" aria-expanded={menu === 'user'} onClick={e => { e.stopPropagation(); setMenu(menu === 'user' ? null : 'user'); }}>
                            <span className="av">{u?.initials || '—'}</span>
                            <span className="ut hide-sm"><b>{u?.name || '—'}</b><small>{roleLine}</small></span>
                            <Ic name="chev" size={13} sw={2} className="hide-sm" />
                        </button>
                        <div className={`umenu${menu === 'user' ? ' on' : ''}`} role="menu" onClick={e => e.stopPropagation()}>
                            <div className="uhead"><span className="av">{u?.initials}</span><div style={{ minWidth: 0 }}><b>{u?.name}</b><small>{s.user?.email}</small></div></div>
                            <div className="usec"><div className="eyebrow">Organisation</div><div className="sm b">{tenant}</div><div className="xs muted">{s.membership ? `${s.membership.client.country_code} · ${s.membership.client.currency}` : 'Platform operator'}</div></div>
                            <div className="usec"><div className="eyebrow">Your access</div>
                                {s.membership ? (
                                    <>
                                        <div className="row sm" style={{ justifyContent: 'space-between', marginTop: 4 }}><span>{s.membership.client.name}</span><span className="muted xs">{ROLE_TITLE[s.membership.role]}</span></div>
                                        <div className="row sm" style={{ justifyContent: 'space-between', marginTop: 4 }}><span>Suites</span><span className="muted xs">{s.membership.suites.join(', ')}</span></div>
                                        <div className="row sm" style={{ justifyContent: 'space-between', marginTop: 4 }}><span>Case runs</span><span className="muted xs">{s.membership.case_run_limit == null ? 'unlimited' : `${s.membership.case_runs_used} of ${s.membership.case_run_limit} used`}</span></div>
                                    </>
                                ) : <div className="sm muted">Platform administrator · every bank, read-only</div>}
                            </div>
                            {dests.includes('admin') && <Link to="/admin/users" className="uitem"><Ic name="admin" size={14} />Manage users & access</Link>}
                            <Link to="/password" className="uitem"><Ic name="key" size={14} />Change password</Link>
                            <button className="uitem" onClick={async () => { await s.signOut(); nav('/login'); }}><Ic name="home" size={14} />Sign out</button>
                        </div>
                    </div>
                </header>
                {menu === 'bell' && (
                <>
                    <div className="pf-scrim on" onClick={() => setMenu(null)}></div>
                    <div className="pf-modal on" onClick={e => e.stopPropagation()}>
                        <div className="mh"><div className="eyebrow">Planned</div><h3 style={{ margin: '4px 0 0' }}>Notifications</h3></div>
                        <div className="mb">
                            <p className="t2" style={{ margin: 0 }}>Not built yet. When it lands, this bell shows what is waiting on you: a case escalated to you, a gate above a colleague&apos;s limit, a filing due within 48 hours, and an access request if you are an administrator. Each item opens the case or the page.</p>
                            <div className="callout brand" style={{ marginTop: 12 }}>Source: the same <code>cases</code>, <code>decisions</code> and <code>obligations</code> rows the command centre reads, filtered to the signed-in person.</div>
                        </div>
                        <div className="mf"><button className="pbtn pri" onClick={() => setMenu(null)}>Close</button></div>
                    </div>
                </>
            )}
            <div className="pf-shell">
                    <aside className="side">
                        {dests.includes('platform') && mod !== 'platform' && <Link className="backlink" to="/home"><Ic name="back" size={14} sw={2} />Command centre</Link>}
                        <div className="modwrap">
                            <button className={`modhead${dests.length > 1 ? '' : ' static'}`} aria-haspopup="true" aria-expanded={menu === 'mod'} onClick={e => { e.stopPropagation(); if (dests.length > 1) setMenu(menu === 'mod' ? null : 'mod'); }}>
                                <div className="mi"><Ic name={M.icon} /></div>
                                <div style={{ minWidth: 0, flex: 1, textAlign: 'left' }}><div className="n1">{mod === 'platform' ? 'PF FinCrime' : M.name}</div><div className="n2">{M.sub}</div></div>
                                {dests.length > 1 && <Ic name="chev" size={14} sw={2} className="chev" />}
                            </button>
                            <div className={`modmenu${menu === 'mod' ? ' on' : ''}`} role="menu">
                                <div className="mmh">Switch to</div>
                                {dests.map(k => {
                                    const m = MODULES[k];
                                    return (
                                        <Link key={k} role="menuitem" to={m.home} className={mod === k ? 'on' : ''}>
                                            <span className="mi"><Ic name={m.icon} size={15} /></span>
                                            <span style={{ flex: 1, minWidth: 0 }}><b>{k === 'platform' ? 'Command centre' : m.name}</b><small>{k === 'platform' ? 'All your modules · oversight' : m.sub}</small></span>
                                            {mod === k && <Ic name="check" size={14} sw={2.4} />}
                                        </Link>
                                    );
                                })}
                            </div>
                        </div>
                        <div className="tenant"><span>Tenant</span><b>{tenant}</b></div>
                        <nav className="nav">
                            {shown.map((n, i) => {
                                if (n.g) return <div key={'g' + i} className="grp">{n.g}</div>;
                                const body = <><Ic name={n.i} /><span>{n.t}{n.sub && <div className="mono" style={{ fontSize: 10, color: 'var(--side-muted)' }}>{n.sub}</div>}</span>{n.c ? <span className={`cnt${n.hot ? ' hot' : ''}`}>{n.c}</span> : n.x ? <Ic name="arrow" size={12} style={{ marginLeft: 'auto', opacity: .6 }} /> : null}</>;
                                if (n.locked) return <span key={n.to} className="nav-locked" title="In the product design, not built yet"><Ic name={n.i} /><span>{n.t}</span><Ic name="lock" size={13} /></span>;
                                if (n.href) return <a key={n.href} href={n.href} className="xmod">{body}</a>;
                                return <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'on' : '') + (n.x ? ' xmod' : '')} end={n.to === '/fraud/case' ? false : true}>{body}</NavLink>;
                            })}
                        </nav>
                        <div className="me"><span className="av">{u?.initials}</span><div><div className="n">{u?.name}</div><div className="r">{roleLine}</div></div></div>
                    </aside>
                    <section className="pf-main">
                        <main className="pf-view" key={pickBank ? s.clientId || 'none' : 'view'}>{children}</main>
                        <BackToTop />
                    </section>
                </div>
            </div>
            <Assistant />
        </div>
    );
}

/* Small building blocks shared by the platform pages (same classes as the mock). */
export const chip = (t, c = '') => <span className={`chip ${c}`}>{t}</span>;
export function Dchip({ t, c = '' }) { return <span className={`chip ${c}`}><span className="d"></span>{t}</span>; }
export function Kpi({ l, v, d, cls = '' }) { return <div className="card kpi"><div className="l">{l}</div><div className="v num">{v}</div><div className={`d ${cls === 'up' ? 'up' : cls === 'down' ? 'down' : 'muted'}`}>{d}</div></div>; }
export function Crumb({ root, rootTo, t }) { return <div className="crumb"><Link to={rootTo}>{root}</Link>/<span>{t}</span></div>; }
