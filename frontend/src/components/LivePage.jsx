import { useState } from 'react';
import { SCREENS } from '../data/constants.js';
import { useCaseStore, caseState, visiblePersonas } from '../store/caseStore.js';
import { isCaseRunning } from '../lib/caseSelectors.js';

function LiveTicker({ p, onOpen }) {
    const [hover, setHover] = useState(false);
    const scr = SCREENS[caseState(p.id).screenIdx];
    return (
        <div
            className="live-ticker"
            onClick={onOpen}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
            style={{
                cursor: 'pointer', justifyContent: 'space-between', transition: 'transform 0.15s ease, box-shadow 0.15s ease',
                transform: hover ? 'translateY(-2px)' : 'none', borderColor: hover ? 'var(--purple-400)' : 'var(--border)',
            }}
        >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="live-dot"></span>
                <div>
                    <b>{p.customer}</b> · <span style={{ fontFamily: 'var(--mono)', fontSize: '11px', color: 'var(--text-3)' }}>{p.id}</span> — Stage {scr.n} of 6 · <b>{scr.title}</b>
                </div>
            </div>
            <span className="btn pill-btn" style={{ fontSize: '11px', padding: '5px 12px', flexShrink: 0 }}>View case →</span>
        </div>
    );
}

export default function LivePage({ active, onOpenCase }) {
    useCaseStore();
    const running = visiblePersonas().filter(isCaseRunning);

    return (
        <section className={`page${active ? ' active' : ''}`} id="page-live">
            <div className="page-head"><div><div className="page-title">Live</div><div className="page-sub" id="liveSub">
                {running.length ? `${running.length} case${running.length > 1 ? 's' : ''} in progress` : 'No cases currently running'}
            </div></div></div>
            <div id="liveBody">
                {running.length
                    ? running.map(p => <LiveTicker key={p.id} p={p} onOpen={() => onOpenCase(p.id)} />)
                    : <div className="live-empty"><b>Live</b>No cases are currently running. Go to <b>Cases</b> to trigger a review.</div>}
            </div>
        </section>
    );
}
