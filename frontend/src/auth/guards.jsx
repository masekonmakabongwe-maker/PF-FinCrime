/* Route guards. Each one renders its children or sends the user where they belong. */
import { Navigate, useLocation } from 'react-router-dom';
import { useSession } from './SessionProvider.jsx';
import Shell from '../shell/Shell.jsx';
import PendingPage from '../pages/PendingPage.jsx';
import Ic from '../shell/icons.jsx';

const ROLE_RANK = { case_handler: 1, senior_case_handler: 2, client_admin: 3 };

function Splash({ text }) {
    return <div className="pf" style={{ display: 'grid', placeItems: 'center' }}><div className="row" style={{ gap: 10, color: 'var(--muted)' }}><span className="spin"></span>{text}</div></div>;
}

/** Signed in (any state). */
export function RequireAuth({ children }) {
    const s = useSession();
    const loc = useLocation();
    if (!s.booted) return <Splash text="Loading session…" />;
    if (!s.signedIn) return <Navigate to="/login" replace state={{ from: loc.pathname, error: s.error || undefined }} />;
    if (!s.me) return s.error ? <Navigate to="/login" replace state={{ error: s.error }} /> : <Splash text="Loading your access…" />;
    if (s.mustChangePassword && loc.pathname !== '/password') return <Navigate to="/password" replace />;
    return children;
}

/** Signed in with an active membership (or platform admin). */
export function RequireMembership({ children }) {
    return <RequireAuth><MembershipGate>{children}</MembershipGate></RequireAuth>;
}
function MembershipGate({ children }) {
    const s = useSession();
    if (!s.memberships.length && !s.platformAdmin) return <Navigate to="/pending" replace />;
    return children;
}

/** A suite on the active membership (platform admin: on the bank they browse). */
export function RequireSuite({ suite, children }) {
    return <RequireMembership><SuiteGate suite={suite}>{children}</SuiteGate></RequireMembership>;
}
function SuiteGate({ suite, children }) {
    const s = useSession();
    const suites = s.membership?.suites || s.permissions?.suites || [];
    if (!s.membership && s.platformAdmin && !s.clientId) return <Navigate to="/admin/platform" replace />;
    if (!suites.includes(suite)) return <NoAccess what={suite === 'cdd' ? 'the Customer Due Diligence suite' : 'the Card Fraud Management suite'} />;
    return children;
}

/** Role at least `min` on the active membership; `orPlatform` also admits platform admins. */
export function RequireRole({ min, orPlatform, children }) {
    return <RequireMembership><RoleGate min={min} orPlatform={orPlatform}>{children}</RoleGate></RequireMembership>;
}
function RoleGate({ min, orPlatform, children }) {
    const s = useSession();
    if (orPlatform && s.platformAdmin) return children;
    const rank = ROLE_RANK[s.membership?.role] || 0;
    if (rank < (ROLE_RANK[min] || 0)) return <NoAccess what={`this page (${min.replace(/_/g, ' ')} or above)`} />;
    return children;
}

export function RequirePlatform({ children }) {
    return <RequireAuth><PlatformGate>{children}</PlatformGate></RequireAuth>;
}
function PlatformGate({ children }) {
    const s = useSession();
    if (!s.platformAdmin) return <NoAccess what="the platform console" />;
    return children;
}

/** "No access" inside the shell when the user has a home, as a full page otherwise. */
export function NoAccess({ what }) {
    const s = useSession();
    if (!s.memberships.length && !s.platformAdmin) return <PendingPage what={what} />;
    return (
        <Shell>
            <div className="pf-page"><div className="card noacc"><div className="bd">
                <div className="naico"><Ic name="lock" size={26} /></div>
                <h1>You don&apos;t have access to {what}</h1>
                <p className="muted">{s.membership ? `Your role at ${s.membership.client.name} (${s.membership.role.replace(/_/g, ' ')}) does not include it.` : 'Your account does not include it.'} Access is managed by your bank&apos;s administrator.</p>
                <div className="row" style={{ justifyContent: 'center', marginTop: 14 }}><a className="pbtn pri" href={s.landing}>Go to my home <Ic name="arrow" size={12} /></a></div>
                <div className="xs muted" style={{ marginTop: 16 }}>Signed in as {s.user?.display_name} · {s.user?.email}</div>
            </div></div></div>
        </Shell>
    );
}
