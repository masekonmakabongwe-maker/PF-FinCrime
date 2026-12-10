/* Platform sign-in, as in the UI mock: brand panel left, form right.
   Email + password are checked by the product backend; Google appears when the
   deployment has a Google client. With DEMO_PERSONAS on, the region and persona
   dropdowns pick a seeded demo-bank person and sign in through /api/auth/demo (server-side,
   only while DEMO_PERSONAS is on); no password ships in the browser (security fix F4).
   The platform administrator persona only fills the email: it always needs its password. */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useSession } from '../auth/SessionProvider.jsx';
import { LOGO } from '../shell/Shell.jsx';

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

/** The demo personas of one region: [email, "Name · Bank"] each. */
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
/** "Continue with Google" with Google's four-colour G (their sign-in branding). */
export function GoogleButton({ onClick, label = 'Continue with Google' }) {
    return (
        <button className="pbtn pri lbtn" type="button" onClick={onClick} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
            <span style={{ display: 'inline-flex', background: '#fff', borderRadius: 4, padding: 3 }}>
                <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
            </span>
            {label}
        </button>
    );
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
    const choosePersona = v => { const [k, m] = v.split(':'); if (m) setSuite(m); setPick(k); };   // a case handler is listed once per suite
    const chosen = pick ? personas.find(x => x.k === pick) : null;
    const chosenUser = chosen ? (chosen.users.any || chosen.users[activeSuite]) : null;
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(params.get('error') || loc.state?.error || '');

    useEffect(() => { if (s.booted && s.me) nav(s.landing, { replace: true }); }, [s.booted, s.me, s.landing, nav]);
    useEffect(() => { if (s.booted && s.error && !s.me) setErr(s.error); }, [s.booted, s.error, s.me]);
    useEffect(() => {
        if (!pick) return;
        const p = personas.find(x => x.k === pick); const u = p.users.any || p.users[activeSuite];
        setEmail(u[0]); setPassword('');
    }, [pick, activeSuite, regionKey]);   // eslint-disable-line react-hooks/exhaustive-deps

    const submit = async e => {
        e.preventDefault(); setBusy(true); setErr('');
        try { const me = await s.signInEmail(email, password, remember); nav(me?.landing || '/home', { replace: true }); }
        catch (ex) { setErr(ex.message); }
        finally { setBusy(false); }
    };
    const demo = async () => {
        setBusy(true); setErr('');
        try { const me = await s.signInDemo(chosenUser[0], remember); nav(me?.landing || '/home', { replace: true }); }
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
                    <div className="leyebrow">PF FinCrime · Intellect Design Arena</div>
                    <h2 className="ltitle">Less time gathering. <span>More time deciding.</span></h2>
                    <p className="lsub">PF FinCrime does the legwork on every case. It pulls the customer, the money and the watchlists together in seconds, so your team can spend its time on the call that matters and stand behind every decision it makes.</p>
                    <ul className="lpillars">
                        <li><span className="lstep">Prevent</span><div><b>Shield <em>Preview</em></b><small>Finds the gaps in your payment systems that let fraud through, and shows why they are there, before a case ever reaches your team.</small></div></li>
                        <li><span className="lstep">Resolve</span><div><b>Card Fraud Management</b><small>Takes a disputed payment from the customer&apos;s first call to the refund, the recovery and the reports that follow.</small></div></li>
                        <li><span className="lstep">Review</span><div><b>Customer Due Diligence</b><small>Checks each customer against watchlists and risk signals, and hands the analyst a recommendation with every source attached.</small></div></li>
                    </ul>
                    <div className="lfoot"><span>Built on Purple Fabric by Intellect Design Arena.</span><a href="/">About PF FinCrime</a></div>
                </div>
                <div className="lright">
                    <form className="lform" onSubmit={submit}>
                        <h1>Sign in</h1>
                        <p className="muted">to PF FinCrime</p>
                        {s.config.google && (
                            <>
                                <GoogleButton onClick={google} />
                                <div className="lor"><span>or sign in with email</span></div>
                            </>
                        )}
                        <label className="field"><span>Work email</span><input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="username" /></label>
                        <label className="field"><span>Password</span><input type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" /></label>
                        <label className="row sm" style={{ marginTop: 10, gap: 8, cursor: 'pointer' }}><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />Keep me signed in on this device for 7 days</label>
                        {err && <div className="lerr">{err}</div>}
                        <button className={`pbtn lbtn${s.config.google ? '' : ' pri'}`} type="submit" disabled={busy || !email || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
                        <div className="xs muted" style={{ marginTop: 12 }}>No account yet? Your institution&apos;s administrator invites you by email.</div>
                        {s.config.demo_personas && (
                            <div className="pdemo">
                                <div className="eyebrow">Demo personas · pick a region and a persona, then sign in</div>
                                <div className="pselects">
                                    <label className="field"><span>Region</span>
                                        <select id="demoRegion" value={regionKey} onChange={e => chooseRegion(e.target.value)}>
                                            {REGIONS.map(r => <option key={r.k} value={r.k}>{r.name} · {r.bank}</option>)}
                                        </select>
                                    </label>
                                    <label className="field"><span>Persona</span>
                                        <select id="demoPersona" value={pick ? (chosen.users.any ? pick : `${pick}:${activeSuite}`) : ''} onChange={e => choosePersona(e.target.value)}>
                                            <option value="" disabled>Choose a persona</option>
                                            {personas.flatMap(p => (p.users.any
                                                ? [<option key={p.k} value={p.k}>{p.t} · {p.users.any[1].split(' · ')[0]}</option>]
                                                : region.suites.map(m => <option key={`${p.k}:${m}`} value={`${p.k}:${m}`}>{p.t}{region.suites.length > 1 ? `, ${SUITE_NAME[m]}` : ''} · {p.users[m][1].split(' · ')[0]}</option>)))}
                                        </select>
                                    </label>
                                </div>
                                {chosen && (
                                    <div className="pcard2 on" aria-live="polite">
                                        <span className="av">{initials(chosenUser[1].split(' · ')[0])}</span>
                                        <span style={{ flex: 1, minWidth: 0 }}>
                                            <b>{chosen.t}</b><small className="ps">{chosen.users.any ? chosen.sub : `${SUITE_NAME[activeSuite]} suite`}</small><small>{chosenUser[1]}</small>
                                            <small className="pd">{chosen.d}</small>
                                        </span>
                                    </div>
                                )}
                                {chosen && chosen.k !== 'platform' && <button className="pbtn pri lbtn" type="button" disabled={busy} onClick={demo}>{busy ? 'Signing in…' : `Sign in as ${chosenUser[1].split(' · ')[0]}`}</button>}
                                {chosen && chosen.k === 'platform' && <div className="xs muted" style={{ marginTop: 8 }}>The platform administrator always signs in with its own password above.</div>}
                                <div className="xs muted" style={{ marginTop: 10 }}>Demo banks only. Set DEMO_PERSONAS=false on the server to hide this section.</div>
                            </div>
                        )}
                    </form>
                </div>
            </div>
        </div>
    );
}
