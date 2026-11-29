import { useTheme } from '../hooks/useTheme.js';

export default function SettingsPage({ active }) {
    const [theme, setTheme] = useTheme();

    return (
        <section className={`page${active ? ' active' : ''}`} id="page-settings">
            <div className="page-head"><div><div className="page-title">Settings</div><div className="page-sub">Gate timeouts and regulatory clocks for real case reviews.</div></div></div>
            <div className="settings-card">
                <div className="setting-row"><label>Standard tier digital experts</label><div className="sdesc">Case Intake, Chargeback Preparation, Document Generator, Message Composer</div><div className="setting-input"><input type="text" defaultValue="60" /><span>seconds</span></div></div>
                <div className="setting-row"><label>Reasoning tier digital experts</label><div className="sdesc">Recognition Check, Fraud Assessment, Transaction Classification, Funds Trace, Shadow Credit, Recall &amp; Repatriation, Obligation Check</div><div className="setting-input"><input type="text" defaultValue="120" /><span>seconds</span></div></div>
                <button className="btn primary" style={{ marginTop: '4px' }}>Save changes</button>
                <button className="btn ghost">Reset to defaults</button>
                <div className="howbox">
                    <b>Statutory clocks — read-only, not configurable</b>
                    <div className="clockrow"><span>Suspicious transaction report</span><span className="cv">15 days</span></div>
                    <div className="clockrow"><span>Cyber offence report</span><span className="cv">72 hours</span></div>
                    <div className="clockrow"><span>Material cyber incident</span><span className="cv">24 hours</span></div>
                    <div className="clockrow" style={{ borderBottom: 'none' }}><span>Internal dispute resolution</span><span className="cv">20 days</span></div>
                </div>
            </div>
            <div className="settings-card" style={{ marginTop: '16px' }}>
                <div className="setting-row">
                    <label>Appearance</label>
                    <div className="sdesc">Switch between light and dark mode. Saved to this browser.</div>
                    <div className="theme-toggle-wrap" id="themeToggleWrap">
                        <button className={`theme-toggle-btn${theme !== 'dark' ? ' active' : ''}`} id="themeLightBtn" onClick={() => setTheme('light')}>☀️ Light</button>
                        <button className={`theme-toggle-btn${theme === 'dark' ? ' active' : ''}`} id="themeDarkBtn" onClick={() => setTheme('dark')}>🌙 Dark</button>
                    </div>
                </div>
            </div>
        </section>
    );
}
