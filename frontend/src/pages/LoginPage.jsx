/* Platform sign-in, as in the UI mock: brand panel left, form right.
   Email + password are checked by the product backend; Google appears when the
   deployment has a Google client. With DEMO_PERSONAS on, the cards fill a seeded
   email and the shared demo password (still checked by the server). */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useSession } from '../auth/SessionProvider.jsx';
import { LOGO } from '../shell/Shell.jsx';

const DEMO_PASSWORD = 'Demo-2026!';
const PERSONAS = [
    { k: 'handler', t: 'Case handler', sub: 'Single suite', d: 'Works cases in one suite only. Lands straight in it; no other module is visible.', users: { fraud: ['handler.fraud@demo-uk.test', 'Emily Carter · XYZ Bank plc'], cdd: ['handler.cdd@demo-uk.test', 'Tom Reynolds · XYZ Bank plc'] } },
    { k: 'senior', t: 'Senior case handler', sub: 'Both suites · signs gate 6', d: 'Takes escalated cases, approves higher refunds and signs off closure.', users: { any: ['senior@demo-uk.test', 'Priya Patel · XYZ Bank plc'] } },
    { k: 'head', t: 'Client administrator', sub: 'Command centre · users · bank settings', d: 'Lands on the command centre with both suites, grants access and sets the bank policy.', users: { any: ['head@demo-uk.test', 'James Whitfield · XYZ Bank plc'] } },
    { k: 'platform', t: 'Platform administrator', sub: 'Intellect operator', d: 'Creates banks and names their first admin. Browses any bank read-only. Never approves gates.', users: { any: ['platform@intellect.test', 'PF Platform Admin · Intellect'] } },
];

export default function LoginPage() {
    const s = useSession();
    const nav = useNavigate();
    const loc = useLocation();
    const params = new URLSearchParams(loc.search);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [remember, setRemember] = useState(false);
    const [pick, setPick] = useState(null);
    const [suite, setSuite] = useState('fraud');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(params.get('error') || loc.state?.error || '');

    useEffect(() => { if (s.booted && s.me) nav(s.landing, { replace: true }); }, [s.booted, s.me, s.landing, nav]);
    useEffect(() => { if (s.booted && s.error && !s.me) setErr(s.error); }, [s.booted, s.error, s.me]);
    useEffect(() => {
        if (!pick) return;
        const p = PERSONAS.find(x => x.k === pick); const u = p.users.any || p.users[suite];
        setEmail(u[0]); setPassword(DEMO_PASSWORD);
    }, [pick, suite]);

    const submit = async e => {
        e.preventDefault(); setBusy(true); setErr('');
        try { const me = await s.signInEmail(email, password, remember); nav(me?.landing || '/home', { replace: true }); }
        catch (ex) { setErr(ex.message); }
        finally { setBusy(false); }
    };
    const google = async () => { setErr(''); try { await s.signInGoogle(loc.state?.from || '/'); } catch (ex) { setErr(ex.message); } };
    const initials = n => n.split(' ').map(x => x[0]).join('').slice(0, 2).toUpperCase();

    return (
        <div className="pf">
            <div className="login">
                <div className="lbrand">
                    <img src={LOGO} alt="Purple Fabric" className="llogo" />
                    <div className="ltitle">PF FinCrime</div>
                    <p className="lsub">One sign-in for financial crime. What you see after it depends on your role.</p>
                    <ul className="lmods">
                        <li><span className="ldot on"></span>One sign-in<small>Email and password, or Google, handled once at platform level</small></li>
                        <li><span className="ldot on"></span>Only your work<small>A case handler lands straight in their suite and sees nothing else</small></li>
                        <li><span className="ldot on"></span>Oversight where it's needed<small>Client administrators get the cross-suite command centre</small></li>
                    </ul>
                    <div className="lfoot">Agents recommend, people decide. Every decision is recorded.</div>
                    <a className="lfoot" href="/" style={{ marginTop: 6, textDecoration: 'underline' }}>About PF FinCrime</a>
                </div>
                <div className="lright">
                    <form className="lform" onSubmit={submit}>
                        <h1>Sign in</h1>
                        <p className="muted">to PF FinCrime</p>
                        <label className="field"><span>Work email</span><input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="username" /></label>
                        <label className="field"><span>Password</span><input type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" /></label>
                        <label className="row sm" style={{ marginTop: 10, gap: 8, cursor: 'pointer' }}><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />Keep me signed in on this device for 7 days</label>
                        {err && <div className="lerr">{err}</div>}
                        <button className="pbtn pri lbtn" type="submit" disabled={busy || !email || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
                        {s.config.google && (
                            <>
                                <div className="lor"><span>or</span></div>
                                <button className="pbtn lbtn" type="button" onClick={google}>Continue with Google</button>
                            </>
                        )}
                        <div className="xs muted" style={{ marginTop: 12 }}>No account yet? Your bank's administrator creates it and gives you a temporary password.</div>
                        {s.config.demo_personas && (
                            <div className="pdemo">
                                <div className="eyebrow">Demo personas · pick one, then sign in</div>
                                {PERSONAS.map(p => {
                                    const u = p.users.any || p.users[suite];
                                    return (
                                        <div key={p.k} role="button" tabIndex={0} className={`pcard2${pick === p.k ? ' on' : ''}`} onClick={() => setPick(p.k)}>
                                            <span className="av">{initials(u[1].split(' · ')[0])}</span>
                                            <span style={{ flex: 1, minWidth: 0 }}>
                                                <b>{p.t}</b><small className="ps">{p.sub}</small><small>{u[1]}</small>
                                                {p.users.fraud && <span className="pmod">{['fraud', 'cdd'].map(m => <button type="button" key={m} className={suite === m ? 'on' : ''} onClick={e => { e.stopPropagation(); setSuite(m); setPick(p.k); }}>{m === 'fraud' ? 'Fraud' : 'CDD'}</button>)}</span>}
                                                <small className="pd">{p.d}</small>
                                            </span>
                                        </div>
                                    );
                                })}
                                <div className="xs muted" style={{ marginTop: 10 }}>Demo accounts share the password <code>{DEMO_PASSWORD}</code>. Set DEMO_PERSONAS=false on the server to hide these cards.</div>
                            </div>
                        )}
                    </form>
                </div>
            </div>
        </div>
    );
}
