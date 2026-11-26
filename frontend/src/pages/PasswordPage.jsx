/* Change password. Forced after a temporary password (must_change_password), and
   available from the account menu at any time. */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSession } from '../auth/SessionProvider.jsx';
import { LOGO } from '../shell/Shell.jsx';

export default function PasswordPage() {
    const s = useSession();
    const nav = useNavigate();
    const forced = s.mustChangePassword;
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [again, setAgain] = useState('');
    const [err, setErr] = useState('');
    const [busy, setBusy] = useState(false);
    const submit = async e => {
        e.preventDefault(); setErr('');
        if (next !== again) { setErr('The two new passwords differ.'); return; }
        setBusy(true);
        try { const me = await s.changePassword(forced ? null : current, next); nav(me?.landing || '/home', { replace: true }); }
        catch (ex) { setErr(ex.message); } finally { setBusy(false); }
    };
    return (
        <div className="pf">
            <div className="pf-page" style={{ paddingTop: 50, maxWidth: 520, margin: '0 auto' }}>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 8, alignItems: 'center', marginBottom: 20 }}><img src={LOGO} alt="Purple Fabric" style={{ height: 30 }} /><span className="b" style={{ color: 'var(--brand)', fontSize: 15 }}>PF FinCrime</span></div>
                <form className="card" onSubmit={submit}><div className="bd">
                    <h1 style={{ fontSize: 19, margin: '0 0 4px' }}>{forced ? 'Choose your password' : 'Change password'}</h1>
                    <p className="muted" style={{ marginTop: 0 }}>{forced ? `You signed in with a temporary password. Pick your own to continue, ${s.user?.display_name?.split(' ')[0]}.` : 'Your other sessions will be signed out.'}</p>
                    {!forced && <label className="field"><span>Current password</span><input type="password" value={current} onChange={e => setCurrent(e.target.value)} required autoComplete="current-password" /></label>}
                    <label className="field"><span>New password (at least {s.config.password_min_length} characters, upper and lower case, a digit)</span><input type="password" value={next} onChange={e => setNext(e.target.value)} required autoComplete="new-password" /></label>
                    <label className="field"><span>New password again</span><input type="password" value={again} onChange={e => setAgain(e.target.value)} required autoComplete="new-password" /></label>
                    {err && <div className="lerr" style={{ marginTop: 10 }}>{err}</div>}
                    <div className="row" style={{ marginTop: 16 }}><button className="pbtn pri" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button>{!forced && <button type="button" className="pbtn" onClick={() => nav(-1)}>Cancel</button>}<button type="button" className="pbtn ghost" style={{ marginLeft: 'auto' }} onClick={() => s.signOut()}>Sign out</button></div>
                </div></form>
            </div>
        </div>
    );
}
