/* Signed in, no access granted yet (mock: the "No access" card). */
import Ic from '../shell/icons.jsx';
import { useSession } from '../auth/SessionProvider.jsx';
import { LOGO } from '../shell/Shell.jsx';

export default function PendingPage({ what }) {
    const s = useSession();
    return (
        <div className="pf">
            <div className="pf-page" style={{ paddingTop: 60 }}>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 8, alignItems: 'center', marginBottom: 20 }}><img src={LOGO} alt="Purple Fabric" style={{ height: 30 }} /><span className="b" style={{ color: 'var(--brand)', fontSize: 15 }}>PF FinCrime</span></div>
                <div className="card noacc"><div className="bd">
                    <div className="naico"><Ic name={what ? 'lock' : 'clock'} size={26} /></div>
                    <h1>{what ? `You don't have access to ${what}` : 'Your access is waiting for approval'}</h1>
                    <p className="muted">{what ? 'Access is managed by your bank’s administrator.' : 'An administrator at your bank will grant your role and suites. Nothing else is needed from you.'}</p>
                    <div className="row" style={{ justifyContent: 'center', marginTop: 14 }}>
                        {what ? <a className="pbtn pri" href={s.landing}>Go to my home <Ic name="arrow" size={12} /></a> : <button className="pbtn pri" onClick={() => s.refresh()}>Check again</button>}
                        <button className="pbtn" onClick={() => s.signOut()}>Sign out</button>
                    </div>
                    <div className="xs muted" style={{ marginTop: 16 }}>Signed in as {s.user?.display_name} · {s.user?.email}</div>
                </div></div>
            </div>
        </div>
    );
}
