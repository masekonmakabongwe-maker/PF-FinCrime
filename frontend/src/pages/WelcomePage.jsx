/* The page an invitation email links to: /welcome?token=...
   The person signs in with Google on the invited email, or chooses a password. */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../auth/api.js';
import { useSession } from '../auth/SessionProvider.jsx';
import { LOGO } from '../shell/Shell.jsx';
import { GoogleButton } from './LoginPage.jsx';

export default function WelcomePage() {
    const s = useSession();
    const nav = useNavigate();
    const token = new URLSearchParams(useLocation().search).get('token') || '';
    const [inv, setInv] = useState(null);
    const [err, setErr] = useState('');
    const [pw, setPw] = useState('');
    const [again, setAgain] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!token) { setErr('This link has no invitation in it. Open the link from your email again.'); return; }
        api(`/api/auth/invite/${encodeURIComponent(token)}`).then(setInv).catch(ex => setErr(ex.message));
    }, [token]);

    const submit = async e => {
        e.preventDefault(); setErr('');
        if (pw !== again) { setErr('The two passwords differ.'); return; }
        setBusy(true);
        try {
            await api(`/api/auth/invite/${encodeURIComponent(token)}/accept`, { method: 'POST', body: { password: pw } });
            const me = await s.refresh();
            nav(me?.landing || '/home', { replace: true });
        } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
    };
    const google = () => window.location.assign('/api/auth/google/start?' + new URLSearchParams({ next: '/', invite: token }));
    const first = (inv?.display_name || '').split(' ')[0];

    return (
        <div className="pf">
            <div className="pf-page" style={{ paddingTop: 50, maxWidth: 480, margin: '0 auto' }}>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 8, alignItems: 'center', marginBottom: 20 }}><img src={LOGO} alt="Purple Fabric" style={{ height: 30 }} /><span className="b" style={{ color: 'var(--brand)', fontSize: 15 }}>PF FinCrime</span></div>
                <div className="card"><div className="bd">
                    {!inv && !err && <p className="muted">Checking your invitation…</p>}
                    {!inv && err && (<>
                        <h1 style={{ fontSize: 19, margin: '0 0 8px' }}>This invitation cannot be used</h1>
                        <div className="lerr">{err}</div>
                        <button className="pbtn lbtn" style={{ marginTop: 14 }} onClick={() => nav('/login')}>Go to sign in</button>
                    </>)}
                    {inv && (<>
                        <h1 style={{ fontSize: 19, margin: '0 0 4px' }}>Welcome{first ? `, ${first}` : ''}</h1>
                        <p className="muted" style={{ marginTop: 0 }}>You have been invited to <b>{inv.bank || 'PF FinCrime'}</b> as <b>{inv.email}</b>.</p>
                        {inv.google && (<>
                            <GoogleButton onClick={google} />
                            <div className="xs muted" style={{ marginTop: 6 }}>Use the Google account for {inv.email}.</div>
                            <div className="lor"><span>or choose a password</span></div>
                        </>)}
                        <form onSubmit={submit}>
                            <label className="field"><span>Password (at least {inv.password_min_length} characters, upper and lower case, a digit)</span><input type="password" value={pw} onChange={e => setPw(e.target.value)} required autoComplete="new-password" /></label>
                            <label className="field"><span>Password again</span><input type="password" value={again} onChange={e => setAgain(e.target.value)} required autoComplete="new-password" /></label>
                            {err && <div className="lerr" style={{ marginTop: 10 }}>{err}</div>}
                            <button className="pbtn pri lbtn" disabled={busy || !pw || !again}>{busy ? 'Setting up…' : 'Set password and sign in'}</button>
                        </form>
                    </>)}
                </div></div>
            </div>
        </div>
    );
}
