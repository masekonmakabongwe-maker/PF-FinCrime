/* Which modules the signed-in user can open, and each module's sidebar.
   Mirrors the UI mock (product-site): Command centre, Card Fraud Management,
   Customer Due Diligence, Admin console. Everything comes from the session:
   suites on the membership, the role, the platform flag. */

export const MODULES = {
    platform: { key: 'platform', name: 'PF FinCrime', sub: 'Command centre · oversight', icon: 'platform', home: '/home' },
    fraud: { key: 'fraud', name: 'Card Fraud Management', sub: 'Suite · card fraud cases', icon: 'fraud', home: '/fraud/home' },
    cdd: { key: 'cdd', name: 'Customer Due Diligence', sub: 'Suite · KYC refresh, EDD, SAR', icon: 'cdd', home: '/cdd/home' },
    admin: { key: 'admin', name: 'Admin console', sub: 'Users · access · bank settings', icon: 'admin', home: '/admin/home' },
};

/** Modules this session may switch to, in sidebar order. */
export function destinations(s) {
    const out = [];
    const role = s.membership?.role;
    if (s.platformAdmin || role === 'client_admin') out.push('platform');
    const suites = s.membership?.suites || (s.platformAdmin && s.clientId ? s.permissions?.suites || [] : []);
    if (suites.includes('fraud')) out.push('fraud');
    if (suites.includes('cdd')) out.push('cdd');
    if (s.platformAdmin || role === 'client_admin') out.push('admin');
    return out;
}

/** Where this session lands after sign-in (mock: oversight → command centre, single-suite → their suite). */
export function landingFor(s) {
    if (!s.me) return '/login';
    if (!s.memberships.length) return s.platformAdmin ? '/admin/home' : '/pending';
    const d = destinations(s);
    if (d.includes('platform')) return '/home';
    if (d.includes('fraud')) return '/fraud/home';
    if (d.includes('cdd')) return '/cdd/home';
    return '/admin/home';
}

/** Module of a path. */
export function moduleOf(pathname) {
    if (pathname.startsWith('/fraud')) return 'fraud';
    if (pathname.startsWith('/cdd')) return 'cdd';
    if (pathname.startsWith('/admin')) return 'admin';
    return 'platform';
}

/** Sidebar items per module. `locked` items exist in the product design but have no code yet. */
export function navFor(mod, s) {
    const role = s.membership?.role;
    const isAdmin = s.platformAdmin || role === 'client_admin';
    if (mod === 'platform') return [
        { g: 'Overview' },
        { to: '/home', t: 'Command centre', i: 'home' },
        { g: 'Modules' },
        ...(s.membership?.suites?.includes('fraud') || (s.platformAdmin && s.clientId) ? [{ to: '/fraud/home', t: 'Card Fraud Management', i: 'fraud', sub: 'Suite', x: true }] : []),
        ...(s.membership?.suites?.includes('cdd') || (s.platformAdmin && s.clientId) ? [{ to: '/cdd/home', t: 'Customer Due Diligence', i: 'cdd', sub: 'Suite', x: true }] : []),
        { g: 'Shared services' },
        { to: '/agents', t: 'Agent registry', i: 'agents', c: 26 },
        { to: '/gov', t: 'Governance & audit', i: 'gov' },
    ];
    if (mod === 'fraud') return [
        { g: 'Work' },
        { to: '/fraud/home', t: 'My day', i: 'home' },
        { to: '/fraud/cases', t: 'Case queue', i: 'queue' },
        { to: '/fraud/case', t: 'Active case', i: 'case' },
        { to: '/fraud/live', t: 'Live', i: 'live' },
        { to: '/fraud/recovery', t: 'Recovery desk', i: 'rec', locked: true },
        { to: '/fraud/obligations', t: 'Obligations', i: 'clock' },
        { g: 'Insight' },
        { to: '/fraud/intel', t: 'Intelligence', i: 'intel' },
        { to: '/fraud/perf', t: 'Performance', i: 'perf', locked: true },
        { g: 'Control' },
        { to: '/fraud/settings', t: 'Settings', i: 'gear' },
        ...(isAdmin ? [{ to: '/fraud/policy', t: 'Autonomy & policy', i: 'policy', locked: true }] : []),
    ];
    if (mod === 'cdd') return [
        { g: 'Work' },
        { to: '/cdd/home', t: 'Dashboard', i: 'platform' },
        { href: '/cdd-app/', t: 'Open CDD workbench', i: 'cdd', sub: 'full app', x: true },
    ];
    if (mod === 'admin') return [
        { g: 'Access' },
        { to: '/admin/home', t: 'Overview', i: 'home' },
        { to: '/admin/users', t: 'Users & access', i: 'users' },
        { to: '/admin/roles', t: 'Roles & permissions', i: 'roles' },
        { g: 'Organisation' },
        { to: '/admin/modules', t: 'Modules & bank settings', i: 'mods' },
        { to: '/admin/policies', t: 'Bank policies', i: 'policy' },
        { to: '/admin/sso', t: 'Single sign-on', i: 'key' },
        { to: '/admin/email', t: 'Email', i: 'log' },
        ...(s.platformAdmin ? [{ to: '/admin/platform', t: 'Banks & regions', i: 'globe' }] : []),
        { g: 'Agents' },
        { to: '/admin/agent-settings', t: 'Agent settings', i: 'gear' },
        { g: 'Assurance' },
        { to: '/gov', t: 'Governance & audit', i: 'gov' },
    ];
    return [];
}

export const ROLE_TITLE = { case_handler: 'Case handler', senior_case_handler: 'Senior case handler', client_admin: 'Client administrator', platform_admin: 'Platform administrator' };
