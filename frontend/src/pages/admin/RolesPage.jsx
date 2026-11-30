/* Roles & permissions matrix: the same table the backend enforces (deps/auth.py can()). */
import { Crumb, chip } from '../../shell/Shell.jsx';
import Ic from '../../shell/icons.jsx';
import { useSession } from '../../auth/SessionProvider.jsx';
import { ROLE_TITLE } from '../../shell/modules.js';

const Y = <span style={{ color: 'var(--green)' }}><Ic name="check" size={14} sw={2.4} /></span>;
const N = <span className="muted">—</span>;
const R = <span className="xs muted">Read</span>;

export default function RolesPage() {
    const s = useSession();
    const p = s.membership?.policy || {};
    const cur = s.membership?.client.currency || '';
    const money = v => v == null ? '—' : `${cur} ${Number(v).toLocaleString()}`;
    const cols = ['case_handler', 'senior_case_handler', 'client_admin', 'platform_admin'];
    const rows = [
        ['See Home and the bank’s suites', [Y, Y, Y, R]],
        ['Open Card Fraud / CDD', ['if suite on membership', 'if suite on membership', 'if suite on membership', R]],
        ['List and open the bank’s cases', [Y, Y, Y, R]],
        ['Start a case (uses 1 case run)', ['if runs left', 'if runs left', 'if runs left', N]],
        ['Approve / override gates 1, 2, 3, 5', [Y, Y, Y, N]],
        ['Approve gate 4 (refund)', [`≤ ${money(p.handler_limit)}`, `≤ ${money(p.senior_limit)}`, 'any amount', N]],
        ['Approve gate 6 (sign-off)', [N, Y, Y, N]],
        ['Escalate', [Y, Y, Y, N]],
        ['Take an escalated case', [N, Y, Y, N]],
        ['Reassign a case', ['own → senior only', Y, Y, N]],
        ['Users page: grant, disable, case-run limit', [N, N, Y, 'limits only']],
        ['Bank settings: edit policy', [N, N, Y, N]],
        ['Platform: create bank, first admin', [N, N, N, Y]],
    ];
    return (
        <div className="pf-page">
            <div className="ph"><div><Crumb root="Admin console" rootTo="/admin/home" t="Roles & permissions" /><h1>Roles & permissions</h1><div className="sub">A user holds one role per bank. The gate-4 limits come from the bank policy, so every bank can differ. The server applies exactly this table.</div></div></div>
            <div className="card"><div className="tscroll"><table className="tbl"><thead><tr><th style={{ minWidth: 250 }}>Permission</th>{cols.map(c => <th key={c} style={{ textAlign: 'center', whiteSpace: 'normal', minWidth: 120 }}>{chip(c === 'platform_admin' ? 'Platform' : 'Bank', c === 'platform_admin' ? 'gold' : 'brand')}<div style={{ marginTop: 4, textTransform: 'none', letterSpacing: 0 }}>{ROLE_TITLE[c]}</div></th>)}</tr></thead><tbody>
                {rows.map(r => <tr key={r[0]}><td className="sm b">{r[0]}</td>{r[1].map((v, i) => <td key={i} style={{ textAlign: 'center' }} className="sm">{v}</td>)}</tr>)}
            </tbody></table></div></div>
        </div>
    );
}
