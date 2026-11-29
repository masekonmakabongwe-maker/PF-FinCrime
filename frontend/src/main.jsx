import { Component, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/site.css';
import './styles/react-root.css';
import './styles/pf.css';
import './styles/agent-report.css';   // plain-English digital expert reports and the key facts on digital expert cards
import './styles/myday.css';          // My day
import './styles/assistant.css';      // Vigil, the assistant
import App from './App.jsx';
import './styles/calm.css';   // softer warning and button colours: after App, so it comes after every component sheet

/* A crash anywhere in the tree shows what broke instead of a blank page. */
class Crash extends Component {
    constructor(props) { super(props); this.state = { error: null }; }
    static getDerivedStateFromError(error) { return { error }; }
    componentDidCatch(error, info) { console.error('PF FinCrime crashed:', error, info && info.componentStack); }
    render() {
        if (!this.state.error) return this.props.children;
        const e = this.state.error;
        return (
            <div className="pf" style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', padding: 24 }}>
                <div className="card" style={{ maxWidth: 720 }}><div className="bd">
                    <h1 style={{ fontSize: 18, margin: '0 0 8px' }}>Something broke on this screen</h1>
                    <p className="muted sm">The page hit an error while drawing. Reload to try again; if it keeps happening, send this to the team.</p>
                    <pre id="pf-crash" style={{ whiteSpace: 'pre-wrap', fontSize: 11.5, background: 'var(--surface-3)', padding: 12, borderRadius: 8, maxHeight: 320, overflow: 'auto' }}>{String(e && e.stack || e)}</pre>
                    <div className="row" style={{ gap: 8, marginTop: 10 }}>
                        <button className="pbtn pri" onClick={() => location.reload()}>Reload</button>
                        <a className="pbtn" href="/">Go to my home</a>
                    </div>
                </div></div>
            </div>
        );
    }
}

createRoot(document.getElementById('root')).render(
    <StrictMode>
        <Crash><App /></Crash>
    </StrictMode>,
);
