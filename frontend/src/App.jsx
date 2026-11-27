/* PF FinCrime product: router.
   Sign-in is owned by the backend (cookie session). One shell (product-site design) for everything: command centre, the suites, the admin
   console. The Card Fraud suite renders inside the shell with its own components and
   store untouched; the CDD workbench stays its own app under /cdd/. */
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SessionProvider, suiteUser, useSession } from './auth/SessionProvider.jsx';
import { RequireAuth, RequireMembership, RequirePlatform, RequireRole, RequireSuite } from './auth/guards.jsx';
import Shell from './shell/Shell.jsx';
import LoginPage from './pages/LoginPage.jsx';
import PendingPage from './pages/PendingPage.jsx';
import PasswordPage from './pages/PasswordPage.jsx';
import CommandCentre from './pages/CommandCentre.jsx';
import AgentRegistry from './pages/AgentRegistry.jsx';
import Governance from './pages/Governance.jsx';
import CddHome from './pages/CddHome.jsx';
import AdminHome from './pages/admin/AdminHome.jsx';
import UsersPage from './pages/admin/UsersPage.jsx';
import RolesPage from './pages/admin/RolesPage.jsx';
import ModulesPage from './pages/admin/ModulesPage.jsx';
import SsoPage from './pages/admin/SsoPage.jsx';
import EmailPage from './pages/admin/EmailPage.jsx';
import PoliciesPage from './pages/admin/PoliciesPage.jsx';
import AgentSettingsPage from './pages/admin/AgentSettingsPage.jsx';
import PlatformPage from './pages/admin/PlatformPage.jsx';
import FraudSuite from './suites/fraud/FraudSuite.jsx';

function Fraud() { const s = useSession(); return <FraudSuite user={suiteUser(s)} />; }
function Landing() { const s = useSession(); if (!s.booted) return null; return <Navigate to={s.me ? s.landing : '/login'} replace />; }
const inShell = el => <RequireMembership><Shell>{el}</Shell></RequireMembership>;
const admin = el => <RequireRole min="client_admin" orPlatform><Shell>{el}</Shell></RequireRole>;

export default function App() {
    return (
        <BrowserRouter>
            <SessionProvider>
                <Routes>
                    <Route path="/" element={<Landing />} />
                    <Route path="/login" element={<LoginPage />} />
                    <Route path="/pending" element={<RequireAuth><PendingPage /></RequireAuth>} />
                    <Route path="/password" element={<RequireAuth><PasswordPage /></RequireAuth>} />
                    <Route path="/home" element={admin(<CommandCentre />)} />
                    <Route path="/agents" element={inShell(<AgentRegistry />)} />
                    <Route path="/gov" element={inShell(<Governance />)} />
                    <Route path="/fraud" element={<Navigate to="/fraud/home" replace />} />
                    <Route path="/fraud/:page" element={<RequireSuite suite="fraud"><Shell><Fraud /></Shell></RequireSuite>} />
                    <Route path="/cdd/home" element={<RequireSuite suite="cdd"><Shell><CddHome /></Shell></RequireSuite>} />
                    <Route path="/admin" element={<Navigate to="/admin/home" replace />} />
                    <Route path="/admin/home" element={admin(<AdminHome />)} />
                    <Route path="/admin/users" element={admin(<UsersPage />)} />
                    <Route path="/admin/roles" element={admin(<RolesPage />)} />
                    <Route path="/admin/modules" element={admin(<ModulesPage />)} />
                    <Route path="/admin/sso" element={admin(<SsoPage />)} />
                    <Route path="/admin/email" element={admin(<EmailPage />)} />
                    <Route path="/admin/policies" element={admin(<PoliciesPage />)} />
                    <Route path="/admin/agent-settings" element={admin(<AgentSettingsPage />)} />
                    <Route path="/admin/platform" element={<RequirePlatform><Shell><PlatformPage /></Shell></RequirePlatform>} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
            </SessionProvider>
        </BrowserRouter>
    );
}
