/* Platform sign-in, as in the UI mock: brand panel left, form right.
   Email + password are checked by the product backend; Google appears when the
   deployment has a Google client. With DEMO_PERSONAS on, the cards fill a seeded
   email and the shared demo password (still checked by the server). */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useSession } from '../auth/SessionProvider.jsx';
import { LOGO } from '../shell/Shell.jsx';

const DEMO_PASSWORD = 'Demo-2026!';
// The three demo banks, one per region. Picking a region shows that bank's own people
// (seeded in db/003_demo_seed.sql), so the case handler you sign in as matches the region.
const REGION_KEY = 'pf-fincrime-demo-region';
const REGIONS = [
    { k: 'za', code: 'AFR-SA', name: 'South Africa', bank: 'PQR Bank Ltd', suites: ['fraud'],
        people: { fraud: 'Lerato Mokoena', senior: 'Naledi Dube', head: 'Kwame Adebayo' } },
    { k: 'in', code: 'APAC-IN', name: 'India', bank: 'ABC Bank Ltd', suites: ['fraud', 'cdd'],
        people: { fraud: 'Arjun Mehta', cdd: 'Kavya Nair', senior: 'Rohan Desai', head: 'Meera Krishnan' } },
    { k: 'uk', code: 'EUR-UK', name: 'United Kingdom', bank: 'XYZ Bank plc', suites: ['fraud', 'cdd'],
        people: { fraud: 'Emily Carter', cdd: 'Tom Reynolds', senior: 'Priya Patel', head: 'James Whitfield' } },
];
const SUITE_NAME = { fraud: 'Fraud', cdd: 'CDD' };

/** The demo personas of one region: [email, "Name · Bank"] per card. */
function personasFor(region) {
    const both = region.suites.length > 1;
    const who = (mailbox, name) => [`${mailbox}@demo-${region.k}.test`, `${name} · ${region.bank}`];
    const handlers = {};
    region.suites.forEach(m => { handlers[m] = who(`handler.${m}`, region.people[m]); });
    return [
        { k: 'handler', t: 'Case handler', sub: both ? 'Single suite' : 'Fraud suite', d: 'Works cases in one suite only. Lands straight in it; no other module is visible.', users: handlers },
        { k: 'senior', t: 'Senior case handler', sub: `${both ? 'Both suites' : 'Fraud suite'} · signs gate 6`, d: 'Takes escalated cases, approves higher refunds and signs off closure.', users: { any: who('senior', region.people.senior) } },
        { k: 'head', t: 'Client administrator', sub: 'Command centre · users · bank settings', d: `Lands on the command centre${both ? ' with both suites' : ''}, grants access and sets the bank policy.`, users: { any: who('head', region.people.head) } },
        { k: 'platform', t: 'Platform administrator', sub: 'Intellect operator · every region', d: 'Creates banks and names their first admin. Browses any bank read-only. Never approves gates.', users: { any: ['platform@intellect.test', 'PF Platform Admin · Intellect'] } },
    ];
}
const savedRegion = () => { try { return localStorage.getItem(REGION_KEY); } catch { return null; } };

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
    const [regionKey, setRegionKey] = useState(() => (REGIONS.some(r => r.k === savedRegion()) ? savedRegion() : 'za'));
    const region = REGIONS.find(r => r.k === regionKey);
    const personas = personasFor(region);
    const activeSuite = region.suites.includes(suite) ? suite : region.suites[0];      // South Africa has the Fraud suite only
    const chooseRegion = k => { setRegionKey(k); try { localStorage.setItem(REGION_KEY, k); } catch { /* private mode */ } if (!pick) setPick('handler'); };
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(params.get('error') || loc.state?.error || '');

    useEffect(() => { if (s.booted && s.me) nav(s.landing, { replace: true }); }, [s.booted, s.me, s.landing, nav]);
    useEffect(() => { if (s.booted && s.error && !s.me) setErr(s.error); }, [s.booted, s.error, s.me]);
    useEffect(() => {
        if (!pick) return;
        const p = personas.find(x => x.k === pick); const u = p.users.any || p.users[activeSuite];
        setEmail(u[0]); setPassword(DEMO_PASSWORD);
    }, [pick, activeSuite, regionKey]);   // eslint-disable-line react-hooks/exhaustive-deps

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
                    <div className="leyebrow">AI-native financial crime operations</div>
                    <h2 className="ltitle">PF FinCrime covers financial crime <span>end to end.</span></h2>
                    <p className="lsub">It finds the gaps in your payment systems before fraud gets through. When a case does arrive, agents connect the customer, the money and the watchlists in seconds, and hand your people a decision they can defend.</p>
                    <ul className="lpillars">
                        <li><span className="lstep">Prevent</span><div><b>Shield <em>Preview</em></b><small>Finds the control gaps in your payment systems that let fraud through, and shows why they exist.</small></div></li>
                        <li><span className="lstep">Resolve</span><div><b>Card fraud</b><small>Takes a disputed payment from the first report to recovery, refund and the obligations that follow.</small></div></li>
                        <li><span className="lstep">Review</span><div><b>Due diligence</b><small>Reviews customers against watchlists and risk signals, with a sourced recommendation for the analyst.</small></div></li>
                    </ul>
                    <div className="lfoot"><span>Agents recommend, people decide. Every decision is recorded.</span><a href="/">About PF FinCrime</a></div>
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
                                <div className="eyebrow">Demo personas · pick a region and a persona, then sign in</div>
                                <div className="pregion" role="radiogroup" aria-label="Region">
                                    {REGIONS.map(r => (
                                        <button type="button" key={r.k} role="radio" title={`${r.bank} · ${r.code}`} aria-checked={regionKey === r.k} className={regionKey === r.k ? 'on' : ''} onClick={() => chooseRegion(r.k)}>
                                            <b>{r.name}</b><small>{r.bank}</small>
                                        </button>
                                    ))}
                                </div>
                                {personas.map(p => {
                                    const u = p.users.any || p.users[activeSuite];
                                    return (
                                        <div key={p.k} role="button" tabIndex={0} className={`pcard2${pick === p.k ? ' on' : ''}`} onClick={() => setPick(p.k)}>
                                            <span className="av">{initials(u[1].split(' · ')[0])}</span>
                                            <span style={{ flex: 1, minWidth: 0 }}>
                                                <b>{p.t}</b><small className="ps">{p.sub}</small><small>{u[1]}</small>
                                                {p.users.fraud && region.suites.length > 1 && <span className="pmod">{region.suites.map(m => <button type="button" key={m} className={activeSuite === m ? 'on' : ''} onClick={e => { e.stopPropagation(); setSuite(m); setPick(p.k); }}>{SUITE_NAME[m]}</button>)}</span>}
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
