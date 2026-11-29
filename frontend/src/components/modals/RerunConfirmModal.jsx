import { useEffect, useRef } from 'react';
import Icon from '../Icon.jsx';
import { AGENTS } from '../../data/constants.js';
import { findPersona } from '../../store/caseStore.js';

/** Asks before anything is run again. pending = { caseId, agentKey } for one digital expert, { caseId } for the whole case. */
export default function RerunConfirmModal({ pending, onCancel, onConfirm }) {
    const cancelRef = useRef(null);
    // Cancel has the focus when the pop-up opens, so Enter never reruns by accident; Escape closes it.
    useEffect(() => {
        if (!pending) return undefined;
        const id = setTimeout(() => cancelRef.current && cancelRef.current.focus(), 50);
        const onKey = e => { if (e.key === 'Escape') onCancel(); };
        document.addEventListener('keydown', onKey);
        return () => { clearTimeout(id); document.removeEventListener('keydown', onKey); };
    }, [pending, onCancel]);

    const p = pending ? findPersona(pending.caseId) : null;
    const expert = pending && pending.agentKey ? AGENTS[pending.agentKey] : null;
    const whole = !!pending && !pending.agentKey;
    const open = !!(pending && p);

    return (
        <div className={`modal${open ? ' open' : ''}`} id="rerunConfirmModal" role="alertdialog" aria-modal="true" aria-labelledby="rrTitle" aria-describedby="rrBody" style={{ width: '460px' }}>
            <div className="modal-head">
                <div className="mh-ico rr-ico"><Icon name="refresh" size={18} /></div>
                <div className="mh-txt">
                    <div className="mh1" id="rrTitle">{whole ? 'Rerun the whole case?' : `Rerun ${expert ? expert.label : 'this digital expert'}?`}</div>
                    <div className="mh2">{open ? `${p.customer} · ${p.id}` : '—'}</div>
                </div>
                <button className="modal-close" onClick={onCancel} aria-label="Close">✕</button>
            </div>
            <div className="modal-body" id="rrBody">
                {whole ? (
                    <>
                        <p className="rr-lead">The case starts again from Case Intake. This cannot be undone.</p>
                        <ul className="rr-list">
                            <li>Every digital expert&apos;s output on this case is cleared.</li>
                            <li>Every human decision recorded at the gates is cleared.</li>
                            <li>Requests, documents and customer messages produced by the earlier run are removed.</li>
                        </ul>
                    </>
                ) : (
                    <>
                        <p className="rr-lead">{expert ? expert.label : 'This digital expert'} runs again on this case and its current output is replaced.</p>
                        <ul className="rr-list">
                            <li>Digital experts that depend on it run again after it.</li>
                            <li>Decisions already recorded at the gates are kept.</li>
                        </ul>
                    </>
                )}
                <div className="gr-actions">
                    <button className="btn ghost" id="rrCancel" ref={cancelRef} onClick={onCancel}>Cancel</button>
                    <button className={`btn ${whole ? 'danger' : 'primary'}`} id="rrConfirm" onClick={onConfirm}><Icon name="refresh" size={13} /> {whole ? 'Yes, rerun the case' : 'Yes, rerun'}</button>
                </div>
            </div>
        </div>
    );
}
