/* PF FinCrime product: router.
   Sign-in is owned by the backend (cookie session). One shell (product-site design) for everything: command centre, the suites, the admin
   console. The Card Fraud suite renders inside the shell with its own components and
   store untouched; the CDD workbench stays its own app under /cdd/. */
import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SessionProvider, suiteUser, useSession } from './auth/SessionProvider.jsx';
import { RequireAuth, RequireMembership, RequirePlatform, RequireRole, RequireSuite } from './auth/guards.jsx';
import Shell from './shell/Shell.jsx';
import LoginPage from './pages/LoginPage.jsx';
import PendingPage from './pages/PendingPage.jsx';
import PasswordPage from './pages/PasswordPage.jsx';
import WelcomePage from './pages/WelcomePage.jsx';
import FraudSuite from './suites/fraud/FraudSuite.jsx';

// Sign-in and the Card Fraud suite load with the app. The admin console and the reference pages are
// fetched the first time they are opened, so a case handler never downloads them.
const CommandCentre = lazy(() => import('./pages/CommandCentre.jsx'));
const AgentRegistry = lazy(() => import('./pages/AgentRegistry.jsx'));
const Governance = lazy(() => import('./pages/Governance.jsx'));
const CddHome = lazy(() => import('./pages/CddHome.jsx'));
const AdminHome = lazy(() => import('./pages/admin/AdminHome.jsx'));
const UsersPage = lazy(() => import('./pages/admin/UsersPage.jsx'));
const RolesPage = lazy(() => import('./pages/admin/RolesPage.jsx'));
const ModulesPage = lazy(() => import('./pages/admin/ModulesPage.jsx'));
const SsoPage = lazy(() => import('./pages/admin/SsoPage.jsx'));
const EmailPage = lazy(() => import('./pages/admin/EmailPage.jsx'));
const PoliciesPage = lazy(() => import('./pages/admin/PoliciesPage.jsx'));
const AgentSettingsPage = lazy(() => import('./pages/admin/AgentSettingsPage.jsx'));
const PlatformPage = lazy(() => import('./pages/admin/PlatformPage.jsx'));

function Fraud() { const s = useSession(); return <FraudSuite user={suiteUser(s)} />; }
function Landing() { const s = useSession(); if (!s.booted) return null; return <Navigate to={s.me ? s.landing : '/login'} replace />; }
const page = el => <Suspense fallback={null}>{el}</Suspense>;   // the shell stays on screen while a page's code arrives
const inShell = el => <RequireMembership><Shell>{page(el)}</Shell></RequireMembership>;
const admin = el => <RequireRole min="client_admin" orPlatform><Shell>{page(el)}</Shell></RequireRole>;

export default function App() {
    return (
        <BrowserRouter>
            <SessionProvider>
                <Routes>
                    <Route path="/" element={<Landing />} />
                    <Route path="/login" element={<LoginPage />} />
            <Route path="/welcome" element={<WelcomePage />} />
                    <Route path="/pending" element={<RequireAuth><PendingPage /></RequireAuth>} />
                    <Route path="/password" element={<RequireAuth><PasswordPage /></RequireAuth>} />
                    <Route path="/home" element={admin(<CommandCentre />)} />
                    <Route path="/agents" element={inShell(<AgentRegistry />)} />
                    <Route path="/gov" element={inShell(<Governance />)} />
                    <Route path="/fraud" element={<Navigate to="/fraud/home" replace />} />
                    <Route path="/fraud/:page" element={<RequireSuite suite="fraud"><Shell><Fraud /></Shell></RequireSuite>} />
                    <Route path="/cdd/home" element={<RequireSuite suite="cdd"><Shell>{page(<CddHome />)}</Shell></RequireSuite>} />
                    <Route path="/admin" element={<Navigate to="/admin/home" replace />} />
                    <Route path="/admin/home" element={admin(<AdminHome />)} />
                    <Route path="/admin/users" element={admin(<UsersPage />)} />
                    <Route path="/admin/roles" element={admin(<RolesPage />)} />
                    <Route path="/admin/modules" element={admin(<ModulesPage />)} />
                    <Route path="/admin/sso" element={admin(<SsoPage />)} />
                    <Route path="/admin/email" element={admin(<EmailPage />)} />
                    <Route path="/admin/policies" element={admin(<PoliciesPage />)} />
                    <Route path="/admin/agent-settings" element={admin(<AgentSettingsPage />)} />
                    <Route path="/admin/platform" element={<RequirePlatform><Shell>{page(<PlatformPage />)}</Shell></RequirePlatform>} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
            </SessionProvider>
        </BrowserRouter>
    );
}
