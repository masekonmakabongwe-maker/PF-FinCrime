/* Single sign-on: how identity works on this deployment. */
import { Crumb, Dchip, chip } from '../../shell/Shell.jsx';
import { useSession } from '../../auth/SessionProvider.jsx';

export default function SsoPage() {
    const s = useSession();
    return (
        <div className="pf-page">
            <div className="ph"><div><Crumb root="Admin console" rootTo="/admin/home" t="Single sign-on" /><h1>Single sign-on</h1><div className="sub">Users sign in once, at platform level. Suites never ask for credentials.</div></div></div>
            <div className="grid g2" style={{ marginBottom: 14 }}>
                <div className="card"><div className="hd"><h3>Identity provider</h3><Dchip t={s.config.google ? 'Google connected' : 'Email + password'} c="green" /></div><div className="bd"><dl className="kv">
                    <dt>Provider</dt><dd>PF FinCrime (the product backend owns sign-in)</dd><dt>Methods</dt><dd>Email + password{s.config.google ? ' and Google' : ' (Google once a client id is set)'}</dd><dt>Passwords</dt><dd>PBKDF2-SHA256 hashes in the product database; temporary passwords expire and must be changed</dd><dt>Session</dt><dd>HttpOnly cookie, 30 min idle, 10 h absolute, 7 days with &quot;keep me signed in&quot;</dd><dt>Lockout</dt><dd>5 failed attempts lock the email for 15 minutes</dd><dt>Portable</dt><dd>Credentials, sessions and attempts are ordinary tables: they move with the database</dd>
                </dl>{s.config.demo_personas && <div className="callout amber" style={{ marginTop: 12 }}>Demo personas are on: the login page offers the seeded accounts with the shared demo password. Set DEMO_PERSONAS=false on the server before any client sees it.</div>}</div></div>
                <div className="card"><div className="hd"><h3>How access is decided</h3></div><div className="bd stack sm">
                    {['A client administrator creates the person on the Users page with a temporary password (or a platform administrator names the first admin of a bank).', 'The person signs in with email and password, or with Google on the same email, and chooses their own password.', 'The role and suites on their membership decide what they see: one suite lands in it, a client administrator lands on the command centre.', 'Every API call checks the session, the role and the suite again on the server, not only the menu.', 'Disable on the Users page ends every session of that person at once.'].map((t, i) => <div key={i} className="row" style={{ alignItems: 'flex-start' }}><span className="chip brand">{i + 1}</span><span>{t}</span></div>)}
                </div></div>
            </div>
            <div className="card"><div className="hd"><h3>Seeded demo accounts</h3><div className="r">{chip('13 users', 'line')}</div></div><div className="bd sm muted">Three demo banks (UK, India, South Africa) with a client administrator, a senior case handler and two case handlers each, plus one platform administrator. They share one demo password; reset any of them from the Users page.</div></div>
        </div>
    );
}
