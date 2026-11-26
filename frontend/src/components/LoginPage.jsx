import { useState } from 'react';
import Icon from './Icon.jsx';
import { BrandMark } from './Brand.jsx';
import { ROLES } from '../data/constants.js';

export default function LoginPage({ hidden, onSignIn }) {
    const [selectedRoleId, setSelectedRoleId] = useState(null);
    const selectedRole = ROLES.find(r => r.id === selectedRoleId);

    return (
        <div id="page-login" className={hidden ? 'hidden' : undefined}>
            <div className="login-left">
                <div className="login-mesh"></div>
                <div className="login-brand"><BrandMark /></div>
                <div className="login-tagline">
                    <h1>Card Fraud Dispute Management</h1>
                    <p>An agentic layer that reasons over every card fraud report, distinguishing genuine fraud from legitimate but unrecognised transactions, tracing and recalling funds, and preparing the filings a case owes, while a person confirms every decision that affects a customer.</p>
                </div>
            </div>
            <div className="login-right">
                <div className="login-card">
                    <h2>Sign in</h2>
                    <div className="lc-sub">Select your role to continue</div>
                    <div id="roleCards">
                        {ROLES.map(r => (
                            <div
                                key={r.id}
                                className={`role-card${r.id === selectedRoleId ? ' selected' : ''}`}
                                onClick={() => setSelectedRoleId(r.id)}
                            >
                                <div className="avatar">{r.initials}</div>
                                <div className="rc-txt">
                                    <div className="rc-name">{r.name}</div>
                                    <div className="rc-role">{r.title}</div>
                                    <div className="rc-scope">{r.scope}</div>
                                </div>
                                <div className="rc-check"><Icon name="check" size={12} /></div>
                            </div>
                        ))}
                    </div>
                    <div className="login-form-fields">
                        <div className="field-mock"><label>Username</label><div className="fm-input" id="mockUsername">{selectedRole ? selectedRole.username : '—'}</div></div>
                        <div className="field-mock"><label>Password</label><div className="fm-input">••••••••••</div></div>
                    </div>
                    <button
                        className="btn primary signin-btn"
                        id="signinBtn"
                        disabled={!selectedRole}
                        onClick={() => selectedRole && onSignIn(selectedRole)}
                    >
                        Sign in
                    </button>
                </div>
            </div>
        </div>
    );
}
