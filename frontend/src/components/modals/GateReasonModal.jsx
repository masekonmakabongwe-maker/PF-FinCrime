import { useEffect, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import { SCREENS } from '../../data/constants.js';
import { findPersona } from '../../store/caseStore.js';

const ACTION_LABELS = { approve: 'Approve', override: 'Override', escalate: 'Escalate' };

/** Every gate decision must carry a written reason before it is recorded. */
export default function GateReasonModal({ pending, onCancel, onConfirm }) {
    const [reason, setReason] = useState('');
    const [showError, setShowError] = useState(false);
    const inputRef = useRef(null);

    // A fresh decision always starts with an empty reason.
    useEffect(() => {
        if (!pending) return undefined;
        setReason('');
        setShowError(false);
        const id = setTimeout(() => inputRef.current && inputRef.current.focus(), 50);
        return () => clearTimeout(id);
    }, [pending]);

    const p = pending ? findPersona(pending.caseId) : null;
    const scr = pending ? SCREENS[pending.screenIdx] : null;

    const confirm = () => {
        const trimmed = reason.trim();
        if (!trimmed) {
            setShowError(true);
            if (inputRef.current) inputRef.current.focus();
            return;
        }
        onConfirm(trimmed);
    };

    return (
        <div className={`modal${pending ? ' open' : ''}`} id="gateReasonModal" style={{ width: '440px' }}>
            <div className="modal-head">
                <div className="mh-ico" id="grIco"><Icon name="check" size={18} /></div>
                <div className="mh-txt">
                    <div className="mh1" id="grTitle">{pending ? `${ACTION_LABELS[pending.action] || pending.action} — Gate ${pending.screenIdx + 1}` : '—'}</div>
                    <div className="mh2" id="grSub">{pending && p ? `${scr ? scr.title : ''} · ${p.customer}` : '—'}</div>
                </div>
                <button className="modal-close" id="grClose" onClick={onCancel}>✕</button>
            </div>
            <div className="modal-body">
                <label htmlFor="grReasonInput" className="gr-label">Reason for this decision</label>
                <textarea
                    id="grReasonInput"
                    className="gr-textarea"
                    rows={4}
                    ref={inputRef}
                    value={reason}
                    onChange={e => setReason(e.target.value)}
                    placeholder="e.g. Evidence in the contact note supports the customer's account, containment already confirmed complete."
                />
                <div className="gr-error" id="grError" style={{ display: showError ? 'block' : 'none' }}>A reason is required before this decision can be recorded.</div>
                <div className="gr-actions">
                    <button className="btn ghost" id="grCancel" onClick={onCancel}>Cancel</button>
                    <button className="btn primary" id="grConfirm" onClick={confirm}>Confirm decision</button>
                </div>
            </div>
        </div>
    );
}
