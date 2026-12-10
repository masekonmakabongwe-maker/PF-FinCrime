/* Session for the whole product: who is signed in, which bank they act for, and
   what they may do. Pages read it with useSession().

   The backend owns sign-in (PF Uni pattern): an HttpOnly cookie, looked up in the
   sessions table on every request. The browser only ever calls /api/auth/*.
   - `me` is the /api/auth/me answer; `active` is the bank chosen (X-Client-Id)
   - the server enforces idle and absolute session limits; the browser also signs
     out after 30 idle minutes so the screen does not sit open */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { activeClient, api } from './api.js';

const Ctx = createContext(null);
const IDLE_MS = 30 * 60 * 1000;

export function SessionProvider({ children }) {
    const [booted, setBooted] = useState(false);
    const [me, setMe] = useState(null);
    const [config, setConfig] = useState({ google: false, demo_personas: false, password_min_length: 10 });
    const [error, setError] = useState(null);
    const [clientId, setClientId] = useState(activeClient.get());
    const idleTimer = useRef(null);

    const loadMe = useCallback(async () => {
        try {
            const data = await api('/api/auth/me');
            setMe(data); setError(null);
            const ids = data.memberships.map(m => m.client.id);
            if (ids.length && !ids.includes(activeClient.get()) && !data.platform_admin) { activeClient.set(ids[0]); setClientId(ids[0]); }
            return data;
        } catch (e) {
            if (e.status === 401) { setMe(null); setError(null); }
            else if (e.status === 403) { setMe(null); setError(e.message); }
            else setError(e.status >= 500 || !e.status ? `The API cannot be reached or cannot reach the database (${e.status || 'network'}). Is the backend running on port 8000?` : e.message);
            return null;
        }
    }, []);

    useEffect(() => {
        (async () => {
            try { setConfig(await api('/api/auth/config')); } catch { /* keep defaults */ }
            await loadMe();
            setBooted(true);
        })();
    }, [loadMe]);

    const signOut = useCallback(async () => {
        try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* already out */ }
        activeClient.set(''); setClientId(''); setMe(null);
    }, []);

    // idle sign-out in the browser (the server enforces its own limits too)
    useEffect(() => {
        if (!me) return undefined;
        const bump = () => { clearTimeout(idleTimer.current); idleTimer.current = setTimeout(signOut, IDLE_MS); };
        const evs = ['mousemove', 'keydown', 'click', 'touchstart'];
        evs.forEach(e => window.addEventListener(e, bump, { passive: true }));
        bump();
        return () => { clearTimeout(idleTimer.current); evs.forEach(e => window.removeEventListener(e, bump)); };
    }, [me, signOut]);

    const signInEmail = useCallback(async (email, password, remember = false) => {
        const data = await api('/api/auth/login', { method: 'POST', body: { email, password, remember } });
        setMe(data); setError(null);
        const ids = data.memberships.map(m => m.client.id);
        if (ids.length) { activeClient.set(ids[0]); setClientId(ids[0]); }
        return data;
    }, []);

    // demo persona picker (only while DEMO_PERSONAS is on); no password in the browser
    const signInDemo = useCallback(async (email, remember = false) => {
        const data = await api('/api/auth/demo', { method: 'POST', body: { email, remember } });
        setMe(data); setError(null);
        const ids = data.memberships.map(m => m.client.id);
        if (ids.length) { activeClient.set(ids[0]); setClientId(ids[0]); }
        return data;
    }, []);

    const signInGoogle = useCallback(async (next = '/') => {
        if (!config.google) throw new Error('Google sign-in is not configured on this deployment yet.');
        window.location.assign('/api/auth/google/start?next=' + encodeURIComponent(next));
    }, [config.google]);

    const changePassword = useCallback(async (current, next) => {
        await api('/api/auth/password', { method: 'POST', body: { current, new: next } });
        return loadMe();
    }, [loadMe]);

    const chooseClient = useCallback(async id => { activeClient.set(id); setClientId(id); await loadMe(); }, [loadMe]);

    const value = useMemo(() => {
        const memberships = me?.memberships || [];
        const membership = memberships.find(m => m.client.id === clientId) || (memberships.length === 1 ? memberships[0] : null);
        const active = me?.active || null;
        return {
            booted, signedIn: !!me, me, error, config,
            user: me?.user || null,
            platformAdmin: !!me?.platform_admin,
            mustChangePassword: !!me?.user?.must_change_password,
            memberships, membership,
            clientId: membership?.client.id || clientId || '',
            permissions: active?.permissions || null,
            landing: me?.landing || '/login',
            chooseClient, refresh: loadMe, signOut, signInEmail, signInDemo, signInGoogle, changePassword,
        };
    }, [booted, me, error, config, clientId, chooseClient, loadMe, signOut, signInEmail, signInDemo, signInGoogle, changePassword]);

    return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
    const v = useContext(Ctx);
    if (!v) throw new Error('useSession outside SessionProvider');
    return v;
}

/* The user object the Card Fraud suite screens expect (name, title, initials, rank).
   rank mirrors GATE_MIN_RANK in the suite's constants: 1 = handler, 3 = may sign gate 6.
   The server is the real gate check; this only hides buttons. */
export function suiteUser(session) {
    const u = session.user; if (!u) return null;
    const role = session.membership?.role || (session.platformAdmin ? 'platform_admin' : 'pending');
    const title = { case_handler: 'Case handler', senior_case_handler: 'Senior case handler', client_admin: 'Client administrator', platform_admin: 'Platform administrator' }[role] || role;
    const rank = { case_handler: 1, senior_case_handler: 3, client_admin: 3 }[role] || 0;
    const initials = (u.display_name || u.email).split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(s => s[0].toUpperCase()).join('');
    return { id: u.id, name: u.display_name || u.email, title, initials, rank, role, email: u.email };
}
